"""Upload completion tests: fake serial transport, no hardware or network."""
import importlib.util
from pathlib import Path
import sys
import tempfile
import types
import unittest


SOURCE = Path(__file__).resolve().parents[1] / 'src' / 'mps_backend.py'


def load_backend():
    stub = types.ModuleType('ollama_helper')
    stub.OllamaHelper = type('OllamaHelper', (), {})
    original = sys.modules.get('ollama_helper')
    sys.modules['ollama_helper'] = stub
    try:
        spec = importlib.util.spec_from_file_location('_mps_upload_test_backend', SOURCE)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    finally:
        if original is None:
            sys.modules.pop('ollama_helper', None)
        else:
            sys.modules['ollama_helper'] = original


class UploadCompletionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.backend = load_backend()

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def _device(self, reply):
        device = self.backend.SerialConnection('COM7')
        device.enter_raw_repl = lambda soft_reset=False: True
        device._exit_raw_repl = lambda: None
        device._exec_raw_no_exit = lambda code, **kwargs: (0, reply, b'')
        return device

    def test_endpoint_bound_child_credential_consumed_and_not_in_lock_filename(self):
        import os
        from unittest.mock import patch
        backend = self.backend
        try:
            with patch.dict(os.environ, {"MPS_WEBREPL_HOST": "board.local", "MPS_WEBREPL_SECRET": " fixture "}, clear=False):
                backend._take_webrepl_credential("ws:board.local")
                self.assertNotIn("MPS_WEBREPL_SECRET", os.environ)
                self.assertNotIn("MPS_WEBREPL_HOST", os.environ)
                self.assertEqual(backend._parse_ws_port("ws:board.local"), ("board.local", " fixture "))
                with self.assertRaisesRegex(ValueError, "endpoint mismatch"):
                    backend._parse_ws_port("ws:other.local")
            with patch.dict(os.environ, {"MPS_WEBREPL_HOST": "board.local", "MPS_WEBREPL_SECRET": "fixture"}, clear=False):
                with self.assertRaisesRegex(ValueError, "endpoint mismatch"):
                    backend._take_webrepl_credential("COM29")
                self.assertNotIn("MPS_WEBREPL_SECRET", os.environ)
            self.assertNotIn("private-secret", backend._get_lock_path("ws:board.local,private-secret"))
            with self.assertRaisesRegex(ValueError, "credential unavailable"):
                backend._parse_ws_port("ws:board.local")
            self.assertEqual(backend._parse_ws_port("ws:board.local,legacy"), ("board.local", "legacy"))
        finally:
            backend._webrepl_credential = None

    def test_package_logs_never_expose_webrepl_password(self):
        self.assertEqual(
            self.backend._safe_package_port_label('ws:192.168.1.2,private-secret'),
            'ws:192.168.1.2 [credential hidden]')
        self.assertEqual(self.backend._safe_package_port_label('COM7'), 'COM7')

    def test_package_backend_accepts_delegation_not_launcher_pid(self):
        import os
        import uuid
        from unittest.mock import patch

        backend = self.backend
        lock = self.root / "port.lock"
        reservation = "6540:suspended_lock:" + str(uuid.uuid4())
        lock.write_text(reservation, encoding="utf-8")
        argv = ["backend", "--python", "python", "mip", "--port", "COM29", "--package", "base64"]
        env = {"MPS_SERIAL_HANDOFF": reservation, "MPS_SERIAL_HANDOFF_PORT": "COM29"}
        with patch.dict(os.environ, env), patch.object(backend, "_get_lock_path", return_value=str(lock)), \
                patch.object(backend, "_is_pid_running", return_value=True), \
                patch.object(os, "getppid", return_value=8888), \
                patch.object(sys, "argv", argv), patch.object(backend, "cmd_mip") as mip:
            backend.main()
            mip.assert_called_once_with("python", "COM29", "base64", None, "/lib", None)
            self.assertTrue(backend._acquire_port_friendly("python", "COM29", retries=1))
            self.assertEqual(lock.read_text(encoding="utf-8"), reservation)
            self.assertFalse(backend._authorized_suspended_lock("COM31", reservation))
            self.assertFalse(backend._authorized_suspended_lock("COM29", "6540:suspended_lock"))
            lock.write_text("6540:suspended_lock:" + str(uuid.uuid4()), encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "reservation changed"):
                backend._require_delegated_reservation("COM29")
            with self.assertRaises(SystemExit) as result:
                backend.main()
            self.assertEqual(result.exception.code, 1)
            mip.assert_called_once()
            self.assertTrue(lock.exists())
        with patch.dict(os.environ, env), patch.object(backend, "_is_pid_running", return_value=False):
            self.assertFalse(backend._authorized_suspended_lock("COM29", reservation))

    def test_package_download_must_contain_actual_files(self):
        package_dir = self.root / 'lib'
        package_dir.mkdir()
        self.assertFalse(self.backend._has_package_files(package_dir))
        self.assertFalse(self.backend._has_package_files(self.root / 'missing'))
        (package_dir / 'lib').mkdir()
        (package_dir / 'lib' / 'module.py').write_text('a = 1')
        self.assertTrue(self.backend._has_package_files(package_dir))

    def test_single_file_requires_matching_byte_count_from_target(self):
        source = self.root / 'main.py'
        source.write_bytes(b'abc')
        commands = []
        device = self._device(b'OK_PUT:3\r\n')
        device._exec_raw_no_exit = lambda code, **kwargs: (
            commands.append(code) or 0, b'OK_PUT:3\r\n', b''
        )
        self.assertEqual(device.put_file(source, '/main.py'), 0)
        self.assertIn('Upload size mismatch', commands[-1])
        self.assertIn("print('OK_PUT:3')", commands[-1])

        device = self._device(b'OK_PUT\r\n')
        self.assertNotEqual(device.put_file(source, '/main.py'), 0)
        device = self._device(b'OK_PUT:2\r\n')
        self.assertNotEqual(device.put_file(source, '/main.py'), 0)

    def test_internal_folder_file_requires_matching_target_ack(self):
        source = self.root / 'config.py'
        source.write_bytes(b'a=2\n')
        code_seen = []
        device = self._device(b'OK_PUT:4\r\n')
        device._exec_raw_no_exit = lambda code, **kwargs: (
            code_seen.append(code) or 0, b'OK_PUT:4\r\n', b''
        )
        self.assertEqual(device._put_file_internal(source, '/lib/config.py'), 0)
        self.assertIn('Upload size mismatch', code_seen[-1])

        device = self._device(b'OK_PUT')
        self.assertEqual(device._put_file_internal(source, '/lib/config.py'), 1)

    def test_folder_aborts_on_failed_file_and_always_exits_raw_repl(self):
        (self.root / 'a.py').write_text('a=1')
        (self.root / 'b.py').write_text('b=1')
        seen = []
        exited = []
        device = self._device(b'')
        device._put_file_internal = lambda path, target: (
            seen.append(target) or (1 if path.name == 'b.py' else 0)
        )
        device._exit_raw_repl = lambda: exited.append(True)
        with self.assertRaisesRegex(RuntimeError, 'folder upload incomplete'):
            device.put_directory(self.root, '/')
        self.assertEqual(seen, ['/a.py', '/b.py'])
        self.assertEqual(exited, [True])
        # The exception reaches cmd_upload and results in nonzero backend exit.

    def test_folder_succeeds_only_if_all_files_confirmed(self):
        (self.root / 'a.py').write_text('a=1')
        (self.root / 'b.py').write_text('b=1')
        seen = []
        device = self._device(b'')
        device._put_file_internal = lambda path, target: (seen.append(target) or 0)
        device.put_directory(self.root, '/')
        self.assertEqual(seen, ['/a.py', '/b.py'])



