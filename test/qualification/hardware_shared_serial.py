"""Physical single-COM HIL. No flash, reset, second serial handle or user-file overwrite."""
import argparse
import ast
import base64
import hashlib
import json
import os
from pathlib import Path
import queue
import re
import subprocess
import sys
import threading
import time
import uuid

from hardware_execution import verify_step
from hardware_rta_stress import CASES, NAMES, STRESS_SOURCE, TraceAudit

ROOT = Path(__file__).resolve().parents[2]
MAX_EVENTS = 65536
EXPECTED_TARGET_EVENTS = sum(6 * case[3] + 2 for case in CASES)


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() if hasattr(hashlib, "file_digest") else hashlib.sha256(stream.read()).hexdigest()


def firmware_receipt(binary, version, board):
    fields = {}
    for line in version.read_text(encoding="utf-8").splitlines():
        if ":" in line:
            key, value = line.split(":", 1)
            require(key not in fields, "Duplicate firmware receipt field: " + key)
            fields[key] = value.strip()
    sha = digest(binary)
    require(fields.get("sha256") == sha, "Candidate binary SHA-256 mismatch")
    require(fields.get("board") == {"esp32c3": "ESP32_GENERIC_C3", "esp32": "ESP32_GENERIC"}[board],
            "Candidate board mismatch")
    require(fields.get("serial_credit_revision") == "2", "Credit revision 2 required")
    require(fields.get("qualification") == "UNVALIDATED_SHARED_SERIAL_DEBUGGER",
            "Expected isolated shared serial debugger candidate")
    require(fields.get("physical_transport") == {"esp32c3": "usb-serial-jtag", "esp32": "uart0"}[board],
            "Physical transport mismatch")
    require(re.fullmatch(r"[0-9a-f]{40}", fields.get("source_commit", "")), "Missing source commit")
    return {"sha256": sha, "manifest": fields, "flash_identity": "operator_confirmed; no flash readback"}


class SharedSession:
    """Exactly one production daemon. Reader dispatches JSON to independent bounded queues."""
    def __init__(self, port, baud):
        self.events = queue.Queue(MAX_EVENTS)
        self.debug = queue.Queue(MAX_EVENTS)
        self.overflow = threading.Event()
        self.eof = threading.Event()
        self.output = bytearray()
        self.history = []
        self.failure = None
        self.process = subprocess.Popen([sys.executable, "-u", str(ROOT / "src/mpy_daemon.py")],
            cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=None, text=True, encoding="utf-8")
        self.reader = threading.Thread(target=self.read, daemon=True)
        self.reader.start()
        self.send(port=port, baudrate=baud, shared_serial=True, confirm_idle_friendly_repl=True)

    def read(self):
        try:
            for line in self.process.stdout:
                msg = json.loads(line)
                if msg.get("type") in ("error", "transport_lost"):
                    self.failure = msg
                if msg.get("type") == "debug_event":
                    self.debug.put_nowait(msg["event"])
                elif msg.get("type") == "terminal_data":
                    self.output.extend(base64.b64decode(msg["data"], validate=True))
                    if len(self.output) > 262144:
                        raise RuntimeError("Excessive terminal output")
                else:
                    self.events.put_nowait(msg)
        except Exception as exc:
            self.failure = {"message": str(exc)}
            self.overflow.set()
        finally:
            self.eof.set()

    def send(self, **msg):
        self.process.stdin.write(json.dumps(msg) + "\n")
        self.process.stdin.flush()

    def wait(self, predicate, timeout=15, debug=False, closing=False):
        events = self.debug if debug else self.events
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            require(not self.overflow.is_set(), "Host event queue or output overflow")
            if self.failure and not closing:
                raise RuntimeError("Daemon fault: " + repr(self.failure))
            try:
                event = events.get(timeout=min(.1, max(.001, deadline-time.monotonic())))
            except queue.Empty:
                if self.eof.is_set():
                    raise RuntimeError("Daemon exited before expected event")
                continue
            self.history.append(event)
            self.history[:] = self.history[-30:]
            if debug and (event.get("evt") in ("error", "transport_lost", "exception")
                          or str(event.get("text", "")).startswith("err:")):
                raise RuntimeError("Debugger fault: " + repr(event))
            if predicate(event):
                return event
        raise TimeoutError("Expected event missing; history=" + repr(self.history))

    def event(self, name, timeout=15):
        return self.wait(lambda e: e.get("type") == name, timeout)

    def code(self, source):
        token = uuid.uuid4().hex
        self.send(action="run_code", id=token, code=source, execution_timeout=45)
        res = self.wait(lambda e: e.get("type") == "run_result" and e.get("id") == token, 75)
        require(res.get("success") and not res.get("stderr"), repr(res))
        return res["stdout"].strip()

    def close(self, require_ack=True):
        if self.process.poll() is None:
            self.process.stdin.close()
        try:
            self.process.wait(timeout=15)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
            raise RuntimeError("Daemon forced termination")
        self.reader.join(timeout=2)
        self.process.stdout.close()
        require(self.process.returncode == 0, "Daemon exit code " + str(self.process.returncode))
        if require_ack:
            value = self.wait(lambda e: e.get("type") == "shared_serial_closed", 2, closing=True)["snapshot"]
            require(value["state"] == "closed" and value["error"] is None, "CLOSE not acknowledged: " + repr(value))
            require(value["tx_payload"] == value["acked_payload"], "Unacknowledged host payload at close")
            return value
        return None


