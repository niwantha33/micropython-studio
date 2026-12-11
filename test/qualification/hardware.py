"""Opt-in physical REPL qualification using the production daemon subprocess."""
import argparse
import hashlib
import tempfile
import base64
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

ROOT = Path(__file__).resolve().parents[2]


class Session:
    def __init__(self, port):
        self.events = queue.Queue()
        self.output = bytearray()
        self.process = subprocess.Popen(
            [sys.executable, "-u", str(ROOT / "src" / "mpy_daemon.py")],
            cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=None, text=True, encoding="utf-8")
        threading.Thread(target=self.read, daemon=True).start()
        self.send(port=port, baudrate=115200)

    def read(self):
        try:
            for line in self.process.stdout:
                self.events.put(json.loads(line))
        except Exception as exc:
            self.events.put({"type": "error", "message": str(exc)})
        finally:
            self.events.put({"type": "error", "message": "Daemon stdout closed"})

    def send(self, **message):
        self.process.stdin.write(json.dumps(message) + "\n")
        self.process.stdin.flush()

    def wait(self, predicate, seconds=12):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            try:
                event = self.events.get(timeout=max(0.001, deadline-time.monotonic()))
            except queue.Empty:
                break
            if event["type"] == "error":
                raise RuntimeError(event.get("message", "Daemon error"))
            if event["type"] == "terminal_data":
                self.output.extend(base64.b64decode(event["data"]))
                if len(self.output) > 262144:
                    raise RuntimeError("Unexpected excessive output")
            if predicate(event):
                return event
        raise TimeoutError("Expected daemon event not received")

    def event(self, name):
        return self.wait(lambda e: e["type"] == name)

    def code(self, source, execution_timeout=None):
        token = uuid.uuid4().hex
        fields = {} if execution_timeout is None else {"execution_timeout": execution_timeout}
        self.send(action="run_code", id=token, code=source, **fields)
        result = self.wait(lambda e: e["type"] == "run_result" and e.get("id") == token,
                           seconds=12 if execution_timeout is None else execution_timeout + 25)
        if not result.get("success") or result.get("stderr"):
            raise RuntimeError(str(result))
        return result["stdout"]

    def input(self, data):
        self.send(action="terminal_input", data=base64.b64encode(data).decode("ascii"))

    def close(self):
        if self.process.poll() is None:
            self.process.stdin.close()
            try:
                self.process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
                raise RuntimeError("Daemon required forced termination; inspect port ownership")
        self.process.stdout.close()
        if self.process.returncode:
            raise RuntimeError("Daemon exit code " + str(self.process.returncode))


