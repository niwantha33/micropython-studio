"""Opt-in physical Wi-Fi/WebREPL checks using the production transports."""
import contextlib
import getpass
import hashlib
import io
import ipaddress
from pathlib import Path
import secrets
import sys
import tempfile
import time
import uuid

from sandbox_core import node_request, verify_uploaded_bytes


class CheckFailure(RuntimeError):
    """Only fixed, non-sensitive qualification diagnostics."""


def require(ok, message):
    if not ok:
        raise CheckFailure(message)


def private_call(fn, message, quiet=True):
    # Do not expose exceptions containing Wi-Fi credentials, SSIDs,
    # WebREPL passwords or untrusted device output.
    try:
        if not quiet:
            return fn()
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            return fn()
    except CheckFailure:
        raise
    except Exception:
        raise RuntimeError(message) from None


def require_host_websocket():
    """Check the exact interpreter before USB ownership or network changes."""
    try:
        import websocket
        from importlib.metadata import version
        installed = version("websocket-client")
        if not callable(getattr(websocket, "create_connection", None)) or not hasattr(websocket, "WebSocketTimeoutException"):
            raise ImportError("Incorrect websocket module")
        return installed
    except Exception:
        import os
        import shlex
        if os.name == "nt":
            command = "& '" + sys.executable.replace("'", "''") + "' -m pip install 'websocket-client>=1.6.4'"
        else:
            command = shlex.join([sys.executable, "-m", "pip", "install", "websocket-client>=1.6.4"])
        raise CheckFailure("Host Python WebREPL dependency unavailable. Install using this exact interpreter: " + command) from None


def safe_usb_error(exc):
    """Classify only known error shapes; never reproduce device output or secrets."""
    text = str(exc)
    if isinstance(exc, TimeoutError) or "Timeout waiting for" in text or "Expected daemon event not received" in text:
        return "REPL response timeout"
    for name in ("OSError", "ValueError", "TypeError", "MemoryError", "NameError", "ImportError", "KeyboardInterrupt"):
        # Expose a fixed exception name only, not arbitrary traceback text.
        if name + ":" in text or type(exc).__name__ == name:
            return name
    return "REPL command/transport failure"


def usb_code(session, phase, source, timeout=None):
    try:
        return session.code(source) if timeout is None else session.code(source, execution_timeout=timeout)
    except Exception as exc:
        raise CheckFailure(phase + ": " + safe_usb_error(exc)) from None


def link_status(raw):
    # RP2 CYW43 reports negative terminal link failures. Do not guess ESP
    # driver meanings from RP2 numeric values.
    try:
        state, connected, address = raw.strip().split("|", 2)
        status = int(state)
        require(connected in ("0", "1"), "Invalid WLAN connected flag")
        require(-32768 <= status <= 32767, "Invalid WLAN status code")
        return status, connected == "1", valid_ip(address)
    except ValueError:
        raise CheckFailure("Malformed WLAN status response") from None


def valid_ip(raw):
    try:
        addr = ipaddress.IPv4Address(raw.strip())
        return str(addr) if not (addr.is_unspecified or addr.is_loopback or
                                addr.is_multicast or addr.is_link_local or
                                addr == ipaddress.IPv4Address("255.255.255.255")) else None
    except ValueError:
        return None


def device_identity(session):
    raw = session.code("import machine,binascii; print(binascii.hexlify(machine.unique_id()).decode())").strip()
    require(bool(raw) and len(raw) % 2 == 0 and all(c in "0123456789abcdefABCDEF" for c in raw),
            "Invalid board unique identity")
    return hashlib.sha256(bytes.fromhex(raw)).hexdigest()