class SharedBridge:
    def __init__(self, session):
        self.session = session

    def send(self, op, **fields):
        self.session.send(action="mux_debug", command=dict(op=op, **fields))

    def wait(self, predicate, timeout=10):
        return self.session.wait(predicate, timeout, debug=True)

    def reply(self, op, prefix, **fields):
        self.send(op, **fields)
        return self.wait(lambda e: e.get("evt") == "reply" and str(e.get("text", "")).startswith(prefix))["text"]

    def snapshot(self, op):
        self.send(op)
        return self.wait(lambda e: e.get("evt") == op)


def boundary(session, bridge, observe=lambda e: None):
    # Same ordered channel for trace and replies. The fence is observed
    # before sampling device counters; RTA must already be disabled.
    bridge.send("pump_info")
    def fence(e):
        observe(e)
        return e.get("evt") == "reply" and e.get("text", "").startswith("pump_info=")
    bridge.wait(fence, 15)
    native = ast.literal_eval(session.code(
        "import dbg, mps_serial_mux as _mx, trace_pump as _p, dbgref as _d\n"
        "print({'credit':_mx.credit_snapshot(),'errors':_mx.errors(),"
        "'ring_lost':dbg.lost_count(),'ring_capacity':dbg.rta_ring_capacity(),"
        "'ring_peak':dbg.rta_ring_reservation_peak(),"
        "'pump':_p.transport_snapshot(),'adapter':_d.cdc.admission_snapshot()})"))
    host = bridge.snapshot("stream_stats")
    mux = bridge.snapshot("mux_snapshot")["snapshot"]
    require(native["errors"] == native["adapter"]["session_errors"] == native["adapter"]["write_errors"] == 0,
            "Device session error: " + repr(native))
    require(native["ring_lost"] == 0 and native["pump"]["trace_dropped"] == 0
            and native["pump"]["reply_dropped"] == 0, "Cumulative native/pump loss")
    require(native["ring_capacity"] == 16383 and 0 <= native["ring_peak"] <= 16383,
            "Wrong native RTA ring")
    require(native["credit"][1] == native["adapter"]["accepted"] ==
            mux["debug_rx"] == host["received_bytes"] == host["frame_bytes"],
            "Debug byte conservation mismatch: " + repr((native, host, mux)))
    require(host["discarded_bytes"] == 0 and mux["debug_pending"] == 0,
            "Discarded or buffered debugger bytes")
    require(native["credit"][3] == mux["acked_payload"]["2"] == mux["tx_payload"]["2"],
            "Debug ingress ACK conservation mismatch")
    require(mux["state"] == "active" and mux["error"] is None, "Host session fault")
    return {"native": native, "host": host, "mux": mux}


def verify_delta(before, after):
    old, new = before["native"], after["native"]
    require(new["ring_lost"] == old["ring_lost"], "Native RTA ring loss")
    p = {k: new["pump"][k] - old["pump"][k] for k in
         ("trace_drained", "trace_written", "trace_dropped", "reply_dropped")}
    require(all(v >= 0 for v in p.values()) and p["trace_drained"] == p["trace_written"] > 0
            and p["trace_dropped"] == p["reply_dropped"] == 0, "Pump loss: " + repr(p))
    n = new["credit"][1] - old["credit"][1]
    require(n > 0 and n == after["host"]["frame_bytes"] - before["host"]["frame_bytes"],
            "Debug output delta mismatch")
    return {"pump_delta": p, "debug_payload_delta": n, "ring_lost_delta": 0}


