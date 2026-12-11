"""Opt-in RTA stress qualification; no hardware access on import."""
import ast
import re
import time
import threading
from concurrent.futures import ThreadPoolExecutor

STRESS_SOURCE = """
def stress_outer(value):
    return worker(value)

def stress_raise(value):
    raise ValueError(value)

def stress_caught(value):
    try:
        stress_raise(value)
    except ValueError:
        return value + 3
    return -1

def stress_end():
    return 73419
"""

# Each sustained window is bounded below the existing daemon completion
# timeout. Reconnect between windows; this is not a continuous 15 s capture.
CASES = (
    ("HIL-021 nested RTA", "stress_outer", "worker", 100, 2000),
    ("HIL-022 exception RTA", "stress_caught", "stress_raise", 100, 2000),
    ("HIL-023 burst RTA", "stress_outer", "worker", 64, 0),
    ("HIL-024 high-rate RTA", "stress_outer", "worker", 1000, 1000),
    ("HIL-025 sustained RTA window 1", "stress_outer", "worker", 1000, 5000),
    ("HIL-026 sustained RTA window 2", "stress_outer", "worker", 1000, 5000),
    ("HIL-027 sustained RTA window 3", "stress_outer", "worker", 1000, 5000),
)
NAMES = ("worker", "stress_outer", "stress_raise", "stress_caught", "stress_end")


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


