"""QA-07 report gate regression; synthetic receipts, no physical I/O."""
import json
from pathlib import Path
import sys
import tempfile
import time
import unittest

sys.path.insert(0, str(Path(__file__).parent / "qualification"))
import pico_matrix as matrix


def fixture(profile="Pico 2 W", device="a", run_id="1"*32, commit="b"*40):
    family, wireless = matrix.PICO_PROFILES[profile]
    machine = "Raspberry Pi " + matrix.target(profile) + " with " + family.upper()
    identity = {"device_id_sha256": device*64, "firmware_identity": "micropython\n" + machine,
                "scope_step_revision": 1, "native_rta_transport_revision": 1,
                "pump_transport_revision": 2, "cdc_transport_revision": 2,
                "ring": {"status": "OBSERVED", "revision": 1, "capacity_bytes": 32767}
                if family == "rp2350" else {"status": "UNAVAILABLE"}}
    now = time.time_ns()
    report = {"pico_profile": profile, "pico_firmware_target": matrix.target(profile),
              "board": family, "cycles": 100, "port": "COM7", "debug_port": "COM5",
              "debug_adapter_pairing": "matching_usb_identity", "rta_stress": True,
              "wifi_webrepl": wireless, "status": "PASS", "working_tree": "clean",
              "run_id": run_id, "commit": commit, "started_ns": now-100, "finished_ns": now,
              "tests": []}
    def add(name, evidence):
        report["tests"].append({"name": name, "status": "PASS", "evidence": evidence})
    for n in matrix.CORE_IDS:
        add("HIL-%03d fixture" % n, identity.copy() if n in (38, 39) else {})
    for name, _, _, iterations, pace in matrix.CASES:
        count = iterations*6+2
        size = count*11
        add(name, {"iterations": iterations, "pace_us": pace, "target_events": count,
                   "observed_target_events": count, "fixture_finished": True,
                   "ring_lost_delta_bytes": 0, "rta_transport_revision": 1,
                   "transport": {"status": "PASS", "revision": 2, "delta": {
                       "pump": {"trace_drained": size, "trace_written": size, "trace_dropped": 0, "reply_dropped": 0},
                       "cdc": {"accepted": size, "completed": size, "submit_errors": 0, "callback_errors": 0, "xfer_errors": 0},
                       "host": {"received_bytes": size, "frame_bytes": size, "discarded_bytes": 0}}}})
    for cycle in range(1, 7):
        add("HIL-029 RTA reattach %d" % cycle, {"cycle": cycle})
    if wireless:
        evidence = {32: {"usb_fixture_identity_verified": True},
                    33: {"explicit_rejection": True, "valid_login_after_rejection": True},
                    34: {"identity_verified_each_cycle": True, "cycles": 5},
                    35: {"bytes": 2048, "sha256": "c"*64},
                    36: {"bytes": 2048, "sha256": "c"*64},
                    37: {"usb_reusable": True, "wlan_state_restored": True, "owned_files_removed": True}}
        for n in matrix.WIRELESS_IDS:
            add("HIL-%03d wireless" % n, evidence.get(n, {}))
    return report


class PicoMatrixTests(unittest.TestCase):
    def test_all_profiles_and_four_firmware_targets(self):
        self.assertEqual(len(matrix.PICO_PROFILES), 8)
        for profile in matrix.PICO_PROFILES:
            result = matrix.validate(fixture(profile))
            self.assertEqual(result["target_events"], 25598)
            self.assertEqual(result["target"], matrix.target(profile))

    def test_fail_closed_on_loss_missing_identity_and_wrong_variant(self):
        for fault in ("lost", "missing", "identity", "wireless", "transport", "wrong_board"):
            report = fixture()
            if fault == "lost":
                next(r for r in report["tests"] if r["name"].startswith("HIL-023"))["evidence"]["ring_lost_delta_bytes"] = 1
            elif fault == "missing":
                report["tests"].pop()
            elif fault == "identity":
                next(r for r in report["tests"] if r["name"].startswith("HIL-039"))["evidence"]["device_id_sha256"] = "d"*64
            elif fault == "wireless":
                next(r for r in report["tests"] if r["name"].startswith("HIL-036"))["evidence"]["sha256"] = "d"*64
            elif fault == "transport":
                next(r for r in report["tests"] if r["name"].startswith("HIL-023"))["evidence"]["transport"] = {"status": "UNAVAILABLE"}
            elif fault == "wrong_board":
                report["board"] = "rp2040"
            with self.assertRaises((RuntimeError, ValueError), msg=fault):
                matrix.validate(report)

    def test_matrix_current_commit_clean_distinct_devices_and_latest_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            def write(report):
                path = root / report["run_id"] / "report.json"
                path.parent.mkdir(exist_ok=True)
                path.write_text(json.dumps(report), encoding="utf-8")
            self.assertEqual(matrix.collect(root, "b"*40)["status"], "INCOMPLETE")
            for i, profile in enumerate(matrix.TARGETS):
                write(fixture(profile, device=str(i+1), run_id=str(i+1)*32))
            self.assertEqual(matrix.collect(root, "b"*40)["status"], "PASS")
            self.assertEqual(matrix.collect(root, "e"*40)["status"], "INCOMPLETE")
            duplicate = fixture("Pico 2 W", device="1", run_id="4"*32)
            write(duplicate)
            self.assertTrue(matrix.collect(root, "b"*40)["duplicate_target_mcu"])
            self.assertEqual(matrix.collect(root, "b"*40)["status"], "FAIL")
            dirty = fixture("Pico 2 W", device="4", run_id="4"*32)
            dirty["working_tree"] = "dirty"
            write(dirty)
            self.assertEqual(matrix.collect(root, "b"*40)["status"], "INCOMPLETE")
            failed = fixture("Pico 2 W", device="4", run_id="5"*32)
            failed["status"] = "FAIL"
            write(failed)
            self.assertEqual(matrix.collect(root, "b"*40)["status"], "FAIL")


if __name__ == "__main__":
    unittest.main()
