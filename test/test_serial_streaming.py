"""Regression tests for the proven 2.6.1 MicroPython serial REPL protocol."""
import base64
import importlib.util
import time
import io
import json
import queue
import threading
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import patch


SOURCE = Path(__file__).resolve().parents[1] / "src" / "mpy_daemon.py"


def load_daemon():
    stub = types.ModuleType("serial")
    stub.SerialTimeoutException = type("SerialTimeoutException", (OSError,), {})
    previous = sys.modules.get("serial")
    sys.modules["serial"] = stub
    try:
        spec = importlib.util.spec_from_file_location("_v261_repl_test", SOURCE)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod
    finally:
        if previous is None:
            sys.modules.pop("serial", None)
        else:
            sys.modules["serial"] = previous


class FakeSerial:
    is_open = True
    in_waiting = 0

    def __init__(self, daemon):
        self.daemon = daemon
        self.writes = []

    def write(self, data):
        self.writes.append(data)
        reply = None
        if data == b'\r\x01':
            reply = b'raw REPL; CTRL-B to exit\r\n>'
        elif data == b'\x05A\x01':
            reply = b'R\x01\x00\x04'
        elif data == b'\x04':
            reply = b'\x04ready \xc3\xa9\r\n\x04\x04>'
        elif data == b'\r\x02':
            reply = b'>>> '
        if reply:
            with self.daemon._rx_lock:
                self.daemon._rx_queue.extend(reply)
        return len(data)