def main():
    from pico_matrix import PICO_PROFILES
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pico-profile", choices=PICO_PROFILES, help="QA-07 full Pico firmware-target qualification")
    parser.add_argument("--port", required=True)
    parser.add_argument("--board", choices=["auto", "rp2040", "rp2350", "esp32", "esp32s3", "esp32c3"], default="auto")
    parser.add_argument("--confirm-dedicated-board", action="store_true")
    parser.add_argument("--cycles", type=int, choices=range(1, 101), default=10, metavar="1..100")
    parser.add_argument("--files", action="store_true", help="Write and remove only a unique test directory")
    parser.add_argument("--debug-port", help="Optional dedicated debug serial port for protocol probe")
    parser.add_argument("--confirm-separate-debug-adapter", action="store_true",
                        help="Confirm the separately enumerated ESP32 debugger is wired to the same dedicated board")
    parser.add_argument("--debug-baud", type=int, choices=[115200, 921600],
                        help="Debug serial baud; defaults to 921600 for C3, 115200 otherwise")
    parser.add_argument("--debug-execution", action="store_true", help="Run temporary breakpoint and RTA fixture")
    parser.add_argument("--rta-stress", action="store_true", help="Opt-in extended RTA stress on dedicated supported hardware")
    parser.add_argument("--wifi-webrepl", action="store_true", help="Run QA-05 Wi-Fi and WebREPL on the dedicated board")
    parser.add_argument("--confirm-trusted-network", action="store_true", help="Confirm isolated/trusted LAN (unencrypted WebREPL)")
    parser.add_argument("--webrepl-restart", action="store_true", help="Explicitly restart existing listener using entered runtime password; disconnects remote clients")
    parser.add_argument("--wifi-join", action="store_true", help="Allow temporary connection to an interactively entered test network")
    parser.add_argument("--wifi-reconnects", type=int, choices=range(1, 21), default=5, metavar="1..20")
    parser.add_argument("--compare-baseline", action="store_true", help="Compare matching measured RP2350 timing baseline")
    parser.add_argument("--debug-first", action="store_true", help="Probe debugger immediately after MCU identification, before REPL stress tests")
    parser.add_argument("--debug-live-diagnostics", action="store_true", help="Read pump state over REPL while debug CDC is open")
    parser.add_argument("--report-path", type=Path, help="New unique report file for sandbox orchestration")
    args = parser.parse_args()
    if args.pico_profile:
        family, wireless = PICO_PROFILES[args.pico_profile]
        if args.board not in ("auto", family):
            parser.error("--board conflicts with the Pico profile")
        if args.report_path or args.compare_baseline:
            parser.error("QA-07 uses its own unique report; baseline comparison is separate")
        if not args.debug_port:
            parser.error("QA-07 requires the separate debugger COM interface")
        if args.wifi_webrepl and not wireless:
            parser.error("Selected Pico profile has no Wi-Fi")
        if wireless and args.wifi_reconnects < 5:
            parser.error("QA-07 requires at least five WebREPL reconnects")
        if args.debug_baud not in (None, 115200):
            parser.error("QA-07 requires the standard Pico debugger baud")
        args.board = family
        args.cycles = 100
        args.files = args.debug_execution = args.rta_stress = True
        args.wifi_webrepl = wireless
    if args.report_path and args.report_path.exists():
        parser.error("--report-path must not already exist")
    if args.debug_live_diagnostics and not args.debug_port:
        parser.error("--debug-live-diagnostics requires --debug-port")
    if args.debug_live_diagnostics and args.compare_baseline:
        parser.error("Live debug diagnostics change timing workload")
    if args.debug_first and not args.debug_port:
        parser.error("--debug-first requires --debug-port")
    if args.debug_first and args.compare_baseline:
        parser.error("Early debug probe changes the baseline workload order")
    if args.rta_stress and (not args.debug_execution or args.board not in ("rp2040", "rp2350", "esp32s3", "esp32c3")):
        parser.error("--rta-stress requires --debug-execution and an explicit supported board")
    if args.confirm_separate_debug_adapter and (args.board not in ("esp32s3", "esp32c3") or not args.debug_port):
        parser.error("--confirm-separate-debug-adapter requires explicit ESP32-S3/C3 and --debug-port")
    if args.board in ("esp32s3", "esp32c3") and args.debug_port and not args.confirm_separate_debug_adapter:
        parser.error("Confirm separate debugger wiring with --confirm-separate-debug-adapter")
    if args.debug_baud is not None and not args.debug_port:
        parser.error("--debug-baud requires --debug-port")
    debug_baud = args.debug_baud or (921600 if args.board == "esp32c3" else 115200)
    if args.board == "esp32c3" and debug_baud != 921600:
        parser.error("C3 candidate UART1 requires 921600 baud")
    if args.wifi_webrepl and not args.confirm_trusted_network:
        parser.error("QA-05 requires --confirm-trusted-network; WebREPL is unencrypted")
    if args.webrepl_restart and not args.wifi_webrepl:
        parser.error("--webrepl-restart requires --wifi-webrepl")
    if args.wifi_join and not args.wifi_webrepl:
        parser.error("--wifi-join requires --wifi-webrepl")
    if args.wifi_webrepl and args.compare_baseline:
        parser.error("QA-05 is not a standard timing baseline")
    if args.rta_stress and args.compare_baseline:
        parser.error("Stress workload is not comparable with the standard timing baseline")
    if args.debug_execution and not args.debug_port:
        parser.error("--debug-execution requires --debug-port")
    if not args.confirm_dedicated_board:
        parser.error("Use a dedicated idle test board. Tests interrupt execution and change REPL state.")
    if args.wifi_webrepl:
        from hardware_wifi import CheckFailure, require_host_websocket
        try:
            websocket_version = require_host_websocket()
        except CheckFailure as exc:
            parser.error(str(exc))
        print("Host WebREPL dependency: websocket-client " + websocket_version, flush=True)
    from serial.tools.list_ports import comports
    port = args.port.upper() if os.name == "nt" else args.port
    ports = list(comports())
    usb_ports = [p for p in ports if p.vid is not None and p.pid is not None]
    inventory = ", ".join("%s (%04x:%04x, %s)" % (p.device, p.vid, p.pid, p.location or "location unknown") for p in usb_ports) or "none"
    matches = [p for p in usb_ports if p.device == port]
    if len(matches) != 1:
        parser.error("Selected port %s must be an enumerated physical USB serial device. USB ports detected: %s. Recheck COM assignments after flashing with python -m serial.tools.list_ports -v." % (port, inventory))
    device = matches[0]
    if args.board.startswith("rp") and device.vid != 0x2e8a:
        parser.error("Selected port does not have Raspberry Pi USB VID")
    if args.debug_port:
        args.debug_port = args.debug_port.upper() if os.name == "nt" else args.debug_port
        if args.confirm_separate_debug_adapter:
            peers = [p for p in usb_ports if p.device == args.debug_port and p.device != port]
        else:
            peers = [p for p in usb_ports if p.device == args.debug_port and p.device != port and p.vid is not None and p.vid == device.vid and p.pid == device.pid and p.serial_number and p.serial_number == device.serial_number]
        if len(peers) != 1:
            parser.error("Debug port %s must be a separate USB interface with matching board identity. USB ports detected: %s." % (args.debug_port, inventory))
    report = {"board": args.board, "port": port, "usb_vid_pid": "%04x:%04x" % (device.vid, device.pid),
              "commit": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
              "working_tree": "dirty" if subprocess.check_output(["git", "status", "--porcelain"], cwd=ROOT, text=True).strip() else "clean",
              "scope": "Physical production REPL, transfer backend and optional debugger bridge; not VS Code UI",
              "cycles": args.cycles,
              "debug_port": args.debug_port, "debug_first": args.debug_first,
              "tests": [], "status": "FAIL"}
    if args.debug_port:
        report["debug_baud"] = debug_baud
        report["debug_adapter_pairing"] = "operator_confirmed_separate" if args.confirm_separate_debug_adapter else "matching_usb_identity"
        # Child bridge processes only; the normal REPL uses its own serial settings.
        os.environ["MPS_DEBUG_BAUD"] = str(debug_baud)
    if args.rta_stress:
        report["rta_stress"] = True
    if args.wifi_webrepl:
        report["wifi_webrepl"] = True
        report["host_websocket_client_version"] = websocket_version
        report["wifi_reconnects"] = args.wifi_reconnects
    if args.pico_profile:
        from pico_matrix import REPORTS, target, snapshot, validate
        from sandbox_core import usb_identity, selected_port, inventory as current_inventory
        usb_start = (usb_identity(device), usb_identity(peers[0]))
        report.update(pico_profile=args.pico_profile, pico_firmware_target=target(args.pico_profile),
                      run_id=uuid.uuid4().hex, started_ns=time.time_ns(),
                      profile_selection="operator; header variants not distinguishable by firmware")
        args.report_path = REPORTS / report["run_id"] / "report.json"
        def profile_snapshot():
            ports_now = current_inventory()
            observed = (usb_identity(selected_port(port, ports_now)),
                        usb_identity(selected_port(args.debug_port, ports_now)))
            if observed != usb_start:
                raise RuntimeError("Pico USB identity changed during qualification")
            return snapshot(session, args.pico_profile)
    session = None
    active = False

    def check(name, fn, defer_failure=False):
        start = time.monotonic()
        row = {"name": name, "status": "FAIL"}
        report["tests"].append(row)
        try:
            row["evidence"] = fn()
            row["status"] = "PASS"
        except Exception as exc:
            row["error"] = str(exc)
            print("  ERROR: " + str(exc), flush=True)
            if not defer_failure:
                raise
        finally:
            row["seconds"] = round(time.monotonic()-start, 3)
            print(name + ": " + row["status"], flush=True)

    def require(condition, message):
        if not condition:
            raise RuntimeError(message)

    try:
        session = Session(port)
        check("HIL-001 connect", lambda: session.event("connected"))
        def identify():
            value = session.code("import os,sys; print(sys.implementation.name); print(os.uname())")
            require("micropython" in value.lower(), "Not MicroPython")
            identity = value.lower().replace("-", "").replace("_", "")
            detected = next((b for b in ("rp2350", "rp2040", "esp32s3", "esp32c3", "esp32") if b in identity), None)
            require(detected is not None, "Unsupported board: " + value)
            require(args.board == "auto" or args.board == detected or
                    (args.board == "esp32" and detected.startswith("esp32")), "Board identity mismatch: " + value)
            # Legacy sandbox/auto ESP32 reports use the generic family key.
            report["board"] = "esp32" if args.board in ("auto", "esp32") and detected.startswith("esp32") else detected
            return value.strip()
        check("HIL-002 board identity", identify)
        if args.pico_profile:
            check("HIL-038 Pico runtime identity before", profile_snapshot)

        if args.debug_execution and report["board"] in ("rp2040", "rp2350", "esp32s3", "esp32c3"):
            from hardware_debug import require_fixed_firmware
            check("HIL-020 scope/step firmware identity", lambda: require_fixed_firmware(session))

        def debug_probe():
            from hardware_debug import probe, pump_snapshot
            diagnostics = report.setdefault("debug_diagnostics", {})
            diagnostics["before"] = pump_snapshot(session)
            try:
                def observe(cycle, phase):
                    snapshot = pump_snapshot(session)
                    diagnostics.setdefault("live", []).append({"cycle": cycle, "phase": phase, **snapshot})
                    print("  Live debug state: " + json.dumps(diagnostics["live"][-1]), flush=True)
                return probe(ROOT, args.debug_port, observe=observe if args.debug_live_diagnostics else None)
            finally:
                diagnostics["after"] = pump_snapshot(session)
                print("  Debug diagnostics: " + json.dumps(diagnostics), flush=True)

        if args.debug_first:
            check("HIL-010 debug protocol / attach-detach", debug_probe)

        def finite():
            marker = uuid.uuid4().hex
            require(session.code("print(" + repr(marker) + ")").strip() == marker,
                    "Raw execution output mismatch")
            return "Exact nonce received"
        check("HIL-003 raw execution", finite)

        def stream():
            nonlocal active
            marker = "HIL_" + uuid.uuid4().hex
            session.output.clear()
            active = True
            session.send(action="run_in_terminal", code="import time\nfor i in range(100):\n print(" +
                         repr(marker) + ",i)\n time.sleep_ms(100)")
            session.event("terminal_run_started")
            session.wait(lambda e: (marker + " 4").encode() in session.output)
            found = re.findall(re.escape(marker.encode()) + rb" (\d+)\r?\n", session.output)
            require(found[:4] == [b"0", b"1", b"2", b"3"], "Missing or duplicated live output")
            session.input(b"\x03")
            result = session.event("terminal_run_finished")
            active = False
            require(result.get("success"), str(result))
            require((marker + " 99").encode() not in session.output, "Loop completed instead of stopping")
            finite()
            return "Live ordered output, Ctrl+C and subsequent raw command confirmed"
        check("HIL-004 stream / Ctrl+C / reuse", stream)

        def handoff():
            for _ in range(args.cycles):
                session.send(action="suspend")
                session.event("suspended")
                session.send(action="resume")
                session.event("resumed")
                finite()
            return f"{args.cycles} suspend/resume cycles with successful REPL queries"
        check("HIL-005 COM handoff", handoff)

        def memory():
            value = session.code("import gc; print(gc.mem_free()); print(gc.mem_alloc())")
            numbers = [int(s) for s in value.split()]
            require(len(numbers) == 2 and min(numbers) >= 0, "Invalid memory sample")
            return {"free": numbers[0], "allocated": numbers[1]}
        check("HIL-006 read-only heap sample", memory)
        def gc_recovery():
            value = session.code("import gc\ngc.collect()\na=gc.mem_alloc()\nb=bytearray(4096)\nc=gc.mem_alloc()\ndel b\ngc.collect()\nprint(a,c,gc.mem_alloc())")
            before, allocated, after = map(int, value.split())
            require(allocated-before >= 4096 and allocated-after >= 4096,
                    "Heap allocation or collection not observed")
            return {"before": before, "allocated": allocated, "after": after}
        check("HIL-014 GC recovery", gc_recovery)

        if args.files:
            remote = "/mps_hil_" + uuid.uuid4().hex
            # Atomic mkdir proves ownership; never touch an existing directory.
            session.code("import os; os.mkdir(" + repr(remote) + ")")
            try:
                with tempfile.TemporaryDirectory() as temp:
                    root = Path(temp)
                    src = root / "source"
                    (src / "nested").mkdir(parents=True)
                    samples = {"payload.bin": bytes(range(256))*8,
                               "nested/second.bin": b"MicroPython HIL\x00\xff"*33}
                    for name, data in samples.items():
                        (src / name).write_bytes(data)
                    session.send(action="suspend")
                    session.event("suspended")
                    try:
                        # Use the actual production transfer implementation and
                        # acquire its normal cooperative serial lock.
                        sys.path.insert(0, str(ROOT / "src"))
                        import mps_backend as backend
                        require(backend._acquire_port_friendly(sys.executable, port),
                                "Backend could not acquire serial port")
                        conn = backend.SerialConnection(port)
                        try:
                            conn.connect()
                            check("HIL-007 single file upload", lambda:
                                  require(conn.put_file(src / "payload.bin", remote + "/payload.bin") == 0,
                                          "Production upload failed") or "2048 bytes acknowledged")
                            def verify(name):
                                target = root / "download.bin"
                                target.unlink(missing_ok=True)
                                require(conn.get_file(remote + "/" + name, target) == 0,
                                        "Production download failed")
                                require(target.read_bytes() == samples[name], "Downloaded bytes differ")
                                return hashlib.sha256(target.read_bytes()).hexdigest()
                            check("HIL-008 download integrity", lambda: verify("payload.bin"))
                            def nested():
                                conn.put_directory(src / "nested", remote + "/nested")
                                return verify("nested/second.bin")
                            check("HIL-009 nested folder transfer", nested)
                        finally:
                            conn.close()
                            backend._release_lock_if_owned(backend._get_lock_path(port))
                    finally:
                        session.send(action="resume")
                        session.event("resumed")
            finally:
                # Only known fixtures in the unique directory; no recursive delete.
                cleanup = "import os\nfor p in " + repr([remote+"/nested/second.bin", remote+"/payload.bin"]) + ":\n try: os.remove(p)\n except OSError as e:\n  if e.args[0] != 2: raise\nfor p in " + repr([remote+"/nested", remote]) + ":\n try: os.rmdir(p)\n except OSError as e:\n  if e.args[0] != 2: raise"
                session.code(cleanup)
                finite()
        if args.debug_port and not args.debug_first:
            check("HIL-010 debug protocol / attach-detach", debug_probe)
        if args.debug_execution:
            from hardware_execution import exercise
            exercise(ROOT, args.debug_port, session, check, rta_stress=args.rta_stress)
            check("HIL-019 post-execution debugger reattach", debug_probe)
        if args.wifi_webrepl:
            sys.path.insert(0, str(ROOT / "src"))
            from hardware_wifi import run
            run(ROOT, session, check, allow_join=args.wifi_join, reconnects=args.wifi_reconnects,
                restart_listener=args.webrepl_restart)
        if args.pico_profile:
            check("HIL-039 Pico runtime identity after", profile_snapshot)
        if args.compare_baseline:
            from hardware_performance import compare
            report["performance"] = compare(report, ROOT / "test" / "baselines" / "hardware-rp2350.json")
            require(report["performance"]["status"] == "PASS", "Performance comparison failed or not comparable")
        failed = [row["name"] for row in report["tests"] if row["status"] == "FAIL"]
        if failed:
            report["error"] = "Failed checks: " + ", ".join(failed)
        else:
            if args.pico_profile:
                report["pico_matrix_evidence"] = validate(dict(report, status="PASS"))
            report["status"] = "PASS"
    except Exception as exc:
        report["error"] = str(exc)
    finally:
        if session:
            try:
                if active and session.process.poll() is None:
                    session.input(b"\x03")
                    session.event("terminal_run_finished")
            except Exception as exc:
                report["cleanup_error"] = str(exc)
                report["status"] = "FAIL"
            try:
                session.close()
            except Exception as exc:
                report["cleanup_error"] = str(exc)
                report["status"] = "FAIL"
        out = ROOT / "reports" / "qualification"
        out.mkdir(parents=True, exist_ok=True)
        suffix = ("-rta-stress" if args.rta_stress else "") + ("-wifi-webrepl" if args.wifi_webrepl else "") + ".json"
        path = args.report_path or (out / ("hardware-" + report["board"] + suffix))
        if args.pico_profile:
            report["finished_ns"] = time.time_ns()
            # Refuse stale evidence even if an extraordinarily unlikely run ID collides.
            path.parent.mkdir(parents=True, exist_ok=False)
        if args.report_path:
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("x", encoding="utf-8") as stream:
                json.dump(report, stream, indent=2)
        else:
            path.write_text(json.dumps(report, indent=2), encoding="utf-8")
        print("Physical REPL qualification:", report["status"], "\nReport:", path)
    return int(report["status"] != "PASS")


if __name__ == "__main__":
    sys.exit(main())
