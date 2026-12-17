# mps_backend.py
import argparse
import re
import os
import subprocess
import sys
import struct
import time
from pathlib import Path
from typing import Any, Union
import tempfile
import threading
import json
import urllib.request

from ollama_helper import OllamaHelper

MPS_DEBUG = os.environ.get('MPS_DEBUG') == '1'

# ---------------------------------------------------------------------------
# UI Helpers for Professional Terminal Output
# ---------------------------------------------------------------------------

CLR_RESET = "\033[0m"
CLR_CYAN = "\033[36m"
CLR_YELLOW = "\033[33m"
CLR_GREEN = "\033[32m"
CLR_BLUE = "\033[34m"
CLR_MAGENTA = "\033[35m"
CLR_WHITE = "\033[37m"
CLR_DIM = "\033[2m"
CLR_BOLD = "\033[1m"

# Regular expression to strip ANSI escape sequences (including OSC/status bar noise)
ANSI_STRIP_RE = re.compile(
    rb'(?:\x1b\]0;.*?\x1b\\|\x1b\[[0-9;?]*[A-Za-z])', re.DOTALL)


BOX_WIDTH = 71  # Adjust as needed, must be odd for symmetry

ANSI_RE = re.compile(r'\x1b\[[^a-zA-Z]*[a-zA-Z]|\x1b\][^\x1b]*\x1b\\')



def _is_pid_running(pid: int) -> bool:
    """Check if a process ID is still active on the host system."""
    if pid <= 0: return False
    try:
        if os.name == 'nt':
            # Windows: use tasklist or OpenProcess
            import ctypes
            PROCESS_QUERY_INFORMATION = 0x0400
            process_handle = ctypes.windll.kernel32.OpenProcess(PROCESS_QUERY_INFORMATION, False, pid)
            if process_handle:
                ctypes.windll.kernel32.CloseHandle(process_handle)
                return True
            return False
        else:
            # Unix/macOS: use kill(0)
            os.kill(pid, 0)
            return True
    except (OSError, AttributeError):
        return False


g_verbose = False

def log_to_file(msg: str):
    pass

def _get_lock_path(port: str) -> str:
    if port.lower().startswith(('ws:', 'wss:')):
        port = port.split(',', 1)[0].lower()
    normalized_port = port.replace('/', '_').replace('\\\\', '_').replace('\\', '_').replace(':', '_')
    lock_name = f"mps_lock_{normalized_port}.lock"
    return os.path.join(tempfile.gettempdir(), lock_name)


def _authorized_suspended_lock(port, owner_text):
    """Accept only the reservation delegated to this backend by the Studio host.

    Windows venv redirectors can change the immediate parent PID. Match the
    exact live host reservation and selected port instead of guessing ancestry.
    The local lock protocol coordinates cooperating Studio processes; it is
    not a security boundary against another process running as the same user.
    """
    match = re.fullmatch(r"([1-9][0-9]{0,9}):suspended_lock:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", owner_text)
    if not match or owner_text != os.environ.get("MPS_SERIAL_HANDOFF"):
        return False
    target = os.environ.get("MPS_SERIAL_HANDOFF_PORT", "")
    if not target:
        return False
    if os.name == "nt" or (re.fullmatch(r"COM[1-9][0-9]*", port, re.I) and re.fullmatch(r"COM[1-9][0-9]*", target, re.I)):
        same = port.upper() == target.upper()
    else:
        same = port == target
    return same and int(match[1]) <= 0x7fffffff and _is_pid_running(int(match[1]))


def _require_delegated_reservation(port):
    if not os.environ.get("MPS_SERIAL_HANDOFF"):
        return
    try:
        with open(_get_lock_path(port), "r", encoding="utf-8") as lock_file:
            authorized = _authorized_suspended_lock(port, lock_file.read().strip())
    except OSError:
        authorized = False
    if not authorized:
        raise RuntimeError("Studio serial reservation changed before transport acquisition.")


def _release_lock_if_owned(lock_path: str):
    """Never erase the VS Code suspended lock or another process's COM claim."""
    if not lock_path:
        return
    try:
        with open(lock_path, 'r', encoding='utf-8') as lock_file:
            owner = lock_file.read().strip()
        if owner == f'{os.getpid()}:cli':
            os.unlink(lock_path)
    except OSError:
        pass


def parse_mpremote_output(raw: str) -> dict:
    """Extract TransportError and device output from mpremote failure."""
    result: dict[str, Any] = {"error": None, "device_output": None}

    # 1. Capture the TransportError line
    for line in raw.splitlines():
        if "TransportError" in line:
            result["error"] = line.strip()
            break

    # 2. Extract the raw bytes string (b'...' at the end)
    match = re.search(r"b'(.+)'", raw, re.DOTALL)
    if match:
        raw_bytes = match.group(1)
        # Unescape: \r\n → newline, \x1b sequences → strip
        decoded = raw_bytes.encode(
            'utf-8').decode('unicode_escape', errors='replace')
        cleaned = ANSI_RE.sub('', decoded)
        # Remove blank lines and >>> prompts
        lines = []
        for line in cleaned.splitlines():
            stripped = line.strip()
            if not stripped or stripped == '>>>':
                continue
            lines.append(stripped)
        result["device_output"] = "\n".join(lines)

    return result


def clean_output(raw: str) -> str:
    """Strip ANSI escapes and filter noisy mpremote lines."""
    lines = []
    for line in raw.splitlines():
        line = ANSI_RE.sub('', line)
        # Skip empty lines and noise
        if not line.strip():
            continue
        if "is mounted at /remote" in line or "Connected to " in line:
            continue
        lines.append(line)
    return "\n".join(lines)


def print_execution_header(folder_name, port, file_name):
    timestamp = time.strftime("%Y-%m-%d %H:%M:%S")
    lines = [
        f"Project: {folder_name}",
        f"Port:    {port}",
        f"Running: {file_name}",
        f"Started: {timestamp}"
    ]
    title = "MicroPython Studio Execution Session"
    max_len = max(len(title), max(len(line) for line in lines))
    extra_padding = 4
    content_width = max_len + extra_padding
    box_width = content_width + 4

    # Use ASCII for maximum compatibility on Windows
    def _write_ui(msg):
        sys.stderr.write(msg + "\n")

    _write_ui(f"{CLR_CYAN}+{'-' * (box_width - 2)}+{CLR_RESET}")
    _write_ui(f"{CLR_CYAN}|{CLR_RESET} {title:<{content_width}} {CLR_CYAN}|{CLR_RESET}")
    _write_ui(f"{CLR_CYAN}+{'-' * (box_width - 2)}+{CLR_RESET}")
    for line in lines:
        _write_ui(f"{CLR_CYAN}|{CLR_RESET} {line:<{content_width}} {CLR_CYAN}|{CLR_RESET}")
    _write_ui(f"{CLR_CYAN}+{'-' * (box_width - 2)}+{CLR_RESET}\n")

# Usage example:
# print_execution_header("MyProject", "COM3", "main.py")


# ---------------------------------------------------------------------------
# Device-side Recursive Directory Helper
# ---------------------------------------------------------------------------

def _mkdir_p_code(remote_dir: str) -> str:
    """Generate MicroPython code for recursive directory creation (mkdir -p)."""
    return f"""
import os
def _mkdir_p(p):
    parts = p.strip('/').split('/')
    acc = ''
    for part in parts:
        acc += '/' + part
        try: os.mkdir(acc)
        except: pass
_mkdir_p({remote_dir!r})
"""

# ----------------------------
# Command: mkdir
# ----------------------------

def cmd_mkdir(python_exe: str, port: str, path: str):
    """Create a directory on the device recursively (mkdir -p)."""
    conn = SerialConnection(port)
    try:
        conn.connect()
        # Use recursive logic
        code = _mkdir_p_code(path)
        conn.exec_code(code, stream_stdout=False)
        sys.exit(0)
    except Exception as e:
        sys.stderr.write(f"   Failed to create directory: {e}\n")
        sys.exit(1)
    finally:
        conn.close()

# ----------------------------
# Command: rename
# ----------------------------

def cmd_rename(python_exe: str, port: str, src: str, dest: str):
    """Rename a file or directory on the device."""
    conn = SerialConnection(port)
    try:
        conn.connect()
        code = f"import os\nos.rename({src!r}, {dest!r})"
        conn.exec_code(code, stream_stdout=False)
        sys.exit(0)
    except Exception as e:
        sys.stderr.write(f"   Failed to rename: {e}\n")
        sys.exit(1)
    finally:
        conn.close()


def _strip_ansi(data: bytes) -> bytes:
    """Helper to strip terminal escape sequences from the serial buffer."""
    return ANSI_STRIP_RE.sub(b'', data)


def _write_bytes_stdout(data: bytes):
    """Write bytes to stdout (used for data and streaming output)."""
    try:
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()
    except (AttributeError, io.UnsupportedOperation):
        # Fallback for environments where buffer is not available
        try:
            sys.stdout.write(data.decode('utf-8', errors='replace'))
            sys.stdout.flush()
        except:
            pass


def _print_ui_header(port, folder, file_path):
    """Prints a professional UI header for the execution session."""
    file_name = Path(file_path).name
    folder_name = Path(folder).name if folder else "Device Filesystem"

    # Modern Box Drawing UI
    print_execution_header(folder_name, port, file_name)


# Files/folders to avoid downloading from device to local project
DOWNLOAD_EXCLUDE = {
    'settings.toml',             # CircuitPython/MicroPython credentials
    'boot_out.txt',              # CircuitPython auto-generated
    '.Trashes',                  # macOS
    '.fseventsd',                # macOS
    '.Spotlight-V100',           # macOS
    '.metadata_never_index',     # macOS
    'System Volume Information',  # Windows
    '$RECYCLE.BIN',              # Windows
    '.mcu',                      # Extension-internal metadata
}


# ---------------------------------------------------------------------------
# TCP connection support (e.g. for QEMU targets)
# ---------------------------------------------------------------------------
import socket

def _is_tcp_port(port: str) -> bool:
    return port.startswith('tcp:')

def _parse_tcp_port(port: str):
    addr = port[4:]
    if ':' in addr:
        host, p = addr.rsplit(':', 1)
        return host, int(p)
    return addr, 4444

class SocketSerialAdapter:
    def __init__(self, host, port, timeout=1.0):
        self.host = host
        self.port = port
        self.timeout = timeout
        self.sock = None
        self.is_open = False
        self.dtr = False
        self.rts = False
        self.buf = bytearray()

    def open(self):
        import time
        last_err = None
        for attempt in range(10):
            try:
                self.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
                self.sock.settimeout(self.timeout)
                self.sock.connect((self.host, self.port))
                self.is_open = True
                return
            except Exception as e:
                last_err = e
                # Close the socket if created but connection failed
                if self.sock:
                    try:
                        self.sock.close()
                    except Exception:
                        pass
                time.sleep(0.5)
        raise ConnectionError(f"Could not connect to TCP port {self.host}:{self.port} after 10 attempts. Last error: {last_err}")

    def close(self):
        if self.sock:
            try:
                self.sock.close()
            except Exception:
                pass
            self.sock = None
        self.is_open = False

    def write(self, data):
        self.sock.sendall(data)
        return len(data)

    def flush(self):
        pass

    def _recv_to_buf(self, timeout=None):
        import select
        if not self.is_open or not self.sock:
            return
        self.sock.setblocking(False)
        try:
            r, _, _ = select.select([self.sock], [], [], timeout if timeout is not None else 0.0)
            if r:
                chunk = self.sock.recv(4096)
                if chunk:
                    self.buf.extend(chunk)
        except Exception:
            pass
        finally:
            if self.sock:
                self.sock.setblocking(True)

    def read(self, size=1):
        if not self.buf:
            self._recv_to_buf(self.timeout)
        res = self.buf[:size]
        del self.buf[:size]
        return bytes(res)

    @property
    def in_waiting(self):
        self._recv_to_buf(0.0)
        return len(self.buf)


# ---------------------------------------------------------------------------
# WebREPL transport
# mpremote 1.27.0 has no ws: support (transport_ws.py doesn't exist).
# We use the websocket-client library for the WebSocket layer and implement
# MicroPython's raw-REPL protocol on top of it.
# ---------------------------------------------------------------------------

