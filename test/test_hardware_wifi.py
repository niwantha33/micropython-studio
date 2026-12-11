"""QA-05 host regression: no real USB, Wi-Fi or credentials required."""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).parent / "qualification"))
import hardware_wifi as wifi


class FakeSession:
    def __init__(self):
        self.commands = []
        self.actions = []
        self.active = 1
        self.connected = 1
        self.service = "STOPPED"
        self.token = None
        self.files = {}
    def code(self, source, execution_timeout=None):
        self.commands.append(source)
        if "unique_id()" in source:
            return "0123456789abcdef"
        if "int(_qa_sta.active()),int(_qa_sta.isconnected())" in source:
            return f"{self.active} {self.connected}"
        if "str(_qa_sta.status())" in source:
            return "3|1|192.168.4.10" if self.connected else "-3|0|0.0.0.0"
        if "ifconfig()[0]" in source:
            return "192.168.4.10" if self.connected else ""
        if source == "SCAN":
            return "SCAN_RESULT"
        if source == "STATUS":
            return self.service
        if "hasattr(webrepl,'stop')" in source:
            return "1"
        if source == "START":
            self.service = "RUNNING"
            return "STARTED"
        if "webrepl.stop()" in source:
            self.service = "STOPPED"
            return "MPS_WEBREPL_STOP_OK"
        if "os.mkdir(" in source:
            self.created = True
        if "with open(" in source and "f.write(" in source:
            import ast
            self.token = ast.literal_eval(source.split("f.write(", 1)[1][:-1])
        if "os.rmdir(" in source:
            self.created = False
        if "disconnect()" in source:
            self.connected = 0
        if "active(False)" in source:
            self.active = 0
        if source.startswith("print('"):
            return source[7:-2]
        return ""
    def send(self, **msg):
        self.actions.append(msg["action"])
    def event(self, name):
        return {"type": name}


