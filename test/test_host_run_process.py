"""Host Run cancellation tests using real subprocess pipes; no MCU required."""
import subprocess
import socket
import sys
from pathlib import Path
import threading
import queue
import unittest

SRC = Path(__file__).resolve().parents[1] / "src"


class HostRunProcessTests(unittest.TestCase):
    def launch(self, child_code):
        wrapper = (
            "import sys; sys.path.insert(0, sys.argv[1]); "
            "from hostRunProcess import run_host_process; "
            "sys.exit(run_host_process([sys.executable, '-u', '-c', sys.argv[2]], "
            "watch_stdin=True).returncode)"
        )
        return subprocess.Popen([sys.executable, "-u", "-c", wrapper, str(SRC), child_code],
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE)

    def expect_output(self, proc, count):
        result = queue.Queue()
        threading.Thread(target=lambda: result.put(proc.stdout.read(count)), daemon=True).start()
        return result.get(timeout=10)

    def cleanup(self, proc):
        if proc.poll() is None:
            # Let the control watcher reap the child before terminating wrapper.
            if not proc.stdin.closed:
                proc.stdin.close()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
        for pipe in (proc.stdin, proc.stdout, proc.stderr):
            if not pipe.closed:
                pipe.close()

    def test_partial_line_streams_before_stop_and_child_exits(self):
        proc = self.launch("import time; print('READY', end='', flush=True); time.sleep(90)")
        try:
            self.assertEqual(self.expect_output(proc, 5), b"READY")
            self.assertIsNone(proc.poll())
            proc.stdin.write(b"STOP\n")
            proc.stdin.flush()
            self.assertEqual(proc.wait(timeout=10), 130)
            self.assertIn(b"Stop requested", proc.stdout.read())
        finally:
            self.cleanup(proc)

    def test_owner_eof_cancels_silent_loop(self):
        proc = self.launch("import time; print('READY', end='', flush=True); time.sleep(90)")
        try:
            self.assertEqual(self.expect_output(proc, 5), b"READY")
            proc.stdin.close()
            self.assertEqual(proc.wait(timeout=10), 130)
        finally:
            self.cleanup(proc)

    def test_normal_and_nonzero_exit_without_stop(self):
        for code in (0, 7):
            with self.subTest(code=code):
                proc = self.launch("import sys; print('finished'); sys.exit(%d)" % code)
                try:
                    self.assertEqual(proc.wait(timeout=10), code)
                    self.assertIn(b"finished", proc.stdout.read())
                finally:
                    self.cleanup(proc)


class SimulatorSocketTests(unittest.TestCase):
    def test_timeout_is_not_eof_and_disconnect_raises(self):
        sys.path.insert(0, str(SRC))
        try:
            from mps_backend import SocketSerialAdapter
        finally:
            sys.path.pop(0)
        local, peer = socket.socketpair()
        adapter = SocketSerialAdapter("127.0.0.1", 4444, timeout=0.05)
        adapter.sock = local
        adapter.is_open = True
        try:
            self.assertEqual(adapter.read(1), b"")
            self.assertTrue(adapter.is_open)
            peer.sendall(b"ok")
            self.assertEqual(adapter.read(2), b"ok")
            peer.close()
            with self.assertRaisesRegex(ConnectionError, "Simulator TCP connection"):
                adapter.read(1)
            self.assertFalse(adapter.is_open)
            with self.assertRaises(ConnectionError):
                adapter.write(b"stale")
        finally:
            adapter.close()
            peer.close()


if __name__ == "__main__":
    unittest.main()