class WebReplConnection:
    """
    WebREPL transport using websocket-client for the WS layer.
    Handles authentication, raw-REPL code execution, and file transfers.
    """
    CHUNK = 256  # raw-REPL / file-transfer chunk size (small for ESP buffer safety)

    def __init__(self, host: str, password: str, port: int = 8266) -> None:
        self.host = host
        self.password = password
        self.port = port
        self.ws: 'Any' = None  # assigned in connect() via websocket-client
        self.last_error = None

    # ── WebSocket helpers ────────────────────────────────────────────────────

    def _ws_send(self, data: 'str | bytes') -> None:
        # WebREPL REPL input must be a WebSocket TEXT frame.
        # Binary frames (send_binary) are reserved for the file-transfer protocol.
        if isinstance(data, bytes):
            # WebSocket text is UTF-8; latin-1 would corrupt non-ASCII source.
            data = data.decode('utf-8')
        self.ws.send(data)  # TEXT frame

    def _ws_recv(self, timeout: float = 5) -> bytes:
        import websocket as _wslib  # type: ignore[import]
        self.ws.settimeout(timeout)
        try:
            data = self.ws.recv()
            if data is None:
                return b''
            if isinstance(data, str):
                return data.encode('utf-8')
            return data
        except _wslib.WebSocketTimeoutException:
            return b''
        except Exception:
            return b''

    def _ws_recv_exact(self, size: int, timeout: float = 10) -> bytes:
        """Receive exactly 'size' bytes or timeout."""
        buf = bytearray()
        deadline = time.time() + timeout
        while len(buf) < size and time.time() < deadline:
            chunk = self._ws_recv(deadline - time.time())
            if not chunk:
                break
            buf.extend(chunk)
        return bytes(buf)

    # ── Connect and authenticate ─────────────────────────────────────────────

    def _auth_until(self, marker: bytes, timeout: float) -> bytes:
        # Server prompts may be split across WebSocket frames. Do not treat a
        # generic REPL prompt as authentication or expose any terminal bytes.
        data = bytearray()
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            chunk = self._ws_recv(max(0.01, min(1, deadline - time.monotonic())))
            if chunk:
                data.extend(chunk)
                if len(data) > 8192:
                    raise ConnectionError("WebREPL login response exceeded limit")
                if b"Access denied" in data:
                    raise ConnectionError("WebREPL password rejected")
                if marker in data:
                    return bytes(data)
            else:
                time.sleep(.01)
        raise ConnectionError("WebREPL password prompt timeout" if marker == b"Password:" else
                              "WebREPL authentication reply timeout")

    def connect(self):
        import websocket as _wslib  # type: ignore[import]
        url = f'ws://{self.host}:{self.port}'
        try:
            self.ws = _wslib.create_connection(url, timeout=25)
            self._auth_until(b"Password:", 8)
            # Match the upstream WebREPL client: CR terminates the password.
            # Avoid leaving a second LF for the freshly attached interpreter.
            self._ws_send(self.password + '\r')
            self._auth_until(b"WebREPL connected", 12)
        except Exception:
            self.close()
            raise

    def close(self):
        try:
            if hasattr(self, 'ws') and self.ws:
                self.ws.close()
        except Exception:
            pass
        finally:
            self.ws = None

    # ── Raw REPL helpers ─────────────────────────────────────────────────────

    def _text_until(self, complete, timeout, phase, limit=16*1024*1024):
        import websocket
        data = bytearray()
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            self.ws.settimeout(max(.01, min(1, deadline - time.monotonic())))
            try:
                frame = self.ws.recv()
            except websocket.WebSocketTimeoutException:
                continue
            if not isinstance(frame, str) or not frame:
                raise ConnectionError(phase + "_INVALID_TEXT")
            data.extend(frame.encode("utf-8"))
            if len(data) > limit:
                raise ConnectionError(phase + "_OUTPUT_LIMIT")
            if complete(data):
                return bytes(data)
        raise ConnectionError(phase + "_TIMEOUT")

    def _enter_raw_repl(self):
        self._ws_send('\x03\x03\x01')
        self._text_until(lambda data: data.endswith(b'raw REPL; CTRL-B to exit\r\n>'),
                         8, "RAW_ENTRY")

    def _exit_raw_repl(self):
        self._ws_send('\x02')
        self._text_until(lambda data: data.endswith(b'>>> '), 8, "RAW_EXIT")

    def exec_code(self, code: 'Union[str, bytes]', timeout: float = 30, stream_stdout: bool = True) -> tuple:
        """Require the complete raw REPL response; never accept partial execution."""
        self.last_error = None
        try:
            source = code if isinstance(code, str) else code.decode("utf-8")
            if not source or any(c in source for c in ('\x01', '\x02', '\x03', '\x04')):
                raise ConnectionError("RAW_INVALID_SOURCE")
            self._enter_raw_repl()
            # Slice Unicode characters rather than splitting UTF-8 sequences.
            for offset in range(0, len(source), 64):
                self._ws_send(source[offset:offset+64])
                time.sleep(.001)
            self._ws_send('\x04')
            raw = self._text_until(lambda data: data.count(b'\x04') >= 2 and data.endswith(b'\x04>'),
                                   timeout, "RAW_EXECUTION")
            parts = raw.split(b'\x04')
            if len(parts) != 3 or not parts[0].startswith(b'OK') or parts[2] != b'>':
                raise ConnectionError("RAW_EXECUTION_PROTOCOL")
            stdout_data, stderr_data = parts[0][2:], parts[1]
            self._exit_raw_repl()
        except Exception as exc:
            self.last_error = str(exc) if isinstance(exc, ConnectionError) and re.fullmatch(
                r"RAW_[A-Z_]+", str(exc)) else "RAW_TRANSPORT_ERROR"
            self.close()
            return 1, b'', self.last_error.encode("ascii")
        if stdout_data and stream_stdout:
            _write_bytes_stdout(stdout_data)
        if stderr_data:
            if stream_stdout:
                sys.stderr.write(stderr_data.decode('utf-8', errors='replace'))
            self.last_error = "RAW_DEVICE_ERROR"
            return 1, stdout_data, stderr_data
        return 0, stdout_data, b''

    def run_file(self, file_path):
        """Read a local .py file and execute it on the device via raw REPL."""
        code = Path(file_path).read_bytes()
        return self.exec_code(code)

    def upload_file(self, local_path, remote_path):
        """Upload a file using the WebREPL binary protocol (fastest)."""
        return self._ws_put_file(Path(local_path), remote_path)

    def get_file(self, remote_path: str, local_path: Path) -> int:
        """Download via WebREPL GET_FILE; publish only after final device ACK.

        Keep the binary stream buffer local to this transaction. A failed
        transaction closes the connection rather than reusing a desynced stream.
        """
        remote = remote_path.encode('utf-8')
        if not remote or remote == b'/' or len(remote) >= 64 or b'\0' in remote:
            return 1
        if self.ws is None:
            return 1
        local_path = Path(local_path)
        pending = bytearray()
        deadline = time.monotonic() + 300
        temporary = None

        def read_exact(size):
            while len(pending) < size:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError("WebREPL download deadline exceeded")
                self.ws.settimeout(min(10, remaining))
                frame = self.ws.recv()
                if not isinstance(frame, bytes) or not frame:
                    raise OSError("Incomplete WebREPL binary response")
                pending.extend(frame)
            result = bytes(pending[:size])
            del pending[:size]
            return result

        def require_ack():
            response = read_exact(4)
            if response[:2] != b'WB' or response[2:] != b'\0\0':
                raise OSError("WebREPL download rejected")

        try:
            with tempfile.NamedTemporaryFile(
                mode='wb', dir=local_path.parent, prefix='.mps-download-',
                delete=False
            ) as output:
                temporary = Path(output.name)
                self.ws.send_binary(struct.pack(
                    '<2sBBQLH64s', b'WA', 2, 0, 0, 0, len(remote), remote))
                require_ack()
                while True:
                    if time.monotonic() >= deadline:
                        raise TimeoutError("WebREPL download deadline exceeded")
                    self.ws.send_binary(b'\0')
                    size = struct.unpack('<H', read_exact(2))[0]
                    if size == 0:
                        break
                    output.write(read_exact(size))
                require_ack()
                if pending:
                    raise OSError("Unexpected trailing WebREPL transfer data")
            os.replace(temporary, local_path)
            temporary = None
            return 0
        except Exception:
            # Do not expose credentials or untrusted remote output in logs.
            self.close()
            self.ws = None
            sys.stderr.write("   WebREPL download failed; local file unchanged.\n")
            return 1
        finally:
            if temporary is not None:
                try:
                    temporary.unlink()
                except OSError:
                    pass

    def _ws_put_file(self, source: Path, remote: str) -> int:
        """PUT_FILE requires two binary WB acknowledgements, including for empty files."""
        self.last_error = None
        dest = remote.encode('utf-8')
        # The device reads fname as a NUL-terminated string. Reserve one byte.
        if not dest or dest == b'/' or len(dest) >= 64 or b'\0' in dest or self.ws is None:
            self.last_error = "PUT_INVALID_PATH_OR_CONNECTION"
            return 1
        pending = bytearray()
        phase = "PUT_HEADER"
        try:
            size = source.stat().st_size
            if size > 0xffffffff:
                raise ValueError("File too large")
            deadline = time.monotonic() + 300

            def ack():
                while len(pending) < 4:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise TimeoutError()
                    self.ws.settimeout(min(10, remaining))
                    frame = self.ws.recv()
                    if not isinstance(frame, bytes) or not frame:
                        raise OSError("Invalid binary response")
                    pending.extend(frame)
                response = bytes(pending[:4])
                del pending[:4]
                if response != b'WB\0\0':
                    raise OSError("Invalid WB acknowledgement")

            with source.open("rb") as stream:
                self.ws.send_binary(struct.pack('<2sBBQLH64s', b'WA', 1, 0, 0, size, len(dest), dest))
                ack()
                phase = "PUT_DATA"
                sent = 0
                while sent < size:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise TimeoutError()
                    chunk = stream.read(min(self.CHUNK, size-sent))
                    if not chunk:
                        raise OSError("Source truncated during transfer")
                    self.ws.settimeout(min(10, remaining))
                    self.ws.send_binary(chunk)
                    sent += len(chunk)
                    time.sleep(.03)
                if stream.read(1):
                    raise OSError("Source grew during transfer")
                phase = "PUT_FINAL_ACK"
                ack()
                if pending:
                    raise OSError("Unexpected trailing transfer data")
            return 0
        except Exception:
            self.last_error = phase + "_FAILED"
            self.close()
            return 1


# ---------------------------------------------------------------------------
# Serial transport (robust fallback for mpremote)
# ---------------------------------------------------------------------------