class KnownGoodReplProtocolTests(unittest.TestCase):
    def setUp(self):
        self.mod = load_daemon()
        self.daemon = self.mod.MpyDaemon("COM5")
        self.daemon.running = True
        self.port = FakeSerial(self.daemon)
        self.daemon.serial = self.port
        self.events = []
        self.daemon.send_event = lambda name, data: self.events.append((name, data))

    def test_first_connection_interrupts_boot_loop_and_proves_idle(self):
        import re

        class StartupPort:
            def __init__(self, chunk_size=3, prove=True, echo_only=False):
                self.writes = []
                self.rx = bytearray(b"stale >>> ")
                self.running = True
                self.chunk_size = chunk_size
                self.prove = prove
                self.echo_only = echo_only
            @property
            def in_waiting(self):
                return len(self.rx)
            def reset_input_buffer(self):
                self.rx.clear()
            def write(self, data):
                self.writes.append(data)
                if data == b'\x03':
                    self.running = False
                elif data == b'\r\x01' and not self.running:
                    self.rx.extend(b'KeyboardInterrupt\r\nraw REPL; CTRL-B to exit\r\n>extra raw output')
                elif data == b'\r\x02':
                    self.rx.extend(b'\r\n>>> extra friendly output')
                elif data.startswith(b'print('):
                    # Echoed source must never be mistaken for proof.
                    self.rx.extend(b'\r\n' + data.rstrip(b'\r'))
                    if self.prove:
                        parts = re.fullmatch(rb"print\('([A-Za-z0-9_]+)'\+'([a-z0-9]+)'\)\r", data)
                        if not parts:
                            raise AssertionError("missing split challenge")
                        self.rx.extend(b'\r\n' + parts[1] + parts[2] + b'\r\n>>> trailing output')
                    elif self.echo_only:
                        self.rx.extend(b'\r\n>>> ')
                return len(data)
            def read(self, size):
                chunk = bytes(self.rx[:min(size, self.chunk_size)])
                del self.rx[:len(chunk)]
                return chunk

        # Exercise arbitrary fragmentation as well as one coalesced read.
        for chunk_size in (1, 3, 17, 4096):
            with self.subTest(chunk_size=chunk_size):
                port = StartupPort(chunk_size)
                self.daemon.serial = port
                tail = self.daemon._initial_idle_repl(timeout=0.2)
                self.assertFalse(port.running)
                self.assertEqual(port.writes[:4], [b'\x03', b'\x03', b'\r\x01', b'\r\x02'])
                self.assertEqual(len(port.writes), 5)
                self.assertTrue(port.writes[-1].startswith(b'print('))
                self.assertFalse(any(b'\x04' in write for write in port.writes))
                self.assertEqual(tail + bytes(port.rx), b'trailing output')

        for echo_only in (False, True):
            with self.subTest(echo_only=echo_only):
                self.daemon.serial = StartupPort(4096, prove=False, echo_only=echo_only)
                with self.assertRaisesRegex(TimeoutError, "live REPL proof"):
                    self.daemon._initial_idle_repl(timeout=0.02)

        class Unresponsive(StartupPort):
            def write(self, data):
                self.writes.append(data)
                return len(data)
        self.daemon.serial = Unresponsive()
        with self.assertRaisesRegex(TimeoutError, "raw entry"):
            self.daemon._initial_idle_repl(timeout=0.02)
        self.assertNotIn(b'\r\x02', self.daemon.serial.writes)

        class RawModeRecovery(StartupPort):
            def write(self, data):
                if data == b'\r\x01' and b'\r\x01' not in self.writes:
                    self.writes.append(data)
                    return len(data)
                return super().write(data)

        self.daemon.native_usb_jtag = True
        self.daemon.serial = RawModeRecovery(4096)
        self.assertEqual(self.daemon._initial_idle_repl(timeout=0.02), b'trailing output')
        self.assertEqual(self.daemon.serial.writes.count(b'\r\x01'), 2)
        self.assertFalse(any(b'\x04' in write for write in self.daemon.serial.writes))

    def test_explicit_stop_requests_fresh_friendly_prompt_only_when_not_raw(self):
        self.daemon.interrupt(ensure_prompt=True)
        self.assertEqual(self.port.writes, [b'\x03', b'\x03', b'\r'])
        self.port.writes.clear()
        self.daemon.in_raw_repl = True
        self.daemon.interrupt(ensure_prompt=True)
        self.assertEqual(self.port.writes, [b'\x03', b'\x03'])

    def test_foreground_missing_friendly_prompt_is_failure(self):
        self.daemon.exit_raw_repl = lambda: False
        self.daemon.process_command({"action": "run_in_terminal", "code": "print(1)"})
        self.daemon._foreground_thread.join(3)
        results = [msg for evt, msg in self.events if evt == "terminal_run_finished"]
        self.assertEqual(len(results), 1)
        self.assertFalse(results[0]["success"])
        self.assertFalse(results[0]["prompt_confirmed"])

    def test_raw_query_missing_friendly_prompt_is_failure(self):
        self.daemon.exit_raw_repl = lambda: False
        self.daemon._terminal_input_buffer = b"unsafe input"
        self.daemon.process_command({"action": "run_code", "id": 91, "code": "print(1)"})
        results = [msg for evt, msg in self.events if evt == "run_result"]
        self.assertEqual(len(results), 1)
        self.assertFalse(results[0]["success"])
        self.assertIn("prompt not confirmed", results[0]["error"])
        self.assertNotIn(b"unsafe input", self.port.writes)
        self.assertEqual(self.daemon._terminal_input_buffer, b"")

    def test_stop_during_raw_query_reports_confirmed_idle_prompt(self):
        self.daemon.enter_raw_repl = lambda: None
        self.daemon.exit_raw_repl = lambda: True
        def interrupted_query(code):
            self.daemon.interrupt()
            return "", "KeyboardInterrupt"
        self.daemon.exec_raw_paste = interrupted_query
        self.daemon.process_command({"action": "run_code", "id": 92, "code": "loop()"})
        results = [msg for evt, msg in self.events if evt == "run_result"]
        self.assertEqual(len(results), 1)
        self.assertFalse(results[0]["success"])
        self.assertIn("cancelled by Stop", results[0]["error"])
        terminal = b"".join(base64.b64decode(msg["data"])
                            for evt, msg in self.events if evt == "terminal_data")
        self.assertTrue(terminal.endswith(b">>> "))

    def test_stop_during_final_payload_write_does_not_commit_source(self):
        original = self.port.write
        def write(data):
            result = original(data)
            if data == b"print(1)":
                self.daemon.interrupt()
            return result
        self.port.write = write
        with self.assertRaises(InterruptedError):
            self.daemon._do_raw_paste("print(1)")
        self.assertNotIn(b"\x04", self.port.writes)
        self.assertIn(b"\x03\x04", self.port.writes)

    def test_explicit_stop_uses_two_ctrl_c_bytes_without_reset(self):
        self.daemon.interrupt()
        self.assertEqual(self.port.writes, [b'\x03', b'\x03'])
        self.assertNotIn(b'\x04', self.port.writes)

    def test_stop_retries_transient_ctrl_c_write_timeout(self):
        original = self.port.write
        attempts = []
        def write(data):
            attempts.append(data)
            if len(attempts) == 1:
                raise self.mod.serial.SerialTimeoutException("Write timeout")
            return original(data)
        self.port.write = write
        self.daemon.interrupt()
        self.assertEqual(attempts, [b'\x03'] * 3)
        self.assertEqual(self.port.writes, [b'\x03'] * 2)

    def test_stop_does_not_fail_if_second_ctrl_c_times_out(self):
        original = self.port.write
        def write(data):
            if self.port.writes:
                raise self.mod.serial.SerialTimeoutException("Write timeout")
            return original(data)
        self.port.write = write
        self.daemon.interrupt()
        self.assertEqual(self.port.writes, [b'\x03'])

    def test_stop_reports_persistent_timeout_without_reset(self):
        attempts = []
        def write(data):
            attempts.append(data)
            raise self.mod.serial.SerialTimeoutException("Write timeout")
        self.port.write = write
        with self.assertRaisesRegex(OSError, "MCU stop not confirmed"):
            self.daemon.interrupt()
        self.assertEqual(attempts, [b'\x03'] * 3)
        self.assertIs(self.daemon.serial, self.port)

    def test_windows_stop_clears_blocked_tx_without_discarding_rx(self):
        original = self.port.write
        purges = []
        def write(data):
            if not purges:
                raise self.mod.serial.SerialTimeoutException("Write timeout")
            return original(data)
        self.port.write = write
        self.port.reset_output_buffer = lambda: purges.append(True)
        self.daemon._rx_queue.extend(b"live output")
        with patch.object(self.mod.sys, "platform", "win32"):
            self.daemon.interrupt()
        self.assertEqual(purges, [True])
        self.assertEqual(self.port.writes, [b'\x03', b'\x03'])
        self.assertEqual(self.daemon._rx_queue, b"live output")
        self.assertIs(self.daemon.serial, self.port)

    def test_windows_shell_stop_recovers_import_loop_and_requests_prompt(self):
        original = self.port.write
        purged = threading.Event()
        self.port.reset_output_buffer = purged.set
        def write(data):
            if not purged.is_set():
                raise self.mod.serial.SerialTimeoutException("Write timeout")
            result = original(data)
            if data == b'\x03':
                with self.daemon._rx_lock:
                    self.daemon._rx_queue.extend(b'KeyboardInterrupt\r\n>>> ')
            return result
        self.port.write = write
        with patch.object(self.mod.sys, "platform", "win32"):
            self.mod.read_commands(self.daemon, queue.Queue(), io.StringIO(
                json.dumps({"action": "interrupt", "id": 97, "ensure_prompt": True}) + '\n'))
        self.assertTrue(purged.is_set())
        self.assertEqual(self.port.writes, [b'\x03', b'\x03', b'\r'])
        self.assertIn(b">>> ", self.daemon._rx_queue)
        self.assertTrue(any(ev == "run_result" and msg["id"] == 97 and msg["success"]
                            for ev, msg in self.events))

    def test_windows_stop_cannot_purge_shared_serial_or_simulator(self):
        for shared, simulator in ((True, False), (False, True)):
            self.daemon.shared_serial = shared
            self.daemon.is_simulator = simulator
            def write(data):
                raise self.mod.serial.SerialTimeoutException("Write timeout")
            self.port.write = write
            self.port.reset_output_buffer = lambda: self.fail("Unexpected transport purge")
            with patch.object(self.mod.sys, "platform", "win32"):
                with self.assertRaisesRegex(OSError, "MCU stop not confirmed"):
                    self.daemon.interrupt()

    def test_windows_stop_never_purges_during_raw_upload(self):
        self.daemon._raw_uploading = True
        self.port.reset_output_buffer = lambda: self.fail("Purged live raw upload")
        with patch.object(self.mod.sys, "platform", "win32"):
            self.daemon.interrupt()
        self.assertTrue(self.daemon._cancel_upload.is_set())
        self.assertEqual(self.port.writes, [])

    def test_windows_stop_does_not_purge_after_first_byte_accepted(self):
        original = self.port.write
        def write(data):
            if self.port.writes:
                raise self.mod.serial.SerialTimeoutException("Write timeout")
            return original(data)
        self.port.write = write
        self.port.reset_output_buffer = lambda: self.fail("Discarded accepted Ctrl+C")
        with patch.object(self.mod.sys, "platform", "win32"):
            self.daemon.interrupt()
        self.assertEqual(self.port.writes, [b'\x03'])

    def test_stop_during_foreground_start_is_latched(self):
        self.daemon._foreground_active = True
        self.daemon._foreground_executing = False
        self.daemon.interrupt()
        self.assertTrue(self.daemon._foreground_interrupt,
                        'Stop must survive transition from upload to execution')
        self.assertEqual(self.port.writes, [b'\x03', b'\x03'])

    def test_interactive_enter_and_control_c_are_written_directly(self):
        for raw in (b'\r', b'print(1 + 1)\r', b'\x03'):
            self.daemon.process_command({
                "action": "terminal_input",
                "data": base64.b64encode(raw).decode("ascii")
            })
        self.assertIn(b'\r', self.port.writes)
        self.assertIn(b'print(1 + 1)\r', self.port.writes)
        self.assertIn(b'\x03', self.port.writes)

    def test_stdin_ctrl_c_interrupts_a_blocked_raw_query_without_serial_lock(self):
        self.daemon.enter_raw_repl = lambda: None
        self.daemon._do_raw_paste = lambda code: None
        self.daemon.exit_raw_repl = lambda: True
        original = self.port.write

        def write(data):
            result = original(data)
            if data == b'\x03':
                with self.daemon._rx_lock:
                    self.daemon._rx_queue.extend(b'KeyboardInterrupt\r\n\x04\x04>')
            return result

        self.port.write = write
        worker = threading.Thread(target=self.daemon.process_command,
                                  args=({'action': 'run_code', 'id': 10, 'code': 'loop()'},), daemon=True)
        worker.start()
        self.wait_for(lambda: self.daemon.in_raw_repl)
        self.mod.read_commands(self.daemon, queue.Queue(), io.StringIO(
            json.dumps({'action': 'interrupt', 'id': 11}) + '\n'))
        worker.join(1)
        self.assertFalse(worker.is_alive(), 'A raw query must not trap Ctrl+C in the stdin queue')
        self.assertIn(b'\x03', self.port.writes)
        self.assertTrue(any(name == 'run_result' and data.get('id') == 11 and data.get('success')
                            for name, data in self.events))

    def test_stop_cancels_queued_runs_instead_of_restarting_print_loop(self):
        commands = queue.Queue()
        self.mod.read_commands(self.daemon, commands, io.StringIO(
            json.dumps({'action': 'run_in_terminal', 'code': 'loop()'}) + '\n' +
            json.dumps({'action': 'interrupt', 'id': 12}) + '\n'))
        self.daemon.process_command(commands.get_nowait())
        self.assertIsNone(self.daemon._foreground_thread)
        self.assertTrue(any(name == 'terminal_run_finished' and not data.get('success')
                            for name, data in self.events))

    def test_raw_paste_keeps_credit_coalesced_with_window_header(self):
        original = self.port.write

        def write(data):
            if data == b'\x05A\x01':
                self.port.writes.append(data)
                with self.daemon._rx_lock:
                    self.daemon._rx_queue.extend(b'R\x01\x04\x00\x01')
                return len(data)
            return original(data)

        self.port.write = write
        error = []
        def upload():
            try:
                self.daemon._do_raw_paste('abcdefgh')
            except Exception as exc:
                error.append(exc)
        worker = threading.Thread(target=upload, daemon=True)
        worker.start()
        worker.join(1)
        if worker.is_alive():
            self.daemon.interrupt()
            worker.join(1)
            self.fail('Initial raw-paste credit was lost; upload stalled')
        self.assertEqual(error, [])
        self.assertIn(b'abcdefgh', self.port.writes)

    def test_stop_during_run_start_does_not_execute_user_code(self):
        uploaded = []
        self.daemon.enter_raw_repl = lambda: self.daemon.interrupt()
        self.daemon._do_raw_paste = lambda code: uploaded.append(code)
        self.daemon.exit_raw_repl = lambda: True
        self.daemon.process_command({'action': 'run_in_terminal', 'code': 'loop()'})
        self.daemon._foreground_thread.join(1)
        self.assertEqual(uploaded, [])

    def test_ctrl_c_aborts_a_stalled_upload_without_executing_partial_source(self):
        original = self.port.write
        errors = []
        def write(data):
            if data == b'\x05A\x01':
                self.port.writes.append(data)
                with self.daemon._rx_lock:
                    self.daemon._rx_queue.extend(b'R\x01\x04\x00')
                return len(data)
            if data == b'\x03\x04':
                self.port.writes.append(data)
                with self.daemon._rx_lock:
                    self.daemon._rx_queue.extend(b'\x04SyntaxError\r\n\x04>')
                return len(data)
            return original(data)
        self.port.write = write
        def upload():
            try:
                self.daemon._do_raw_paste('abcdefgh')
            except Exception as error:
                errors.append(error)
        worker = threading.Thread(target=upload, daemon=True)
        worker.start()
        self.wait_for(lambda: b'abcd' in self.port.writes)
        self.daemon.interrupt()
        worker.join(1)
        self.assertFalse(worker.is_alive())
        self.assertTrue(any(isinstance(error, InterruptedError) for error in errors))
        self.assertIn(b'\x03\x04', self.port.writes)
        self.assertNotIn(b'\x04', self.port.writes, 'Partial valid source must not be executed')

    def test_input_buffered_while_raw_repl_and_released_when_idle(self):
        self.daemon.in_raw_repl = True
        self.daemon.process_command({
            "action": "terminal_input",
            "data": base64.b64encode(b'help()\r').decode("ascii")
        })
        self.assertNotIn(b'help()\r', self.port.writes)
        self.daemon.in_raw_repl = False
        self.daemon._flush_terminal_input()
        self.assertIn(b'help()\r', self.port.writes)

    def wait_for(self, predicate, timeout=2.0):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if predicate():
                return
            time.sleep(0.005)
        self.fail("Timed out waiting for foreground serial event")

    def test_infinite_loop_streams_live_and_ctrl_c_releases_worker(self):
        # Simulate a continuously running device after raw-paste accepted.
        self.daemon.enter_raw_repl = lambda: None
        self.daemon._do_raw_paste = lambda code: None
        self.daemon.exit_raw_repl = lambda: True
        old_write = self.port.write

        def write(data):
            result = old_write(data)
            if data == b'\x03':
                with self.daemon._rx_lock:
                    self.daemon._rx_queue.extend(b'\r\nKeyboardInterrupt\r\n\x04\x04>')
            return result

        self.port.write = write
        self.daemon.process_command({
            "action": "run_in_terminal", "code": "while True: print('hello')"
        })
        self.wait_for(lambda: any(ev == "terminal_run_started" for ev, _ in self.events))
        with self.daemon._rx_lock:
            self.daemon._rx_queue.extend(b'first line\r\n')
        self.wait_for(lambda: any(
            ev == "terminal_data" and b"first line" in base64.b64decode(msg["data"])
            for ev, msg in self.events
        ))
        self.assertTrue(self.daemon._foreground_thread.is_alive(),
                        "The streaming worker must survive while output continues")
        with self.daemon._rx_lock:
            self.daemon._rx_queue.extend(b'second line\r\n')
        self.wait_for(lambda: any(
            ev == "terminal_data" and b"second line" in base64.b64decode(msg["data"])
            for ev, msg in self.events
        ))
        self.daemon.process_command({
            "action": "terminal_input",
            "data": base64.b64encode(b'\x03').decode("ascii")
        })
        self.daemon._foreground_thread.join(timeout=3)
        self.assertFalse(self.daemon._foreground_thread.is_alive())
        self.assertFalse(self.daemon.in_raw_repl)
        self.assertFalse(self.daemon._foreground_active)
        self.assertIn(b'\x03', self.port.writes)
        self.assertTrue(any(ev == "terminal_run_finished" and msg["success"]
                            for ev, msg in self.events))

    def test_stdin_stop_recovers_foreground_loop_after_write_timeout(self):
        self.daemon.enter_raw_repl = lambda: None
        self.daemon._do_raw_paste = lambda code: None
        self.daemon.exit_raw_repl = lambda: True
        original = self.port.write
        attempts = []
        def write(data):
            if data == b'\x03':
                attempts.append(data)
                if len(attempts) == 1:
                    raise self.mod.serial.SerialTimeoutException("Write timeout")
                with self.daemon._rx_lock:
                    self.daemon._rx_queue.extend(b'KeyboardInterrupt\r\n\x04\x04>')
            return original(data)
        self.port.write = write
        self.daemon.process_command({
            "action": "run_in_terminal", "code": "while True: print('hello')"
        })
        self.wait_for(lambda: any(ev == "terminal_run_started" for ev, _ in self.events))
        self.mod.read_commands(self.daemon, queue.Queue(), io.StringIO(
            json.dumps({"action": "interrupt", "id": 96, "ensure_prompt": True}) + '\n'))
        self.daemon._foreground_thread.join(3)
        self.assertFalse(self.daemon._foreground_thread.is_alive())
        self.assertTrue(any(ev == "run_result" and msg["id"] == 96 and msg["success"]
                            for ev, msg in self.events))
        self.assertTrue(any(ev == "terminal_run_finished" and msg["prompt_confirmed"]
                            for ev, msg in self.events))
        self.assertNotIn(b'\x04', self.port.writes)

    def test_busy_foreground_rejects_other_raw_operations_without_deadlock(self):
        self.daemon.enter_raw_repl = lambda: None
        self.daemon._do_raw_paste = lambda code: None
        self.daemon.exit_raw_repl = lambda: True
        stop = __import__("threading").Event()
        self.daemon._stream_raw_execution = lambda: stop.wait(2)
        self.daemon.process_command({"action": "run_in_terminal", "code": "loop()"})
        self.wait_for(lambda: any(ev == "terminal_run_started" for ev, _ in self.events))
        self.daemon.process_command({"action": "run_code", "id": 25, "code": "gc.mem_free()"})
        self.daemon.process_command({"action": "suspend"})
        self.assertTrue(any(ev == "run_result" and not msg.get("success")
                            for ev, msg in self.events))
        self.assertTrue(any(ev == "transition_error" and msg["action"] == "suspend"
                            for ev, msg in self.events))
        stop.set()
        self.daemon._foreground_thread.join(3)
        self.assertFalse(self.daemon._foreground_thread.is_alive())

    def test_finite_run_uses_original_device_protocol(self):
        self.daemon.process_command({
            "action": "run_in_terminal", "code": "print('ready')"
        })
        # Foreground serial execution is intentionally asynchronous now.
        # It must not block the stdin command reader while a loop is running.
        self.daemon._foreground_thread.join(timeout=3)
        self.assertFalse(self.daemon._foreground_thread.is_alive())
        output = b"".join(base64.b64decode(data["data"])
                          for event, data in self.events
                          if event == "terminal_data")
        self.assertIn(b"ready \xc3\xa9", output)
        self.assertFalse(self.daemon.in_raw_repl)
        self.assertFalse(any(event == "error" for event, _ in self.events))



