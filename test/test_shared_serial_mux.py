import queue
import re
import sys
import threading
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from serial_mux_manager import SharedSerial, MuxError, StrictFrames, CONTROL, REPL, DEBUG
from serial_mux_wire import encode, Decoder


class Device:
    """Byte-level simulation of the firmware wire contract, not hardware."""
    def __init__(self):
        self.incoming = queue.Queue()
        self.writes = []
        self.closed = False
        self.nonce = None
        self.seq = [0] * 4
        self.host_seq = [0] * 4
        self.pong = True
        self.echo_close = True
        self.short_write = False
        self.bad_hello = False
        self.decoder = Decoder()
        self.lock = threading.Lock()

    def inject(self, data):
        for byte in data:
            self.incoming.put(byte)

    def emit(self, channel, payload, seq=None):
        if seq is None:
            seq = self.seq[channel]
            self.seq[channel] = (seq + 1) & 65535
        self.inject(encode(channel, seq, payload))

    def write(self, data):
        with self.lock:
            self.writes.append(bytes(data))
            if self.short_write:
                return max(0, len(data) - 1)
            if data == b"\r":
                self.inject(b"\r\n>>> ")
            elif data.startswith(b"import mps_serial_mux;"):
                self.nonce = bytes.fromhex(re.search(rb"fromhex\('([0-9a-f]+)'\)", data)[1].decode())
                self.inject(b"MPS-MUX-CREDIT2\r\n")
            else:
                for channel, seq, payload in self.decoder.feed(data):
                    if seq != self.host_seq[channel]:
                        raise AssertionError("host sequence mismatch")
                    self.host_seq[channel] = (seq + 1) & 65535
                    if channel == CONTROL:
                        if payload[0] == 1:
                            assert payload[1:] == self.nonce
                            self.emit(CONTROL, b"\x01" + bytes(16) if self.bad_hello else payload)
                            self.emit(CONTROL, b"\x04\x01\x00\x04")
                            self.emit(CONTROL, b"\x04\x02\x00\x02")
                        elif payload[0] == 2 and self.pong:
                            self.emit(CONTROL, payload)
                        elif payload[0] == 3 and self.echo_close:
                            self.emit(CONTROL, payload)
                        elif payload[0] == 4:
                            self.emit(CONTROL, payload)
                    elif channel in (REPL, DEBUG):
                        self.emit(CONTROL, bytes((5, channel)) + seq.to_bytes(2, "little"))
                        self.emit(channel, payload)
                        self.emit(CONTROL, bytes((4, channel)) + len(payload).to_bytes(2, "little"))
            return len(data)

    def read(self, n):
        try:
            first = self.incoming.get(timeout=0.01)
        except queue.Empty:
            return b""
        data = bytearray((first,))
        while len(data) < n:
            try:
                data.append(self.incoming.get_nowait())
            except queue.Empty:
                break
        return bytes(data)

    def flush(self):
        pass

    def close(self):
        self.closed = True


class SharedSerialTests(unittest.TestCase):
    def setUp(self):
        self.device = Device()
        self.manager = SharedSerial(self.device, heartbeat=0.04, pong_timeout=0.12)
        self.addCleanup(self.manager.close)

    def wait_credit(self, channel):
        deadline = time.monotonic() + 1
        while self.manager.snapshot()["host_credit"][channel] == 0 and time.monotonic() < deadline:
            time.sleep(0.005)
        self.assertGreater(self.manager.snapshot()["host_credit"][channel], 0)

    def wait_fault(self):
        deadline = time.monotonic() + 1.5
        while self.manager.active and time.monotonic() < deadline:
            time.sleep(0.005)
        self.assertEqual(self.manager.snapshot()["state"], "fault")

    def test_explicit_activation_and_concurrent_channels(self):
        with self.assertRaises(MuxError):
            self.manager.activate()
        self.assertEqual(self.device.writes, [])
        self.manager.activate(confirm_idle=True)
        repl = bytes(range(256))
        debug = b"\xaa\x05\x08" * 100
        a = threading.Thread(target=self.manager.repl.write, args=(repl,))
        b = threading.Thread(target=self.manager.debug.write, args=(debug,))
        a.start()
        b.start()
        a.join(timeout=2)
        b.join(timeout=2)
        self.assertFalse(a.is_alive() or b.is_alive())
        self.manager.repl.timeout = 1
        self.manager.debug.timeout = 1
        self.assertEqual(self.manager.repl.read(len(repl)), repl)
        self.assertEqual(self.manager.debug.read(len(debug)), debug)
        snap = self.manager.snapshot()
        self.assertEqual(snap["tx_payload"], snap["acked_payload"])
        with self.assertRaises(MuxError):
            self.manager.repl.close()
        self.assertTrue(self.manager.active)
        self.manager.close()
        self.assertTrue(self.device.closed)
        self.assertEqual(self.manager.snapshot()["state"], "closed")

    def test_activation_write_failure_identifies_phase(self):
        def fail(_):
            raise OSError("Write timeout")
        self.device.write = fail
        with self.assertRaisesRegex(MuxError, r"activation \[friendly REPL write\]: Write timeout"):
            self.manager.activate(confirm_idle=True)
        self.assertTrue(self.device.closed)
        self.assertEqual(self.manager.snapshot()["state"], "fault")

    def test_wrong_nonce_blocks_activation(self):
        self.device.bad_hello = True
        with self.assertRaises(MuxError):
            self.manager.activate(confirm_idle=True)
        self.assertTrue(self.device.closed)
        self.assertEqual(self.manager.snapshot()["state"], "fault")

    def test_heartbeat_timeout(self):
        self.manager.activate(confirm_idle=True)
        self.device.pong = False
        self.wait_fault()
        with self.assertRaises(MuxError):
            self.manager.repl.write(b"no")
        self.assertIn("timeout", self.manager.snapshot()["error"])

    def test_duplicate_frame_fails_closed(self):
        self.manager.activate(confirm_idle=True)
        self.wait_credit(REPL)
        self.device.emit(REPL, b"x")
        self.device.emit(REPL, b"y", seq=0)
        self.wait_fault()
        with self.assertRaises(MuxError):
            self.manager.repl.read(1)

    def test_unframed_noise_fails_closed(self):
        self.manager.activate(confirm_idle=True)
        self.device.inject(b"boot")
        self.wait_fault()
        self.assertIn("unframed", self.manager.snapshot()["error"])

    def test_queue_overflow_fails_closed(self):
        self.manager.queue_limit = 4
        self.manager.activate(confirm_idle=True)
        self.wait_credit(DEBUG)
        self.device.emit(DEBUG, b"12345")
        self.wait_fault()
        self.assertIn("overflow", self.manager.snapshot()["error"])

    def test_short_physical_write_fails_closed(self):
        self.manager.activate(confirm_idle=True)
        self.device.short_write = True
        with self.assertRaises(MuxError):
            self.manager.debug.write(b"x")
        self.wait_fault()

    def test_close_without_ack_is_fault(self):
        self.manager.activate(confirm_idle=True)
        self.device.echo_close = False
        self.manager.close()
        self.assertEqual(self.manager.snapshot()["state"], "fault")
        self.assertTrue(self.device.closed)

    def test_fragmented_frame_and_control_bytes(self):
        parser = StrictFrames()
        wire = encode(DEBUG, 65535, bytes(range(112)))
        received = []
        for byte in wire:
            received.extend(parser.feed(bytes((byte,))))
        self.assertEqual(received, [(DEBUG, 65535, bytes(range(112)))])
        broken = bytearray(wire)
        broken[-3] ^= 1
        with self.assertRaises(MuxError):
            parser.feed(broken)