class FakeWebSocket:
    def __init__(self, frames):
        self.frames = list(frames)
        self.sent = []
        self.closed = False

    def settimeout(self, timeout):
        pass

    def recv(self):
        return self.frames.pop(0) if self.frames else b''

    def send_binary(self, data):
        self.sent.append(data)

    def close(self):
        self.closed = True


class WebReplDownloadTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.backend = load_backend()

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.target = self.root / 'download.bin'

    def connection(self, frames):
        connection = self.backend.WebReplConnection('example.invalid', 'secret')
        connection.ws = FakeWebSocket(frames)
        return connection

    def test_webrepl_authentication_handles_split_frames_and_rejects_wrong_password(self):
        from unittest.mock import patch
        for frames, rejected in ((["Pass", "word: ", "\r\nWebREPL con", "nected\r\n>>> "], False),
                                 (["Password: ", "Access ", "denied\r\n"], True)):
            sock = FakeWebSocket(frames)
            sock.send = sock.sent.append
            websocket = types.SimpleNamespace(create_connection=lambda *args, **kwargs: sock,
                                              WebSocketTimeoutException=TimeoutError)
            conn = self.backend.WebReplConnection("example.invalid", "secret")
            with patch.dict(sys.modules, {"websocket": websocket}):
                if rejected:
                    with self.assertRaisesRegex(ConnectionError, "password rejected"):
                        conn.connect()
                    self.assertTrue(sock.closed)
                else:
                    conn.connect()
                    self.assertFalse(sock.closed)
                self.assertEqual(sock.sent, ["secret\r"])
            conn.close()

    def test_raw_execution_checks_complete_response_and_restores_prompt(self):
        from unittest.mock import patch
        conn = self.connection(["\r\n>>> ", "raw REPL; CTRL-B to exit\r\n", ">",
                                "O", "K", "verified\r\n", "\x04", "\x04", ">",
                                "\r\nMicroPython\r\n>>", "> "])
        sock = conn.ws
        sock.send = sock.sent.append
        websocket = types.SimpleNamespace(WebSocketTimeoutException=TimeoutError)
        with patch.dict(sys.modules, {"websocket": websocket}):
            self.assertEqual(conn.exec_code("print('verified')", stream_stdout=False),
                             (0, b"verified\r\n", b""))
        self.assertEqual(sock.sent, ["\x03\x03\x01", "print('verified')", "\x04", "\x02"])
        self.assertFalse(sock.closed)

    def test_raw_execution_rejects_incomplete_or_invalid_response(self):
        from unittest.mock import patch
        websocket = types.SimpleNamespace(WebSocketTimeoutException=TimeoutError)
        for response in (["OKpartial\x04"], ["NOpartial\x04\x04>"], ["OKpartial", b"WB\0\0"]):
            conn = self.connection(["raw REPL; CTRL-B to exit\r\n>"] + response)
            sock = conn.ws
            sock.send = sock.sent.append
            with patch.dict(sys.modules, {"websocket": websocket}):
                rc, _, _ = conn.exec_code("print('test')", stream_stdout=False)
            self.assertEqual(rc, 1)
            self.assertTrue(sock.closed)
            self.assertIsNone(conn.ws)

    def test_binary_upload_requires_both_acks_and_preserves_absolute_path(self):
        import struct
        from unittest.mock import patch
        source = self.root / 'upload.bin'
        for payload, frames in ((bytes(range(256))*2, [b'W', b'B\0\0', b'WB', b'\0\0']),
                                (b'', [b'WB\0\0WB\0\0'])):
            source.write_bytes(payload)
            conn = self.connection(frames)
            with patch.object(self.backend.time, 'sleep'):
                self.assertEqual(conn.upload_file(source, '/nested/test.bin'), 0)
            magic, operation, reserved, timestamp, size, length, name = struct.unpack(
                '<2sBBQLH64s', conn.ws.sent[0])
            self.assertEqual((magic, operation, reserved, timestamp, size),
                             (b'WA', 1, 0, 0, len(payload)))
            self.assertEqual(name[:length], b'/nested/test.bin')
            self.assertEqual(b''.join(conn.ws.sent[1:]), payload)

    def test_binary_upload_failure_closes_without_unsafe_raw_fallback(self):
        from unittest.mock import patch
        source = self.root / 'upload.bin'
        source.write_bytes(b'abc')
        for frames, phase in (([b'W'], 'PUT_HEADER_FAILED'),
                              (['WB\0\0'], 'PUT_HEADER_FAILED'),
                              ([b'WB\1\0'], 'PUT_HEADER_FAILED'),
                              ([b'WB\0\0'], 'PUT_FINAL_ACK_FAILED'),
                              ([b'WB\0\0', b'WB\0\0extra'], 'PUT_FINAL_ACK_FAILED')):
            conn = self.connection(frames)
            sock = conn.ws
            with patch.object(self.backend.time, 'sleep'):
                self.assertEqual(conn.upload_file(source, '/test.bin'), 1)
            self.assertEqual(conn.last_error, phase)
            self.assertTrue(sock.closed)
            self.assertIsNone(conn.ws)
            self.assertEqual(len(sock.sent), 1 if phase == 'PUT_HEADER_FAILED' else 2)

    def test_explicit_raw_upload_verifies_staging_before_rename(self):
        import io
        from contextlib import redirect_stdout
        source = self.root / "source.bin"
        target = self.root / "target.bin"
        source.write_bytes(bytes(range(256))*3)
        for corrupt in (False, True):
            # Windows host rename cannot replace an existing file; emulate
            # success with a new path and verify an existing file on failure.
            if corrupt:
                target.write_bytes(b"old")
            class Connection:
                ws = object()
                def exec_code(self, code, **kwargs):
                    output = io.StringIO()
                    try:
                        with redirect_stdout(output):
                            exec(compile(code, "<raw fallback>", "exec"), {})
                    except Exception:
                        return 1, b"", b"device error"
                    if corrupt and "f.seek(" in code:
                        return 0, b"bad", b""
                    return 0, output.getvalue().encode(), b""
            rc = self.backend._ws_upload_file(Connection(), source, str(target), raw=True)
            self.assertEqual(rc, int(corrupt))
            self.assertEqual(target.read_bytes(), b"old" if corrupt else source.read_bytes())
            self.assertEqual(sorted(x.name for x in self.root.iterdir()),
                             ["source.bin", "target.bin"])

    def test_binary_upload_rejects_truncated_filenames(self):
        source = self.root / 'upload.bin'
        source.write_bytes(b'abc')
        for path in ('/', '/' + 'a'*63, '/bad\0name'):
            conn = self.connection([])
            self.assertEqual(conn.upload_file(source, path), 1)
            self.assertEqual(conn.ws.sent, [])

    def test_binary_download_preserves_fragmented_and_coalesced_frames(self):
        import struct
        payload = bytes(range(256)) * 2
        connection = self.connection([
            b'W', b'B\0\0', b'\x00', b'\x01' + payload[:100],
            payload[100:256], b'\x00\x01' + payload[256:],
            b'\0\0WB\0\0',
        ])
        self.assertEqual(connection.get_file('/nested/test.bin', self.target), 0)
        self.assertEqual(self.target.read_bytes(), payload)
        magic, operation, reserved, timestamp, size, length, name = struct.unpack(
            '<2sBBQLH64s', connection.ws.sent[0])
        self.assertEqual((magic, operation, reserved, timestamp, size),
                         (b'WA', 2, 0, 0, 0))
        self.assertEqual(name[:length], b'/nested/test.bin')
        self.assertEqual(connection.ws.sent[1:], [b'\0'] * 3)
        self.assertEqual(list(self.root.iterdir()), [self.target])

    def test_empty_file_and_repeat_transfer(self):
        frames = [b'WB\0\0', b'\0\0', b'WB\0\0'] * 2
        connection = self.connection(frames)
        self.target.write_bytes(b'old')
        self.assertEqual(connection.get_file('/empty', self.target), 0)
        self.assertEqual(self.target.read_bytes(), b'')
        self.assertEqual(connection.get_file('/empty', self.target), 0)
        self.assertFalse(connection.ws.closed)

    def test_failed_transfer_never_replaces_existing_file(self):
        cases = [
            [b'WB\x01\0'],
            [b'XX\0\0'],
            [b'WB\0\0', b'\x04\0', b'ab'],
            [b'WB\0\0', b'\x01\0x', b'\0\0', b'WB\x02\0'],
            [b'WB\0\0', b'\0\0'],
            [b'WB\0\0', b'\0\0WB\0\0extra'],
            ['unexpected text'],
        ]
        self.target.write_bytes(b'original')
        for frames in cases:
            with self.subTest(frames=frames):
                connection = self.connection(frames)
                socket = connection.ws
                self.assertEqual(connection.get_file('/test.bin', self.target), 1)
                self.assertEqual(self.target.read_bytes(), b'original')
                self.assertTrue(socket.closed)
                self.assertIsNone(connection.ws)
                self.assertEqual(list(self.root.iterdir()), [self.target])

    def test_failure_does_not_create_destination(self):
        connection = self.connection([b'WB\0\0', b'\x02\0a'])
        self.assertEqual(connection.get_file('/test.bin', self.target), 1)
        self.assertFalse(self.target.exists())
        self.assertEqual(list(self.root.iterdir()), [])

    def test_invalid_filename_rejected_without_network_io(self):
        for name in ('/', '/'+ 'a'*65, '/'+ 'é'*33, '/bad\0name'):
            with self.subTest(name=name):
                connection = self.connection([])
                self.assertEqual(connection.get_file(name, self.target), 1)
                self.assertEqual(connection.ws.sent, [])
                self.assertFalse(self.target.exists())

    def test_download_command_returns_failure_for_incomplete_transfer(self):
        from unittest.mock import patch
        connection = self.connection([])
        connection.connect = lambda: None
        with patch.object(self.backend, '_get_device_files', return_value=['/test.bin']), \
                patch.object(self.backend, 'WebReplConnection', return_value=connection):
            with self.assertRaises(SystemExit) as result:
                self.backend.cmd_download('python', 'ws:192.0.2.1,secret', str(self.root))
        self.assertEqual(result.exception.code, 1)
        self.assertFalse(self.target.exists())


if __name__ == '__main__':
    unittest.main()