def run_stress(session, bridge, module, ids, case):
    name, outer, inner, count, pace = case
    audit = TraceAudit(ids, outer, inner, count)
    before = boundary(session, bridge)
    bridge.reply("rta_on", "RTA trace enabled")
    session.output.clear()
    code = ("import time as _t\n_t.sleep_ms(200)\n_start=_t.ticks_us()\n"
            "for _i in range(" + str(count) + "):\n"
            " assert " + module + "." + outer + "(_i)==_i+3\n" +
            (" _t.sleep_us(" + str(pace) + ")\n" if pace else "") +
            "_elapsed=_t.ticks_diff(_t.ticks_us(),_start)\n"
            "assert " + module + ".stress_end()==73419\n"
            "print('HIL_STRESS_DONE'," + str(count) + ",_elapsed)")
    session.send(action="run_in_terminal", code=code)
    session.event("terminal_run_started")
    started = time.monotonic()
    # The independent stdout dispatcher drains REPL and debug concurrently.
    # Preserve the existing 10 s capture deadline; no reduced workload.
    bridge.wait(audit.feed, 10)
    remaining = max(.001, 10 - (time.monotonic() - started))
    result = session.event("terminal_run_finished", remaining)
    matches = re.findall(rb"HIL_STRESS_DONE (\d+) (\d+)\r?\n", session.output)
    require(result.get("success") and len(matches) == 1 and int(matches[0][0]) == count
            and int(matches[0][1]) > 0, "Incomplete fixture execution")
    bridge.send("rta_off")
    def off(e):
        audit.feed(e)
        return e.get("evt") == "reply" and e.get("text") == "RTA trace disabled"
    bridge.wait(off)
    after = boundary(session, bridge, audit.feed)
    return dict(audit.evidence(), iterations=count, pace_us=pace,
                target_elapsed_us=int(matches[0][1]), before=before, after=after,
                **verify_delta(before, after))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", required=True)
    parser.add_argument("--board", required=True, choices=("esp32c3", "esp32"))
    parser.add_argument("--baud", type=int, choices=(115200,), default=115200)
    parser.add_argument("--firmware", type=Path, required=True)
    parser.add_argument("--version-file", type=Path, required=True)
    parser.add_argument("--confirm-dedicated-board", action="store_true")
    parser.add_argument("--confirm-flashed-candidate", action="store_true")
    parser.add_argument("--confirm-idle-friendly-repl", action="store_true")
    parser.add_argument("--report-path", type=Path)
    args = parser.parse_args()
    if not (args.confirm_dedicated_board and args.confirm_flashed_candidate and args.confirm_idle_friendly_repl):
        parser.error("Confirm dedicated idle board, exact flashed candidate and empty friendly REPL")
    from serial.tools.list_ports import comports
    port = args.port.upper() if os.name == "nt" else args.port
    matches = [p for p in comports() if p.device == port and p.vid is not None and p.pid is not None]
    if len(matches) != 1:
        parser.error("Select exactly one enumerated physical USB serial port")
    device = matches[0]
    if args.board == "esp32c3" and (device.vid, device.pid) != (0x303a, 0x1001):
        parser.error("C3 requires its native USB Serial/JTAG interface (303a:1001)")
    if args.report_path and args.report_path.exists():
        parser.error("Report must be a new path")
    try:
        firmware = firmware_receipt(args.firmware, args.version_file, args.board)
    except Exception as exc:
        parser.error(str(exc))
    run_id = uuid.uuid4().hex
    report_path = args.report_path or ROOT / "reports/qualification/shared-serial" / run_id / "report.json"
    module = "mpshil_" + run_id[:12]
    fixture = "/" + module + ".py"
    file_path = "/" + module + ".bin"
    report = {"status": "FAIL", "scope": "physical production daemon shared COM backend; not VS Code UI",
              "board": args.board, "port": port, "baud": args.baud, "usb_vid_pid": "%04x:%04x" % (device.vid, device.pid),
              "usb_serial": device.serial_number, "run_id": run_id, "firmware": firmware,
              "host_commit": subprocess.check_output(["git","rev-parse","HEAD"], cwd=ROOT,text=True).strip(),
              "working_tree": "dirty" if subprocess.check_output(["git","status","--porcelain"],cwd=ROOT,text=True).strip() else "clean",
              "expected_target_events": EXPECTED_TARGET_EVENTS, "tests": [], "fixture_paths": [fixture,file_path],
              "raw_fallback": "NOT QUALIFIED; physical reset required"}
    session = None
    def check(name, fn):
        row = {"name": name, "status": "FAIL"}
        report["tests"].append(row)
        start = time.monotonic()
        try:
            row["evidence"] = fn()
            row["status"] = "PASS"
            return row["evidence"]
        except Exception as exc:
            row["error"] = str(exc)
            raise
        finally:
            row["seconds"] = round(time.monotonic()-start, 3)
            print(name + ": " + row["status"], flush=True)
    try:
        session = SharedSession(port, args.baud)
        bridge = SharedBridge(session)
        def connect():
            event = session.event("connected")
            require(event.get("shared_serial") is True and event.get("port") == port, "Wrong daemon connection")
            return event
        check("MUX-HIL-01 handshake / single COM", connect)
        def identity():
            value = ast.literal_eval(session.code(
                "import os,sys,machine,binascii,dbg,mps_serial_mux as _mx\n"
                "print((sys.implementation.name,str(os.uname()),binascii.hexlify(machine.unique_id()).decode(),"
                "dbg.scope_step_revision(),hasattr(dbg,'globals'),_mx.state(),hasattr(_mx,'credit_snapshot')))"))
            name, uname, uid, scope, glob, state, credit = value
            normalized = uname.lower().replace("-","").replace("_","")
            require(name == "micropython" and args.board in normalized and
                    (args.board != "esp32" or not any(x in normalized for x in ("esp32c3","esp32s3","esp32s2","esp32c6"))),
                    "Board mismatch: " + repr(value))
            require(bool(uid) and scope == 1 and glob is True and state == 2 and credit is True, "Firmware API mismatch")
            session.code("import mpy_studio_mux_start; mpy_studio_mux_start.start()")
            return {"runtime": value, "pump": bridge.reply("pump_info","pump_info=")}
        check("MUX-HIL-02 board and debugger identity", identity)
        def raw_cycles():
            for i in range(100):
                token = run_id + "_" + str(i)
                require(session.code("print(" + repr(token) + ")") == token, "Raw nonce mismatch")
            return {"cycles": 100}
        check("MUX-HIL-03 raw REPL / recovery cycles", raw_cycles)
        def files():
            session.code("import os\nassert " + repr(file_path[1:]) + " not in os.listdir('/')")
            for n in (0, 1, 112, 512, 8192):
                data = bytes((i * 73 + 19) & 255 for i in range(n))
                session.code("f=open(" + repr(file_path) + ",'wb'); f.close()")
                for start in range(0,n,256):
                    chunk = data[start:start+256]
                    session.code("import binascii\nwith open(" + repr(file_path) + ",'ab') as f:\n assert f.write(binascii.unhexlify(" + repr(chunk.hex()) + "))==" + str(len(chunk)))
                raw = session.code("import binascii\nwith open(" + repr(file_path) + ",'rb') as f:\n print(binascii.hexlify(f.read()).decode())")
                require(bytes.fromhex(raw) == data, "Binary readback mismatch at " + str(n))
            session.code("os.remove(" + repr(file_path) + ")")
            return {"sizes": [0,1,112,512,8192], "byte_exact": True, "scope": "logical REPL file I/O, not GUI staging"}
        check("MUX-HIL-04 binary file integrity", files)
        source = "HIL_GLOBAL=73419\ndef worker(local):\n    local += 1\n    local += 2\n    return local\n" + STRESS_SOURCE
        session.code("assert " + repr(fixture[1:]) + " not in os.listdir('/')\nwith open(" + repr(fixture) + ",'w') as f:\n f.write(" + repr(source) + ")\nimport " + module)
        def debug_execution():
            bridge.reply("clear_all_bp","cleared all bp slots")
            reply = bridge.reply("set_bp","bp ",module=module,func="worker",line=3)
            match = re.fullmatch(r"bp (\d+) @ " + re.escape(module) + r"\.worker:3 ip=(\d+) fun=(\d+)", reply)
            require(match is not None, "Invalid breakpoint receipt: " + reply)
            slot, ip, fun = map(int,match.groups())
            session.output.clear()
            session.send(action="run_in_terminal", code="print('HIL_DONE',"+module+".worker(17321))")
            session.event("terminal_run_started")
            hit = bridge.wait(lambda e:e.get("evt")=="bp_hit")
            require(hit.get("fun")==fun and hit.get("ip")==ip, "Wrong breakpoint hit")
            local = bridge.reply("locals","depth=")
            require(17321 in ast.literal_eval(local.split("state=",1)[1]), "Wrong paused argument")
            glob = bridge.reply("globals","depth=")
            require(str(ast.literal_eval(glob.split("globals=",1)[1]).get("HIL_GLOBAL"))=="73419", "Wrong paused global")
            stack = bridge.reply("call_stack","stack=")
            frames = ast.literal_eval(stack.split("=",1)[1])
            require(bool(frames) and any(frame[0]==fun for frame in frames), "Missing paused function in stack")
            steps = verify_step(bridge,fun,ip,17322)
            bridge.reply("clear_bp","cleared bp ",slot=slot)
            bridge.send("continue")
            require(session.event("terminal_run_finished").get("success") and b"HIL_DONE 17324" in session.output,"Continue failed")
            return {"function": fun,"registration":reply,"hit":hit,"locals":local,"globals":glob,"stack":stack,"steps":steps}
        evidence = check("MUX-HIL-05 breakpoint / scope / stack / step / continue",debug_execution)
        ids = dict(zip(NAMES,map(int,session.code("print("+",".join("id("+module+"."+n+")" for n in NAMES)+")").split())))
        require(ids["worker"] == evidence["function"], "Worker identity mismatch")
        def stop():
            session.output.clear()
            session.send(action="run_in_terminal",code="import time\nprint('MUX_STOP_READY')\nwhile True: time.sleep_ms(20)")
            session.event("terminal_run_started")
            deadline = time.monotonic()+5
            while b"MUX_STOP_READY" not in session.output and time.monotonic()<deadline:
                time.sleep(.02)
            require(b"MUX_STOP_READY" in session.output,"Stop fixture not running")
            session.send(action="interrupt",id=run_id)
            require(session.wait(lambda e:e.get("type")=="run_result" and e.get("id")==run_id).get("success"),"Stop not acknowledged")
            session.event("terminal_run_finished")
            require(session.code("print('MUX_RECOVERED')")=="MUX_RECOVERED","No REPL recovery after Stop")
            return {"recovered":True}
        check("MUX-HIL-06 Ctrl+C and friendly recovery",stop)
        total = 0
        for case in CASES:
            result = check("MUX-"+case[0],lambda case=case:run_stress(session,bridge,module,ids,case))
            total += result["target_events"]
        require(total == EXPECTED_TARGET_EVENTS, "Incomplete full stress suite")
        report["target_events"] = total
        def remove_fixture():
            value = session.code("import sys\nsys.modules.pop("+repr(module)+",None)\nglobals().pop("+repr(module)+",None)\nos.remove("+repr(fixture)+")\nassert "+repr(fixture[1:])+" not in os.listdir('/')\nprint('REMOVED')")
            require(value == "REMOVED", "Fixture cleanup not confirmed")
            return value
        check("MUX-HIL-07 remove owned fixture",remove_fixture)
        check("MUX-HIL-08 final conservation",lambda:boundary(session,bridge))
        check("MUX-HIL-09 acknowledged close / daemon exit",session.close)
        session = None
        report["status"] = "PASS"
    except Exception as exc:
        report["error"] = str(exc)
        if session:
            report["last_events"] = session.history
            report["daemon_fault"] = session.failure
            if not session.failure and not session.eof.is_set():
                try:
                    report["failure_mux_snapshot"] = SharedBridge(session).snapshot("mux_snapshot")
                except Exception as diagnostic:
                    report["failure_snapshot_error"] = str(diagnostic)
            try:
                session.close(require_ack=False)
            except Exception as cleanup:
                report["cleanup_error"] = str(cleanup)
        report["cleanup_note"] = "If a fixture remains, inspect/remove only listed unique paths after hardware reset."
    finally:
        report_path.parent.mkdir(parents=True,exist_ok=True)
        with report_path.open("x",encoding="utf-8") as stream:
            json.dump(report,stream,indent=2)
        print("Shared serial physical qualification: "+report["status"],flush=True)
        print("Report: "+str(report_path),flush=True)
        if report["status"] != "PASS":
            print("ERROR: "+report.get("error","unknown"),flush=True)
    return 0 if report["status"]=="PASS" else 1


if __name__ == "__main__":
    sys.exit(main())
