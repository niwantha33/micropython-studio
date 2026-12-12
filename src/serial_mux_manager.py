"""Single physical serial owner; experimental ESP32 wire v1.

No implicit reset, reconnect or raw fallback. Existing firmware requires a
hardware reset after CLOSE/fault. Logical endpoints never open a COM handle.
"""
import secrets
import threading
import time

from serial_mux_wire import Decoder, encode, FLAG, MAX_PAYLOAD

CONTROL, REPL, DEBUG = 0, 1, 2
HELLO, PING, CLOSE, CREDIT, ACK = 1, 2, 3, 4, 5
MARKER = b"MPS-MUX-CREDIT2\r\n"


class MuxError(OSError):
    pass


class StrictFrames:
    """A device frame always has its own opening and closing delimiter."""
    def __init__(self):
        self.wire = bytearray()

    def feed(self, data):
        frames = []
        for b in data:
            if not self.wire and b != FLAG:
                raise MuxError("unframed physical serial data")
            self.wire.append(b)
            if len(self.wire) > 242:
                raise MuxError("oversized serial mux frame")
            if len(self.wire) > 1 and b == FLAG:
                decoder = Decoder()
                decoded = decoder.feed(self.wire)
                self.wire.clear()
                if decoder.errors or len(decoded) != 1:
                    raise MuxError("invalid serial mux frame")
                frames.extend(decoded)
        return frames


class LogicalSerial:
    def __init__(self, owner, channel):
        self.owner = owner
        self.channel = channel
        self.timeout = 0.1
        self._write_lock = threading.Lock()

    @property
    def is_open(self):
        return self.owner.active

    @property
    def in_waiting(self):
        return self.owner.waiting(self.channel)

    def read(self, n=1):
        return self.owner.read(self.channel, n, self.timeout)

    def write(self, data):
        with self._write_lock:
            return self.owner.write(self.channel, data)

    def flush(self):
        # Host driver admission only, not device or host acknowledgement.
        self.owner.flush()

    def close(self):
        raise MuxError("logical endpoint cannot close the shared COM owner")


