import hashlib
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "qualification"))
from hardware_shared_serial import EXPECTED_TARGET_EVENTS, firmware_receipt, verify_delta

class SharedHilContracts(unittest.TestCase):
    def test_full_stress_not_reduced(self):
        self.assertEqual(EXPECTED_TARGET_EVENTS, 25598)

    def test_receipt_hash_and_board_gate(self):
        with tempfile.TemporaryDirectory() as tmp:
            binary = Path(tmp) / "candidate.bin"
            version = Path(tmp) / "VERSION.txt"
            binary.write_bytes(b"fixture")
            sha = hashlib.sha256(b"fixture").hexdigest()
            version.write_text("sha256: " + sha + "\nboard: ESP32_GENERIC_C3\n"
                "serial_credit_revision: 2\nsource_commit: " + "a"*40 +
                "\nqualification: UNVALIDATED_SHARED_SERIAL_DEBUGGER\nphysical_transport: usb-serial-jtag\n")
            self.assertEqual(firmware_receipt(binary,version,"esp32c3")["sha256"],sha)
            with self.assertRaisesRegex(RuntimeError,"board mismatch"):
                firmware_receipt(binary,version,"esp32")
            binary.write_bytes(b"wrong")
            with self.assertRaisesRegex(RuntimeError,"SHA-256 mismatch"):
                firmware_receipt(binary,version,"esp32c3")

    def sample(self, trace, debug, loss=0, drop=0):
        return {"native":{"ring_lost":loss,"credit":[0,debug],
                    "pump":{"trace_drained":trace,"trace_written":trace-drop,
                            "trace_dropped":drop,"reply_dropped":0}},
                "host":{"frame_bytes":debug}}

    def test_conservation_rejects_ring_and_pump_loss(self):
        before = self.sample(10,20)
        self.assertEqual(verify_delta(before,self.sample(110,130))["debug_payload_delta"],110)
        with self.assertRaisesRegex(RuntimeError,"ring loss"):
            verify_delta(before,self.sample(110,130,loss=1))
        with self.assertRaisesRegex(RuntimeError,"Pump loss"):
            verify_delta(before,self.sample(110,130,drop=1))
        wrong = self.sample(110,130)
        wrong["host"]["frame_bytes"] = 129
        with self.assertRaisesRegex(RuntimeError,"delta mismatch"):
            verify_delta(before,wrong)