class WifiTests(unittest.TestCase):
    def test_production_status_script_checks_socket_not_reference(self):
        from contextlib import redirect_stdout
        import io
        listener = object()
        station = SimpleNamespace(isconnected=lambda: True, ifconfig=lambda: ["192.168.4.10"])
        net = SimpleNamespace(STA_IF=0, WLAN=lambda _: station)
        web = SimpleNamespace(listen_s=listener, client_s=None)
        class Poll:
            def register(self, sock, flags):
                self.sock = sock
            def poll(self, timeout):
                assert timeout == 0 and self.sock is listener
                return [(self.sock, event)] if event else []
        select = SimpleNamespace(POLLIN=1, POLLERR=8, POLLHUP=16, POLLNVAL=32, poll=Poll)
        script = wifi.node_request("status-script")["script"]
        for event, expected in ((0, "RUNNING"), (1, "RUNNING"), (32, "STOPPED"), (8, "UNKNOWN"), (16, "UNKNOWN")):
            buf = io.StringIO()
            with patch.dict(sys.modules, {"network": net, "webrepl": web, "select": select}), redirect_stdout(buf):
                exec(compile(script, "<production status>", "exec"), {})
            self.assertEqual(wifi.node_request("parse-status", raw=buf.getvalue())["state"], expected)
            self.assertIs(web.listen_s, listener)
        stopped = []
        web.stop = lambda: stopped.append(True)
        buf = io.StringIO()
        stop_script = wifi.node_request("stop-script")["script"]
        with patch.dict(sys.modules, {"webrepl": web}), redirect_stdout(buf):
            exec(compile(stop_script, "<production stop>", "exec"), {})
        self.assertEqual(stopped, [True])
        self.assertIsNone(web.listen_s)
        self.assertIsNone(web.client_s)
        self.assertIn("MPS_WEBREPL_STOP_OK", buf.getvalue())

    def test_host_websocket_preflight_uses_correct_module(self):
        with patch.dict(sys.modules, {"websocket": SimpleNamespace(
                create_connection=lambda: None, WebSocketTimeoutException=TimeoutError)}), patch(
                "importlib.metadata.version", return_value="1.8.0"):
            self.assertEqual(wifi.require_host_websocket(), "1.8.0")
        for module in (None, SimpleNamespace()):
            with patch.dict(sys.modules, {"websocket": module}), patch(
                    "importlib.metadata.version", return_value="1.8.0"):
                with self.assertRaisesRegex(wifi.CheckFailure, "websocket-client"):
                    wifi.require_host_websocket()

    def test_invalid_address_rejected(self):
        for address in ("", "127.0.0.1", "0.0.0.0", "999.1.1.1", "169.254.1.2", "224.0.0.1", "255.255.255.255"):
            self.assertIsNone(wifi.valid_ip(address))
        self.assertEqual(wifi.valid_ip("192.168.4.10"), "192.168.4.10")

    def test_sensitive_error_never_escapes(self):
        def fail():
            raise RuntimeError("private-network-password")
        with self.assertRaisesRegex(RuntimeError, "^sanitized$"):
            wifi.private_call(fail, "sanitized")
        with self.assertRaisesRegex(wifi.CheckFailure, "fixed diagnostic"):
            wifi.private_call(lambda: wifi.require(False, "fixed diagnostic"), "sanitized")

    def test_safe_usb_errors_and_link_status(self):
        for error, reason in ((TimeoutError("secret"), "REPL response timeout"),
                              (RuntimeError("Timeout waiting for output: secret"), "REPL response timeout"),
                              (RuntimeError("OSError: secret"), "OSError"),
                              (RuntimeError("secret"), "REPL command/transport failure")):
            session = SimpleNamespace(code=lambda *args, **kwargs: (_ for _ in ()).throw(error))
            with self.assertRaises(wifi.CheckFailure) as caught:
                wifi.usb_code(session, "WLAN join", "private source", 45)
            self.assertEqual(str(caught.exception), "WLAN join: " + reason)
        self.assertEqual(wifi.link_status("3|1|192.168.4.10"), (3, True, "192.168.4.10"))
        self.assertEqual(wifi.link_status("-3|0|0.0.0.0"), (-3, False, None))
        for value in ("oops", "3|2|192.168.4.10", "99999|0|"):
            with self.assertRaises(wifi.CheckFailure):
                wifi.link_status(value)

    def test_temporary_join_failure_restores_wlan(self):
        session = FakeSession()
        session.active = session.connected = 0
        original = session.code
        def code(source, execution_timeout=None):
            if source == "_qa_sta.active(True)":
                session.active = 1
                self.assertEqual(execution_timeout, 30)
                return ""
            if "_qa_sta.connect(" in source:
                self.assertEqual(execution_timeout, 45)
                compile(source, "<board join>", "exec")
                return "JOIN_OSERROR 110"
            return original(source, execution_timeout)
        session.code = code
        def node(op, **fields):
            if op == "scan-script": return {"script": "SCAN"}
            if op == "parse-scan": return {"count": 4}
            raise AssertionError(op)
        results = {}
        def check(name, fn):
            results[name] = fn()
        with patch.object(wifi, "node_request", node), patch.object(wifi.time, "sleep"), patch.object(
                wifi.sys.stdin, "isatty", return_value=True), patch("builtins.input", return_value="test-ssid"), patch.object(
                wifi.getpass, "getpass", return_value="private-test-key"), patch.dict(
                sys.modules, {"mps_backend": SimpleNamespace(WebReplConnection=None)}):
            with self.assertRaisesRegex(wifi.CheckFailure, "WLAN connect request: OSError code 110"):
                wifi.run(None, session, check, allow_join=True)
        self.assertEqual((session.active, session.connected), (0, 0))
        self.assertTrue(results["HIL-037 wireless cleanup and USB recovery"]["usb_reusable"])

    def test_success_and_wrong_remote_identity_cleanup(self):
        for bad_identity, restart in ((False, False), (True, False), (False, True)):
            session = FakeSession()
            session.service = 'RUNNING' if restart else 'STOPPED'
            results = {}
            connections = []
            def node(op, **fields):
                if op == "scan-script": return {"script": "SCAN"}
                if op == "parse-scan": return {"count": 4}
                if op == "status-script": return {"script": "STATUS"}
                if op == "parse-status": return {"state": fields["raw"], "ip": "192.168.4.10"}
                if op == "stop-script": return {"script": "webrepl.stop()"}
                if op == "start-script": return {"script": "START"}
                if op == "parse-start": return {"ip": "192.168.4.10"}
                if op == "remote-run":
                    return {"ok": not bad_identity}
                if op == "reject-password": return {"rejected": True}
                raise AssertionError(op)
            class Connection:
                def __init__(self, host, password):
                    connections.append(self)
                    self.closed = False
                def connect(self): pass
                def close(self): self.closed = True
                def exec_code(self, source, **kwargs):
                    if "hexlify" in source:
                        return 0, session.files["payload"].hex().encode(), b""
                    return 0, session.token.encode(), b""
                def upload_file(self, source, dest):
                    session.files["payload"] = source.read_bytes()
                    return 0
                def get_file(self, source, target):
                    target.write_bytes(session.files["payload"])
                    return 0
            def check(name, fn):
                results[name] = fn()
            with patch.object(wifi, "node_request", node), patch.object(wifi.time, "sleep"), patch.dict(
                    sys.modules, {"mps_backend": SimpleNamespace(WebReplConnection=Connection)}), patch.object(
                    wifi.sys.stdin, "isatty", return_value=True), patch.object(
                    wifi.getpass, "getpass", return_value="testpass"):
                if bad_identity:
                    with self.assertRaisesRegex(wifi.CheckFailure, "Remote board identity"):
                        wifi.run(None, session, check)
                    self.assertEqual(connections, [])
                else:
                    wifi.run(None, session, check, reconnects=3, restart_listener=restart)
                    self.assertEqual(len(results), 8)
                    self.assertEqual(results["HIL-034 WebREPL reconnect"]["cycles"], 3)
                    self.assertEqual(results["HIL-035 WebREPL upload"]["sha256"],
                                     results["HIL-036 WebREPL download"]["sha256"])
                    self.assertTrue(all(conn.closed for conn in connections))
            self.assertFalse(session.created)
            self.assertEqual(session.service, "RUNNING" if restart else "STOPPED")
            self.assertEqual(results["HIL-031 WebREPL runtime setup"]["listener_restarted"], restart)
            self.assertIn("START", session.commands)
            if restart:
                self.assertNotIn("webrepl.stop()", session.commands)
            self.assertEqual(session.actions, ["suspend", "resume"])
            self.assertTrue(results["HIL-037 wireless cleanup and USB recovery"]["usb_reusable"])


if __name__ == "__main__":
    unittest.main()