class SerialConnection:
    """
    Direct serial transport using pyserial.
    Provides a more robust 'enter_raw_repl' than mpremote in some cases.
    """

    def __init__(self, port, baudrate=115200, debug=False):
        self.port = port
        self.baudrate = baudrate
        self.serial = None
        self.debug = debug
        self.lock_path = None
        self.dtr_active = False # Track if DTR was enabled during handshake

    @property
    def in_waiting_safe(self) -> int:
        """Safely check for pending bytes, handling driver errors on Windows (Dual-CDC)."""
        if not self.serial:
            return 0
        try:
            return self.serial.in_waiting
        except Exception:
            # On some Windows drivers (like secondary CDC interfaces), ClearCommError fails.
            # We return 0 and rely on read() timeouts.
            return 0

    def connect(self):
        if _is_tcp_port(self.port):
            host, port_num = _parse_tcp_port(self.port)
            self.serial = SocketSerialAdapter(host, port_num, timeout=1.5)
            self.serial.open()
            return

        import serial
        import time
        import os
        import tempfile
        
        # ── Global File Lock ─────────────────────────────────────────────────
        self.lock_path = _get_lock_path(self.port)
        _require_delegated_reservation(self.port)
        pid = os.getpid()
        if g_verbose:
            sys.stderr.write(f"[LOCK] PID {pid}: Trying to acquire lock for port {self.port} at {self.lock_path}\n")
        
        deadline = time.time() + 5.0
        while time.time() < deadline:
            try:
                # Exclusive creation as lock
                fd = os.open(self.lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                os.write(fd, f"{pid}:cli".encode())
                os.close(fd)
                if g_verbose:
                    sys.stderr.write(f"[LOCK] PID {pid}: Acquired lock for port {self.port}\n")
                break
            except FileExistsError:
                # Check for stale lock
                try:
                    with open(self.lock_path, 'r') as f:
                        content = f.read().strip()
                        parts = content.split(':')
                        old_pid = int(parts[0])
                        owner = parts[1] if len(parts) > 1 else "unknown"
                    if g_verbose:
                        sys.stderr.write(f"[LOCK] PID {pid}: Port {self.port} is locked by PID {old_pid} ({owner})\n")
                    
                    # Bypass lock check if it's already owned by us
                    if old_pid == pid:
                        if g_verbose:
                            sys.stderr.write(f"[LOCK] PID {pid}: Port {self.port} lock is already owned by this process. Bypassing.\n")
                        break
                    
                    if _authorized_suspended_lock(self.port, content):
                        if g_verbose:
                            sys.stderr.write(f"[LOCK] PID {pid}: Authorized Studio serial handoff.\n")
                        break
                    
                    if not _is_pid_running(old_pid):
                        if g_verbose:
                            sys.stderr.write(f"[LOCK] PID {pid}: PID {old_pid} is stale, removing lock file\n")
                        try: os.remove(self.lock_path)
                        except: pass
                        # Try one more time after removing stale lock
                        fd = os.open(self.lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                        os.write(fd, f"{pid}:cli".encode())
                        os.close(fd)
                        if g_verbose:
                            sys.stderr.write(f"[LOCK] PID {pid}: Acquired lock after removing stale lock\n")
                        break
                except Exception as err:
                    if g_verbose:
                        sys.stderr.write(f"[LOCK] PID {pid}: Error reading lock: {err}\n")
                    pass
                
                try:
                    with open(self.lock_path, 'r') as f:
                        content = f.read().strip()
                        parts = content.split(':')
                        old_pid = parts[0]
                        owner = parts[1] if len(parts) > 1 else "unknown"
                    sys.stderr.write(f"{CLR_DIM} [LOCK] Waiting for port {self.port} to be released by PID {old_pid} ({owner})...{CLR_RESET}\r")
                except:
                    sys.stderr.write(f"{CLR_DIM} [LOCK] Waiting for port {self.port} to be released...{CLR_RESET}\r")
                time.sleep(0.2)
        
        else:
            raise RuntimeError(f"Port {self.port} is still reserved; no serial connection opened.")

        # ── Serial Connection ────────────────────────────────────────────────
        last_err = None
        for attempt in range(15):
            try:
                if self.debug: sys.stderr.write(f"{CLR_DIM}[DEBUG] Opening {self.port} (Attempt {attempt})...{CLR_RESET}\n")
                
                # Set inactive modem lines before opening. Opening with the
                # pyserial defaults and then toggling both lines can reset ESP32.
                self.serial = serial.Serial(
                    port=None,
                    baudrate=self.baudrate,
                    timeout=1.5,
                    dsrdtr=False,
                    rtscts=False
                )
                self.serial.port = self.port
                self.serial.dtr = False
                self.serial.rts = False
                self.serial.open()
                self.dtr_active = False
                time.sleep(0.1)
                return # Success!
            except serial.SerialException as e:
                last_err = e
                if "Access is denied" in str(e) or "PermissionError" in str(e):
                    if attempt < 14:
                        time.sleep(0.5)
                        continue
                raise Exception(f"Port {self.port} is BUSY. Please close any other terminal (like the shell) and try again.")
            except Exception as e:
                raise Exception(f"Serial connection error on {self.port}: {e}")
        
        if last_err:
            raise Exception(f"Could not open port {self.port} after 15 attempts: {last_err}")

    def close(self):
        if self.serial:
            self.serial.close()
        # Release the global lock
        if hasattr(self, 'lock_path') and self.lock_path:
            pid = os.getpid()
            if g_verbose:
                sys.stderr.write(f"[LOCK] PID {pid}: Releasing lock for port {self.port}\n")
            try:
                _release_lock_if_owned(self.lock_path)
                if g_verbose:
                    sys.stderr.write(f"[LOCK] PID {pid}: Own lock cleanup complete\n")
            except Exception as err:
                if g_verbose:
                    sys.stderr.write(f"[LOCK] PID {pid}: Error releasing lock: {err}\n")
                pass

    def _drain(self):
        """Discard pending input with a hard upper bound, even during logging."""
        deadline = time.monotonic() + 0.5
        quiet_until = time.monotonic() + 0.1
        while time.monotonic() < deadline:
            wait = self.in_waiting_safe
            if wait > 0:
                self.serial.read(wait)
                quiet_until = time.monotonic() + 0.1
            elif time.monotonic() >= quiet_until:
                break
            else:
                time.sleep(0.02)

    def _wait_raw_prompt(self, timeout, require_reboot=False):
        """Accept the complete protocol banner, not a friendly prompt or log >."""
        deadline = time.monotonic() + timeout
        data = bytearray()
        seen = False
        rebooted = not require_reboot
        while time.monotonic() < deadline:
            waiting = self.in_waiting_safe
            if not waiting:
                time.sleep(0.02)
                continue
            chunk = self.serial.read(waiting)
            if self.debug:
                sys.stderr.write(f"{CLR_DIM}[RECV] {chunk!r}{CLR_RESET}\n")
            seen = seen or bool(chunk)
            data.extend(chunk)
            clean = _strip_ansi(bytes(data))
            if b'soft reboot' in clean.lower():
                rebooted = True
            if rebooted and re.search(rb'raw REPL; CTRL-B to exit\r?\n>$', clean):
                return True, seen
            if len(data) > 8192:
                del data[:-4096]
        return False, seen

    def enter_raw_repl(self, soft_reset=True):
        """Synchronize from friendly or raw REPL before an optional raw reset."""
        has_seen_data = False
        for attempt in range(3):
            if attempt == 1 and not has_seen_data and not self.dtr_active:
                # Some native USB CDC boards need DTR to enable transmission.
                # Never pulse RTS or toggle DTR back and forth to recover.
                self.serial.dtr = True
                self.dtr_active = True
            self._write_trace(b'\r\x03\x03')
            time.sleep(0.2)
            self._drain()
            # Normalize a previously abandoned raw session before entering again.
            self._write_trace(b'\x02')
            time.sleep(0.1)
            self._drain()
            self._write_trace(b'\r\x01')
            ok, seen = self._wait_raw_prompt(3.0)
            has_seen_data = has_seen_data or seen
            if not ok:
                continue
            if not soft_reset:
                return True
            # Ctrl-D in raw REPL bypasses main.py on MicroPython; do not issue
            # Ctrl-D in friendly mode, where the user application can restart.
            self._write_trace(b'\x04')
            ok, _ = self._wait_raw_prompt(6.0, require_reboot=True)
            return ok
        return False

    def _write_trace(self, data):
        """Helper to write data and log it if debug is enabled."""
        if self.debug:
            sys.stderr.write(f"{CLR_DIM}[SENT] {data!r}{CLR_RESET}\n")
        self.serial.write(data)

    def _exit_raw_repl(self):
        """Leave raw REPL and consume the friendly prompt before the next command."""
        if not self.serial:
            return
        self._write_trace(b'\x02')  # Ctrl-B
        deadline = time.time() + 1.0
        data = bytearray()
        while time.time() < deadline:
            wait = self.in_waiting_safe
            chunk = self.serial.read(wait if wait > 0 else 1)
            if chunk:
                if self.debug:
                    sys.stderr.write(f"{CLR_DIM}[RECV] {chunk!r}{CLR_RESET}\n")
                data.extend(chunk)
                if b'>>>' in _strip_ansi(bytes(data)):
                    break
                deadline = time.time() + 0.2
            else:
                time.sleep(0.01)
        self._drain()

    def _send_code_raw_paste(self, code_buf: bytes) -> bool:
        """Send code via raw-paste mode (Ctrl-E variant) with proper flow control.
        Returns True on success, False if device rejected raw-paste (caller falls back).
        This is the same protocol mpremote uses; it prevents RX buffer overrun on
        large transfers by waiting for the device to ack each window."""
        # Initiate raw-paste
        self.serial.write(b'\x05A\x01')
        # Read 2-byte response: 'R\x01' means OK, 'R\x00' means not supported
        deadline = time.time() + 2
        resp = bytearray()
        while len(resp) < 2 and time.time() < deadline:
            n = self.in_waiting_safe
            if n:
                resp.extend(self.serial.read(min(n, 2 - len(resp))))
            else:
                time.sleep(0.005)
        if len(resp) < 2 or resp[0:1] != b'R' or resp[1:2] != b'\x01':
            return False
        # Read window-size: 2 bytes little-endian
        deadline = time.time() + 2
        ws_bytes = bytearray()
        while len(ws_bytes) < 2 and time.time() < deadline:
            n = self.in_waiting_safe
            if n:
                ws_bytes.extend(self.serial.read(min(n, 2 - len(ws_bytes))))
            else:
                time.sleep(0.005)
        if len(ws_bytes) < 2:
            return False
        window = ws_bytes[0] | (ws_bytes[1] << 8)
        window_remain = window
        # Stream code, refilling window as device acks (\x01) or aborts (\x04)
        i = 0
        while i < len(code_buf):
            # First drain any control bytes
            while self.in_waiting_safe:
                b = self.serial.read(1)
                if b == b'\x01':
                    window_remain += window
                elif b == b'\x04':
                    # Device aborted
                    self.serial.write(b'\x04')
                    return False
            if window_remain == 0:
                # wait for ack
                b = self.serial.read(1)
                if b == b'\x01':
                    window_remain += window
                elif b == b'\x04':
                    self.serial.write(b'\x04')
                    return False
                continue
            n = min(window_remain, len(code_buf) - i, 256)
            self.serial.write(code_buf[i:i+n])
            i += n
            window_remain -= n
        # Signal end-of-data; outer state machine will read the response.
        self.serial.write(b'\x04')
        
        # Consume raw-paste acknowledgement (ends with \x04)
        deadline = time.time() + 5
        buf = bytearray()
        while time.time() < deadline:
            n = self.in_waiting_safe
            if n:
                chunk = self.serial.read(n)
                buf.extend(chunk)
                if b'\x04' in buf:
                    break
            else:
                time.sleep(0.005)
                
        return True

    def _exec_raw_no_exit(self, code: Union[str, bytes], timeout=30, stream_stdout=True):
        """Execute code on device and return (rc, stdout_bytes, stderr_bytes), but STAY in raw REPL mode."""
        self._drain()
        code_buf = code.encode() if isinstance(code, str) else code

        # Use raw-paste mode (proper flow control) ONLY for large payloads
        # where the slow chunked path would overflow the device RX buffer.
        # Small commands (ls, file ops) use the safer original path.
        used_paste = False
        if len(code_buf) > 1024 * 64:
            used_paste = self._send_code_raw_paste(code_buf)
        if not used_paste:
            chunk_size = 128
            for i in range(0, len(code_buf), chunk_size):
                self.serial.write(code_buf[i:i+chunk_size])
                time.sleep(0.02)
            self.serial.write(b'\x04')

        # In raw-paste mode the device skips the leading "OK" — output goes
        # straight to stdout, then \x04 stderr \x04 >. Pre-seed the state
        # machine past the OK-search if we used raw-paste.
        _start_state = 1 if used_paste else 0

        # Read: OK<stdout>\x04<stderr>\x04>
        # We use a state machine to parse the response as it arrives
        # States: 0=wait OK, 1=wait stdout \x04, 2=wait stderr \x04, 3=wait >
        state = _start_state
        stdout_buf = bytearray()
        stderr_buf = bytearray()
        
        deadline = time.time() + timeout
        buf = bytearray()
        
        while state < 4 and time.time() < deadline:
            wait = self.in_waiting_safe
            if wait > 0:
                chunk = self.serial.read(wait)
            else:
                chunk = self.serial.read(1)
            
            if not chunk:
                time.sleep(0.01)
                continue
                
            buf.extend(chunk)
            
            while len(buf) > 0:
                if state == 0: # Wait for 'OK'
                    idx = buf.find(b'OK')
                    if idx >= 0:
                        # Found OK, discard it and anything before it
                        buf = buf[idx+2:]
                        state = 1
                    else:
                        # Keep only the last byte to check for 'OK' across chunks
                        if len(buf) > 1:
                            buf = buf[-1:]
                        break # Need more data
                
                elif state == 1: # Wait for stdout \x04
                    idx = buf.find(b'\x04')
                    if idx >= 0:
                        out = buf[:idx]
                        stdout_buf.extend(out)
                        if stream_stdout:
                            _write_bytes_stdout(out)
                        buf = buf[idx+1:]
                        state = 2
                    else:
                        # Stream everything we have so far
                        stdout_buf.extend(buf)
                        if stream_stdout:
                            _write_bytes_stdout(buf)
                        buf = bytearray()
                        break
                
                elif state == 2: # Wait for stderr \x04
                    idx = buf.find(b'\x04')
                    if idx >= 0:
                        err = buf[:idx]
                        stderr_buf.extend(err)
                        if err:
                            sys.stderr.write(err.decode('utf-8', errors='replace'))
                        buf = buf[idx+1:]
                        state = 3
                    else:
                        # Accumulate stderr
                        stderr_buf.extend(buf)
                        # We don't stream stderr in real-time to avoid intermingling?
                        # Actually, better to stream it.
                        sys.stderr.write(buf.decode('utf-8', errors='replace'))
                        buf = bytearray()
                        break
                
                elif state == 3: # Wait for '>'
                    idx = buf.find(b'>')
                    if idx >= 0:
                        buf = buf[idx+1:]
                        state = 4
                    else:
                        # Just wait
                        break
        
        if state != 4:
            return 1, bytes(stdout_buf), bytes(stderr_buf) + b"\nIncomplete raw REPL response"
        return (0 if not stderr_buf else 1), bytes(stdout_buf), bytes(stderr_buf)

    def exec_code(self, code: Union[str, bytes], timeout=30, soft_reset=False, stream_stdout=True, allow_soft_reset=True):
        """Execute code on device and return (rc, stdout_bytes, stderr_bytes)."""
        if soft_reset:
            if not self.enter_raw_repl(soft_reset=True):
                raise Exception("Could not enter raw REPL via soft reset")
        else:
            if not self.enter_raw_repl(soft_reset=False):
                if not allow_soft_reset:
                    raise RuntimeError("Could not enter raw REPL via serial (reset disabled)")
                # Fallback: Wait a bit and try with soft reset. 
                # This helps if the board is stuck in an auto-reload loop.
                time.sleep(1.0)
                if not self.enter_raw_repl(soft_reset=True):
                    raise Exception("Could not enter raw REPL via serial")

        try:
            rc, stdout, stderr = self._exec_raw_no_exit(code, timeout, stream_stdout=stream_stdout)
            # Output is already streamed by _exec_raw_no_exit
            return rc, stdout, stderr
        finally:
            # Exit raw REPL
            self._exit_raw_repl()

    def list_files(self, path='/'):
        """Fetch directory listing efficiently via a single raw REPL call (no JSON dependency)."""
        code = f"""
import os
def l():
    try:
        for f in os.ilistdir({path!r}):
            is_dir = (f[1] == 0x4000)
            print('{{}}|{{}}|{{}}'.format(f[0], is_dir, f[3] if len(f)>3 else 0))
    except: pass
l()
"""
        return self.exec_code(code, stream_stdout=False)

    def put_file(self, source_path: Path, remote_path: str):
        """Upload a file using hex-encoding chunk by chunk (optimized persistent session)."""
        import binascii
        data = source_path.read_bytes()
        dest = remote_path.replace('\\', '/')

        # 1. Enter raw REPL once for the entire file transfer
        if not self.enter_raw_repl(soft_reset=False):
            time.sleep(0.5)
            if not self.enter_raw_repl(soft_reset=False):
                raise Exception(f"Could not enter raw REPL for {dest}")

        try:
            # 1. Ensure parent directory exists
            parent_dir = str(Path(dest).parent).replace('\\', '/')
            if parent_dir != '/':
                self._exec_raw_no_exit(_mkdir_p_code(parent_dir))

            # Strategy A: one-shot for ALL sizes (chunked path had a corruption
            # bug where chunk-write echoes occasionally interleaved into the
            # file content). Slower for very large files but reliable.
            if True:
                # Build one raw-paste script with many small unhexlify() calls.
                # Single giant string literals choke the parser on ESP32-S3.
                hex_str = binascii.hexlify(data).decode()
                CHUNK = 1024
                lines = [
                    "import binascii as _b, os as _o",
                    f"try: _o.remove({dest!r})",
                    "except: pass",
                    f"_f=open({dest!r},'wb')",
                ]
                for i in range(0, len(hex_str), CHUNK):
                    lines.append(f"_f.write(_b.unhexlify({hex_str[i:i+CHUNK]!r}))")
                lines.append("_f.close()")
                lines.append(f"if _o.stat({dest!r})[6] != {len(data)}: raise OSError('Upload size mismatch')")
                lines.append(f"print('OK_PUT:{len(data)}')")
                code = "\n".join(lines)
                rc, stdout, _ = self._exec_raw_no_exit(code, timeout=60)
                expected = f"OK_PUT:{len(data)}".encode()
                if rc != 0 or expected not in stdout.splitlines():
                    return 1
                return 0

            # Initial cleanup and open
            setup_code = (
                f"import binascii, os, time\n"
                f"try: os.remove({dest!r})\n"
                f"except: pass\n"
                f"time.sleep(0.01)\n"
                f"_f=open({dest!r},'wb')"
            )
            rc, _, _ = self._exec_raw_no_exit(setup_code)
            if rc != 0:
                sys.stderr.write(f"   [ERROR] Failed to open {dest} for writing. Aborting.\n")
                return 1

            chunk_size = 1024  # 512 bytes of binary
            hex_data = binascii.hexlify(data).decode()
            total_chunks = (len(hex_data) + chunk_size - 1) // chunk_size
            
            for i in range(total_chunks):
                chunk = hex_data[i*chunk_size : (i+1)*chunk_size]
                # Robust check: only write if handle _f exists
                chunk_code = f"if '_f' in globals(): _f.write(binascii.unhexlify({chunk!r}))"
                self._exec_raw_no_exit(chunk_code)
                
                # Progress bar for files > 10KB
                if len(data) > 10240 and i % 5 == 0:
                    percent = int((i+1) / total_chunks * 100)
                    bar = ('#' * (percent // 10)).ljust(10, '.')
                    sys.stderr.write(f"\r   [{bar}] {percent}% - {source_path.name}")
                    sys.stderr.flush()

            # Finalize
            self._exec_raw_no_exit("if '_f' in globals(): _f.close()")
            sys.stderr.write(f"\n   Upload of {source_path.name} finalized.\n")
            return 0
        finally:
            self._exit_raw_repl()

    def put_directory(self, source_dir: Path, remote_dir: str):
        """Recursively upload a directory to the device."""
        remote_dir = remote_dir.replace('\\', '/').rstrip('/')
        files = sorted(f for f in source_dir.rglob('*') if f.is_file())
        if MPS_DEBUG: sys.stderr.write(f"DEBUG: Scanning {source_dir} -> Found {len(files)} files to upload to {remote_dir}\n")
        
        # 1. Create directories first (including all intermediate parents)
        all_dirs = set()
        for f in files:
            rel_parts = f.relative_to(source_dir).parent.parts
            for i in range(1, len(rel_parts) + 1):
                all_dirs.add('/'.join(rel_parts[:i]))
        
        dirs = sorted(list(all_dirs))
        
        # Enter raw REPL once
        if MPS_DEBUG: sys.stderr.write("INFO: Entering raw REPL for bulk upload...\n")
        if not self.enter_raw_repl(soft_reset=False):
            if MPS_DEBUG: sys.stderr.write("INFO: Failed to enter raw REPL normally, retrying...\n")
            time.sleep(0.5)
            if not self.enter_raw_repl(soft_reset=False):
                raise Exception(f"Could not enter raw REPL for directory upload")

        try:
            # 1. Create all required directories in one go
            all_target_dirs = []
            if remote_dir != '/':
                all_target_dirs.append(remote_dir)
            for d in dirs:
                all_target_dirs.append(f"{remote_dir.rstrip('/')}/{d}")
            
            if all_target_dirs:
                if MPS_DEBUG: sys.stderr.write(f"DEBUG: Ensuring {len(all_target_dirs)} directories exist on device...\n")
                # Efficiently create all directories using a single script
                # We use the recursive logic to be extra safe
                dir_code = f"""
import os
for d in {all_target_dirs!r}:
    p = ''
    for part in d.strip('/').split('/'):
        p += '/' + part
        try: os.mkdir(p)
        except: pass
"""
                self._exec_raw_no_exit(dir_code)

            # 2. Upload files
            for i, f in enumerate(files, 1):
                rel = str(f.relative_to(source_dir)).replace('\\', '/')
                remote_path = f"{remote_dir}/{rel}"
                sys.stderr.write(f"INFO: [{i}/{len(files)}] Uploading {rel} -> {remote_path}\n")
                # We can't use put_file directly because it manages its own raw REPL session
                # So we inline the logic here to stay in the SAME raw REPL session
                if self._put_file_internal(f, remote_path) != 0:
                    raise RuntimeError(f"Upload failed for {remote_path}; folder upload incomplete")
        finally:
            if MPS_DEBUG: sys.stderr.write("INFO: Exiting raw REPL.\n")
            self._exit_raw_repl()

    def _put_file_internal(self, source_path: Path, remote_path: str):
        """Internal helper for uploading a file while ALREADY in raw REPL mode.
        Builds one raw-paste script that writes the file in many small
        unhexlify() calls — avoids the device's parser blowing up on a giant
        single string literal (failure mode on ESP32-S3 for >20KB files)."""
        import binascii
        data = source_path.read_bytes()
        dest = remote_path.replace('\\', '/')
        hex_str = binascii.hexlify(data).decode()

        CHUNK = 1024  # 512 bytes binary per write call
        lines = [
            "import binascii as _b, os as _o",
            f"try: _o.remove({dest!r})",
            "except: pass",
            f"_f=open({dest!r},'wb')",
        ]
        for i in range(0, len(hex_str), CHUNK):
            lines.append(f"_f.write(_b.unhexlify({hex_str[i:i+CHUNK]!r}))")
        lines.append("_f.close()")
        lines.append(f"if _o.stat({dest!r})[6] != {len(data)}: raise OSError('Upload size mismatch')")
        lines.append(f"print('OK_PUT:{len(data)}')")
        code = "\n".join(lines)

        rc, stdout, _ = self._exec_raw_no_exit(code, timeout=60, stream_stdout=False)
        expected = f"OK_PUT:{len(data)}".encode()
        if rc != 0 or expected not in stdout.splitlines():
            sys.stderr.write(f"   [ERROR] Upload of {dest} failed size/ack verification\n")
            return 1
        return 0

    def get_file(self, remote_path: str, local_path: Path):
        """Download a file using hex-encoding bracketed by sentinel markers.
        Robust to any echo/duplication noise in the serial stream."""
        dest = remote_path.replace('\\', '/')
        # Print hex in small chunks with tiny sleeps so the USB-CDC RX buffer
        # on the host doesn't overrun.
        code = (
            "import binascii as _b, sys as _s, time as _t\n"
            f"_f=open({dest!r},'rb');_d=_f.read();_f.close()\n"
            "print('<<HEXLEN:%d>>' % len(_d))\n"
            "print('<<HEXSTART>>')\n"
            "_h=_b.hexlify(_d).decode()\n"
            "for _i in range(0,len(_h),128):\n"
            "    _s.stdout.write(_h[_i:_i+128]);_s.stdout.write('\\n')\n"
            "    _t.sleep_ms(3)\n"
            "print('<<HEXEND>>')"
        )

        rc, stdout, stderr = self.exec_code(code, stream_stdout=False)
        if stdout:
            try:
                import re as _re
                text = stdout.decode('utf-8', errors='ignore')
                lm = _re.search(r'<<HEXLEN:(\d+)>>', text)
                if not lm:
                    sys.stderr.write(f"   No HEXLEN marker for {remote_path}\n")
                    return 1
                expected_bytes = int(lm.group(1))
                a = text.find('<<HEXSTART>>')
                if a < 0:
                    sys.stderr.write(f"   No HEXSTART marker for {remote_path}\n")
                    return 1
                hex_part_start = a + len('<<HEXSTART>>')
                # Walk forward collecting hex chars until we have exactly the
                # expected count. Ignore any duplication / echo after that.
                need = expected_bytes * 2
                got = []
                for c in text[hex_part_start:]:
                    if c in '0123456789abcdefABCDEF':
                        got.append(c)
                        if len(got) == need:
                            break
                if len(got) != need:
                    sys.stderr.write(f"   Got {len(got)} hex chars, expected {need} for {remote_path}\n")
                    return 1
                local_path.write_bytes(bytes.fromhex(''.join(got)))
                return 0
            except Exception as e:
                sys.stderr.write(f"   Failed to parse hex data for {remote_path}: {e}\n")
                return 1
        return 1

# ---------------------------------------------------------------------------
# mip Package Manager Fallback (Bypass mpremote for stability)
# ---------------------------------------------------------------------------

class LocalTransport:
    """Mock mpremote transport that writes to a local directory instead of a device."""
    def __init__(self, target_dir):
        self.target_dir = Path(target_dir)
        self.target_dir.mkdir(parents=True, exist_ok=True)

    def fs_exists(self, path):
        return (self.target_dir / path.lstrip('/')).exists()

    def fs_mkdir(self, path):
        (self.target_dir / path.lstrip('/')).mkdir(parents=True, exist_ok=True)

    def fs_writefile(self, path, data, progress_callback=None):
        target = self.target_dir / path.lstrip('/')
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)

    def exec(self, code):
        return b""

    def eval(self, expr):
        if "sys.path" in expr:
            return ["/lib"] 
        if "getattr(sys.implementation" in expr or "sys.implementation" in expr:
            return 0 # Force .py downloads
        return None

    def fs_hashfile(self, path, method):
        # Used for checking existing files - always return mismatch to force download
        return b"mismatch"

def _acquire_port_friendly(python_exe, port, retries=4):
    """Robust port acquisition. Tries pre-interrupt with retries, gives friendly message on fail."""
    if _is_ws_port(port):
        return True
    import time
    import tempfile
    import os
    
    lock_path = _get_lock_path(port)
    _require_delegated_reservation(port)
    pid_curr = os.getpid()
    log_to_file(f"Checking lock in _acquire_port_friendly for port {port} at {lock_path}")
    if g_verbose:
        sys.stderr.write(f"[LOCK] PID {pid_curr}: Checking lock in friendly check for port {port} at {lock_path}\n")
    
    last_err = None
    for i in range(retries):
        # Check lock file first
        locked = False
        locker_info = "unknown"
        try:
            if os.path.exists(lock_path):
                with open(lock_path, 'r') as f:
                    content = f.read().strip()
                    parts = content.split(':')
                    pid = int(parts[0])
                    owner = parts[1] if len(parts) > 1 else "unknown"
                    locker_info = f"PID {pid} ({owner})"
                is_self_or_parent = pid == os.getpid() or _authorized_suspended_lock(port, content)

                if _is_pid_running(pid) and not is_self_or_parent:
                    locked = True
                else:
                    log_to_file(f"Port is locked by {locker_info} but bypassing because is_self_or_parent={is_self_or_parent} (or PID is not running)")
        except Exception as lock_read_err:
            log_to_file(f"Error checking lock in _acquire_port_friendly: {lock_read_err}")
            pass

        if locked:
            log_to_file(f"Port is locked by {locker_info}, retry={i+1}/{retries}")
            if i < retries - 1:
                sys.stderr.write(f" [RETRY {i+1}/{retries}] Port is locked by {locker_info}, waiting...\n")
                time.sleep(1.0)
                continue
            else:
                sys.stderr.write(
                    f"\n [ERROR] Cannot access {port}.\n"
                    f"   The port is actively locked by {locker_info}.\n"
                )
                return False

        # Lock is free or owned by us/parent. Return True without opening the serial port to avoid Windows reuse conflicts.
        return True
    return False


def _safe_package_port_label(port: str) -> str:
    """Never echo a WebREPL password into the VS Code Output panel."""
    if port.lower().startswith(('ws:', 'wss:')):
        return port.split(',', 1)[0] + ' [credential hidden]'
    return port


def _has_package_files(directory: Path) -> bool:
    """A successful download must have at least one regular file to install."""
    return directory.is_dir() and any(f.is_file() for f in directory.rglob('*'))


def _mip_device_success(output):
    """mip.install may return normally after a failed/partial installation."""
    lines = {line.strip() for line in output.splitlines()}
    return ("Done" in lines and "<<MIP_RETURNED>>" in lines and "<<MIP_DONE>>" in lines
            and not any(line.startswith(("ERROR:", "NETWORK_ERROR", "Package may be partially installed",
                                         "Package not found:", "File not found:")) for line in lines))


def _package_identity_code(expected_device_id):
    """Device-side check in the same raw execution as any package mutation."""
    if not re.fullmatch(r"[0-9a-f]{64}", expected_device_id or ""):
        raise ValueError("Invalid protected package target")
    return (
        # MicroPython's extensible built-ins may be shadowed by /lib packages.
        # An empty sys.path also bypasses cached filesystem modules on the
        # pinned MicroPython runtime. Restore it even if native SHA is absent.
        "import machine, binascii\n"
        "def _mps_native_sha256():\n"
        "    import sys\n"
        "    saved = sys.path\n"
        "    try:\n"
        "        sys.path = []\n"
        "        import hashlib as native_hash\n"
        "        return native_hash.sha256\n"
        "    finally:\n"
        "        sys.path = saved\n"
        "_mps_sha256 = _mps_native_sha256()\n"
        "del _mps_native_sha256\n"
        "if binascii.hexlify(_mps_sha256(machine.unique_id()).digest()).decode() != "
        + repr(expected_device_id) + ": raise ValueError('MPS_PACKAGE_IDENTITY_MISMATCH')\n"
        "print('<<MPS_PACKAGE_IDENTITY_OK>>')\n"
    )


def _push_protected_package(port, source, dest, expected_device_id):
    """Keep the PC download fallback, but bind every staged write to the backed-up MCU."""
    import hashlib
    import secrets
    prefix = _package_identity_code(expected_device_id)
    files = sorted(f for f in source.rglob('*') if f.is_file())
    if not files or len(files) > 512 or sum(f.stat().st_size for f in files) > 4 * 1024 * 1024:
        raise RuntimeError("Protected package exceeds backup limits")
    targets = []
    seen = set()
    for f in files:
        remote = dest.rstrip('/') + '/' + f.relative_to(source).as_posix()
        parts = remote[1:].split('/')
        if not remote.startswith('/') or len(remote) > 240 or len(parts) > 13 or any(
                not re.fullmatch(r"[A-Za-z0-9_. -]{1,80}", part) or part in ('.', '..') or
                part.endswith(('.', ' ')) or re.match(r"^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)", part, re.I)
                for part in parts) or remote.lower() in seen:
            raise RuntimeError("Unsafe protected package path")
        seen.add(remote.lower())
        targets.append((f, remote))
    conn = SerialConnection(port)
    def execute(code):
        rc, stdout, stderr = conn._exec_raw_no_exit(prefix + code + "\nprint('<<MPS_PACKAGE_WRITE_OK>>')",
                                                   timeout=45, stream_stdout=False)
        if rc or stderr or stdout.splitlines().count(b'<<MPS_PACKAGE_IDENTITY_OK>>') != 1 or \
                stdout.splitlines().count(b'<<MPS_PACKAGE_WRITE_OK>>') != 1:
            raise RuntimeError("Protected package write unconfirmed; inspect pre-install backup")
    try:
        conn.connect()
        if not conn.enter_raw_repl(soft_reset=False):
            raise RuntimeError("Protected package raw REPL unavailable; no reset attempted")
        try:
            for f, remote in targets:
                data = f.read_bytes()
                if len(data) > 4 * 1024 * 1024:
                    raise RuntimeError("Protected package file exceeds backup limits")
                digest = hashlib.sha256(data).hexdigest()
                folder = remote.rsplit('/', 1)[0] or '/'
                stage = folder.rstrip('/') + '/.mps-' + secrets.token_hex(12) + '.tmp'
                execute(_mkdir_p_code(folder) + "\n"
                        "import os\n"
                        "try: os.stat(" + repr(stage) + ")\n"
                        "except OSError as e:\n"
                        "    if not e.args or e.args[0] != 2: raise\n"
                        "else: raise ValueError('stage exists')\n"
                        "with open(" + repr(stage) + ", 'wb'): pass")
                for pos in range(0, len(data), 512):
                    chunk = data[pos:pos+512]
                    execute("import os, binascii\n"
                            "if os.stat(" + repr(stage) + ")[6] != " + str(pos) + ": raise ValueError('stage length')\n"
                            "with open(" + repr(stage) + ", 'ab') as f:\n"
                            "    if f.write(binascii.unhexlify(" + repr(chunk.hex()) + ")) != " + str(len(chunk)) +
                            ": raise OSError('short write')")
                old = stage[:-4] + '.bak'
                execute("import os, binascii\n"
                        "def matches(p):\n"
                        "    h=_mps_sha256()\n"
                        "    with open(p,'rb') as f:\n"
                        "        while True:\n"
                        "            b=f.read(512)\n"
                        "            if not b: break\n"
                        "            h.update(b)\n"
                        "    return binascii.hexlify(h.digest()).decode()==" + repr(digest) + "\n"
                        "if not matches(" + repr(stage) + "): raise ValueError('stage checksum')\n"
                        "try: os.stat(" + repr(old) + ")\n"
                        "except OSError as e:\n"
                        "    if not e.args or e.args[0]!=2: raise\n"
                        "else: raise ValueError('recovery exists')\n"
                        "try: st=os.stat(" + repr(remote) + ")\n"
                        "except OSError as e:\n"
                        "    if not e.args or e.args[0]!=2: raise\n"
                        "    st=None\n"
                        "if st is not None:\n"
                        "    if st[0]&0xf000!=0x8000: raise ValueError('destination type')\n"
                        "    os.rename(" + repr(remote) + "," + repr(old) + ")\n"
                        "os.rename(" + repr(stage) + "," + repr(remote) + ")\n"
                        "if not matches(" + repr(remote) + "): raise ValueError('final checksum')\n"
                        "if st is not None: os.remove(" + repr(old) + ")")
        finally:
            conn._exit_raw_repl()
    finally:
        conn.close()


def _push_staged_package(python_exe, port, source, dest):
    """Push only downloaded files through one reserved, reset-free mpremote session."""
    children = sorted(source.iterdir())
    files = sorted(f for f in source.rglob('*') if f.is_file())
    if not files:
        raise RuntimeError("Downloaded package is empty")
    expected = [(dest.rstrip('/') + '/' + f.relative_to(source).as_posix(), f.stat().st_size)
                for f in files]
    verify = ("import os\n"
              "for _p, _size in " + repr(expected) + ":\n"
              "    if os.stat(_p)[6] != _size: raise OSError('Package file size mismatch: ' + _p)\n"
              "print('<<MPS_PACKAGE_VERIFIED>>')")
    args = ['resume', 'connect', port, '+', 'exec', _mkdir_p_code(dest),
            '+', 'fs', 'cp', '-r', *[str(p) for p in children], ':' + dest.rstrip('/') + '/',
            '+', 'exec', verify]
    result = run_mpremote(python_exe, args, timeout=180, strict_completion=True)
    if result.returncode != 0 or '<<MPS_PACKAGE_VERIFIED>>' not in result.stdout.splitlines():
        raise RuntimeError("Staged package upload failed or was not verified")


def cmd_mip(python_exe: str, port: str, package: str, index: str = None, dest: str = '/lib', expected_device_id=None):
    """Install a package on-device, falling back to PC-side download if needed."""
    if expected_device_id is not None:
        if _is_ws_port(port) or _is_tcp_port(port) or not re.fullmatch(r"[0-9a-f]{64}", expected_device_id):
            raise RuntimeError("Protected package installation requires a verified USB MCU")
    sys.stderr.write(f"   Starting mip installation for '{package}' on {_safe_package_port_label(port)}\n")
    sys.stderr.write(f"Installing '{package}' on device via mip...\n")
    # Robust port acquisition — clears stale locks, retries on busy
    if not _acquire_port_friendly(python_exe, port):
        sys.exit(1)
    
    mip_code = f"""
try:
    import mip as _mip
except ImportError:
    try:
        import upip as _mip
    except ImportError:
        print('ERROR: device has no mip/upip')
        _mip = None

if _mip is not None:
    try:
        print("mip.install({package!r}, target={dest!r})")
        _mip.install({package!r}{f', index={index!r}' if index else ''}, target={dest!r})
        print("<<MIP_RETURNED>>")
    except OSError as _e:
        print("NETWORK_ERROR:", repr(_e))
    except Exception as _e:
        print("ERROR: Installation failed: " + repr(_e))
print("<<MIP_DONE>>")
"""

    if expected_device_id is not None:
        mip_code = _package_identity_code(expected_device_id) + mip_code

    def _run_on_device():
        if _is_ws_port(port):
            host, password = _parse_ws_port(port)
            if MPS_DEBUG: sys.stderr.write(f"DEBUG: Attempting on-device installation via WebREPL ({host})\n")
            conn = WebReplConnection(host, password)
            try:
                conn.connect()
                output = conn.run_file_content(mip_code)
                return 0, "NETWORK_ERROR" in output, "ERROR: device has no mip/upip" in output, _mip_device_success(output)
            finally:
                conn.close()
        else:
            if MPS_DEBUG: sys.stderr.write(f"DEBUG: Attempting on-device installation via Serial ({port})\n")
            conn = SerialConnection(port)
            try:
                conn.connect()
                # Run WITHOUT soft reset to avoid dropping Wi-Fi
                rc, stdout, stderr = conn.exec_code(mip_code, timeout=60, soft_reset=False, allow_soft_reset=False)
                
                output = stdout.decode('utf-8', errors='replace')
                if expected_device_id is not None and (rc != 0 or
                        output.splitlines().count('<<MPS_PACKAGE_IDENTITY_OK>>') != 1 or
                        '<<MIP_DONE>>' not in output.splitlines()):
                    raise RuntimeError("Protected on-device installation outcome unconfirmed")
                if MPS_DEBUG: sys.stderr.write(f"DEBUG: Device output: {output.strip()}\n")
                return rc, "NETWORK_ERROR" in output, "ERROR: device has no mip/upip" in output, _mip_device_success(output)
            finally:
                conn.close()

    # ── XBee / Digi Logic ──────────────────────────────────────────────────
    # Digi XBee MicroPython typically lacks a network stack that 'mip' can use
    # directly over Wi-Fi/Cellular for arbitrary GitHub URLs.
    # If the package is from the Digi repo, skip on-device and go straight to PC.
    is_no_mip = False
    if "digidotcom" in package.lower():
        sys.stderr.write(f"   Digi/XBee package detected. Using PC-side fallback...\n")
        is_network_error = True # Force fallback
    else:
        try:
            rc, is_network_error, is_no_mip, is_success = _run_on_device()
        except Exception as error:
            print("On-device install transport failed: " + type(error).__name__, file=sys.stderr)
            if expected_device_id is not None:
                print("Protected install stopped; inspect the pre-install backup before retrying.", file=sys.stderr)
                sys.exit(1)
            rc, is_network_error, is_no_mip, is_success = 1, False, False, False
        if rc == 0 and is_success and not is_network_error and not is_no_mip:
            sys.exit(0)
        if not is_network_error and not is_no_mip:
            print(f"On-device installation failed (exit {rc}); trying PC download.", file=sys.stderr)

    # ── Fallback: PC-side download ─────────────────────────────────────────
    if "digidotcom" in package.lower():
        msg = "Digi/XBee package detected. Using PC-side fallback..."
    elif is_no_mip:
        msg = "Device has no mip/upip. Falling back to PC-side download..."
    elif is_network_error:
        msg = "Device network or I/O failed. Falling back to PC-side download..."
    else:
        msg = "Device installation not confirmed. Falling back to PC-side download..."

    if MPS_DEBUG: sys.stderr.write(f"INFO: {msg}\n")
    print(msg, file=sys.stderr)
    try:
        import mpremote.mip
    except ImportError:
        print("'mpremote' package is not installed in the IDE virtual environment.", file=sys.stderr)
        print("   Cannot perform PC-side fallback. Please connect the board to Wi-Fi.", file=sys.stderr)
        sys.exit(1)

    with tempfile.TemporaryDirectory() as td:
        base_dir = Path(td)
        
        print(f"   Downloading package to PC...", file=sys.stderr)
        try:
            # We use a custom transport to download to the local dir
            transport = LocalTransport(base_dir)
            if MPS_DEBUG: sys.stderr.write(f"INFO: Using mpremote.mip for PC-side download...\n")
            mpremote.mip._install_package(
                transport,
                package,
                (index or mpremote.mip._PACKAGE_INDEX).rstrip('/'),
                dest,
                None,  # version
                False # mpy (force .py)
            )
        except Exception as e:
            if MPS_DEBUG: sys.stderr.write(f"INFO: mpremote.mip failed: {e}\n")
            if "digidotcom" in package.lower():
                if MPS_DEBUG: sys.stderr.write("INFO: Falling back to manual GitHub API download for Digi library...\n")
                actual_target = base_dir / dest.lstrip('/')
                actual_target.mkdir(parents=True, exist_ok=True)
                _download_digi_repo_folder(package, actual_target)
            else:
                print(f"PC-side download failed: {e}", file=sys.stderr)
                sys.exit(1)

        actual_source = base_dir / dest.lstrip('/')
        if not _has_package_files(actual_source):
            print("Package installation failed: Downloaded folder is empty", file=sys.stderr)
            sys.exit(1)
        print("   Uploading staged package to device...", file=sys.stderr)
        try:
            if expected_device_id is not None:
                _push_protected_package(port, actual_source, dest, expected_device_id)
            elif _is_ws_port(port):
                # Existing WebREPL upload workflow owns its connection and exit status.
                cmd_upload(python_exe, port, str(actual_source), dest, overwrite=True)
            elif not _is_tcp_port(port) and "digidotcom" not in package.lower():
                _push_staged_package(python_exe, port, actual_source, dest)
            else:
                conn = SerialConnection(port)
                try:
                    conn.connect()
                    conn.put_directory(actual_source, dest)
                finally:
                    conn.close()
            print(f"Package '{package}' installed successfully via PC fallback.")
            sys.exit(0)
        except Exception as e:
            print(f"Upload failed: {e}", file=sys.stderr)
            sys.exit(1)


def _download_digi_repo_folder(package_url: str, target_dir: Path):
    """Download all files from a Digi XBee GitHub folder using the GitHub API."""
    # Example: github:digidotcom/xbee-micropython/lib/sensor
    # Convert to: https://api.github.com/repos/digidotcom/xbee-micropython/contents/lib/sensor
    raw_path = package_url.replace("github:", "")
    parts = raw_path.split("/")
    if len(parts) < 2:
        raise Exception(f"Invalid GitHub path: {package_url}")
    
    org, repo = parts[0], parts[1]
    path_in_repo = "/".join(parts[2:])
    
    api_url = f"https://api.github.com/repos/{org}/{repo}/contents/{path_in_repo}"
    if MPS_DEBUG: sys.stderr.write(f"INFO: Fetching directory listing from {api_url}\n")
    
    try:
        headers = {"User-Agent": "MicroPython-Studio-IDE"}
        req = urllib.request.Request(api_url, headers=headers)
        with urllib.request.urlopen(req) as resp:
            items = json.loads(resp.read().decode())
        
        if not isinstance(items, list):
            # Might be a single file
            if isinstance(items, dict) and items.get("type") == "file":
                items = [items]
            else:
                raise Exception(f"Unexpected API response for {api_url}")

        for item in items:
            if item["type"] == "file":
                file_url = item["download_url"]
                file_name = item["name"]
                sys.stderr.write(f"   Downloading {file_name}...\n")
                with urllib.request.urlopen(file_url) as f_resp:
                    (target_dir / file_name).write_bytes(f_resp.read())
            elif item["type"] == "dir":
                # Recursive download for subdirectories
                sub_dir = target_dir / item["name"]
                sub_dir.mkdir(exist_ok=True)
                # Note: This is a simple non-recursive implementation for now
                # but could be made recursive if needed.
                sys.stderr.write(f"   Skipping subdirectory {item['name']} (recursive not yet supported)\n")
                
    except Exception as e:
        raise Exception(f"Failed to download Digi library from GitHub: {e}")


_webrepl_credential = None


def _take_webrepl_credential(port):
    """Consume the child-only credential before any downstream subprocess."""
    global _webrepl_credential
    host = os.environ.pop("MPS_WEBREPL_HOST", None)
    secret = os.environ.pop("MPS_WEBREPL_SECRET", None)
    _webrepl_credential = None
    if host is None and secret is None:
        return
    if not host or not secret or port != "ws:" + host:
        raise ValueError("WebREPL credential endpoint mismatch")
    _webrepl_credential = (host, secret)


def _parse_ws_port(port):
    """Studio uses a credential-free endpoint; legacy external CLI is retained."""
    raw = port[3:]
    if _webrepl_credential is not None:
        host, password = _webrepl_credential
        if port != "ws:" + host:
            raise ValueError("WebREPL credential endpoint mismatch")
        return host, password
    if ',' in raw:
        host, password = raw.split(',', 1)
        return host.strip(), password
    raise ValueError("WebREPL credential unavailable; configure the selected device")


def _is_ws_port(port):
    return port.startswith('ws:')


def _normalize_dest(dest: str) -> str:
    """Normalize the dest argument to an absolute device path.

    Git Bash on Windows expands a bare '/' to the Git installation directory
    (e.g. 'C:/Program Files/Git/'). Detect that and reset to device root '/'.
    """
    if not dest or re.match(r'^[A-Za-z]:[/\\]', dest):
        return '/'
    if not dest.startswith('/'):
        dest = '/' + dest
    return dest


def _serial_mkdir_p(python_exe: str, port: str, remote_dir: str) -> None:
    """Create remote_dir and all parent directories on device (serial)."""
    if remote_dir == '/':
        return
    parts = [p for p in remote_dir.strip('/').split('/') if p]
    acc = ['']
    for part in parts:
        acc.append(part)
        run_mpremote(python_exe, ['resume', 'connect', port,
                     'fs', 'mkdir', '/'.join(acc)], timeout=15)


def _ws_mkdir_p(conn: 'WebReplConnection', remote_dir: str) -> None:
    """Create remote_dir and all parent directories on device (WebREPL)."""
    if remote_dir == '/':
        return
    parts = [p for p in remote_dir.strip('/').split('/') if p]
    acc = ['']
    for part in parts:
        acc.append(part)
        d = '/'.join(acc)
        conn.exec_code(f"import os\ntry:\n os.mkdir({d!r})\nexcept:pass")


def _serial_list_remote_files(python_exe: str, port: str, remote_path: str) -> set:
    """Return set of filenames (not dirs) found at remote_path on device.
    Returns empty set if the path doesn't exist or is empty."""
    code = f"""
import os
try:
    for f in os.ilistdir({remote_path!r}):
        if len(f) > 1 and f[1] != 0x4000:
            print(f[0])
except: pass
"""
    files: set = set()
    conn = SerialConnection(port)
    try:
        conn.connect()
        import io as _io
        _buf = _io.BytesIO()
        old_stdout = sys.stdout
        sys.stdout = _io.TextIOWrapper(_buf, encoding='utf-8')
        conn.exec_code(code)
        sys.stdout.flush()
        sys.stdout = old_stdout
        output = _buf.getvalue().decode('utf-8', errors='ignore')
        for line in output.splitlines():
            trimmed = line.strip()
            if trimmed:
                files.add(trimmed)
    except Exception:
        pass
    finally:
        conn.close()
    return files


def hard_reboot_before_send_cmd(python_exe):
    """Hard reset"""
    cmd = [python_exe, '-m', 'mpremote', 'reset']
    try:
        subprocess.run(
            cmd,  # use it here instead of duplicating
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            stdin=subprocess.DEVNULL, timeout=2
        )
        time.sleep(0.5)
    except:
        pass

def readline_with_timeout(proc, timeout=60):
    result = [None]
    
    def read():
        result[0] = proc.stdout.readline()
    
    t = threading.Thread(target=read, daemon=True)
    t.start()
    t.join(timeout)
    
    if t.is_alive():
        # Timed out
        return None
    return result[0]


def run_mpremote(python_exe, args_list, timeout=60, strict_completion=False):
    """Run mpremote and stream output in real-time with clean Ctrl+C handling"""
    cmd = [python_exe, '-m', 'mpremote'] + args_list
    
    port = None
    lock_path = None
    if len(args_list) >= 2:
        if args_list[0] == 'connect':
            port = args_list[1]
        elif args_list[0] == 'resume' and len(args_list) >= 3 and args_list[1] == 'connect':
            port = args_list[2]

    if port and not _is_ws_port(port) and not _is_tcp_port(port):
        lock_path = _get_lock_path(port)
        _require_delegated_reservation(port)
        pid = os.getpid()
        if g_verbose:
            sys.stderr.write(f"[LOCK] PID {pid}: run_mpremote trying to acquire lock for port {port} at {lock_path}\n")
        
        # Try to acquire the lock
        deadline = time.time() + 5.0
        acquired = False
        while time.time() < deadline:
            try:
                fd = os.open(lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                os.write(fd, f"{pid}:cli".encode())
                os.close(fd)
                acquired = True
                if g_verbose:
                    sys.stderr.write(f"[LOCK] PID {pid}: run_mpremote acquired lock for port {port}\n")
                break
            except FileExistsError:
                # Check for stale lock
                try:
                    with open(lock_path, 'r') as f:
                        content = f.read().strip()
                        parts = content.split(':')
                        old_pid = int(parts[0])
                        owner = parts[1] if len(parts) > 1 else "unknown"
                    if g_verbose:
                        sys.stderr.write(f"[LOCK] PID {pid}: Port {port} is locked by PID {old_pid} ({owner})\n")
                    
                    if old_pid == pid:
                        if g_verbose:
                            sys.stderr.write(f"[LOCK] PID {pid}: Port {port} lock is already owned by this process. Bypassing.\n")
                        acquired = True
                        break

                    if _authorized_suspended_lock(port, content):
                        if g_verbose:
                            sys.stderr.write(f"[LOCK] PID {pid}: Authorized Studio serial handoff.\n")
                        acquired = True
                        break

                    if not _is_pid_running(old_pid):
                        if g_verbose:
                            sys.stderr.write(f"[LOCK] PID {pid}: PID {old_pid} is stale, removing lock file\n")
                        try: os.remove(lock_path)
                        except: pass
                except:
                    pass
                time.sleep(0.2)
        if not acquired:
            sys.stderr.write(f" [ERROR] Port {port} is busy (locked by another process). Please close other connections.\n")
            return subprocess.CompletedProcess(cmd, 1, "", f"Port {port} is busy")

    # hard_reboot_before_send_cmd(python_exe)
    proc = None
    try:
        if strict_completion:
            # Package installation must not report success after interruption
            # or timeout. subprocess.run waits for (and reaps) its child before
            # the delegated port reservation can be released.
            try:
                result = subprocess.run(
                    cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                    text=True, encoding='utf-8', errors='replace', timeout=timeout
                )
            except subprocess.TimeoutExpired as error:
                output = error.stdout or b''
                if isinstance(output, bytes):
                    output = output.decode('utf-8', errors='replace')
                print(output, end='', flush=True)
                print("mpremote package installation timed out; files may be partially installed.", file=sys.stderr)
                return subprocess.CompletedProcess(cmd, 1, output, "")
            except KeyboardInterrupt:
                print("mpremote package installation interrupted; files may be partially installed.", file=sys.stderr)
                return subprocess.CompletedProcess(cmd, 1, "", "")
            print(result.stdout or '', end='', flush=True)
            return result

        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding='utf-8',
            errors='replace',
            bufsize=1,
            creationflags=getattr(
                subprocess, 'CREATE_NEW_PROCESS_GROUP', 0) if sys.platform == 'win32' else 0
        )

        output_lines = []

        # Stream output line by line
        while True:
            try:
                line = proc.stdout.readline()                
                if line:
                    if 'failed to access' in line and args_list and any(a.startswith('ws:') for a in args_list):
                        print(line, end="")
                        output_lines.append(line)
                        print(
                            " [INFO] WebREPL tip: only one connection is allowed at a time.\n"
                            "   Close any open browser WebREPL tab (micropython.org/webrepl)\n"
                            "   and make sure no other mpremote session is running.",
                            file=sys.stderr
                        )
                    else:
                        if "is mounted at /remote" in line or "Connected to " in line:
                            continue
                        print(line, end="")

                        output_lines.append(line)
                        
                elif proc.poll() is not None:
                    break
            except KeyboardInterrupt:
                if proc.poll() is not None:
                    break
                print("\n\n [INFO] Ctrl+C detected. Stopping...", file=sys.stderr)
                break

        # Terminate the process gracefully
        if proc.poll() is None:
            print(" [RESET] Sending soft reset (Ctrl+D) to device...", file=sys.stderr)
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()

        # --- After streaming mpremote ---
        captured = "".join(output_lines)
        parsed = parse_mpremote_output(captured)
        # Build a human-readable summary for the AI
        # Output is returned to the VS Code extension over the existing process
        # pipes. Never write REPL output to a predictable global /tmp filename.
        device_summary = ""
        if parsed["error"]:
            device_summary += f"Error: {parsed['error']}\n"
        if parsed["device_output"]:
            device_summary += f"Device output:\n{parsed['device_output']}\n"

        data_output = "\n\n" + device_summary

        return subprocess.CompletedProcess(cmd, proc.returncode or 0, data_output, "")
        # return subprocess.CompletedProcess(cmd, proc.returncode or 0, captured, "")

    except KeyboardInterrupt:
        print("\n\n [INFO] Script manually interrupted. Exiting cleanly.", file=sys.stderr)
        if proc:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
        return subprocess.CompletedProcess(cmd, 0, "", "")
    except Exception as e:
        print(f"\n [ERROR] Failed to run: {e}", file=sys.stderr)
        return subprocess.CompletedProcess(cmd, 1, "", str(e))
    finally:
        if lock_path:
            pid = os.getpid()
            if g_verbose:
                sys.stderr.write(f"[LOCK] PID {pid}: run_mpremote releasing lock for port {port}\n")
            try:
                _release_lock_if_owned(lock_path)
                if g_verbose:
                    sys.stderr.write(f"[LOCK] PID {pid}: run_mpremote own-lock cleanup complete\n")
            except Exception as err:
                if g_verbose:
                    sys.stderr.write(f"[LOCK] PID {pid}: run_mpremote error releasing lock: {err}\n")
                pass
# ----------------------------
# Command: run (mount folder + run full file path)
# ----------------------------


def cmd_run(python_exe, port, file_path, folder=None):
    file_path = Path(file_path).resolve()
    if not file_path.is_file():
        print(f" [ERROR] File not found: {file_path}", file=sys.stderr)
        sys.exit(1)

    # WebSocket (ws:) ports don't support mount — fall back to run_mcu automatically
    if port.startswith('ws:'):
        print(f"📡 Wireless port detected — using direct run (no mount)",
              file=sys.stderr)
        cmd_run_mcu(python_exe, port, file_path)
        return

    # If folder not given, use parent of the file
    if folder is None:
        folder = file_path.parent
    folder = Path(folder).resolve()

    if not folder.is_dir():
        print(f" [ERROR] Mount folder not found: {folder}", file=sys.stderr)
        sys.exit(1)

    # _print_ui_header(port, folder, file_path)

    # Robust port acquisition — friendly message on port-busy.
    if not _acquire_port_friendly(python_exe, port):
        sys.exit(1)
    # 🔥 Strategy: First attempt uses resume connect to avoid soft-reset re-enumeration crash.
    args = [
        'resume',
        'connect', port, 
        'mount', str(folder),
        'run', str(file_path)
    ]

    result = run_mpremote(python_exe, args, timeout=30)
    errors = ['TypeError', 'NameError', 'SyntaxError', 'ImportError', 'Traceback']
    if any(err in result.stdout for err in errors):
        sys.exit(result.returncode)
        
    # Auto-retry once on raw REPL failure (device may need an extra hard kick)
    if result.returncode != 0:
        print(" [INFO] First attempt failed. Trying a hardware reset/kick...",
              file=sys.stderr)
        _serial_pre_interrupt(python_exe, port, hard=True, light=False)
        time.sleep(4.5)  # Wait for dual-CDC USB re-enumeration to complete
        print(" [RETRY] Retrying with mpremote (resume)...", file=sys.stderr)
        retry_args = ['resume', 'connect', port, 'mount', str(folder), 'run', str(file_path)]
        print(f"retry args:{retry_args}",
              file=sys.stderr)
        result = run_mpremote(python_exe, retry_args, timeout=30)

    # Final fallback: if mpremote still fails, use our robust SerialConnection
    if result.returncode != 0:
        print("💡 mpremote still failing. Trying robust serial fallback...",
              file=sys.stderr)
        conn = SerialConnection(port)
        try:
            conn.connect()
            code = Path(file_path).read_bytes()
            rc = conn.exec_code(code)
            sys.exit(rc)
        except Exception as e:
            print(f" [ERROR] Robust fallback also failed: {e}", file=sys.stderr)
            sys.exit(1)
        finally:
            conn.close()

    sys.exit(result.returncode)


def _serial_pre_interrupt(python_exe, port, hard=False, light=False, propagate_errors=False):
    """Fast pre-interrupt using pyserial. Falls back to mpremote if serial is unavailable.
    If hard=True, toggles DTR/RTS to trigger a hardware reset on ESP32/8266.
    If light=True, just sends interrupts without a full raw REPL handshake (prevents mpremote collision).
    """
    if _is_ws_port(port):
        return False
    if _is_tcp_port(port):
        return False

    try:
        import serial
        import time
        
        if hard:
            # Use safe open pattern
            s = serial.Serial(None, 115200, timeout=0.1)
            s.port = port
            s.dtr = False
            s.rts = False
            s.open()

            # Hard Reset Sequence (ESP32/ESP8266 logic)
            print(f" [RESET] Performing Hardware Reset (DTR/RTS) on {port}...", file=sys.stderr)
            s.setRTS(True)
            s.setDTR(False)
            time.sleep(0.1)
            s.setRTS(False)  # Release reset
            time.sleep(0.5)  # Wait for boot
            s.close()

        if light:
            # Light Kick: Ensure we are at a friendly prompt '>>>'
            s = serial.Serial(port, 115200, timeout=0.5)
            s.dtr = False
            s.rts = False
            # Break everything and force friendly REPL
            s.write(b'\r\x03\x03\x02\r') 
            time.sleep(0.3)
            # Drain residual output
            s.read_all()
            s.close()
            return False

        # Ultimate Kick: Deliberate Sync without soft-rebooting
        print(f" [SYNC] Synchronizing with device...", file=sys.stderr)
        conn = SerialConnection(port)
        conn.connect()
        is_active = False
        if conn.enter_raw_repl(soft_reset=False):
            is_active = conn.dtr_active
            conn.serial.write(b'\x02') # Exit to friendly REPL
            time.sleep(0.1)
        conn.close()
        return is_active
    except KeyboardInterrupt:
        print("\n\n [INFO] Script manually interrupted. Exiting cleanly.", file=sys.stderr)
        sys.exit(0)
    except Exception as e:
        if propagate_errors:
            raise e
        pass  # best-effort — device may not respond


# ----------------------------
# Command: run_mcu (mpremote run — no mount, file sent directly to device)
# ----------------------------


def cmd_run_mcu(python_exe: str, port: str, file_path: str, soft_reset: bool = True, quiet: bool = False):
    file_path = Path(file_path).resolve()
    if not file_path.is_file():
        sys.stderr.write(f"   [ERROR] File not found: {file_path}\n")
        sys.exit(1)

    # if not quiet:
    #     _print_ui_header(port, None, file_path)

    # WebSocket: mpremote has no ws: transport — use our own WebREPL implementation
    if _is_ws_port(port):
        host, password = _parse_ws_port(port)
        conn = WebReplConnection(host, password)
        try:
            conn.connect()
            rc, stdout, stderr = conn.exec_code(Path(file_path).read_bytes())
        except ConnectionError as e:
            sys.stderr.write(f"   [ERROR] WebREPL connection failed: {e}\n")
            rc = 1
        except Exception as e:
            sys.stderr.write(f"   [ERROR] WebREPL error: {e}\n")
            rc = 1
        finally:
            conn.close()
        sys.exit(rc)

    # Serial: Execute natively using pure PySerial
    sys.stderr.write(f"{CLR_DIM} [EXEC] Executing directly via pure serial...{CLR_RESET}\n")
    # Check for debug flag in environment or common args
    debug_mode = os.environ.get('MPS_DEBUG') == '1'
    conn = SerialConnection(port, debug=debug_mode)
    try:
        conn.connect()
        code = Path(file_path).read_bytes()
        rc, stdout, stderr = conn.exec_code(code, soft_reset=soft_reset, stream_stdout=True)
        sys.exit(rc)
    except Exception as e:
        sys.stderr.write(f" [ERROR] Pure serial execution failed: {e}\n")
        sys.exit(1)
    finally:
        conn.close()


# ----------------------------
# Command: mount
# ----------------------------


def cmd_mount(python_exe, port, folder):
    folder = Path(folder).resolve()
    if not folder.is_dir():
        print(f" [ERROR] Folder not found: {folder}", file=sys.stderr)
        sys.exit(1)

    print(f" [UPLOAD] Mounting {folder} to /remote...", file=sys.stderr)
    args = [
        'resume',
        'connect', port,
        'mount', str(folder),
        'exec', "print('✅ Mounted /remote')"
    ]
    result = run_mpremote(python_exe, args, timeout=15)
    if result.returncode != 0:
        print("❌ Mount failed", file=sys.stderr)
        sys.exit(1)

# ----------------------------
# Command: unmount
# ----------------------------


def cmd_unmount(python_exe, port):
    print("⏏️ Unmounting /remote...", file=sys.stderr)
    code = "import os; os.umount('/remote')"
    args = ['resume', 'connect', port, 'exec', code]
    result = run_mpremote(python_exe, args, timeout=10)
    if result.returncode == 0:
        print("✅ Unmounted /remote")
    else:
        print("⚠️ Unmount returned non-zero (device may already be unmounted)", file=sys.stderr)


# ----------------------------
# Command: upload
# ----------------------------

def _ws_upload_file_legacy(conn: WebReplConnection, source: Path, remote: str) -> int:
    """Explicit raw-REPL alternative on a fresh authenticated connection.

    Stage in an adjacent unique file. Verify each chunk by readback before
    publishing. Never retry automatically after a binary protocol failure.
    """
    import uuid
    import secrets
    if not remote or remote == "/" or remote.endswith("/") or "\0" in remote:
        return 1
    staging = remote + ".mps-" + uuid.uuid4().hex
    marker = "MPS_RAW_" + secrets.token_hex(8)
    created = False
    committed = False

    def checked(code, expected):
        rc, stdout, stderr = conn.exec_code(code, stream_stdout=False)
        if rc != 0 or stderr or stdout.strip() != expected:
            raise RuntimeError("Raw upload verification failed")

    try:
        # Fresh random name, exclusive creation; no write to destination yet.
        checked("with open(" + repr(staging) + ",'xb') as f: pass\nprint(" +
                repr(marker) + ")", marker.encode())
        created = True
        with source.open("rb") as stream:
            while True:
                chunk = stream.read(256)
                if not chunk:
                    break
                code = ("import binascii\n_q = binascii.unhexlify(" + repr(chunk.hex()) +
                        ")\nwith open(" + repr(staging) + ",'ab') as f:\n if f.write(_q) != len(_q): raise OSError('short write')\n"
                        "with open(" + repr(staging) + ",'rb') as f:\n f.seek(" + str(stream.tell()-len(chunk)) +
                        ")\n print(binascii.hexlify(f.read(" + str(len(chunk)) + ")).decode())")
                checked(code, chunk.hex().encode())
            size = stream.tell()
        checked("import os\nif os.stat(" + repr(staging) + ")[6] != " + str(size) +
                ": raise OSError('size mismatch')\nos.rename(" + repr(staging) + "," +
                repr(remote) + ")\nprint(" + repr(marker) + ")", marker.encode())
        committed = True
        return 0
    except Exception:
        sys.stderr.write("   Raw WebREPL upload failed; destination publication not confirmed.\n")
        return 1
    finally:
        if created and not committed:
            try:
                if conn.ws is not None:
                    conn.exec_code("import os; os.remove(" + repr(staging) + ")", stream_stdout=False)
            except Exception:
                pass
            # A disconnected target may retain the uniquely named staging file.


def _ws_upload_file(conn: WebReplConnection, source: Path, remote: str, raw=False) -> int:
    """Binary by default; raw upload only when explicitly selected."""
    return _ws_upload_file_legacy(conn, source, remote) if raw else conn.upload_file(source, remote)


def cmd_upload(python_exe, port, source, dest: str = '/', overwrite: bool = False, webrepl_raw=False):
    """Upload a file or folder to the device filesystem."""
    dest = _normalize_dest(dest)
    source = Path(source).resolve()

    if not source.exists():
        print(f"❌ Source not found: {source}", file=sys.stderr)
        sys.exit(1)

    if webrepl_raw and not _is_ws_port(port):
        print("Raw WebREPL upload requires a wireless port", file=sys.stderr)
        sys.exit(1)

    # ── WebSocket path — use our WebREPL transport ──────────────────────────
    if _is_ws_port(port):
        host, password = _parse_ws_port(port)
        conn = WebReplConnection(host, password)
        try:
            conn.connect()
            if webrepl_raw:
                print('   Explicit raw WebREPL upload selected', file=sys.stderr)
            if source.is_file():
                _ws_mkdir_p(conn, dest)
                remote = dest.rstrip('/') + '/' + source.name
                print(
                    f"   Uploading {source.name} -> {remote}", file=sys.stderr)
                rc = _ws_upload_file(conn, source, remote, raw=webrepl_raw)
                if rc == 0:
                    print(f"   Upload complete", file=sys.stderr)
            else:
                files = sorted(f for f in source.rglob('*') if f.is_file())
                if not files:
                    print("   [WARN] Source folder is empty.", file=sys.stderr)
                    sys.exit(0)
                print(
                    f"   Uploading {len(files)} file(s) from {source}", file=sys.stderr)
                print(f"   Port: {_safe_package_port_label(port)}", file=sys.stderr)
                print("-" * 50, file=sys.stderr)
                # Create dest and all subdirectories first
                _ws_mkdir_p(conn, dest)
                dirs = sorted(set(
                    str(f.relative_to(source).parent).replace('\\', '/')
                    for f in files if f.relative_to(source).parent != Path('.')
                ))
                for d in dirs:
                    _ws_mkdir_p(conn, dest.rstrip('/') + '/' + d)
                rc = 0
                for i, f in enumerate(files, 1):
                    rel = str(f.relative_to(source)).replace('\\', '/')
                    remote = dest.rstrip('/') + '/' + rel
                    print(f"[{i}/{len(files)}] {rel}", file=sys.stderr)
                    rc = _ws_upload_file(conn, f, remote, raw=webrepl_raw)
                    if rc != 0:
                        print(f"   [FAILED] {rel}", file=sys.stderr)
                        break
                    # Brief pause between files so the device can finish
                    # writing to flash before the next transfer starts.
                    time.sleep(0.1)
                if rc == 0:
                    print(
                        f"\n   Upload complete ({len(files)} file(s))", file=sys.stderr)
        except ConnectionError as e:
            print(f"   [ERROR] WebREPL connection failed: {e}", file=sys.stderr)
            rc = 1
        except Exception as e:
            print(f"   [ERROR] WebREPL upload error: {e}", file=sys.stderr)
            rc = 1
        finally:
            conn.close()
        sys.exit(rc)

    # ── Serial path — use pure serial ───────────────────────────────────────────
    if source.is_file():
        remote = dest.rstrip('/') + '/' + source.name
        print(f"Uploading {source.name} -> {remote}", file=sys.stderr)
        
        if not _acquire_port_friendly(python_exe, port):
            sys.exit(1)

        conn = SerialConnection(port)
        try:
            conn.connect()
            rc = conn.put_file(source, remote)
            if rc == 0:
                print(f"   Upload complete", file=sys.stderr)
            sys.exit(rc)
        except Exception as e:
            print(f"Upload failed: {e}", file=sys.stderr)
            sys.exit(1)
        finally:
            conn.close()

    files = sorted(f for f in source.rglob('*') if f.is_file())
    if not files:
        print("Source folder is empty, nothing to upload.", file=sys.stderr)
        sys.exit(0)

    # Check for conflicts before touching the device
    existing = _serial_list_remote_files(python_exe, port, dest)
    if existing:
        uploading_names = {
            str(f.relative_to(source)).replace('\\', '/')
            for f in files
        }
        conflicts = existing & uploading_names
        if conflicts:
            print(
                f"These files already exist in {dest} on the device:", file=sys.stderr)
            for c in sorted(conflicts):
                sys.stderr.write(f"   * {c}\n")
            if not overwrite:
                print("CONFLICTS_FOUND", flush=True)
                sys.exit(3)
            print("Overwriting existing files...", file=sys.stderr)

    dirs_to_create = sorted(set(
        str(f.relative_to(source).parent).replace('\\', '/')
        for f in files if f.relative_to(source).parent != Path('.')
    ))

    print(f"Uploading {len(files)} file(s) from {source}", file=sys.stderr)
    print(f"Port: {port}", file=sys.stderr)
    print("-" * 50, file=sys.stderr)

    if not _acquire_port_friendly(python_exe, port):
        sys.exit(1)

    conn = SerialConnection(port)
    try:
        conn.connect()
        conn.put_directory(source, dest)
    except Exception as e:
        print(f"Upload failed: {e}", file=sys.stderr)
        sys.exit(1)
    finally:
        conn.close()

    print(f"\nUpload complete ({len(files)} file(s))", file=sys.stderr)
    sys.exit(0)


# ----------------------------
# Command: exec
# ----------------------------
# ----------------------------
# Command: download
# ----------------------------

def _get_device_files(python_exe: str, port: str) -> 'list[str]':
    """Return a list of all file paths on the device (recursive)."""
    import json as _json

    # Script that walks the device filesystem and prints a JSON list of file paths
    walk_code = (
        "import os\n"
        "def _w(p):\n"
        " try:\n"
        "  for e in os.listdir(p):\n"
        "   f=(p+'/'+e).replace('//','/') \n"
        "   try:\n"
        "    if os.stat(f)[0]&0x4000:_w(f)\n"
        "    else:print('FILE:'+f)\n"
        "   except:pass\n"
        " except:pass\n"
        "_w('/')\n"
    )

    tmp = Path(sys.executable).parent / '_mps_ls.py'
    output: str = ''
    try:
        tmp.write_text(walk_code, encoding='utf-8')
        if _is_ws_port(port):
            host, password = _parse_ws_port(port)
            conn = WebReplConnection(host, password)
            try:
                conn.connect()
                rc, stdout_bytes, stderr_bytes = conn.exec_code(walk_code, stream_stdout=False)
                output = stdout_bytes.decode('utf-8', errors='ignore')
            finally:
                conn.close()
        else:
            conn = SerialConnection(port)
            try:
                conn.connect()
                rc, stdout_bytes, stderr_bytes = conn.exec_code(walk_code, stream_stdout=False)
                output = stdout_bytes.decode('utf-8', errors='ignore')
            except Exception as e:
                sys.stderr.write(f"   Error walking device files: {e}\n")
                pass
            finally:
                conn.close()
    finally:
        try:
            tmp.unlink()
        except Exception:
            pass

    files = []
    for line in output.splitlines():
        line = line.strip()
        if line.startswith('FILE:'):
            files.append(line[5:])
    return files


def cmd_download(python_exe: str, port: str, dest_dir: str,
                 overwrite: bool = False, skip: bool = False,
                 rename: bool = False,
                 overwrite_files: 'list[str] | None' = None) -> None:
    """Download all files from the device to a local directory."""
    import json as _json

    dest = Path(dest_dir).resolve()
    dest.mkdir(parents=True, exist_ok=True)

    sys.stderr.write("   Reading device filesystem...\n")
    device_files = _get_device_files(python_exe, port)

    if not device_files:
        sys.stderr.write("   No files found on device.\n")
        sys.exit(0)

    sys.stderr.write(f"   Found {len(device_files)} file(s) on device.\n")

    # Filter out excluded files/folders
    filtered_files = []
    for f in device_files:
        name = f.split('/')[-1]
        # Skip if name is in exclude list or starts with . (hidden junk)
        if name in DOWNLOAD_EXCLUDE or (name.startswith('.') and name != '.py'):
            continue
        # Also skip if any parent part is in exclude list
        if any(part in DOWNLOAD_EXCLUDE for part in f.split('/')):
            continue
        filtered_files.append(f)

    if len(filtered_files) < len(device_files):
        diff = len(device_files) - len(filtered_files)
        sys.stderr.write(f"   Ignored {diff} system/junk file(s).\n")
        device_files = filtered_files

    # Detect conflicts (files that already exist locally)
    conflicts = [
        f for f in device_files
        if (dest / f.lstrip('/')).exists()
    ]

    if conflicts and not overwrite and not skip and not rename and overwrite_files is None:
        sys.stderr.write("   The following files already exist on your PC:\n")
        for c in conflicts:
            sys.stderr.write(f"   * {c}\n")
        # Machine-readable output for the extension
        # We print this to stdout so the extension can capture it, but it should be hidden from UI
        print(_json.dumps({'conflicts': conflicts}), flush=True)
        sys.exit(3)

    sys.stderr.write(f"   Downloading to: {dest}\n")
    sys.stderr.write("-" * 50 + "\n")

    downloaded = 0
    skipped = 0
    failed = 0

    conn = None
    if _is_ws_port(port):
        host, password = _parse_ws_port(port)
        conn = WebReplConnection(host, password)
    else:
        conn = SerialConnection(port)

    try:
        conn.connect()
        for remote_path in device_files:
            rel = remote_path.lstrip('/')
            local_path = dest / rel

            if local_path.exists():
                if skip:
                    sys.stderr.write(f"   Skipped:  {rel}\n")
                    skipped += 1
                    continue
                if rename:
                    base = local_path.stem
                    ext = local_path.suffix
                    counter = 1
                    new_local = local_path.parent / f"{base}_{counter}{ext}"
                    while new_local.exists():
                        counter += 1
                        new_local = local_path.parent / f"{base}_{counter}{ext}"
                    local_path = new_local
                    rel = str(local_path.relative_to(dest)).replace('\\', '/')
                else:
                    _owf: 'list[str]' = overwrite_files or []
                    if overwrite_files is not None and remote_path not in _owf:
                        sys.stderr.write(f"   Skipped:  {rel}\n")
                        skipped += 1
                        continue

            local_path.parent.mkdir(parents=True, exist_ok=True)
            sys.stderr.write(f"   {remote_path}  ->  {rel}\n")
            
            try:
                res = conn.get_file(remote_path, local_path)
                if res == 0:
                    downloaded += 1
                else:
                    failed += 1
                    sys.stderr.write(f"   Failed: {remote_path} (Backend error)\n")
            except Exception as e:
                failed += 1
                sys.stderr.write(f"   Failed: {remote_path}: {e}\n")
                continue
    finally:
        if conn:
            conn.close()

    sys.stderr.write("-" * 50 + "\n")
    sys.stderr.write(f"   Download complete: {downloaded} downloaded, {skipped} skipped, {failed} failed.\n")
    if failed:
        sys.exit(1)


# ----------------------------
# Command: kick / hard_reset
# ----------------------------

def cmd_kick(python_exe, port):
    """Wake up a device using hardware toggles and interrupts."""
    print(f" Attempting to wake up device on {port}...", file=sys.stderr)
    _serial_pre_interrupt(python_exe, port, hard=True)
    print("✅ Kick complete.", file=sys.stderr)
    sys.exit(0)


def cmd_hard_reset(python_exe, port):
    """Force a reboot using hardware toggles and soft commands."""
    sys.stderr.write(f"   Performing hard reset on {port}...\n")
    
    # Never kill another process to reset a board; report a busy port.
    # Explicit reset still needs exclusive serial ownership.
    import serial
    import time
    
    try:
        s = serial.Serial(None, 115200, timeout=0.1)
        s.port = port
        s.dtr = False
        s.rts = False
        
        try:
            s.open()
        except Exception as exc:
            raise RuntimeError(f'Port {port} is busy; close the other owner and retry') from exc

        # Send Ctrl+C first to interrupt any currently running script
        sys.stderr.write(f" [RESET] Sending Ctrl+C to interrupt on {port}...\n")
        s.write(b'\r\x03\x03')
        time.sleep(0.1)

        # Hardware Reset Sequence (ESP32/ESP8266 logic)
        sys.stderr.write(f" [RESET] Toggling RTS/DTR lines (hardware reset)...\n")
        s.setRTS(True)
        s.setDTR(False)
        time.sleep(0.1)
        s.setRTS(False)  # Release reset
        time.sleep(0.5)  # Wait for boot

        try:
            # Send Ctrl+D (soft reset binary command)
            sys.stderr.write(f" [RESET] Sending Ctrl+D soft reset command...\n")
            s.write(b'\r\x04')
            time.sleep(0.5)

            # Send Ctrl+C after reset to stop the bootloader/REPL from running main.py again
            s.write(b'\r\x03\x03')
            time.sleep(0.1)
        except Exception:
            # Ignore write/permission errors if the port disconnected/reset successfully
            pass

        try:
            s.close()
        except Exception:
            pass
        sys.stderr.write("   Reset signal sent.\n")
    except Exception as e:
        sys.stderr.write(f" [ERROR] Hard reset failed: {e}\n")
        sys.exit(1)
        
    sys.exit(0)


# ----------------------------
# Command: shell
# ----------------------------
def cmd_shell(python_exe, port):
    """Start an interactive Miniterem session via pure serial, without resetting the board."""
    print(f" [SYNC] Syncing with device for interactive shell...", file=sys.stderr)
    dtr_required = _serial_pre_interrupt(python_exe, port, hard=False)
    # 💡 Safety delay: Give Windows time to release the port after sync
    time.sleep(0.5)
    
    print(f" [SUCCESS] Connected to MicroPython at {port}")
    print("Use Ctrl-] or Ctrl-x to exit this shell. If '>>>' is not visible, press Enter.")
    
    # Custom pyserial shell with DEL->BS translation so Backspace works on
    # Windows. Exit with Ctrl-] or Ctrl-X.
    import serial as _ser
    import threading
    try:
        if _is_tcp_port(port):
            host, port_num = _parse_tcp_port(port)
            s = SocketSerialAdapter(host, port_num, timeout=0.05)
            s.open()
        else:
            s = _ser.Serial(port, 115200, timeout=0.05,
                            dsrdtr=False, rtscts=False)
            s.dtr = True
            s.rts = True
    except Exception as e:
        print(f" [ERROR] Cannot open {port}: {e}", file=sys.stderr)
        sys.exit(1)

    stop = threading.Event()

    def reader():
        while not stop.is_set():
            try:
                data = s.read(256)
            except Exception:
                break
            if data:
                try:
                    sys.stdout.buffer.write(data)
                    sys.stdout.buffer.flush()
                except Exception:
                    break

    t = threading.Thread(target=reader, daemon=True)
    t.start()

    # Drain anything VS Code's Python extension auto-types into our pty
    # (e.g. the venv activate path). We swallow the first ~700ms of stdin
    # so it never reaches the device's REPL.
    _drain_until = time.time() + 0.7
    if os.name == 'nt':
        try:
            import msvcrt as _m0
            while time.time() < _drain_until:
                if _m0.kbhit():
                    _m0.getch()
                else:
                    time.sleep(0.02)
        except Exception:
            pass
    else:
        try:
            import select as _sel
            while time.time() < _drain_until:
                r, _, _ = _sel.select([sys.stdin], [], [], 0.05)
                if r:
                    os.read(sys.stdin.fileno(), 4096)
        except Exception:
            pass

    # Try to put stdin in raw mode so keystrokes pass through byte-by-byte.
    # On Windows use msvcrt; on POSIX use termios+tty.
    try:
        if os.name == 'nt':
            import msvcrt
            while not stop.is_set():
                if msvcrt.kbhit():
                    ch = msvcrt.getch()
                    # Ctrl-] (0x1D) or Ctrl-X (0x18) -> exit
                    if ch in (b'\x1d', b'\x18'):
                        break
                    # DEL -> BS
                    if ch == b'\x7f':
                        ch = b'\x08'
                    # Windows arrow keys come as 0xE0 then a code; translate to ANSI
                    if ch in (b'\xe0', b'\x00'):
                        ch2 = msvcrt.getch()
                        m = {b'H': b'\x1b[A', b'P': b'\x1b[B',
                             b'M': b'\x1b[C', b'K': b'\x1b[D',
                             b'S': b'\x7f'}  # Delete key -> DEL for REPL
                        ch = m.get(ch2, b'')
                    try:
                        s.write(ch)
                    except Exception:
                        break
                else:
                    time.sleep(0.01)
        else:
            import termios, tty
            fd = sys.stdin.fileno()
            old = termios.tcgetattr(fd)
            try:
                tty.setraw(fd)
                while not stop.is_set():
                    ch = os.read(fd, 1)
                    if ch in (b'\x1d', b'\x18'):
                        break
                    if ch == b'\x7f':
                        ch = b'\x08'
                    s.write(ch)
            finally:
                termios.tcsetattr(fd, termios.TCSADRAIN, old)
    except KeyboardInterrupt:
        pass
    finally:
        stop.set()
        try: s.close()
        except: pass
    sys.exit(0)

# ----------------------------
# Command: ls
# ----------------------------

def cmd_ls(python_exe, port, path='/'):
    """List directory contents in a format compatible with `mpremote fs ls`."""
    if _is_ws_port(port):
        host, password = _parse_ws_port(port)
        conn = WebReplConnection(host, password)
        try:
            conn.connect()
            code = f"""
import os
try:
    for f in os.ilistdir({path!r}):
        size = f[3] if len(f)>3 else 0
        is_dir = (f[1] == 0x4000)
        name = f[0] + ('/' if is_dir else '')
        print('{{:10}} {{}}'.format(size, name))
except Exception as _e:
    import sys as _sys
    print('ls_error:' + str(_e), file=_sys.stderr)
"""
            conn.exec_code(code)
        except Exception as e:
            print(f"WebREPL ls failed: {e}", file=sys.stderr)
            sys.exit(1)
        finally:
            conn.close()
        sys.exit(0)

    # Serial
    conn = SerialConnection(port)
    try:
        conn.connect()
        # list_files calls exec_code internally
        rc, stdout, stderr = conn.list_files(path) # list_files uses exec_code(stream_stdout=True) by default, but we want it False
        output = stdout.decode('utf-8', errors='ignore').strip()
        
        # Parse the custom pipe-separated format: name|is_dir|size
        for line in output.splitlines():
            parts = line.strip().split('|')
            if len(parts) == 3:
                name, is_dir, size = parts[0], parts[1] == 'True', parts[2]
                print(f"{size:>10} {name}{'/' if is_dir else ''}")
        sys.exit(rc)
    except Exception as e:
        sys.stderr.write(f"❌ Pure serial ls failed: {e}\n")
        sys.stderr.flush()
        sys.exit(1)
    finally:
        conn.close()


# ----------------------------
# Command: cat
# ----------------------------
def cmd_cat(python_exe, port, remote_path):
    """Print file contents to stdout. Uses hex-encoded binary transfer for
    reliability (text-mode streaming was losing chunks on large files)."""
    # Read the file as binary, hex-encode on device, print one line.
    # Host decodes hex → bytes → decode utf-8.
    code = f"""
import binascii as _b, sys as _s, time as _t
try:
    _f = open({remote_path!r}, 'rb')
    _d = _f.read()
    _f.close()
    print('<<HEXLEN:%d>>' % len(_d))
    print('<<HEXSTART>>')
    _h = _b.hexlify(_d).decode()
    for _i in range(0, len(_h), 128):
        _s.stdout.write(_h[_i:_i+128])
        _s.stdout.write('\\n')
        _t.sleep_ms(3)
    print('<<HEXEND>>')
except Exception as _e:
    print('CAT_ERR:'+str(_e), file=_s.stderr)
"""

    def _decode_and_print(stdout_bytes):
        try:
            import re as _re
            text = stdout_bytes.decode('utf-8', errors='replace')
            lm = _re.search(r'<<HEXLEN:(\d+)>>', text)
            if not lm:
                sys.stderr.write('cat: no HEXLEN marker. Got stdout:\n')
                sys.stderr.write(text[:2000] + '\n')
                return 1
            expected = int(lm.group(1))
            a = text.find('<<HEXSTART>>')
            if a < 0:
                sys.stderr.write('cat: no HEXSTART. Got stdout:\n')
                sys.stderr.write(text[:2000] + '\n')
                return 1
            need = expected * 2
            got = []
            for c in text[a + len('<<HEXSTART>>'):]:
                if c in '0123456789abcdefABCDEF':
                    got.append(c)
                    if len(got) == need:
                        break
            if len(got) != need:
                sys.stderr.write(f'cat: got {len(got)} hex chars, expected {need}\n')
                return 1
            sys.stdout.buffer.write(bytes.fromhex(''.join(got)))
            sys.stdout.buffer.flush()
            return 0
        except Exception as _e:
            sys.stderr.write(f'cat: {_e}\n')
            return 1

    if _is_ws_port(port):
        host, password = _parse_ws_port(port)
        conn = WebReplConnection(host, password)
        try:
            conn.connect()
            rc, stdout, stderr = conn.exec_code(code, stream_stdout=False)
        except Exception as e:
            print(f"WebREPL cat failed: {e}", file=sys.stderr)
            sys.exit(1)
        finally:
            conn.close()
        sys.exit(_decode_and_print(stdout))

    # Serial
    conn = SerialConnection(port)
    try:
        conn.connect()
        rc, stdout, stderr = conn.exec_code(code, stream_stdout=False)
    except Exception as e:
        sys.stderr.write(f"   Serial cat failed: {e}\n")
        sys.exit(1)
    finally:
        conn.close()
    sys.exit(_decode_and_print(stdout))


# ----------------------------
# Command: rm
# ----------------------------
def cmd_rm(python_exe, port, remote_path, recursive=False):
    """Remove a file or folder from the device. Handles serial and WebREPL."""
    if recursive:
        code = f"""
import os as _os
def _rm(p):
    try:
        for e in _os.listdir(p):
            _rm(p + '/' + e)
        _os.rmdir(p)
    except OSError:
        _os.remove(p)
_rm({remote_path!r})
print('ok')
"""
    else:
        code = f"import os; os.remove({remote_path!r}); print('ok')"

    if _is_ws_port(port):
        host, password = _parse_ws_port(port)
        conn = WebReplConnection(host, password)
        try:
            conn.connect()
            conn.exec_code(code)
        except Exception as e:
            print(f"WebREPL rm failed: {e}", file=sys.stderr)
            sys.exit(1)
        finally:
            conn.close()
        sys.exit(0)

    # Serial
    conn = SerialConnection(port)
    try:
        conn.connect()
        conn.exec_code(code)
    except Exception as e:
        print(f"Serial rm failed: {e}", file=sys.stderr)
        sys.exit(1)
    finally:
        conn.close()
    sys.exit(0)


# ----------------------------
# Command: mv
# ----------------------------
def cmd_mv(python_exe, port, src_path, dest_path):
    """Move/rename a file on the device. Handles serial and WebREPL."""
    code = f"import os; os.rename({src_path!r}, {dest_path!r}); print('ok')"
    if _is_ws_port(port):
        host, password = _parse_ws_port(port)
        conn = WebReplConnection(host, password)
        try:
            conn.connect()
            conn.exec_code(code)
        except Exception as e:
            print(f"WebREPL mv failed: {e}", file=sys.stderr)
            sys.exit(1)
        finally:
            conn.close()
        sys.exit(0)

    # Serial
    conn = SerialConnection(port)
    try:
        conn.connect()
        conn.exec_code(code)
    except Exception as e:
        print(f"Serial mv failed: {e}", file=sys.stderr)
        sys.exit(1)
    finally:
        conn.close()
    sys.exit(0)


# ----------------------------
# Command: exec
# ----------------------------
def cmd_exec(python_exe, port, code):
    if not code.strip():
        print("❌ No code to execute", file=sys.stderr)
        sys.exit(1)

    print(
        f"⚡ Executing: {code[:50]}{'...' if len(code) > 50 else ''}", file=sys.stderr)

    if _is_ws_port(port):
        host, password = _parse_ws_port(port)
        conn = WebReplConnection(host, password)
        try:
            conn.connect()
            rc = conn.exec_code(code)
        except ConnectionError as e:
            print(f"❌ WebREPL connection failed: {e}", file=sys.stderr)
            rc = 1
        finally:
            conn.close()
        sys.exit(rc)

    # Serial path: use robust SerialConnection
    conn = SerialConnection(port)
    try:
        conn.connect()
        rc, stdout, stderr = conn.exec_code(code)
        sys.exit(rc)
    except Exception as e:
        print(f"❌ Pure serial execution failed: {e}", file=sys.stderr)
        sys.exit(1)
    finally:
        conn.close()
    sys.exit(0)

# ----------------------------
# CLI
# ----------------------------


def main():
    parser = argparse.ArgumentParser(
        description="MicroPython IDE Backend (uses mpremote mount + run)"
    )
    parser.add_argument('--python', required=True,
                        help='Path to venv Python executable')
    parser.add_argument('--verbose', action='store_true',
                        help='Enable verbose lock logging')

    subparsers = parser.add_subparsers(
        dest='command', required=True, help='Available commands')

    # Run: mount folder and run file (full path)
    run_p = subparsers.add_parser(
        'run', help='Mount folder and run a file by full path')
    run_p.add_argument('--port', required=True,
                       help='Serial port (e.g., COM9)')
    run_p.add_argument('--file', required=True,
                       help='Full path to the .py file to run')
    run_p.add_argument(
        '--folder', help='Folder to mount (default: parent of file)')

    # Run MCU: send file directly to device and run (no mount)
    run_mcu_p = subparsers.add_parser(
        'run_mcu', help='Run a file directly on the MCU (mpremote run, no mount)')
    run_mcu_p.add_argument('--port', required=True,
                           help='Serial port (e.g., COM9)')
    run_mcu_p.add_argument('--file', required=True,
                           help='Full path to the .py file to run')
    run_mcu_p.add_argument('--reset', action='store_true',
                           help='Trigger soft reset (Ctrl-D) before running')
    run_mcu_p.add_argument('--quiet', action='store_true',
                           help='Suppress UI header')

    # Upload
    upload_p = subparsers.add_parser(
        'upload', help='Upload a file or folder to the device')
    upload_p.add_argument('--port', required=True,
                          help='Serial port (e.g., COM9)')
    upload_p.add_argument('--source', required=True,
                          help='Local file or folder to upload')
    upload_p.add_argument('--dest', default='/',
                          help='Remote destination path (default: /)')
    upload_p.add_argument('--overwrite', action='store_true',
                          help='Overwrite existing files without prompting')
    upload_p.add_argument('--webrepl-raw', action='store_true',
                          help='Explicit verified raw upload instead of binary WebREPL upload')

    # Download
    dl_p = subparsers.add_parser(
        'download', help='Download all files from device to local folder')
    dl_p.add_argument('--port', required=True,
                      help='Serial port or ws: address')
    dl_p.add_argument('--dest', required=True,
                      help='Local destination folder (e.g. main/)')
    dl_p.add_argument('--overwrite', action='store_true',
                      help='Overwrite all existing local files')
    dl_p.add_argument('--skip', action='store_true',
                      help='Skip files that already exist locally')
    dl_p.add_argument('--rename', action='store_true',
                      help='Keep both by renaming the incoming file')
    dl_p.add_argument('--overwrite-files', default='',
                      help='Pipe-separated list of specific files to overwrite')

    # Mkdir
    mkdir_p = subparsers.add_parser(
        'mkdir', help='Create a directory on the device')
    mkdir_p.add_argument('--port', required=True, help='Serial port')
    mkdir_p.add_argument('--path', required=True, help='Directory path')

    # Rename
    rename_p = subparsers.add_parser(
        'rename', help='Rename a file or directory on the device')
    rename_p.add_argument('--port', required=True, help='Serial port')
    rename_p.add_argument('--src', required=True, help='Source path')
    rename_p.add_argument('--dest', required=True, help='Destination path')

    # Exec
    exec_p = subparsers.add_parser('exec', help='Execute code on device')
    exec_p.add_argument('--port', required=True,
                        help='Serial port (e.g., COM9)')
    exec_p.add_argument('--code', required=True, help='Code to execute')

    # ls
    ls_p = subparsers.add_parser('ls', help='List files on device')
    ls_p.add_argument('--port', required=True)
    ls_p.add_argument('--path', default='/')

    # cat
    cat_p = subparsers.add_parser(
        'cat', help='Print file contents from device')
    cat_p.add_argument('--port', required=True)
    cat_p.add_argument('--path', required=True,
                       help='Remote file path (e.g. /main.py)')

    # rm
    rm_p = subparsers.add_parser(
        'rm', help='Remove a file or folder from device')
    rm_p.add_argument('--port', required=True)
    rm_p.add_argument('--path', required=True, help='Remote path to remove')
    rm_p.add_argument('--recursive', action='store_true',
                      help='Remove folder recursively')

    # mv
    mv_p = subparsers.add_parser('mv', help='Move/rename a file on device')
    mv_p.add_argument('--port', required=True)
    mv_p.add_argument('--src', required=True, help='Source path on device')
    mv_p.add_argument('--dest', required=True,
                      help='Destination path on device')

    # Mount
    mount_p = subparsers.add_parser('mount', help='Mount folder only')
    mount_p.add_argument('--port', required=True)
    mount_p.add_argument('--folder', required=True)

    # shell
    shell_p = subparsers.add_parser('shell', help='Run interactive shell using native miniterm')
    shell_p.add_argument('--port', required=True)

    # Unmount
    unmount_p = subparsers.add_parser('unmount', help='Unmount /remote')
    unmount_p.add_argument('--port', required=True)

    # Kick
    kick_p = subparsers.add_parser(
        'kick', help='Wake up a device using hardware reset lines')
    kick_p.add_argument('--port', required=True)

    # Hard reset
    hr_p = subparsers.add_parser(
        'hard_reset', help='Force hardware reset and software reboot')
    hr_p.add_argument('--port', required=True)

    # mip
    mip_p = subparsers.add_parser('mip', help='Install package via on-device mip')
    mip_p.add_argument('--port', required=True)
    mip_p.add_argument('--package', required=True, help='Package name')
    mip_p.add_argument('--index', help='Optional index URL')
    mip_p.add_argument('--dest', default='/lib', help='Target directory on device')
    mip_p.add_argument('--expected-device-id', help='SHA-256 of the backed-up MCU identity')

    args = parser.parse_args()
    try:
        _take_webrepl_credential(getattr(args, "port", None))
    except ValueError:
        print("WebREPL credential endpoint mismatch", file=sys.stderr)
        sys.exit(1)

    global g_verbose
    g_verbose = getattr(args, 'verbose', False)

    # Cooperate with the extension's serial ownership. Never terminate another
    # process or overwrite a live lock file (particularly the VS Code host).
    if hasattr(args, 'port') and args.port:
        port = args.port.split(',', 1)[0] if _is_ws_port(args.port) else args.port
        lock_path = _get_lock_path(port)
        owned_by_parent = False
        claimed_lock = False
        try:
            if os.environ.get("MPS_SERIAL_HANDOFF") and not os.path.exists(lock_path):
                raise RuntimeError("Studio serial reservation disappeared before backend startup.")
            if os.path.exists(lock_path):
                with open(lock_path, 'r', encoding='utf-8') as lock_file:
                    owner_text = lock_file.read().strip()
                parts = owner_text.split(':')
                previous_pid = int(parts[0])
                previous_role = parts[1] if len(parts) > 1 else 'unknown'
                owned_by_parent = _authorized_suspended_lock(port, owner_text)
                if (os.environ.get("MPS_SERIAL_HANDOFF") or _is_pid_running(previous_pid)) and not owned_by_parent:
                    raise RuntimeError(
                        f'Port {port} is already locked by PID {previous_pid} '
                        f'({previous_role}); close that serial owner first.'
                    )
                if not owned_by_parent:
                    # Only remove dead-owner locks, never an actively owned lock.
                    os.unlink(lock_path)

            if not owned_by_parent:
                fd = os.open(lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
                try:
                    os.write(fd, f'{os.getpid()}:cli_run'.encode('ascii'))
                finally:
                    os.close(fd)
                claimed_lock = True
        except (OSError, ValueError, RuntimeError) as exc:
            sys.stderr.write(f'[ERROR] Cannot claim serial port {port}: {exc}\n')
            sys.exit(1)

        if claimed_lock:
            import atexit

            def _release_lock_on_exit():
                try:
                    with open(lock_path, 'r', encoding='utf-8') as lock_file:
                        owner_text = lock_file.read().strip()
                    if owner_text == f'{os.getpid()}:cli_run':
                        os.unlink(lock_path)
                except OSError:
                    pass

            atexit.register(_release_lock_on_exit)

    # Dispatch
    if args.command == 'run':
        cmd_run(args.python, args.port, args.file, args.folder)
    elif args.command == 'run_mcu':
        # Default to no reset to prevent Windows USB re-enumeration crash.
        soft_reset = getattr(args, 'reset', False)
        cmd_run_mcu(args.python, args.port, args.file, 
                    soft_reset=soft_reset, quiet=args.quiet)
    elif args.command == 'mount':
        cmd_mount(args.python, args.port, args.folder)
    elif args.command == 'shell':
        cmd_shell(args.python, args.port)
    elif args.command == 'unmount':
        cmd_unmount(args.python, args.port)
    elif args.command == 'exec':
        cmd_exec(args.python, args.port, args.code)
    elif args.command == 'upload':
        cmd_upload(args.python, args.port, args.source,
                   args.dest, args.overwrite, webrepl_raw=args.webrepl_raw)
    elif args.command == 'download':
        owf = [f for f in args.overwrite_files.split(
            '|') if f] if args.overwrite_files else None
        cmd_download(args.python, args.port, args.dest,
                     args.overwrite, args.skip, args.rename, owf)
    elif args.command == 'ls':
        cmd_ls(args.python, args.port, args.path)
    elif args.command == 'cat':
        cmd_cat(args.python, args.port, args.path)
    elif args.command == 'rm':
        cmd_rm(args.python, args.port, args.path, args.recursive)
    elif args.command == 'mv':
        cmd_mv(args.python, args.port, args.src, args.dest)
    elif args.command == 'kick':
        cmd_kick(args.python, args.port)
    elif args.command == 'hard_reset':
        cmd_hard_reset(args.python, args.port)
    elif args.command == 'mip':
        try:
            cmd_mip(args.python, args.port, args.package, args.index, args.dest, args.expected_device_id)
        except KeyboardInterrupt:
            print("Package installation interrupted; inspect device files before retrying.", file=sys.stderr)
            sys.exit(1)
    elif args.command == 'mkdir':
        cmd_mkdir(args.python, args.port, args.path)
    elif args.command == 'rename':
        cmd_rename(args.python, args.port, args.src, args.dest)


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        import sys
        print("\n\n [INFO] Script manually interrupted. Exiting cleanly.", file=sys.stderr)
        sys.exit(0)
