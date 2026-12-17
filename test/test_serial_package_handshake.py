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

    def test_package_command_disables_reset_fallback(self):
        conn = Mock()
        conn.exec_code.return_value = (0, b"Done\r\n<<MIP_RETURNED>>\r\n<<MIP_DONE>>\r\n", b"")
        with patch.object(self.backend, "_acquire_port_friendly", return_value=True), \
                patch.object(self.backend, "SerialConnection", return_value=conn):
            with self.assertRaises(SystemExit) as result:
                self.backend.cmd_mip("python", "COM29", "base64")
        self.assertEqual(result.exception.code, 0)
        self.assertFalse(conn.exec_code.call_args.kwargs["allow_soft_reset"])
        self.assertFalse(conn.exec_code.call_args.kwargs["soft_reset"])
        conn.close.assert_called_once()

    def test_protected_package_requires_identity_and_complete_device_reply(self):
        expected = "a" * 64
        conn = Mock()
        for response, exit_code in (
            ((0, b"<<MPS_PACKAGE_IDENTITY_OK>>\nDone\n<<MIP_RETURNED>>\n<<MIP_DONE>>\n", b""), 0),
            ((0, b"Done\n<<MIP_RETURNED>>\n<<MIP_DONE>>\n", b""), 1),
            ((1, b"", b"identity mismatch"), 1),
        ):
            with self.subTest(response=response):
                conn.exec_code.return_value = response
                with patch.object(self.backend, "_acquire_port_friendly", return_value=True), \
                        patch.object(self.backend, "SerialConnection", return_value=conn), \
                        patch.object(self.backend, "_push_protected_package") as fallback:
                    with self.assertRaises(SystemExit) as result:
                        self.backend.cmd_mip("python", "COM29", "base64", expected_device_id=expected)
                self.assertEqual(result.exception.code, exit_code)
                code = conn.exec_code.call_args.args[0]
                compile(code, "<protected-mip>", "exec")
                self.assertLess(code.index(expected), code.index("_mip.install("))
                fallback.assert_not_called()

    def test_protected_pc_fallback_binds_every_raw_write_to_mcu_and_stops_on_failure(self):
        expected = "a" * 64
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp)
            (source / "a.py").write_bytes(b"x" * 513)
            conn = Mock()
            conn.enter_raw_repl.return_value = True
            code_list = []
            def execute(code, **kwargs):
                compile(code, "<protected-stage>", "exec")
                code_list.append(code)
                self.assertIn(expected, code)
                return 0, b"<<MPS_PACKAGE_IDENTITY_OK>>\n<<MPS_PACKAGE_WRITE_OK>>\n", b""
            conn._exec_raw_no_exit.side_effect = execute
            with patch.object(self.backend, "SerialConnection", return_value=conn):
                self.backend._push_protected_package("COM29", source, "/lib", expected)
            self.assertEqual(len(code_list), 4)
            self.assertIn("stage checksum", code_list[-1])
            self.assertIn("final checksum", code_list[-1])
            conn.enter_raw_repl.assert_called_once_with(soft_reset=False)
            conn = Mock()
            conn.enter_raw_repl.return_value = True
            conn._exec_raw_no_exit.return_value = (1, b"", b"identity mismatch")
            with patch.object(self.backend, "SerialConnection", return_value=conn):
                with self.assertRaisesRegex(RuntimeError, "unconfirmed"):
                    self.backend._push_protected_package("COM29", source, "/lib", expected)
            conn._exec_raw_no_exit.assert_called_once()

    def test_protected_hashlib_install_survives_shadowing_and_keeps_sha_checks(self):
        import builtins
        import contextlib
        import hashlib
        import io
        import os

        uid = b"synthetic-c3"
        expected = hashlib.sha256(uid).hexdigest()
        original_path = sys.path
        machine = types.SimpleNamespace(unique_id=lambda: uid)
        shadow = types.ModuleType("hashlib")  # incomplete installed package
        real_import = builtins.__import__

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "source"
            (source / "hashlib").mkdir(parents=True)
            (source / "hashlib" / "__init__.py").write_bytes(b"# shadows native")
            (source / "hashlib" / "_sha256.py").write_bytes(b"payload" * 100)
            destination = root / "lib"
            target = destination / "hashlib"
            native_imports = []
            def local(remote):
                return root / remote.lstrip("/")
            # Simulate the board filesystem; test works on Windows as well.
            device_os = types.SimpleNamespace(
                stat=lambda p: os.stat(local(p)),
                mkdir=lambda p: os.mkdir(local(p)),
                rename=lambda a, b: os.rename(local(a), local(b)),
                remove=lambda p: os.remove(local(p)))

            def import_module(name, *args, **kwargs):
                if name == "os":
                    return device_os
                if name == "machine":
                    return machine
                if name == "hashlib":
                    # Mirror MicroPython's empty-path native import rule.
                    native_imports.append(not sys.path)
                    return hashlib if not sys.path or not (target / "__init__.py").exists() else shadow
                return real_import(name, *args, **kwargs)

            namespace = {"__builtins__": dict(vars(builtins), __import__=import_module,
                                              open=lambda p, *a, **kw: builtins.open(local(p), *a, **kw))}
            conn = Mock()
            conn.enter_raw_repl.return_value = True
            def execute(code, **kwargs):
                output = io.StringIO()
                with contextlib.redirect_stdout(output):
                    exec(code, namespace)
                self.assertIs(sys.path, original_path)
                return 0, output.getvalue().encode(), b""
            conn._exec_raw_no_exit.side_effect = execute
            try:
                with patch.object(self.backend, "SerialConnection", return_value=conn):
                    self.backend._push_protected_package("COM29", source, "/lib", expected)
                for name in ("__init__.py", "_sha256.py"):
                    self.assertEqual((target / name).read_bytes(), (source / "hashlib" / name).read_bytes())
                self.assertTrue(native_imports)
                self.assertTrue(all(native_imports))
                self.assertFalse(any(target.glob(".mps-*")))
                machine.unique_id = lambda: b"other-board"
                with self.assertRaisesRegex(ValueError, "IDENTITY_MISMATCH"):
                    exec(self.backend._package_identity_code(expected), namespace)
                self.assertIs(sys.path, original_path)
            finally:
                sys.path = original_path

    def test_device_completion_requires_real_mip_success(self):
        good = "Done\n<<MIP_RETURNED>>\n<<MIP_DONE>>\n"
        self.assertTrue(self.backend._mip_device_success(good))
        for bad in ("<<MIP_RETURNED>>\n<<MIP_DONE>>\n",
                    "Package may be partially installed\n" + good,
                    "Package not found: datetime\n" + good,
                    "Done\n<<MIP_RETURNED>>\n"):
            self.assertFalse(self.backend._mip_device_success(bad))

    def test_device_failure_downloads_to_pc_then_pushes(self):
        backend = self.backend
        for response in ((0, b"Package may be partially installed\n<<MIP_DONE>>\n", b""),
                         (1, b"", b"transport error"), RuntimeError("raw REPL failed")):
            with self.subTest(response=response):
                conn = Mock()
                if isinstance(response, Exception):
                    conn.exec_code.side_effect = response
                else:
                    conn.exec_code.return_value = response
                mip = types.ModuleType("mpremote.mip")
                mip._PACKAGE_INDEX = "https://example.org/pi"
                def download(transport, package, index, dest, version, mpy):
                    self.assertEqual(package, "datetime")
                    self.assertFalse(mpy)
                    conn.close.assert_called_once()
                    transport.fs_writefile(dest + "/datetime.py", b"test")
                mip._install_package = Mock(side_effect=download)
                mpremote = types.ModuleType("mpremote")
                mpremote.mip = mip
                def push(python, port, source, dest):
                    self.assertEqual((python, port, dest), ("python", "COM29", "/lib"))
                    self.assertEqual((source / "datetime.py").read_bytes(), b"test")
                with patch.dict(sys.modules, {"mpremote": mpremote, "mpremote.mip": mip}), \
                        patch.object(backend, "_acquire_port_friendly", return_value=True), \
                        patch.object(backend, "SerialConnection", return_value=conn), \
                        patch.object(backend, "_push_staged_package", side_effect=push) as upload:
                    with self.assertRaises(SystemExit) as result:
                        backend.cmd_mip("python", "COM29", "datetime")
                self.assertEqual(result.exception.code, 0)
                mip._install_package.assert_called_once()
                upload.assert_called_once()

    def test_staged_upload_preserves_tree_and_requires_verification(self):
        backend = self.backend
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp)
            (source / "datetime.py").write_bytes(b"abc")
            (source / "pkg").mkdir()
            (source / "pkg" / "dep.py").write_bytes(b"abcd")
            for rc, output in ((0, "<<MPS_PACKAGE_VERIFIED>>\n"), (0, ""), (1, "<<MPS_PACKAGE_VERIFIED>>\n")):
                with self.subTest(rc=rc, output=output), \
                        patch.object(backend, "run_mpremote", return_value=backend.subprocess.CompletedProcess([], rc, output, "")) as run:
                    if rc == 0 and output:
                        backend._push_staged_package("python", "COM29", source, "/lib")
                    else:
                        with self.assertRaisesRegex(RuntimeError, "not verified"):
                            backend._push_staged_package("python", "COM29", source, "/lib")
                    args = run.call_args.args[1]
                    self.assertEqual(args[:3], ["resume", "connect", "COM29"])
                    self.assertIn(str(source / "datetime.py"), args)
                    self.assertIn(str(source / "pkg"), args)
                    self.assertIn(":/lib/", args)
                    self.assertIn("('/lib/pkg/dep.py', 4)", args[-1])
                    self.assertTrue(run.call_args.kwargs["strict_completion"])

    def test_strict_installer_timeout_preserves_delegated_lock(self):
        import os
        import uuid
        backend = self.backend
        token = "6540:suspended_lock:" + str(uuid.uuid4())
        with tempfile.TemporaryDirectory() as tmp:
            lock = Path(tmp) / "port.lock"
            lock.write_text(token, encoding="utf-8")
            env = {"MPS_SERIAL_HANDOFF": token, "MPS_SERIAL_HANDOFF_PORT": "COM29"}
            args = ["resume", "connect", "COM29", "fs", "cp", "file", ":/lib/"]
            with patch.dict(os.environ, env), \
                    patch.object(backend, "_get_lock_path", return_value=str(lock)), \
                    patch.object(backend, "_is_pid_running", return_value=True), \
                    patch.object(backend.subprocess, "run", side_effect=backend.subprocess.TimeoutExpired(args, 180, output=b"Copying...\n")):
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