class NativeUsbLifecycleTests(unittest.TestCase):
    class RecordingPort:
        def __init__(self):
            self.events = []
            self.is_open = False

        def __setattr__(self, name, value):
            if name in ("dtr", "rts"):
                self.events.append((name, value))
            object.__setattr__(self, name, value)

        def open(self):
            self.events.append(("open", self.dtr, self.rts))
            self.is_open = True

        def close(self):
            self.events.append(("close",))
            self.is_open = False

    def test_native_usb_vid_pid_detection(self):
        mod = load_daemon()
        serial_stub = types.ModuleType("serial")
        tools_stub = types.ModuleType("serial.tools")
        tools_stub.list_ports = types.SimpleNamespace(comports=lambda: [
            types.SimpleNamespace(device="COM29", vid=0x303A, pid=0x1001),
            types.SimpleNamespace(device="COM5", vid=0x10C4, pid=0xEA60)])
        with patch.dict(sys.modules, {"serial": serial_stub, "serial.tools": tools_stub}):
            self.assertTrue(mod._native_usb_jtag("com29"))
            self.assertFalse(mod._native_usb_jtag("COM5"))

    def test_native_open_and_resume_never_assert_modem_lines(self):
        mod = load_daemon()
        with patch.object(mod, "_native_usb_jtag", return_value=True):
            daemon = mod.MpyDaemon("COM29")
        daemon.serial = self.RecordingPort()
        daemon.running = True
        daemon.send_event = lambda *args: None
        daemon._open_passive_serial()
        with patch.object(mod, "_release_lock"), patch.object(mod, "_acquire_lock", return_value=True):
            daemon.process_command({"action": "suspend"})
            daemon.process_command({"action": "resume"})
        self.assertEqual(daemon.serial.events, [
            ("dtr", False), ("rts", False), ("open", False, False), ("close",),
            ("dtr", False), ("rts", False), ("open", False, False)])
        self.assertFalse(daemon.suspended)

    def test_usb_recovery_requires_original_identity_before_and_after_open(self):
        mod = load_daemon()
        for samples, expected, opened in [
            ([None, "original", "original"], True, True),
            (["changed"], False, False),
            (["original", "changed"], False, True),
            ([None, None], False, False)
        ]:
            with self.subTest(samples=samples):
                daemon = mod.MpyDaemon("COM29")
                daemon.native_usb_jtag = True
                daemon.serial = self.RecordingPort()
                daemon.running = True
                daemon._connected_identity = "original"
                events = []
                daemon.send_event = lambda event, payload: events.append(event)
                with patch.object(mod, "_usb_identity", side_effect=samples):
                    self.assertEqual(daemon._try_reconnect(retries=2, delay=0), expected)
                self.assertEqual(daemon.running, expected)
                self.assertEqual(daemon.serial.is_open, expected)
                self.assertEqual(("open", False, False) in daemon.serial.events, opened)
                self.assertEqual(events, ["usb_recovery_started", "connected" if expected else "error"])

    def test_usb_recovery_never_replays_partial_input(self):
        mod = load_daemon()
        daemon = mod.MpyDaemon("COM29")
        daemon.serial = FakeSerial(daemon)
        daemon.running = True
        with patch.object(daemon.serial, "write", side_effect=OSError("lost")) as write, \
                patch.object(daemon, "_try_reconnect", return_value=True) as recover:
            with self.assertRaises(OSError):
                daemon._paced_serial_write(b"main()")
            write.assert_called_once_with(b"main()")
            recover.assert_called_once()

    def test_reconnect_cannot_reclaim_suspended_port(self):
        mod = load_daemon()
        daemon = mod.MpyDaemon("COM29")
        daemon.serial = self.RecordingPort()
        daemon.running = True
        daemon.suspended = True
        self.assertFalse(daemon._try_reconnect())
        self.assertEqual(daemon.serial.events, [])

    def test_legacy_raw_entry_uses_receive_queue_not_second_serial_reader(self):
        mod = load_daemon()
        daemon = mod.MpyDaemon("COM29")
        daemon.serial = FakeSerial(daemon)
        daemon._rx_queue.extend(b"stale log >")
        daemon._read_buf = b"stale banner"
        daemon.enter_raw_repl()
        self.assertEqual(daemon._read_buf, b"")
        self.assertEqual(daemon.serial.writes, [b"\r\x03\x03", b"\r\x01"])


if __name__ == "__main__":
    unittest.main()