class TraceAudit:
    """Match exclusive VM execution segments (firmware patch 0018)."""
    def __init__(self, ids, outer, inner, count):
        require(set(ids) == set(NAMES) and len(set(ids.values())) == len(NAMES)
                and all(type(v) is int and v > 0 for v in ids.values()),
                "Invalid or ambiguous fixture function IDs")
        self.ids = ids
        self.names = {value: name for name, value in ids.items()}
        # The firmware closes the current segment before opening the next.
        # A nested call suspends the caller; return/exception resumes it.
        self.expected = ([("rta_entry", outer), ("rta_exit", outer),
                          ("rta_entry", inner), ("rta_exit", inner),
                          ("rta_entry", outer), ("rta_exit", outer)] * count +
                         [("rta_entry", "stress_end"), ("rta_exit", "stress_end")])
        self.index = 0
        self.active = None
        self.observed_target_events = 0
        self.first_mismatch = None
        self.durations = {name: [] for name in NAMES}
        self.other_events = 0

    @property
    def done(self):
        return self.index == len(self.expected)

    def feed(self, event):
        kind = event.get("evt")
        if kind not in ("rta_entry", "rta_exit"):
            return False
        name = self.names.get(event.get("fun"))
        if name is None:
            self.other_events += 1
            return False
        actual = (kind, name)
        self.observed_target_events += 1
        expected = None if self.done else self.expected[self.index]
        if actual != expected:
            if self.first_mismatch is None:
                self.first_mismatch = {"index": self.index, "expected": expected,
                                       "actual": actual, "raw_event": event}
            raise RuntimeError("Unexpected target segment: " + repr(self.first_mismatch))
        timestamp = event.get("ts")
        require(type(timestamp) is int and 0 <= timestamp <= 0xffffffff,
                "Invalid RTA timestamp")
        if kind == "rta_entry":
            require(self.active is None, "Overlapping exclusive RTA segments")
            self.active = (name, timestamp)
        else:
            require(self.active is not None and self.active[0] == name,
                    "Unbalanced exclusive RTA segment")
            _, start = self.active
            self.active = None
            duration = (timestamp - start) & 0xffffffff
            require(duration < 1000000, "Invalid fixture duration")
            self.durations[name].append(duration)
        self.index += 1
        return self.done

    def evidence(self):
        require(self.done and self.active is None and self.first_mismatch is None
                and self.observed_target_events == len(self.expected),
                "Incomplete or invalid RTA target sequence")
        stats = {}
        for name, values in self.durations.items():
            if values:
                ordered = sorted(values)
                stats[name] = {"segments": len(values), "min_us": ordered[0],
                               "max_observed_us": ordered[-1],
                               "mean_us": sum(values) / len(values),
                               "p95_us": ordered[(95 * len(values) + 99) // 100 - 1]}
        return {"trace_semantics": "exclusive_vm_segments",
                "target_events": self.index, "observed_target_events": self.observed_target_events,
                "other_events": self.other_events, "function_ids": self.ids, "functions": stats}


def fixture_identity(session, module, worker_id):
    reply = session.code("print(" + ",".join("id(" + module + "." + name + ")" for name in NAMES) + ")")
    values = [int(v) for v in reply.split()]
    require(len(values) == len(NAMES), "Missing fixture function identities")
    ids = dict(zip(NAMES, values))
    require(ids["worker"] == worker_id, "Python id differs from breakpoint-confirmed worker")
    # Optional transport revision is evidence, not a substitute for a binary hash.
    identity = session.code("import dbg; print(dbg.rta_transport_revision() if hasattr(dbg, 'rta_transport_revision') else None)").strip()
    require(identity == "None" or identity.isdigit(), "Invalid transport revision")
    return ids, None if identity == "None" else int(identity)


def ring_snapshot(session):
    """Read optional native telemetry only with RTA disabled."""
    raw = session.code("import dbg; print(dbg.rta_ring_revision(), dbg.rta_ring_capacity(), dbg.rta_ring_reservation_peak()) if hasattr(dbg, 'rta_ring_revision') else print('UNAVAILABLE')").strip()
    if raw == "UNAVAILABLE":
        return {"status": "UNAVAILABLE"}
    revision, capacity, peak = map(int, raw.split())
    require(revision > 0 and capacity > 0 and 0 <= peak <= capacity,
            "Invalid native ring telemetry: " + raw)
    return {"status": "OBSERVED", "revision": revision,
            "capacity_bytes": capacity, "reservation_peak_bytes": peak}


def read_transport(session):
    # Use loaded aliases only; never restart or import a new debugger pump.
    raw = session.code(
        "import sys\n"
        "p=sys.modules.get('trace_pump'); r=sys.modules.get('dbgref')\n"
        "c=getattr(r,'cdc',None)\n"
        "print({'pump':p.transport_snapshot() if hasattr(p,'transport_snapshot') else None,"
        "'cdc':c.tx_snapshot() if hasattr(c,'tx_snapshot') else None})").strip()
    value = ast.literal_eval(raw)
    if value == {"pump": None, "cdc": None}:
        return None
    require(isinstance(value, dict) and set(value) == {"pump", "cdc"},
            "Malformed transport evidence")
    keys = {"pump": ("revision", "trace_drained", "trace_written", "trace_dropped", "reply_dropped"),
            "cdc": ("revision", "accepted", "completed", "pending", "submit_errors",
                    "callback_errors", "xfer_errors")}
    for part, fields in keys.items():
        row = value[part]
        require(isinstance(row, dict) and all(type(row.get(k)) is int and row[k] >= 0
                                              for k in fields) and row["revision"] == 2,
                "Incomplete or unsupported transport telemetry: " + repr(value))
    return value


def stable_transport(session):
    deadline = time.monotonic() + 4
    previous = None
    while time.monotonic() < deadline:
        value = read_transport(session)
        if value is None:
            return None
        pump, cdc = value["pump"], value["cdc"]
        if (value == previous and cdc["pending"] == 0
                and cdc["accepted"] == cdc["completed"]
                and pump["trace_drained"] == pump["trace_written"] + pump["trace_dropped"]):
            return value
        previous = value
        time.sleep(.05)
    raise RuntimeError("Transport did not reach a consistent idle boundary: " + repr(previous))


def transport_boundary(bridge, session, observe=None):
    value = stable_transport(session)
    if value is None:
        return None
    def wait_for(event_type, prefix=None):
        def predicate(event):
            if observe is not None:
                observe(event)
            return event["evt"] == event_type and (prefix is None or
                   event.get("text", "").startswith(prefix))
        return bridge.wait(predicate, timeout=5)
    # The reply is a FIFO fence AFTER the pump and USB queue have gone idle.
    # It forces the host decoder to consume all preceding CDC bytes.
    bridge.send("pump_info")
    wait_for("reply", "pump_info=")
    value = stable_transport(session)
    require(value is not None, "Transport identity disappeared")
    bridge.send("stream_stats")
    host = wait_for("stream_stats")
    value["host"] = {k: host[k] for k in ("received_bytes", "discarded_bytes", "frame_bytes")}
    require(value["host"]["received_bytes"] == value["host"]["frame_bytes"] +
            value["host"]["discarded_bytes"], "Host decoder has incomplete buffered data")
    return value


def verify_transport(before, after):
    if before is None and after is None:
        return {"status": "UNAVAILABLE"}
    require(before is not None and after is not None, "Transport identity changed")
    delta = {}
    for part in ("pump", "cdc", "host"):
        delta[part] = {k: v - before[part][k] for k, v in after[part].items()
                       if k not in ("revision", "pending")}
    require(all(v >= 0 for row in delta.values() for v in row.values()),
            "Transport counter reset: " + repr(delta))
    pump, cdc, host = delta["pump"], delta["cdc"], delta["host"]
    require(pump["trace_drained"] == pump["trace_written"]
            and pump["trace_dropped"] == pump["reply_dropped"] == 0
            and cdc["submit_errors"] == cdc["callback_errors"] == cdc["xfer_errors"] == 0
            and cdc["accepted"] == cdc["completed"] == host["received_bytes"] == host["frame_bytes"]
            and host["discarded_bytes"] == 0, "End-to-end transport integrity failure: " + repr(delta))
    return {"status": "PASS", "revision": 2, "delta": delta}


CAPTURE_TIMEOUT_SECONDS = 10


def collect_completed_fixture(bridge, session, audit, count, set_running):
    """Consume both interfaces concurrently; fence only after verified execution.

    A short final CDC transfer may remain buffered until further traffic.
    A single pump_info request is allowed within the existing capture deadline,
    not after it. Never turn a timed-out or lossy trace into a pass.
    """
    capture_closed = threading.Event()
    capture_start = time.monotonic()
    capture_deadline = capture_start + CAPTURE_TIMEOUT_SECONDS
    receipt = {"completion_probe_sent": False, "completion_probe_acknowledged": False,
               "marker_before_completion_probe": None, "marker_host_seconds": None}
    error = None

    def observe(event):
        if event.get("evt") == "reply" and event.get("text", "").startswith("pump_info="):
            if receipt["completion_probe_sent"]:
                receipt["completion_probe_acknowledged"] = True
        if audit.feed(event):
            receipt["marker_host_seconds"] = round(time.monotonic() - capture_start, 6)
            receipt["marker_before_completion_probe"] = not receipt["completion_probe_sent"]
            capture_closed.set()
            return True
        return False

    def finish():
        # Only this worker consumes daemon events until it has joined.
        result = session.event("terminal_run_finished")
        set_running(False)
        matches = re.findall(rb"HIL_STRESS_DONE (\\d+) (\\d+)\\r?\\n", session.output)
        require(result.get("success") and len(matches) == 1 and int(matches[0][0]) == count,
                "Stress fixture did not complete with exact iteration count")
        elapsed = int(matches[0][1])
        if not capture_closed.is_set() and time.monotonic() < capture_deadline:
            # Only this worker sends debugger commands during capture.
            # Join before sending OFF or any other command.
            receipt["completion_probe_sent"] = True
            bridge.send("pump_info")
        return elapsed

    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(finish)
        try:
            bridge.wait(observe, timeout=max(0.001, capture_deadline - time.monotonic()))
        except (RuntimeError, TimeoutError) as exc:
            error = str(exc)
        finally:
            capture_closed.set()
        elapsed_us = future.result()
    return elapsed_us, error, receipt


def run_case(bridge, session, module, ids, revision, case, set_running):
    _, outer, inner, count, pace_us = case
    audit = TraceAudit(ids, outer, inner, count)
    transport_before = transport_boundary(bridge, session)
    lost_before = int(session.code("import dbg; print(dbg.lost_count())").strip())
    require(0 <= lost_before <= 0xffffffff, "Invalid initial loss counter")
    code = ("import time as _hil_time\n"
            "_hil_time.sleep_ms(200)\n"
            "_hil_start = _hil_time.ticks_us()\n"
            "for _hil_i in range(" + str(count) + "):\n"
            " assert " + module + "." + outer + "(_hil_i) == _hil_i + 3\n" +
            (" _hil_time.sleep_us(" + str(pace_us) + ")\n" if pace_us else "") +
            "_hil_elapsed = _hil_time.ticks_diff(_hil_time.ticks_us(), _hil_start)\n"
            "assert " + module + ".stress_end() == 73419\n"
            "print('HIL_STRESS_DONE', " + str(count) + ", _hil_elapsed)")
    error = None
    receipt = {}
    started = time.monotonic()
    bridge.reply("rta_on", "RTA trace enabled")
    try:
        session.output.clear()
        set_running(True)
        session.send(action="run_in_terminal", code=code)
        session.event("terminal_run_started")
        elapsed_us, error, receipt = collect_completed_fixture(
            bridge, session, audit, count, set_running)
    finally:
        # The marker exit proves that preceding fixture frames have crossed
        # the FIFO. Keep auditing through OFF and the subsequent reply.
        def reply_after(op, prefix):
            bridge.send(op)
            def predicate(event):
                nonlocal error
                try:
                    audit.feed(event)
                except RuntimeError as exc:
                    error = error or str(exc)
                if (op == "rta_off" and receipt.get("completion_probe_sent")
                        and event.get("evt") == "reply" and event.get("text", "").startswith("pump_info=")):
                    receipt["completion_probe_acknowledged"] = True
                return event.get("evt") == "reply" and event.get("text", "").startswith(prefix)
            return bridge.wait(predicate, timeout=5)
        reply_after("rta_off", "RTA trace disabled")
        if receipt.get("completion_probe_sent") and not receipt.get("completion_probe_acknowledged"):
            error = error or "Missing completion probe reply before RTA OFF"
        reply_after("pump_info", "pump_info=")
    lost_after = int(session.code("print(dbg.lost_count())").strip())
    require(0 <= lost_after <= 0xffffffff, "Invalid final loss counter")
    delta = (lost_after - lost_before) & 0xffffffff
    loss = {"ring_lost_before": lost_before, "ring_lost_after": lost_after,
            "ring_lost_delta_bytes": delta, "ring": ring_snapshot(session),
            "capture": receipt}
    def observe(event):
        nonlocal error
        try:
            audit.feed(event)
        except RuntimeError as exc:
            error = error or str(exc)
    try:
        transport_after = transport_boundary(bridge, session, observe=observe)
        loss["transport"] = verify_transport(transport_before, transport_after)
    except (RuntimeError, TimeoutError, ValueError, SyntaxError, KeyError) as exc:
        loss["transport"] = {"status": "FAIL", "error": str(exc)}
        error = error or str(exc)
    require(not error and delta == 0 and not bridge.overflow.is_set(),
            "RTA stress failure: " + repr({"error": error, "target_events": audit.index,
                                           "observed_target_events": audit.observed_target_events,
                                           "first_mismatch": audit.first_mismatch,
                                           "expected_events": len(audit.expected), **loss}))
    require(elapsed_us > 0, "Invalid fixture elapsed time")
    return dict(audit.evidence(), **loss, iterations=count, pace_us=pace_us,
                target_elapsed_us=elapsed_us, observed_iterations_per_s=count * 1e6 / elapsed_us,
                host_seconds=round(time.monotonic()-started, 3),
                rta_transport_revision=revision, fixture_finished=True)
