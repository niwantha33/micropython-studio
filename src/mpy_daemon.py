import sys
import json
import time
import serial
import threading
import struct
import os
import tempfile
import queue
from typing import Optional, Tuple

def _is_pid_running(pid: int) -> bool:
    if pid <= 0: return False
    try:
        if os.name == 'nt':
            import ctypes
            PROCESS_QUERY_INFORMATION = 0x0400
            process_handle = ctypes.windll.kernel32.OpenProcess(PROCESS_QUERY_INFORMATION, False, pid)
            if process_handle:
                ctypes.windll.kernel32.CloseHandle(process_handle)
                return True
            return False
        else:
            os.kill(pid, 0)
            return True
    except:
        return False

g_verbose = False

def log_to_file(msg: str):
    pass

def _get_lock_path(port: str) -> str:
    safe_port = port.replace("\\", "_").replace("/", "_").replace(":", "_")
    lock_name = f"mps_lock_{safe_port}.lock"
    return os.path.join(tempfile.gettempdir(), lock_name)

def _acquire_lock(port: str) -> bool:
    lock_path = _get_lock_path(port)
    pid = os.getpid()
    log_to_file(f"Trying to acquire lock for port {port} at {lock_path}")
    if g_verbose:
        sys.stderr.write(f"[LOCK] PID {pid}: Trying to acquire lock for port {port} at {lock_path}\n")
    try:
        fd = os.open(lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        os.write(fd, f"{pid}:daemon".encode())
        os.close(fd)
        log_to_file(f"Acquired lock for port {port}")
        if g_verbose:
            sys.stderr.write(f"[LOCK] PID {pid}: Acquired lock for port {port}\n")
        return True
    except FileExistsError:
        try:
            with open(lock_path, 'r') as f:
                content = f.read().strip()
                parts = content.split(':')
                old_pid = int(parts[0])
                owner = parts[1] if len(parts) > 1 else "unknown"
            log_to_file(f"Port {port} is locked by PID {old_pid} ({owner})")
            if g_verbose:
                sys.stderr.write(f"[LOCK] PID {pid}: Port {port} is locked by PID {old_pid} ({owner})\n")
            is_parent = False
            try:
                if hasattr(os, 'getppid') and old_pid == os.getppid():
                    is_parent = True
            except:
                pass

            if not _is_pid_running(old_pid) or (owner == "suspended_lock" and is_parent):
                log_to_file(f"PID {old_pid} ({owner}) is stale or parent suspended_lock, removing lock file")
                if g_verbose:
                    sys.stderr.write(f"[LOCK] PID {pid}: PID {old_pid} ({owner}) is stale or parent suspended_lock, removing lock file\n")
                try: os.remove(lock_path)
                except: pass
                # Try one more time after removing stale lock
                fd = os.open(lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                os.write(fd, f"{pid}:daemon".encode())
                os.close(fd)
                log_to_file(f"Acquired lock after removing stale lock")
                if g_verbose:
                    sys.stderr.write(f"[LOCK] PID {pid}: Acquired lock after removing stale lock\n")
                return True
        except Exception as err:
            log_to_file(f"Error reading lock: {err}")
            if g_verbose:
                sys.stderr.write(f"[LOCK] PID {pid}: Error reading lock: {err}\n")
            pass
    return False

def _release_lock(port: str):
    lock_path = _get_lock_path(port)
    pid = os.getpid()
    log_to_file(f"Releasing lock for port {port}")
    if g_verbose:
        sys.stderr.write(f"[LOCK] PID {pid}: Releasing lock for port {port}\n")
    try:
        if os.path.exists(lock_path):
            with open(lock_path, 'r') as f:
                owner = f.read().strip()
            # Never remove another daemon's or the parent extension's lock.
            if owner != f"{pid}:daemon":
                return
            os.remove(lock_path)
            log_to_file("Lock released successfully")
            if g_verbose:
                sys.stderr.write(f"[LOCK] PID {pid}: Lock released successfully\n")
    except Exception as err:
        log_to_file(f"Error releasing lock: {err}")
        if g_verbose:
            sys.stderr.write(f"[LOCK] PID {pid}: Error releasing lock: {err}\n")
        pass

def _native_usb_jtag(port):
    """Espressif's integrated USB Serial/JTAG controller (not USB-UART bridges)."""
    try:
        from serial.tools import list_ports
        return any(info.device.casefold() == port.casefold()
                   and info.vid == 0x303A and info.pid == 0x1001
                   for info in list_ports.comports())
    except (ImportError, OSError, AttributeError):
        return False


def _usb_identity(port):
    """Only resume the original USB interface on its original port."""
    try:
        from serial.tools import list_ports
        devices = list(list_ports.comports())
        rows = [row for row in devices if os.path.normcase(row.device) == os.path.normcase(port)]
        if len(rows) != 1:
            return None
        row = rows[0]
        serial_id = (row.serial_number or "").strip()
        if not row.vid or not row.pid or not serial_id.strip("0") or serial_id.lower() == "none":
            return None
        identity = (row.vid, row.pid, serial_id, row.location, row.interface)
        if any(other is not row and (other.vid, other.pid, (other.serial_number or "").strip(),
               other.location, other.interface) == identity for other in devices):
            return None
        return identity
    except (ImportError, OSError, AttributeError, ValueError):
        return None


class MpyDaemon:
    def __init__(self, port: str, baudrate: int = 115200, shared_serial=False):
        self.port = port
        self.is_simulator = port == "tcp:127.0.0.1:4444"
        self.baudrate = baudrate
        self.shared_serial = shared_serial is True
        self._connected_identity = None
        self.native_usb_jtag = _native_usb_jtag(port)
        self.mux = None
        self._mux_debug_stop = threading.Event()
        self._mux_debug_thread = None
        self._mux_debug_stats = {"lock": threading.Lock(), "received_bytes": 0,
                                 "discarded_bytes": 0, "frame_bytes": 0}
        self.serial: Optional[serial.Serial] = None
        self.running = False
        self.in_raw_repl = False
        self.suspended = False
        self._read_buf = b""
        # Reconnect can be requested from a normal terminal write while
        # holding this lock. Raw execution intentionally does NOT reconnect.
        self._lock = threading.RLock()
        # Serialize physical REPL writes separately from long raw operations.
        # Explicit Stop must never wait for a running program's raw lock.
        self._tx_lock = threading.RLock()
        self._state_lock = threading.Lock()
        self._event_lock = threading.Lock()
        # A foreground MCU program runs on its own worker. The main stdin
        # reader must stay responsive to Ctrl+C and port-state commands.
        self._foreground_active = False
        self._foreground_executing = False
        self._foreground_interrupt = False
        self._foreground_thread = None
        self._foreground_fault = None
        self._raw_uploading = False
        self._raw_payload_open = False
        self._cancel_upload = threading.Event()
        self._stop_generation = 0

        # New RX queue & lock
        self._rx_queue = bytearray()
        self._rx_lock = threading.Lock()
        
        # Terminal input buffering
        self._terminal_input_buffer = b""
        self._input_buffer_limit = 4096

    def _rx_loop(self):
        while self.running:
            if self.suspended or not self.serial or not self.serial.is_open:
                time.sleep(0.05)
                continue
            try:
                if self.serial.in_waiting > 0:
                    data = self.serial.read(self.serial.in_waiting)
                    if data:
                        with self._rx_lock:
                            if self.shared_serial and len(self._rx_queue) + len(data) > 65536:
                                raise OSError("shared REPL daemon receive queue overflow")
                            self._rx_queue.extend(data)
                else:
                    time.sleep(0.002)
            except Exception as e:
                if self.shared_serial:
                    if self.mux:
                        self.mux._fault(e)
                    return
                if not self.suspended:
                    err_str = str(e)
                    with self._state_lock:
                        foreground = self._foreground_active
                        if foreground:
                            self._foreground_fault = err_str
                    if foreground:
                        # Never silently reconnect/reset the transport while
                        # a foreground raw program is executing. Its worker
                        # will fail cleanly and release the port on exit.
                        time.sleep(0.05)
                        continue
                    if self.running and not self.in_raw_repl:
                        self._try_reconnect()
                        continue
                    time.sleep(0.1)

    def _rx_read(self, n: int, timeout: float = 0.0) -> bytes:
        start = time.time()
        while True:
            with self._rx_lock:
                if len(self._rx_queue) >= n:
                    res = bytes(self._rx_queue[:n])
                    del self._rx_queue[:n]
                    return res
                elif len(self._rx_queue) > 0 and timeout == 0:
                    res = bytes(self._rx_queue)
                    self._rx_queue.clear()
                    return res
            
            if timeout <= 0 or (time.time() - start) >= timeout:
                break
            time.sleep(0.001)
        
        with self._rx_lock:
            if self._rx_queue:
                res = bytes(self._rx_queue[:n])
                del self._rx_queue[:n]
                return res
        return b""

    def _write_serial(self, data):
        with self._tx_lock:
            return self.serial.write(data)

    def _paced_serial_write(self, data: bytes):
        if not self.serial or not self.serial.is_open:
            return
        chunk_size = 64
        for i in range(0, len(data), chunk_size):
            chunk = data[i:i + chunk_size]
            try:
                self._write_serial(chunk)
            except OSError:
                # A partial write may already have executed. Never replay it.
                if self.running and not self.in_raw_repl and not self._foreground_active:
                    self._try_reconnect()
                raise
            if len(data) > chunk_size:
                time.sleep(0.002)

    def _flush_terminal_input(self):
        if self._terminal_input_buffer and not self.in_raw_repl and not self.suspended and self.serial and self.serial.is_open:
            try:
                pending, self._terminal_input_buffer = self._terminal_input_buffer, b""
                self._paced_serial_write(pending)
            except Exception as e:
                self.send_event("error", {"message": f"Buffered write error: {e}"})

    def _open_passive_serial(self):
        """Do not pulse reset lines on native Espressif USB or shared serial."""
        if self.is_simulator:
            self.serial.open()
            return
        self.serial.dtr = False
        self.serial.rts = False
        self.serial.open()
        if not self.shared_serial and not self.native_usb_jtag:
            # Preserve the legacy profile on ordinary UART/CDC adapters.
            try:
                self.serial.dtr = True
                self.serial.rts = True
            except Exception as error:
                if g_verbose:
                    sys.stderr.write(f"[DAEMON] Failed to configure legacy modem lines: {error}\n")

    def _initial_idle_repl(self, timeout=2.0):
        """Interrupt startup code and prove a live friendly REPL without reset.

        The sole reader owns the port until connect completes. A serial read
        may contain several responses, or only part of one. A prompt by itself
        is not proof: application output can look exactly like a REPL prompt.
        """
        def await_marker(marker, stage):
            deadline = time.monotonic() + timeout
            received = b""
            count = 0
            while time.monotonic() < deadline:
                chunk = self.serial.read(min(4096, max(1, self.serial.in_waiting)))
                if chunk:
                    count += len(chunk)
                    received += chunk
                    index = received.find(marker)
                    if index >= 0:
                        if g_verbose:
                            sys.stderr.write(f"[REPL] {stage}: confirmed ({count} bytes)\n")
                        return received[index + len(marker):]
                    # Keep only enough history to match a split delimiter.
                    received = received[-max(1, len(marker) - 1):]
                else:
                    time.sleep(0.005)
            if g_verbose:
                sys.stderr.write(f"[REPL] {stage}: timeout ({count} bytes)\n")
            raise TimeoutError(f"MCU did not return to idle REPL ({stage}, {count} bytes received); check running code or debugger pause")

        def interrupt_and_enter_raw():
            self._write_serial(b'\x03')
            time.sleep(0.05)
            self._write_serial(b'\x03')
            # The native USB controller may still be delivering the interrupt
            # and prompt. Match the backend's longer settling interval.
            time.sleep(0.2 if self.native_usb_jtag else 0.05)
            self._write_serial(b'\r\x01')
            await_marker(b'raw REPL; CTRL-B to exit\r\n>', 'raw entry')

        self.serial.reset_input_buffer()
        try:
            interrupt_and_enter_raw()
        except TimeoutError:
            if not self.native_usb_jtag or self.shared_serial:
                raise
            # USB Serial/JTAG can already be in raw mode after an interrupted
            # session. Try the friendly-mode transition once; never send EOT
            # or reset the board. Keep the original COM owner throughout.
            self._write_serial(b'\r\x02')
            time.sleep(0.1)
            self.serial.reset_input_buffer()
            interrupt_and_enter_raw()

        self._write_serial(b'\r\x02')
        await_marker(b'>>> ', 'friendly entry')
        # The random token is split in the input expression, so even an echoed
        # command cannot match the expected output line. No imports, writes,
        # soft resets, or changes to persistent MCU state are needed.
        token = "MPS_" + os.urandom(12).hex()
        mid = len(token) // 2
        command = ("print(" + repr(token[:mid]) + "+" + repr(token[mid:]) + ")\r").encode("ascii")
        self._write_serial(command)
        return await_marker(b'\r\n' + token.encode("ascii") + b'\r\n>>> ', 'live REPL proof')

    def connect(self):
        self._read_buf = b""
        self._rx_queue = bytearray()
        if not _acquire_lock(self.port):
            self.send_event("error", {"message": f"Port {self.port} is in use by another owner. Close its serial connection first."})
            sys.exit(1)
        try:
            # We explicitly disable DTR/RTS on connect to avoid unwanted reset
            if self.is_simulator:
                if self.shared_serial:
                    raise ValueError("Simulator does not support shared USB debugging")
                from simulatorSerial import SimulatorSerial
                self.serial = SimulatorSerial()
            else:
                if self.port.lower().startswith("tcp:"):
                    raise ValueError("Only the Studio simulator loopback port is supported")
                self.serial = serial.Serial()
                self.serial.port = self.port
            self.serial.baudrate = self.baudrate
            self.serial.timeout = 0.1
            self.serial.write_timeout = 1.0
            self.serial.exclusive = True
            
            self._connected_identity = None if self.is_simulator else _usb_identity(self.port)
            self._open_passive_serial()
            initial_tail = self._initial_idle_repl() or b""

            if self.shared_serial:
                from serial_mux_manager import SharedSerial
                from dbg_bridge import reader_loop
                self.mux = SharedSerial(self.serial, on_fault=self._mux_fault)
                self.mux.activate(confirm_idle=True)
                self.serial = self.mux.repl
                self._mux_debug_thread = threading.Thread(
                    target=reader_loop, args=(self.mux.debug, self._mux_debug_stop,
                        self._mux_debug_stats, self._mux_debug_event), daemon=True)
                self._mux_debug_thread.start()
            self.running = True
            self.send_event("connected", {"port": self.port, "daemon_pid": os.getpid(), **({"shared_serial": True} if self.shared_serial else {})})
            
            # Expose the already observed prompt after the connection event.
            import base64
            self.send_event("terminal_data", {"data": base64.b64encode(b"\r\n>>> " + initial_tail).decode("ascii")})
            # Start background RX thread and read loop
            threading.Thread(target=self._rx_loop, daemon=True).start()
            threading.Thread(target=self._read_loop, daemon=True).start()
        except serial.SerialException as e:
            self._close_failed_initial_connection()
            if "PermissionError" in str(e) or "Access is denied" in str(e):
                self.send_event("error", {"message": f"Port {self.port} is BUSY! Please close any other terminal, VS Code shell, or program (like Thonny/Putty) using it, then try again."})
            else:
                self.send_event("error", {"message": f"Serial error: {e}"})
            sys.exit(1)
        except Exception as e:
            self._close_failed_initial_connection()
            self.send_event("error", {"message": f"Connection not ready: {e}"})
            sys.exit(1)

    def _close_failed_initial_connection(self):
        try:
            if self.serial:
                self.serial.close()
        finally:
            _release_lock(self.port)

    def _mux_fault(self, message):
        with self._state_lock:
            self._foreground_fault = message
        self._mux_debug_stop.set()
        self.send_event("transport_lost", {"message": message, "hardware_reset_required": True})

    def _mux_debug_event(self, **event):
        self.send_event("debug_event", {"event": event})

    def mux_debug_command(self, cmd):
        """Independent of the REPL command worker, but shares its COM owner."""
        if not self.mux or not self.mux.active:
            raise OSError("shared debugger transport is not active")
        msg = cmd.get("command")
        if not isinstance(msg, dict):
            raise ValueError("missing debugger command")
        if msg.get("op") == "mux_snapshot":
            self._mux_debug_event(evt="mux_snapshot", snapshot=self.mux.snapshot())
        elif msg.get("op") == "stream_stats":
            with self._mux_debug_stats["lock"]:
                stats = {k: v for k, v in self._mux_debug_stats.items() if k != "lock"}
            self._mux_debug_event(evt="stream_stats", **stats)
        else:
            from dbg_bridge import encode_command
            self.mux.debug.write(encode_command(msg))
            self._mux_debug_event(evt="sent", op=msg.get("op"))

    def close_shared_serial(self):
        if self.mux:
            self._mux_debug_stop.set()
            self.mux.close()
            self.send_event("shared_serial_closed", {"snapshot": self.mux.snapshot()})
            if self._mux_debug_thread:
                self._mux_debug_thread.join(timeout=0.3)

    def send_event(self, type_: str, payload: dict):
        """Sends an event to the Node.js host over stdout."""
        msg = {"type": type_, **payload}
        # Worker, RX and command threads all send events. Never interleave
        # their JSON lines: a damaged event can make the terminal appear dead.
        with self._event_lock:
            sys.stdout.write(json.dumps(msg) + "\n")
            sys.stdout.flush()

    def _try_reconnect(self, retries=50, delay=0.1) -> bool:
        """Tries to reopen the serial port after a transient disconnect (e.g. USB CDC reboot)."""
        if self.shared_serial:
            return False
        if self.is_simulator:
            self.running = False
            self.send_event("transport_lost", {"message": "Simulator console disconnected. Restart the simulator or reopen Shell."})
            try:
                self.serial.close()
            except OSError:
                pass
            return False
        with self._lock:
            # RX recovery may have been queued before a suspend took the lock.
            # Never reopen a COM port after handing it to a backend process.
            if self.suspended or not self.running or self.in_raw_repl or self._foreground_active:
                return False
            # Reconnection is transport recovery, NOT permission to send Ctrl+C.
            self.send_event("usb_recovery_started", {})
            self._terminal_input_buffer = b""
            try:
                self.serial.close()
            except OSError:
                pass
            for _ in range(retries):
                if not self.running or self.suspended or not self._connected_identity:
                    break
                time.sleep(delay)
                detected = _usb_identity(self.port)
                if detected is None:
                    continue
                if detected != self._connected_identity:
                    break
                try:
                    self._open_passive_serial()
                except (serial.SerialException, OSError):
                    continue
                if _usb_identity(self.port) == self._connected_identity:
                    self.send_event("connected", {"port": self.port, "daemon_pid": os.getpid()})
                    return True
                self.serial.close()
                break
            self.send_event("error", {"message": f"Lost the USB connection to {self.port}. Check that the same board is still available, then reopen Shell."})
            self.running = False
            return False

    def _read_loop(self):
        import base64
        while self.running:
            try:
                if self.in_raw_repl or self.suspended:
                    time.sleep(0.01)
                    continue

                data = b""
                with self._rx_lock:
                    if self._rx_queue and not self.in_raw_repl and not self.suspended:
                        data = bytes(self._rx_queue)
                        self._rx_queue.clear()

                if data:
                    b64_data = base64.b64encode(data).decode('ascii')
                    self.send_event("terminal_data", {"data": b64_data})
                else:
                    time.sleep(0.01)
            except Exception as e:
                time.sleep(0.1)
        
        self.send_event("disconnected", {})

    def _read_until(self, ending: bytes, timeout: float = 5.0) -> bytes:
        start = time.time()
        while time.time() - start < timeout:
            if ending in self._read_buf:
                idx = self._read_buf.find(ending)
                res = self._read_buf[:idx + len(ending)]
                self._read_buf = self._read_buf[idx + len(ending):]
                return res
            
            with self._rx_lock:
                if self._rx_queue:
                    self._read_buf += bytes(self._rx_queue)
                    self._rx_queue.clear()
            time.sleep(0.005)
        
        buf = self._read_buf
        self._read_buf = b""
        raise TimeoutError(f"Timeout waiting for {ending!r}. Got: {buf!r}")

    def enter_raw_repl(self):
        # Interrupt
        self._write_serial(b'\r\x03\x03')
        time.sleep(0.1)
        
        # The RX worker is the sole reader for all serial profiles. Clear
        # stale buffered bytes, not the physical port from a second thread.
        with self._rx_lock:
            self._rx_queue.clear()
            self._read_buf = b""

        # Enter raw REPL
        self._write_serial(b'\r\x01')
        self._read_until(b'raw REPL; CTRL-B to exit\r\n>')

    def exit_raw_repl(self):
        self._write_serial(b'\r\x02')
        try:
            self._read_until(b'>>> ', timeout=2.0)
            return True
        except Exception as error:
            if self.shared_serial:
                self.mux._fault("Cannot recover friendly REPL: " + str(error))
                raise
            return False
        # The RX worker remains the only reader. Leave subsequent output
        # available for the terminal instead of discarding physical bytes.

    def _do_raw_paste(self, code: str):
        self._raw_uploading = True
        try:
            return self._upload_raw_paste(code)
        except Exception:
            if self._raw_payload_open:
                # Raw-paste still expects source bytes. Force a syntax error
                # before EOT so a partial user file is never executed.
                self._write_serial(b'\x03\x04')
                try:
                    self._read_until(b'>', timeout=1.0)
                except Exception:
                    pass
            raise
        finally:
            self._raw_uploading = False
            self._raw_payload_open = False

    def _check_upload(self, deadline):
        if self._cancel_upload.is_set():
            raise InterruptedError('MCU upload cancelled by Ctrl+C')
        if not self.running or not self.serial or not self.serial.is_open:
            raise OSError('Serial connection lost during MCU upload')
        if time.monotonic() >= deadline:
            raise TimeoutError('Raw-paste flow control stopped responding')

    def _upload_raw_paste(self, code: str):
        self._check_upload(time.monotonic() + 5.0)
        code_bytes = code.encode('utf-8')
        
        # Enter raw paste
        self._write_serial(b'\x05A\x01')
        resp = self._read_until(b'R\x01', timeout=2.0)
        
        # Next 2 bytes are window size
        window_size_bytes = self._read_buf
        self._read_buf = b""
        
        start_t = time.time()
        try:
            while len(window_size_bytes) < 2 and time.time() - start_t < 2.0:
                chunk = self._rx_read(2 - len(window_size_bytes), timeout=0.01)
                if chunk:
                    window_size_bytes += chunk
                else:
                    time.sleep(0.01)
            if len(window_size_bytes) < 2:
                raise TimeoutError("Timeout waiting for window size bytes")
            
            window_size = struct.unpack("<H", window_size_bytes[:2])[0]
            if window_size == 0:
                raise RuntimeError('Invalid zero raw-paste window')
            self._raw_payload_open = True
            # Preserve an initial credit coalesced with the window header.
            with self._rx_lock:
                self._rx_queue[:0] = window_size_bytes[2:]
            window_remain = window_size
            deadline = time.monotonic() + 5.0
 
            i = 0
            while i < len(code_bytes):
                self._check_upload(deadline)
                while window_remain == 0:
                    self._check_upload(deadline)
                    b = self._rx_read(1, timeout=0.01)
                    if b == b'\x01':
                        window_remain += window_size
                        deadline = time.monotonic() + 5.0
                    elif b == b'\x04':
                        self._paced_serial_write(b'\x04')
                        raise RuntimeError("Device aborted raw paste")
                    elif b == b'':
                        time.sleep(0.005)
                
                # Also drain any pending updates
                while True:
                    self._check_upload(deadline)
                    b = self._rx_read(1, timeout=0.0)
                    if b == b'\x01':
                        window_remain += window_size
                        deadline = time.monotonic() + 5.0
                    elif b == b'\x04':
                        self._paced_serial_write(b'\x04')
                        raise RuntimeError("Device aborted raw paste")
                    elif b == b'':
                        break
                
                chunk = code_bytes[i : min(i + window_remain, len(code_bytes))]
                self._paced_serial_write(chunk)
                window_remain -= len(chunk)
                i += len(chunk)
                deadline = time.monotonic() + 5.0
        finally:
            pass

        # Recheck cancellation after the last payload write: Stop can arrive
        # during that write, before EOT commits the source for execution.
        self._check_upload(deadline)
        # End of data
        self._paced_serial_write(b'\x04')
        self._raw_payload_open = False
        self._read_until(b'\x04')

    def exec_raw_paste(self, code: str, timeout: float = 5.0) -> Tuple[str, str]:
        self._do_raw_paste(code)

        # Execution output: <stdout>\x04<stderr>\x04>
        out_data = self._read_until(b'\x04', timeout=timeout)
        stdout = out_data[:-1].decode('utf-8', errors='replace')
        
        err_data = self._read_until(b'\x04')
        stderr = err_data[:-1].decode('utf-8', errors='replace')
        
        # Consume the final '>'
        self._read_until(b'>')

        return stdout, stderr

    def _stream_terminal_bytes(self, data: bytes):
        """Forward incremental stdout/stderr bytes without waiting for EOF."""
        if not data:
            return
        import base64
        self.send_event("terminal_data", {
            "data": base64.b64encode(data).decode("ascii")
        })

    def _stream_raw_execution(self):
        """Consume MicroPython raw REPL: stdout EOT, stderr EOT, prompt.

        The raw-paste handshake has already consumed its first OK EOT.
        Unlike exec_raw_paste(), this forwards each piece of output as soon
        as the RX thread receives it. It remains active for infinite loops
        until a user Ctrl+C actually interrupts target execution.
        """
        stage = 0
        while self.running:
            with self._state_lock:
                fault = self._foreground_fault
            if fault:
                raise OSError("Serial transport lost during MCU execution: " + fault)
            if not self.serial or not self.serial.is_open:
                raise OSError("REPL disconnected while MCU program was running")
            if self._read_buf:
                data = self._read_buf
                self._read_buf = b""
            else:
                data = self._rx_read(2048, timeout=0.04)
            if not data:
                continue
            index = 0
            while index < len(data):
                if stage >= 2:
                    if b">" in data[index:]:
                        return
                    # Final prompt is a protocol delimiter, not stdout.
                    break
                end = data.find(b"\x04", index)
                if end < 0:
                    self._stream_terminal_bytes(data[index:])
                    break
                self._stream_terminal_bytes(data[index:end])
                index = end + 1
                stage += 1
        raise OSError("Serial daemon stopped during MCU execution")

    def _run_foreground_worker(self, code: str, generation=None):
        if generation is None:
            generation = self._stop_generation
        failure = None
        started = False
        prompt_confirmed = False
        try:
            with self._lock:
                # This is an explicit Run action, not an implicit effect of
                # opening Shell. It may interrupt an already running script.
                self._paced_serial_write(b"\r\x02\r\x03")
                time.sleep(0.1)
                if generation != self._stop_generation:
                    raise InterruptedError('MCU Run cancelled by Stop')
                self.enter_raw_repl()
                if generation != self._stop_generation:
                    raise InterruptedError('MCU Run cancelled by Stop')
                self._do_raw_paste(code)
                with self._state_lock:
                    self._foreground_executing = True
                    pending_interrupt = self._foreground_interrupt
                self.send_event("terminal_run_started", {})
                started = True
                if pending_interrupt:
                    self._paced_serial_write(b"\x03")
                self._stream_raw_execution()
        except Exception as error:
            failure = str(error)
            self._stream_terminal_bytes(("\r\n[MCU Run] " + failure + "\r\n").encode("utf-8", errors="replace"))
        finally:
            # Never reset the target. Return the serial transport to the
            # friendly REPL for the existing terminal and file explorer.
            try:
                if self.serial and self.serial.is_open:
                    prompt_confirmed = self.exit_raw_repl() is True
                    if not prompt_confirmed and failure is None:
                        failure = "MCU friendly REPL prompt not confirmed"
                elif failure is None:
                    failure = "Serial session lost before REPL recovery"
            except Exception as error:
                if failure is None:
                    failure = str(error)
            with self._state_lock:
                self._foreground_executing = False
                self._foreground_active = False
                self._foreground_interrupt = False
                self._foreground_fault = None
                self.in_raw_repl = False
            self._flush_terminal_input()
            self.send_event("terminal_run_finished", {
                "success": started and failure is None,
                "prompt_confirmed": prompt_confirmed,
                "error": failure or ""
            })

    def process_command(self, cmd: dict):
        action = cmd.get("action")
        if self.shared_serial and action in ("suspend", "resume"):
            self.send_event("transition_error", {"action": action,
                "message": "Shared COM session cannot hand off the port; use logical REPL tools."})
            return
        generation = cmd.get('_stop_generation', self._stop_generation)
        if generation != self._stop_generation:
            if action == 'run_code':
                self.send_event('run_result', {'id': cmd.get('id'), 'success': False, 'error': 'Cancelled by Stop'})
            elif action == 'run_in_terminal':
                self.send_event('terminal_run_finished', {'success': False, 'error': 'Cancelled by Stop'})
            if action in ('terminal_input', 'run_code', 'run_in_terminal'):
                return
        if action in ('run_code', 'run_in_terminal'):
            self._cancel_upload.clear()
        
        if action == "terminal_input":
            import base64
            data = base64.b64decode(cmd["data"])
            with self._state_lock:
                foreground = self._foreground_active
                executing = self._foreground_executing
                if foreground and b"\x03" in data and not executing:
                    self._foreground_interrupt = True
            if foreground:
                # Control-C must bypass the long-running worker's serial lock.
                # Regular terminal input also remains interactive once code
                # is executing (for input() etc). During raw-paste upload,
                # only record the pending interrupt; don't corrupt payload.
                if executing and self.serial and self.serial.is_open:
                    try:
                        self._paced_serial_write(data)
                    except Exception as error:
                        self.send_event("error", {"message": "REPL input failed: " + str(error)})
                return
            with self._lock:
                if generation != self._stop_generation:
                    return
                if self.in_raw_repl or self.suspended or not self.serial or not self.serial.is_open:
                    if len(self._terminal_input_buffer) + len(data) <= self._input_buffer_limit:
                        self._terminal_input_buffer += data
                    else:
                        self.send_event("error", {"message": "REPL input buffer full; input was not sent"})
                else:
                    try:
                        self._paced_serial_write(data)
                    except Exception as error:
                        self.send_event("error", {"message": "Write error: " + str(error)})
        elif action == "run_code":
            req_id = cmd.get("id")
            code = cmd.get("code", "")
            with self._state_lock:
                foreground = self._foreground_active
            if foreground:
                self.send_event("run_result", {
                    "id": req_id, "success": False,
                    "error": "MCU program is running. Stop it with Ctrl+C before using raw REPL tools."
                })
                return

            with self._lock:
                self.in_raw_repl = True
                recovered = False
                try:
                    self.enter_raw_repl()
                    if generation != self._stop_generation:
                        raise InterruptedError('Device operation cancelled by Stop')
                    # Explicit bounded timeout for operations such as WLAN join.
                    # Ordinary IDE commands retain the original five-second limit.
                    timeout = cmd.get("execution_timeout", 5)
                    if type(timeout) not in (int, float) or not 5 <= timeout <= 45:
                        raise ValueError("Invalid raw execution timeout")
                    stdout, stderr = (self.exec_raw_paste(code) if timeout == 5
                                      else self.exec_raw_paste(code, timeout=timeout))
                    # Both dedicated and shared transports must establish the
                    # friendly prompt before reporting command completion.
                    recovered = self.exit_raw_repl() is True
                    if not recovered:
                        raise OSError("MCU friendly REPL prompt not confirmed")
                    if generation != self._stop_generation:
                        raise InterruptedError("Device operation cancelled by Stop")
                    self.send_event("run_result", {
                        "id": req_id,
                        "success": True,
                        "stdout": stdout,
                        "stderr": stderr
                    })
                except Exception as e:
                    self.send_event("run_result", {
                        "id": req_id,
                        "success": False,
                        "error": str(e)
                    })
                finally:
                    try:
                        if not recovered and (not self.shared_serial or self.mux.active):
                            recovered = self.exit_raw_repl() is True
                    except Exception:
                        recovered = False
                    self.in_raw_repl = False
                    if recovered:
                        # The protocol reader consumed the prompt. Explicit Stop
                        # observers need to see the confirmed idle state too.
                        if generation != self._stop_generation:
                            self._stream_terminal_bytes(b"\r\n>>> ")
                        self._flush_terminal_input()
                    else:
                        # Never inject buffered input into an unknown REPL mode.
                        self._terminal_input_buffer = b""
                        self.send_event("error", {"message": "MCU REPL recovery failed. Reopen Shell."})
        elif action == "run_in_terminal":
            code = cmd.get("code", "")
            with self._state_lock:
                if self._foreground_active or self.in_raw_repl or self.suspended:
                    self.send_event("terminal_run_finished", {
                        "success": False,
                        "error": "REPL busy with another MCU/device operation."
                    })
                    return
                self._foreground_active = True
                self._foreground_executing = False
                self._foreground_interrupt = False
                self._foreground_fault = None
                self.in_raw_repl = True
            try:
                self._foreground_thread = threading.Thread(
                    target=self._run_foreground_worker, args=(code, generation), daemon=True
                )
                self._foreground_thread.start()
            except Exception as error:
                # A failed worker launch must not leave the port permanently
                # marked as in raw mode or running.
                with self._state_lock:
                    self._foreground_active = False
                    self._foreground_executing = False
                    self.in_raw_repl = False
                self.send_event("terminal_run_finished", {
                    "success": False, "error": "Cannot start MCU worker: " + str(error)
                })
        elif action == "suspend":
            with self._state_lock:
                busy = self._foreground_active
            if busy:
                self.send_event("transition_error", {
                    "action": "suspend",
                    "message": "A foreground MCU script is running; press Ctrl+C before transferring files."
                })
                return
            with self._lock:
                self.suspended = True
                if self.serial and self.serial.is_open:
                    self.serial.close()
                with self._rx_lock:
                    self._rx_queue.clear()
                    self._read_buf = b""
                _release_lock(self.port)
                self.send_event("suspended", {})
        elif action == "resume":
            with self._lock:
                if self.serial and not self.serial.is_open:
                    # Robust retry to handle Windows port release delays
                    opened = False
                    for attempt in range(40):
                        if _acquire_lock(self.port):
                            try:
                                self._open_passive_serial()
                                opened = True
                                break
                            except (serial.SerialException, OSError, PermissionError):
                                _release_lock(self.port)
                                time.sleep(0.1)
                        else:
                            time.sleep(0.1)
                    if not opened:
                        self.send_event("error", {"message": f"Resume failed: Could not open port {self.port}"})
                        self.running = False
                if not self.running:
                    # Do not falsely acknowledge a failed resume.
                    return
                self.suspended = False
                self.send_event("resumed", {})
                self._flush_terminal_input()

    def interrupt(self, ensure_prompt=False):
        """An explicit user stop bypasses queued raw operations and serial locks."""
        if self.suspended or not self.serial or not self.serial.is_open:
            raise OSError('REPL port is not available for interruption')
        with self._state_lock:
            self._stop_generation += 1
            # A Stop racing with the final raw-paste handshake must not be
            # lost before the foreground worker enters its execution phase.
            if self._foreground_active and not self._foreground_executing:
                self._foreground_interrupt = True
        needs_fresh_prompt = ensure_prompt and not self.in_raw_repl and not self._foreground_active
        self._terminal_input_buffer = b''
        self._cancel_upload.set()
        if self._raw_uploading:
            # The upload worker aborts the partial payload safely. Sending
            # Ctrl+C into raw-paste source bytes would corrupt the protocol.
            return
        # MicroPython may need a second Ctrl+C to cancel nested asyncio tasks
        # and return to the friendly prompt. Neither byte is a soft reset.
        # Never acquire the raw-operation lock here; it may be held by a loop.
        # USB CDC can temporarily reject a write while the MCU is producing
        # output. Retry only the interrupt byte, never arbitrary user input,
        # and keep the same connection and the RX worker alive.
        port = self.serial
        delivered = 0
        last_timeout = None
        for attempt in range(3):
            with self._tx_lock:
                if self.serial is not port or not port.is_open or self.suspended:
                    raise OSError('REPL connection changed during Stop')
                if self._raw_uploading:
                    return  # The upload worker owns cancellation of this payload.
                try:
                    if port.write(b'\x03') != 1:
                        raise serial.SerialTimeoutException('Incomplete Ctrl+C write')
                    delivered += 1
                    if delivered == 2:
                        break
                except serial.SerialTimeoutException as error:
                    last_timeout = error
                    # On Windows the serial driver may retain blocked TX data.
                    # Explicit Stop cancels that unsent input. Purge only TX,
                    # never RX, and never purge a raw upload or multiplexed link.
                    if (not delivered and attempt < 2 and sys.platform == "win32"
                            and not self.shared_serial and not self.is_simulator
                            and not self._raw_uploading and not self.suspended
                            and self.serial is port and port.is_open):
                        purge = getattr(port, "reset_output_buffer", None)
                        if callable(purge):
                            try:
                                purge()
                            except OSError:
                                pass  # Retry remains bounded; no reset/reopen.
            if attempt < 2:
                time.sleep(0.05 if last_timeout is None else 0.1)
        if not delivered:
            raise OSError('Ctrl+C write timed out; MCU stop not confirmed. Check the USB connection and retry Stop.') from last_timeout
        # One byte may already have interrupted the program even if a second
        # write timed out. The host must still verify the live idle REPL.
        if needs_fresh_prompt and not self.in_raw_repl and not self._foreground_active:
            # Request a fresh prompt only on a session that was already idle.
            # A timeout here must not discard the delivered interrupt; the
            # host's independent prompt observer still decides success.
            with self._tx_lock:
                if self.serial is not port or not port.is_open or self.suspended:
                    raise OSError('REPL connection changed during Stop')
                if not self._raw_uploading:
                    try:
                        port.write(b'\r')
                    except serial.SerialTimeoutException:
                        pass


def read_commands(daemon, commands, stream):
    """Keep Ctrl+C readable even while run_code holds the command worker."""
    import base64
    try:
        for line in stream:
            try:
                cmd = json.loads(line)
                if not isinstance(cmd, dict):
                    continue
                data = base64.b64decode(cmd.get('data', '')) if cmd.get('action') == 'terminal_input' else b''
                if cmd.get('action') == 'mux_debug':
                    try:
                        daemon.mux_debug_command(cmd)
                    except Exception as error:
                        daemon.send_event("debug_event", {"event": {"evt": "error", "msg": str(error)}})
                elif cmd.get('action') == 'interrupt' or b'\x03' in data:
                    try:
                        if cmd.get('action') == 'interrupt':
                            daemon.interrupt(ensure_prompt=cmd.get('ensure_prompt') is True)
                        else:
                            daemon.interrupt()
                        if cmd.get('id') is not None:
                            daemon.send_event('run_result', {'id': cmd['id'], 'success': True, 'stdout': '', 'stderr': ''})
                    except Exception as error:
                        daemon.send_event('run_result' if cmd.get('id') is not None else 'error',
                                          {'id': cmd.get('id'), 'success': False, 'error': str(error), 'message': str(error)})
                else:
                    cmd['_stop_generation'] = daemon._stop_generation
                    commands.put(cmd)
            except (ValueError, TypeError):
                continue
    finally:
        commands.put(None)

def main():
    # Read first line as initialization config
    try:
        init_line = sys.stdin.readline()
        if not init_line:
            return
        config = json.loads(init_line)
    except Exception as e:
        sys.stderr.write(f"Init error: {e}\n")
        sys.exit(1)

    global g_verbose
    g_verbose = config.get("verbose", False)

    shared = config.get("shared_serial", False)
    if shared is True and config.get("confirm_idle_friendly_repl") is not True:
        sys.stderr.write("Shared serial requires explicit idle friendly REPL confirmation.\n")
        sys.exit(1)
    daemon = MpyDaemon(port=config["port"], baudrate=config.get("baudrate", 115200),
                       shared_serial=shared)

    # Start parent checker thread to prevent orphaned daemon processes
    try:
        parent_pid = os.getppid()
        if parent_pid > 0:
            def parent_checker():
                while True:
                    time.sleep(3.0)
                    if not _is_pid_running(parent_pid):
                        log_to_file(f"Parent VS Code PID {parent_pid} has died. Cleaning up lock and exiting daemon.")
                        try:
                            _release_lock(daemon.port)
                        except:
                            pass
                        os._exit(0)
            threading.Thread(target=parent_checker, daemon=True).start()
    except Exception as e:
        sys.stderr.write(f"Failed to start parent checker: {e}\n")

    daemon.connect()

    # Input reading and device operations are separate. A synchronous raw
    # query must never prevent the host's Stop/Ctrl+C from reaching the MCU.
    commands = queue.Queue()
    threading.Thread(target=read_commands, args=(daemon, commands, sys.stdin), daemon=True).start()
    try:
        while True:
            cmd = commands.get()
            if cmd is None:
                break
            daemon.process_command(cmd)
    finally:
        try:
            daemon.close_shared_serial()
        finally:
            _release_lock(daemon.port)

if __name__ == "__main__":
    main()
