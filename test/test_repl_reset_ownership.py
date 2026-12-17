"""Regression gates for original 2.6.1 REPL and safe CLI COM handoff."""
import ast
import importlib.util
import os
from pathlib import Path
import tempfile
import unittest


SRC = Path(__file__).resolve().parents[1] / "src"


class SerialResetOwnershipTests(unittest.TestCase):
    def test_backend_reset_does_not_kill_foreign_port_owner(self):
        source = (SRC / "mps_backend.py").read_text(encoding="utf-8")
        ast.parse(source)
        self.assertNotIn("_kill_port_owner(", source)
        self.assertNotIn("_kill_comport_processes(", source)
        self.assertNotIn("taskkill", source)
        self.assertNotIn("os.kill(pid, 9)", source)
        self.assertIn("os.O_CREAT | os.O_EXCL", source)
        self.assertIn("hard_reset", source)

    def test_own_lock_cleanup_preserves_parent_or_foreign_owner(self):
        source = (SRC / "mps_backend.py").read_text(encoding="utf-8")
        node = next(n for n in ast.parse(source).body
                    if isinstance(n, ast.FunctionDef) and
                    n.name == "_release_lock_if_owned")
        scope = {"os": os}
        exec(compile(ast.Module(body=[node], type_ignores=[]),
                     "backend_lock_helper", "exec"), scope)
        cleanup = scope["_release_lock_if_owned"]
        with tempfile.TemporaryDirectory() as directory:
            lock = Path(directory) / "port.lock"
            for value in ("1234:daemon", f"{os.getpid()}:suspended_lock",
                          "888888:cli", f"{os.getpid()}:cli_run"):
                lock.write_text(value, encoding="utf-8")
                cleanup(str(lock))
                self.assertEqual(lock.read_text(encoding="utf-8"), value)
            lock.write_text(f"{os.getpid()}:cli", encoding="utf-8")
            cleanup(str(lock))
            self.assertFalse(lock.exists())

    def test_esp_firmware_probe_reuses_reset_free_serial_and_never_leaks_failed_output(self):
        spec = importlib.util.spec_from_file_location("firmware_probe", SRC / "firmware_probe.py")
        probe = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(probe)
        for fault in ("", "connect", "entry", "entry-exception", "execute", "stderr", "exit", "lines", "close"):
            calls = []

            class Lines:
                is_open = True

                def __setattr__(self, name, value):
                    calls.append((name, value))
                    if fault == "lines":
                        raise OSError("private line error")

            class Serial:
                def __init__(self, port, baudrate, debug):
                    self.assert_args = (port, baudrate, debug)
                    self.serial = Lines()
                    calls.append(("open", self.assert_args))

                def connect(self):
                    calls.append("connect")
                    if fault == "connect":
                        raise OSError("private port detail")

                def enter_raw_repl(self, soft_reset):
                    calls.append(("raw", soft_reset))
                    if fault == "entry-exception":
                        raise OSError("private raw entry error")
                    return fault != "entry"

                def _exec_raw_no_exit(self, code, timeout, stream_stdout):
                    calls.append(("exec", code, timeout, stream_stdout))
                    if fault == "execute":
                        raise OSError("private device detail")
                    return (1 if fault == "stderr" else 0, b"private bytes",
                            b"private error" if fault == "stderr" else b"")

                def _exit_raw_repl(self):
                    calls.append("exit")
                    if fault == "exit":
                        raise OSError("private exit error")

                def close(self):
                    calls.append("close")
                    if fault == "close":
                        raise OSError("private close error")

            status, data = probe.read_probe("COM29", "runtime", "print(1)", Serial)
            expected = {"": "", "connect": "MPS_FW_PORT_BUSY", "entry": "MPS_FW_RAW_ENTRY",
                        "entry-exception": "MPS_FW_RAW_ENTRY",
                        "execute": "MPS_FW_RAW_EXEC", "stderr": "MPS_FW_RAW_EXEC",
                        "exit": "MPS_FW_RAW_EXEC", "lines": "MPS_FW_CLOSE", "close": "MPS_FW_CLOSE"}
            self.assertEqual(status, expected[fault])
            self.assertEqual(data, b"" if fault else b"private bytes")
            self.assertEqual(calls[-1], "close")
            if fault != "connect":
                self.assertIn(("raw", False), calls)
            if fault != "lines":
                self.assertEqual(calls[-3:-1], [("rts", False), ("dtr", False)])
            if fault not in ("connect", "entry", "entry-exception"):
                self.assertIn(("exec", "print(1)", 15, False), calls)
                self.assertIn("exit", calls)
        self.assertEqual(probe.read_probe("ws:secret", "runtime", "print(1)", None),
                         ("MPS_FW_INVALID", b""))

    def test_repl_daemon_has_only_original_passive_command_protocol(self):
        source = (SRC / "mpy_daemon.py").read_text(encoding="utf-8")
        ast.parse(source)
        self.assertIn('action == "terminal_input"', source)
        self.assertIn('action == "run_in_terminal"', source)
        self.assertIn('action == "suspend"', source)
        self.assertIn('action == "resume"', source)
        self.assertNotIn('action == "hard_reset"', source)
        self.assertNotIn('_run_terminal_worker', source)


if __name__ == "__main__":
    unittest.main()
