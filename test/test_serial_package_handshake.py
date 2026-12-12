"""Serial package handoff regressions: no COM device or network required."""
from collections import deque
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import Mock, patch

from test_upload_completion import load_backend


class Clock:
    def __init__(self):
        self.now = 0.0

    def monotonic(self):
        return self.now

    def time(self):
        return self.now

    def sleep(self, seconds):
        self.now += seconds


class FakeSerial:
    def __init__(self, replies=(), reboot=()):
        self.replies = deque(replies)
        self.reboot = reboot
        self.pending = deque()
        self.writes = []
        self.dtr = False

    @property
    def in_waiting(self):
        return len(self.pending[0]) if self.pending else 0

    def read(self, size):
        return self.pending.popleft() if self.pending else b""

    def write(self, data):
        self.writes.append(data)
        if data.endswith(b"\x01") and self.replies:
            self.pending.extend(self.replies.popleft())
        elif data == b"\x04":
            self.pending.extend(self.reboot)
        return len(data)


class SerialPackageHandshakeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.backend = load_backend()

    def setUp(self):
        self.clock = Clock()
        p = patch.object(self.backend, "time", self.clock)
        p.start()
        self.addCleanup(p.stop)

    def device(self, replies=(), reboot=()):
        conn = self.backend.SerialConnection("COM29")
        conn.serial = FakeSerial(replies, reboot)
        return conn

    def test_fragmented_raw_prompt_without_reset(self):
        conn = self.device([(b"raw RE", b"PL; CTRL-B to exit\r\n", b">")])
        self.assertTrue(conn.enter_raw_repl(soft_reset=False))
        self.assertEqual(conn.serial.writes, [b"\r\x03\x03", b"\x02", b"\r\x01"])
        self.assertFalse(conn.serial.dtr)

    def test_friendly_prompt_and_log_are_not_raw_prompt(self):
        conn = self.device([(b">>> ",), (b"temperature > 25\r\n",), (b">",)])
        self.assertFalse(conn.enter_raw_repl(soft_reset=False))
        self.assertFalse(conn.serial.dtr)
        self.assertNotIn(b"\x04", conn.serial.writes)

    def test_explicit_reset_is_sent_only_after_raw_prompt(self):
        banner = b"raw REPL; CTRL-B to exit\r\n>"
        conn = self.device([(banner,)], (b"MPY: soft reboot\r\n", banner))
        self.assertTrue(conn.enter_raw_repl(soft_reset=True))
        self.assertEqual(conn.serial.writes[-2:], [b"\r\x01", b"\x04"])

    def test_reset_requires_new_reboot_marker(self):
        banner = b"raw REPL; CTRL-B to exit\r\n>"
        conn = self.device([(banner,)], (banner,))
        self.assertFalse(conn.enter_raw_repl(soft_reset=True))

    def test_no_reset_on_failed_package_handshake(self):
        conn = self.device()
        conn.enter_raw_repl = Mock(return_value=False)
        with self.assertRaisesRegex(RuntimeError, "reset disabled"):
            conn.exec_code("print(123)", allow_soft_reset=False)
        conn.enter_raw_repl.assert_called_once_with(soft_reset=False)

    def test_tcp_package_command_disables_reset_fallback(self):
        conn = Mock()
        conn.exec_code.return_value = (0, b"Installation successful!\r\n<<MIP_DONE>>\r\n", b"")
        with patch.object(self.backend, "_acquire_port_friendly", return_value=True), \
                patch.object(self.backend, "SerialConnection", return_value=conn):
            with self.assertRaises(SystemExit) as result:
                self.backend.cmd_mip("python", "tcp:localhost:4444", "base64")
        self.assertEqual(result.exception.code, 0)
        self.assertFalse(conn.exec_code.call_args.kwargs["allow_soft_reset"])
        self.assertFalse(conn.exec_code.call_args.kwargs["soft_reset"])
        conn.close.assert_called_once()

    def test_usb_package_uses_official_installer_without_reset(self):
        with patch.object(self.backend, "_acquire_port_friendly", return_value=True), \
                patch.object(self.backend, "run_mpremote") as run, \
                patch.object(self.backend, "SerialConnection") as serial:
            run.return_value = self.backend.subprocess.CompletedProcess([], 0, "Installing: /lib/datetime.mpy\nDone\n", "")
            with self.assertRaises(SystemExit) as result:
                self.backend.cmd_mip("python", "COM29", "datetime", "https://example.org/index", "/lib")
            self.assertEqual(result.exception.code, 0)
            run.assert_called_once_with(
                "python", ["resume", "connect", "COM29", "mip", "install",
                           "--target", "/lib", "--index", "https://example.org/index", "datetime"],
                timeout=180, strict_completion=True)
            serial.assert_not_called()

    def test_usb_package_requires_success_exit_and_completion(self):
        for rc, output, expected in [(1, "Done\n", 1), (0, "Installing...\n", 1),
                                     (0, "Done\n", 0)]:
            with self.subTest(rc=rc, output=output), \
                    patch.object(self.backend, "_acquire_port_friendly", return_value=True), \
                    patch.object(self.backend, "run_mpremote",
                                 return_value=self.backend.subprocess.CompletedProcess([], rc, output, "")), \
                    patch.object(self.backend, "SerialConnection") as serial:
                with self.assertRaises(SystemExit) as result:
                    self.backend.cmd_mip("python", "COM29", "datetime")
                self.assertEqual(result.exception.code, expected)
                serial.assert_not_called()

    def test_strict_installer_timeout_is_failure_and_preserves_delegated_lock(self):
        import os
        import uuid
        backend = self.backend
        token = "6540:suspended_lock:" + str(uuid.uuid4())
        with tempfile.TemporaryDirectory() as tmp:
            lock = Path(tmp) / "port.lock"
            lock.write_text(token, encoding="utf-8")
            env = {"MPS_SERIAL_HANDOFF": token, "MPS_SERIAL_HANDOFF_PORT": "COM29"}
            args = ["resume", "connect", "COM29", "mip", "install", "datetime"]
            with patch.dict(os.environ, env), \
                    patch.object(backend, "_get_lock_path", return_value=str(lock)), \
                    patch.object(backend, "_is_pid_running", return_value=True), \
                    patch.object(backend.subprocess, "run", side_effect=backend.subprocess.TimeoutExpired(args, 180, output=b"Installing...\n")):
                result = backend.run_mpremote("python", args, timeout=180, strict_completion=True)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(lock.read_text(encoding="utf-8"), token)

    def test_modem_lines_configured_before_open(self):
        events = []

        class Port:
            def __init__(self, **kwargs):
                events.append(("construct", kwargs["port"]))
            def __setattr__(self, name, value):
                events.append((name, value))
                object.__setattr__(self, name, value)
            def open(self):
                events.append(("open", self.dtr, self.rts))
            def close(self):
                pass

        module = types.ModuleType("serial")
        module.Serial = Port
        module.SerialException = OSError
        conn = self.backend.SerialConnection("COM29")
        with tempfile.TemporaryDirectory() as tmp, \
                patch.dict(sys.modules, {"serial": module}), \
                patch.object(self.backend, "_get_lock_path", return_value=str(Path(tmp) / "port.lock")), \
                patch.object(self.backend, "_require_delegated_reservation"):
            try:
                conn.connect()
                self.assertEqual(events, [("construct", None), ("port", "COM29"),
                                          ("dtr", False), ("rts", False),
                                          ("open", False, False)])
            finally:
                conn.close()


if __name__ == "__main__":
    unittest.main()