class SharedSerial:
    """Receives an already-open exclusive physical serial object.

    Caller transfers sole ownership; no other readers/writers may use it.
    Activation is restricted to an explicitly confirmed idle friendly REPL.
    """
    def __init__(self, physical, *, queue_limit=65536, heartbeat=0.5,
                 pong_timeout=1.8, on_fault=None):
        self.physical = physical
        if not 1 <= queue_limit <= 65536:
            raise ValueError('invalid receive queue limit')
        self.queue_limit = queue_limit
        self.heartbeat = heartbeat
        self.pong_timeout = pong_timeout
        self.on_fault = on_fault
        self._cv = threading.Condition()
        self._tx = threading.Lock()
        self._close_lock = threading.Lock()
        self._stop = threading.Event()
        self._reader = None
        self._state = "raw"
        self._error = None
        self._queues = {REPL: bytearray(), DEBUG: bytearray()}
        self._tx_seq = [0] * 4
        self._rx_seq = [0] * 4
        self._control = None
        self._device_credit = {REPL: 0, DEBUG: 0}
        self._device_capacity = {REPL: 1024, DEBUG: 512}
        self._host_credit = {REPL: 0, DEBUG: 0}
        self._grants = {REPL: 0, DEBUG: 0}
        self._debug_waiters = 0
        self._debug_run = 0
        self._data_tx = {REPL: 0, DEBUG: 0}
        self._data_acked = {REPL: 0, DEBUG: 0}
        self._pending_data = None
        self._control_deadline = 0.0
        self._last_ping = 0.0
        self._frames = StrictFrames()
        self._counts = {"wire_tx": 0, "wire_rx": 0, "repl_rx": 0, "debug_rx": 0}
        self.repl = LogicalSerial(self, REPL)
        self.debug = LogicalSerial(self, DEBUG)

    @property
    def active(self):
        with self._cv:
            return self._state == "active"

    def _fault(self, error):
        with self._cv:
            if self._state in ("fault", "closed"):
                return
            self._state = "fault"
            self._error = str(error)
            self._stop.set()
            self._cv.notify_all()
        if self.on_fault:
            self.on_fault(self._error)

    def _require_active(self):
        if self._state != "active":
            raise MuxError(self._error or "shared serial session not active; hardware reset required")

    def _physical_write(self, data):
        if self.physical.write(data) != len(data):
            raise MuxError("short physical serial write")
        self._counts["wire_tx"] += len(data)

    def _raw_until(self, suffix, timeout):
        data = bytearray()
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            data.extend(self.physical.read(1))
            if data.endswith(suffix):
                return
            if len(data) > 4096:
                raise MuxError("unexpected raw REPL output")
        raise MuxError("expected %r; received %d bytes (tail=%r)" %
                       (suffix, len(data), bytes(data[-160:])))

    def activate(self, *, confirm_idle=False):
        if confirm_idle is not True:
            raise MuxError("explicit idle friendly REPL confirmation required")
        with self._cv:
            if self._state != "raw":
                raise MuxError("activation is one-shot")
            self._state = "arming"
        phase = "friendly REPL write"
        try:
            # Only an empty line, never Ctrl+C/D or reset. Caller has confirmed
            # the device is idle and the friendly input line is empty.
            self._physical_write(b"\r")
            phase = "friendly REPL prompt"
            self._raw_until(b">>> ", 2.0)
            nonce = secrets.token_bytes(16)
            command = ("import mps_serial_mux; mps_serial_mux.arm(bytes.fromhex('%s'))\r"
                       % nonce.hex()).encode("ascii")
            phase = "mux arm command write"
            self._physical_write(command)
            phase = "credit revision 2 marker"
            self._raw_until(MARKER, 2.0)
            hello = bytes((HELLO,)) + nonce
            phase = "HELLO write"
            self._physical_write(encode(CONTROL, 0, hello))
            phase = "HELLO acknowledgement"
            self._tx_seq[CONTROL] = 1
            deadline = time.monotonic() + 1.8
            while time.monotonic() < deadline:
                data = self.physical.read(1)
                self._counts["wire_rx"] += len(data)
                frames = self._frames.feed(data)
                if frames:
                    if frames != [(CONTROL, 0, hello)]:
                        raise MuxError("HELLO nonce or sequence mismatch")
                    break
            else:
                raise MuxError("HELLO acknowledgement timeout")
            self._rx_seq[CONTROL] = 1
            with self._cv:
                self._grants = {REPL: min(self.queue_limit, 8192),
                                DEBUG: min(self.queue_limit, 8192)}
                self._state = "active"
            self._last_ping = time.monotonic()
            self._reader = threading.Thread(target=self._read_loop, name="mps-shared-com", daemon=True)
            self._reader.start()
        except Exception as exc:
            error = MuxError("activation [%s]: %s" % (phase, exc))
            self._fault(error)
            self.close()
            raise error from exc

    def _grant_channel(self):
        for ch in (DEBUG, REPL):
            if self._grants[ch] and (self._grants[ch] >= MAX_PAYLOAD or
                                    self._host_credit[ch] <= 256):
                return ch
        return None

    def _send(self, ch, payload, *, control=False):
        # One outstanding host frame across all channels, including control.
        # A physical ingress ACK is distinct from application consumption.
        with self._tx:
            with self._cv:
                if control:
                    if self._state not in ("active", "closing"):
                        return False
                else:
                    self._require_active()
                if self._control is not None:
                    return False
                if not control:
                    if (self._grant_channel() is not None or
                        time.monotonic() - self._last_ping >= self.heartbeat or
                        self._device_credit[ch] < len(payload) or
                        (ch == REPL and self._debug_waiters and self._debug_run < 4)):
                        return False
                seq = self._tx_seq[ch]
                if control:
                    self._control = payload
                    if payload[0] == CREDIT:
                        target = payload[1]
                        amount = int.from_bytes(payload[2:], "little")
                        if amount > self._grants[target]:
                            raise MuxError("credit accounting error")
                        self._grants[target] -= amount
                        self._host_credit[target] += amount
                else:
                    self._control = bytes((ACK, ch)) + seq.to_bytes(2, "little")
                    self._pending_data = (ch, len(payload))
                    self._device_credit[ch] -= len(payload)
                    self._data_tx[ch] += len(payload)
                    self._debug_run = self._debug_run + 1 if ch == DEBUG else 0
                self._control_deadline = time.monotonic() + self.pong_timeout
            try:
                self._physical_write(encode(ch, seq, payload))
            except Exception as exc:
                self._fault(exc)
                raise
            self._tx_seq[ch] = (seq + 1) & 65535
            return True

    def _accept(self, ch, seq, payload):
        with self._cv:
            if self._state not in ("active", "closing"):
                return
            if seq != self._rx_seq[ch]:
                raise MuxError("serial mux sequence gap or duplicate")
            self._rx_seq[ch] = (seq + 1) & 65535
            if ch == CONTROL:
                # CREDIT echo is a response; unsolicited CREDIT is a grant.
                if self._control is not None and payload == self._control:
                    self._control = None
                    if self._pending_data is not None:
                        target, amount = self._pending_data
                        self._data_acked[target] += amount
                        self._pending_data = None
                    if payload == bytes((CLOSE,)):
                        self._state = "closed"
                        self._stop.set()
                elif len(payload) == 4 and payload[0] == CREDIT and payload[1] in self._device_credit:
                    target = payload[1]
                    amount = int.from_bytes(payload[2:], "little")
                    if not amount or self._device_credit[target] + amount > self._device_capacity[target]:
                        raise MuxError("invalid device credit")
                    self._device_credit[target] += amount
                else:
                    raise MuxError("unexpected control acknowledgement")
            elif ch in self._queues and payload:
                q = self._queues[ch]
                if len(payload) > self._host_credit[ch] or len(q) + len(payload) > self.queue_limit:
                    raise MuxError("logical receive queue overflow or credit violation")
                self._host_credit[ch] -= len(payload)
                q.extend(payload)
                self._counts["repl_rx" if ch == REPL else "debug_rx"] += len(payload)
            else:
                raise MuxError("unexpected logical channel")
            self._cv.notify_all()

    def _read_loop(self):
        try:
            while not self._stop.is_set():
                data = self.physical.read(128)
                self._counts["wire_rx"] += len(data)
                for frame in self._frames.feed(data):
                    self._accept(*frame)
                now = time.monotonic()
                with self._cv:
                    if self._control is not None and now >= self._control_deadline:
                        raise MuxError("serial mux heartbeat/control timeout")
                    request = None
                    if self._state == "active" and self._control is None:
                        if now - self._last_ping >= self.heartbeat:
                            request = bytes((PING,))
                        else:
                            ch = self._grant_channel()
                            if ch is not None:
                                amount = min(self._grants[ch], 65535)
                                request = bytes((CREDIT, ch)) + amount.to_bytes(2, "little")
                if request and self._close_lock.acquire(blocking=False):
                    try:
                        if self.active and self._send(CONTROL, request, control=True):
                            if request[0] == PING:
                                self._last_ping = now
                    finally:
                        self._close_lock.release()
        except Exception as exc:
            self._fault(exc)

    def waiting(self, ch):
        with self._cv:
            self._require_active()
            return len(self._queues[ch])

    def read(self, ch, n, timeout):
        if n < 0:
            raise ValueError("negative read length")
        deadline = None if timeout is None else time.monotonic() + timeout
        with self._cv:
            self._require_active()
            while len(self._queues[ch]) < n:
                self._require_active()
                remaining = None if deadline is None else deadline - time.monotonic()
                if remaining is not None and remaining <= 0:
                    break
                self._cv.wait(remaining)
            self._require_active()
            q = self._queues[ch]
            data = bytes(q[:n])
            del q[:len(data)]
            self._grants[ch] += len(data)
            self._cv.notify_all()
            return data

    def write(self, ch, data):
        data = bytes(data)
        if ch == DEBUG:
            with self._cv:
                self._debug_waiters += 1
        try:
            for i in range(0, len(data), MAX_PAYLOAD):
                part = data[i:i + MAX_PAYLOAD]
                deadline = time.monotonic() + 3.0
                with self._cv:
                    target = self._data_tx[ch] + len(part)
                while not self._send(ch, part):
                    with self._cv:
                        self._require_active()
                        if time.monotonic() >= deadline:
                            raise MuxError("device credit or scheduling timeout")
                        self._cv.wait(0.01)
                with self._cv:
                    while self._data_acked[ch] < target:
                        self._require_active()
                        remaining = deadline - time.monotonic()
                        if remaining <= 0:
                            raise MuxError("data ACK timeout")
                        self._cv.wait(remaining)
            return len(data)
        except Exception as exc:
            self._fault(exc)
            raise
        finally:
            if ch == DEBUG:
                with self._cv:
                    self._debug_waiters -= 1
                    self._cv.notify_all()

    def flush(self):
        with self._tx:
            with self._cv:
                self._require_active()
            self.physical.flush()

    def snapshot(self):
        with self._cv:
            return {"state": self._state, "error": self._error, **self._counts,
                    "repl_pending": len(self._queues[REPL]), "debug_pending": len(self._queues[DEBUG]),
                    "tx_payload": dict(self._data_tx), "acked_payload": dict(self._data_acked),
                    "device_credit": dict(self._device_credit), "host_credit": dict(self._host_credit)}

    def close(self):
        # Do not hold the close lock while joining the reader.
        with self._close_lock:
            with self._cv:
                if self._state == "active":
                    self._state = "closing"
                    deadline = time.monotonic() + self.pong_timeout
                    while self._control is not None and self._state == "closing":
                        remaining = deadline - time.monotonic()
                        if remaining <= 0:
                            break
                        self._cv.wait(remaining)
                    ready = self._state == "closing" and self._control is None
                else:
                    ready = False
            if ready:
                try:
                    self._send(CONTROL, bytes((CLOSE,)), control=True)
                    with self._cv:
                        deadline = time.monotonic() + self.pong_timeout
                        while self._state == "closing":
                            remaining = deadline - time.monotonic()
                            if remaining <= 0:
                                break
                            self._cv.wait(remaining)
                except Exception as exc:
                    self._fault(exc)
            with self._cv:
                if self._state == "closing":
                    self._state = "fault"
                    self._error = "CLOSE not acknowledged; hardware reset required"
                elif self._state not in ("closed", "fault"):
                    self._state = "closed"
                self._stop.set()
                self._cv.notify_all()
        if self._reader and self._reader is not threading.current_thread():
            self._reader.join(timeout=1.0)
        with self._tx:
            self.physical.close()