def run(root, session, check, *, allow_join=False, reconnects=5, restart_listener=False):
    from mps_backend import WebReplConnection
    remote = "/mps_wifi_" + uuid.uuid4().hex[:16]
    identity_path = remote + "/identity.txt"
    payload_path = remote + "/payload.bin"
    token = secrets.token_hex(16)
    identity = {"path": identity_path, "token": token}
    original_active = None
    original_connected = False
    joined = started = owned = suspended = False
    original_ip = ip = original_service = None
    password = None
    board_id = private_call(lambda: device_identity(session), "USB identity query failed")

    def guarded(name, fn, quiet=True):
        check(name, lambda: private_call(fn, name + " failed (sensitive details withheld)", quiet))

    def wifi():
        nonlocal original_active, original_connected, original_ip, joined, ip
        state = session.code("import network; _qa_sta=network.WLAN(network.STA_IF); print(int(_qa_sta.active()),int(_qa_sta.isconnected()))").split()
        require(len(state) == 2 and all(x in ("0", "1") for x in state), "Invalid WLAN state")
        original_active, original_connected = map(int, state)
        if original_connected:
            original_ip = valid_ip(session.code("print(_qa_sta.ifconfig()[0])"))
            require(original_ip is not None, "Invalid existing WLAN address")
        # Scanning can activate the station. Restore the original state even on failure.
        scan = node_request("scan-script")
        count = node_request("parse-scan", raw=usb_code(session, "WLAN scan", scan["script"], 30))["count"]
        require(type(count) is int and count > 0, "No access points observed")
        if not original_connected:
            require(allow_join, "Wi-Fi disconnected; use --wifi-join to consent to temporary connection")
            require(sys.stdin.isatty(), "Interactive terminal required for Wi-Fi credentials")
            ssid = input("Test Wi-Fi SSID: ")
            secret = getpass.getpass("Test Wi-Fi password: ")
            require(bool(ssid) and len(ssid.encode()) <= 32, "Invalid SSID")
            require(not secret or 8 <= len(secret.encode()) <= 63 or
                    (len(secret) == 64 and all(c in "0123456789abcdefABCDEF" for c in secret)),
                    "Wi-Fi key must be empty (open network), 8–63 bytes, or a 64-digit hex key")
            joined = True
            usb_code(session, "WLAN activation", "_qa_sta.active(True)", 30)
            # Report only fixed device-side exception codes. No credential-bearing
            # traceback, source line or arbitrary firmware text enters the report.
            source = ("try:\n _qa_sta.connect(" + repr(ssid) + "," + repr(secret) +
                      ")\n print('JOIN_OK')\nexcept OSError as _qa_err:\n print('JOIN_OSERROR', _qa_err.args[0] if _qa_err.args and isinstance(_qa_err.args[0],int) else 0)"
                      "\nexcept ValueError:\n print('JOIN_VALUEERROR')\nexcept Exception:\n print('JOIN_ERROR')")
            result = usb_code(session, "WLAN connect request", source, 45).strip()
            del source, secret
            if result != "JOIN_OK":
                import re
                match = re.fullmatch(r"JOIN_OSERROR (-?\d{1,6})", result)
                raise CheckFailure("WLAN connect request: OSError code " + match[1] if match else
                                   "WLAN connect request: " + ("invalid parameters" if result == "JOIN_VALUEERROR" else "device rejected request"))
        # A connected link is not sufficient: require a real assigned IPv4.
        # Existing connections retain their address and are never rejoined.
        last_status = None
        for _ in range(60):
            status, connected, address = link_status(usb_code(session, "WLAN link/DHCP poll",
                "print(str(_qa_sta.status())+'|'+str(int(_qa_sta.isconnected()))+'|'+_qa_sta.ifconfig()[0])"))
            last_status = status
            if connected and address:
                ip = address
                break
            if status < 0:
                break
            time.sleep(.5)
        require(ip is not None and (not original_connected or ip == original_ip),
                "WLAN association/DHCP failed; last driver status=" + str(last_status))
        return {"access_points": count, "connected": True, "joined_temporarily": joined,
                "driver_status": last_status}

    def prepare():
        nonlocal original_service, started, owned, password, suspended
        original_service = node_request("parse-status", raw=session.code(node_request("status-script")["script"]))
        require(original_service["ip"] == ip, "USB-reported IP mismatch")
        state = original_service["state"]
        require(state in ("RUNNING", "STOPPED"), "Unknown WebREPL state")
        # Preserve existing listeners by default. Explicit restart consent
        # permits restarting with the password supplied by the operator.
        if state == "RUNNING":
            require(sys.stdin.isatty(), "Interactive terminal required for existing WebREPL password")
            password = getpass.getpass(("Restart WebREPL with runtime password" if restart_listener else
                                         "Existing board WebREPL password") + " (4-9 characters): ")
            require(4 <= len(password) <= 9 and password.isascii() and password.isprintable(),
                    "Unsupported password format")
        else:
            password = secrets.token_hex(4)
            require(session.code("import webrepl; print(int(hasattr(webrepl,'stop')))").strip() == "1",
                    "No runtime stop API")
        session.code("import os; os.mkdir(" + repr(remote) + ")")
        owned = True
        session.code("with open(" + repr(identity_path) + ",'w') as f: f.write(" + repr(token) + ")")
        if state == "STOPPED" or restart_listener:
            # Explicit restart uses the operator-entered existing password.
            # Keep a previously running listener running after the test.
            started = state == "STOPPED"
            result = node_request("parse-start", raw=session.code(node_request("start-script", password=password)["script"]))
            require(result["ip"] == ip, "WebREPL startup address changed")
            observed = node_request("parse-status", raw=session.code(node_request("status-script")["script"]))
            require(observed == {"state": "RUNNING", "ip": ip}, "New listener not running")
        session.send(action="suspend")
        suspended = True
        session.event("suspended")
        return {"previous_service": state, "temporary_service": started, "usb_suspended": True,
                "listener_restarted": state == "RUNNING" and restart_listener}

    def login():
        result = node_request("remote-run", host=ip, password=password, identity=identity)
        codes = {"PASSWORD_REJECTED", "TCP_UNREACHABLE", "HTTP_UPGRADE_FAILED",
                 "LOGIN_TIMEOUT", "LOGIN_PROTOCOL_ERROR", "LOGIN_DISCONNECTED",
                 "TCP_CONNECT_TIMEOUT", "HTTP_UPGRADE_TIMEOUT", "PASSWORD_PROMPT_TIMEOUT", "PASSWORD_REPLY_TIMEOUT",
                 "WELCOME_TIMEOUT", "REPL_PROMPT_TIMEOUT", "REPL_DISCONNECTED",
                 "TERMINAL_OUTPUT_LIMIT", "IDENTITY_TIMEOUT", "IDENTITY_COMMAND_ERROR",
                 "IDENTITY_MISMATCH", "IDENTITY_PROTOCOL_ERROR", "REPL_RESTORE_TIMEOUT"}
        if result.get("ok") is not True:
            code = result.get("code")
            raise CheckFailure("Remote board identity not verified: " +
                               (code if isinstance(code, str) and code in codes else "UNKNOWN_FAILURE"))
        time.sleep(.3)
        return {"authenticated": True, "usb_fixture_identity_verified": True}

    def reject():
        wrong = secrets.token_hex(4)
        while wrong == password:
            wrong = secrets.token_hex(4)
        require(node_request("reject-password", host=ip, password=wrong).get("rejected") is True,
                "Wrong password not explicitly rejected")
        time.sleep(.3)
        # Prove the listener remains usable after the failed login.
        login()
        return {"explicit_rejection": True, "valid_login_after_rejection": True}

    def reconnect():
        for _ in range(reconnects):
            login()
        return {"cycles": reconnects, "identity_verified_each_cycle": True}

    sample = bytes(range(256)) * 8

    def backend_failure(conn, phase):
        # Only fixed backend codes, never the device output or credentials.
        import re
        code = getattr(conn, "last_error", None)
        if isinstance(code, str) and re.fullmatch(
                r"(?:RAW_(?:ENTRY|EXIT|EXECUTION)_(?:TIMEOUT|INVALID_TEXT|OUTPUT_LIMIT|PROTOCOL)|RAW_INVALID_SOURCE|RAW_TRANSPORT_ERROR|RAW_DEVICE_ERROR|PUT_(?:HEADER|DATA|FINAL_ACK)_FAILED|PUT_INVALID_PATH_OR_CONNECTION)", code):
            return phase + ": " + code
        return phase

    def with_connection(action):
        conn = WebReplConnection(ip, password)
        try:
            try:
                conn.connect()
            except ImportError:
                raise CheckFailure("Python WebREPL dependency missing: install websocket-client in qualification Python") from None
            except Exception as exc:
                reason = str(exc)
                allowed = {"WebREPL password rejected", "WebREPL password prompt timeout",
                           "WebREPL authentication reply timeout", "WebREPL login response exceeded limit"}
                raise CheckFailure("Python WebREPL connect: " +
                                   (reason if reason in allowed else "transport failure")) from None
            rc, data, stderr = conn.exec_code("with open(" + repr(identity_path) + ",'r') as f: print(f.read())",
                                              stream_stdout=False)
            require(rc == 0 and not stderr, backend_failure(conn, "Python identity execution failed"))
            require(data.strip() == token.encode(), "Python connection board identity mismatch")
            return action(conn)
        finally:
            conn.close()
            time.sleep(.3)

    def upload():
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "payload.bin"
            source.write_bytes(sample)
            def transfer(conn):
                require(conn.upload_file(source, payload_path) == 0, backend_failure(conn, "Production upload failed"))
                rc, data, stderr = conn.exec_code("import binascii; print(binascii.hexlify(open(" +
                    repr(payload_path) + ",'rb').read()).decode())", stream_stdout=False)
                require(rc == 0 and not stderr, backend_failure(conn, "Uploaded file verification failed"))
                require(data.strip() == sample.hex().encode(), "Remote bytes differ")
            with_connection(transfer)
        return {"bytes": len(sample), "sha256": hashlib.sha256(sample).hexdigest(),
                "method": "production binary upload with initial and final ACK"}

    def download():
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "download.bin"
            def transfer(conn):
                require(conn.get_file(payload_path, target) == 0, "Production binary download failed")
                require(target.read_bytes() == sample, "Production binary download differs")
            with_connection(transfer)
        return {"bytes": len(sample), "sha256": hashlib.sha256(sample).hexdigest(),
                "method": "production binary download with final ACK"}

    def cleanup():
        failures = []
        if suspended:
            try:
                session.send(action="resume")
                session.event("resumed")
            except Exception as exc:
                raise CheckFailure("USB resume failed: " + safe_usb_error(exc)) from None
        # A failed/timed-out raw operation may still be executing. Try one
        # explicit interrupt (no reset) before retrying the identity query.
        try:
            current_id = device_identity(session)
        except Exception as exc:
            first = safe_usb_error(exc)
            try:
                session.input(b"\x03")
                time.sleep(.3)
                current_id = device_identity(session)
            except Exception as retry:
                raise CheckFailure("USB identity recovery failed: " + first + "; retry: " +
                                   safe_usb_error(retry)) from None
        require(current_id == board_id, "USB board changed; refusing cleanup")
        if owned:
            try:
                # Known files only. Never recurse or remove unrelated paths.
                session.code("import os\nfor p in " + repr([payload_path, identity_path]) +
                    ":\n try: os.remove(p)\n except OSError as e:\n  if e.args[0] != 2: raise\nos.rmdir(" + repr(remote) + ")")
            except Exception:
                failures.append("owned files")
        if started:
            try:
                result = session.code(node_request("stop-script")["script"])
                require("MPS_WEBREPL_STOP_OK" in result.splitlines(), "WebREPL stop not acknowledged")
            except Exception:
                failures.append("temporary WebREPL")
        # Verify the listener while Wi-Fi still has an IP. In particular a
        # failed explicit restart must not be reported as successful cleanup.
        if original_service is not None:
            try:
                current = node_request("parse-status", raw=session.code(node_request("status-script")["script"]))
                require(current == original_service, "Original listener state not restored")
            except CheckFailure as exc:
                failures.append("listener state: " + str(exc))
            except Exception as exc:
                failures.append("listener state: " + safe_usb_error(exc))
        if original_active is not None:
            try:
                session.code("import network; _qa_sta=network.WLAN(network.STA_IF)")
                if joined or not original_connected:
                    usb_code(session, "WLAN disconnect", "if _qa_sta.active(): _qa_sta.disconnect()", 30)
                if original_active == 0:
                    usb_code(session, "WLAN deactivate", "_qa_sta.active(False)", 30)
                state = session.code("print(int(_qa_sta.active()),int(_qa_sta.isconnected()))").split()
                require(state == [str(original_active), str(original_connected)], "WLAN state not restored")
                if original_connected:
                    require(valid_ip(session.code("print(_qa_sta.ifconfig()[0])")) == original_ip,
                            "Original WLAN IP not restored")
                elif started:
                    require(session.code("import webrepl; print(int(webrepl.listen_s is None))").strip() == "1",
                            "Temporary WebREPL still active")
            except CheckFailure as exc:
                failures.append("WLAN/listener restoration: " + str(exc))
            except Exception as exc:
                failures.append("WLAN/listener restoration: " + safe_usb_error(exc))
        if failures:
            raise CheckFailure("Cleanup failed: " + ", ".join(failures) + "; owned path: " + remote)
        marker = secrets.token_hex(8)
        require(usb_code(session, "USB recovery nonce", "print(" + repr(marker) + ")").strip() == marker, "USB REPL not reusable")
        return {"usb_identity_verified": True, "usb_reusable": True, "owned_files_removed": owned,
                "temporary_service_stopped": started, "wlan_state_restored": original_active is not None}

    try:
        guarded("HIL-030 Wi-Fi scan and connection", wifi, quiet=False)
        guarded("HIL-031 WebREPL runtime setup", prepare, quiet=False)
        guarded("HIL-032 WebREPL authentication and board identity", login)
        guarded("HIL-033 WebREPL wrong password rejection", reject)
        guarded("HIL-034 WebREPL reconnect", reconnect)
        guarded("HIL-035 WebREPL upload", upload)
        guarded("HIL-036 WebREPL download", download)
    finally:
        # Cleanup is part of qualification, not an optional best effort.
        guarded("HIL-037 wireless cleanup and USB recovery", cleanup)
