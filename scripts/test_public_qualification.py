"""SEC-PRIV-03: synthetic evidence only; no private test data."""
import json
from pathlib import Path
import tempfile
import unittest

from export_public_qualification import export, receipt


class PublicEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.commit = "a" * 40
        self.report = {"commit": self.commit, "working_tree": "clean", "mode": "full",
                       "status": "AUTOMATED CHECKS PASS", "jobs": [
                           {"status": "PASS", "log": "SYNTHETIC_PRIVATE_VALUE"}],
                       "changes": ["SYNTHETIC_PRIVATE_VALUE"]}
        self.firmware = {"commit": self.commit, "dirty": False, "status": "PASS",
                         "total": 1, "passed": 1, "failed": 0,
                         "records": [{"error": "SYNTHETIC_PRIVATE_VALUE"}]}

    def test_exact_release_schema(self):
        report, firmware = receipt(self.report, self.firmware, self.commit)
        self.assertEqual(report, {"commit": self.commit, "working_tree": "clean",
                         "mode": "full", "status": "AUTOMATED CHECKS PASS",
                         "jobs": [{"status": "PASS"}]})
        self.assertEqual(firmware, {"commit": self.commit, "dirty": False,
                         "status": "PASS", "total": 1, "passed": 1, "failed": 0})

    def test_reject_stale_and_malformed(self):
        for key, bad in (("commit", "b" * 40), ("working_tree", "private"),
                         ("jobs", []), ("jobs", [{"status": "private"}]),
                         ("status", "FAIL")):
            with self.subTest(key=key, bad=bad):
                with self.assertRaises(ValueError):
                    receipt(dict(self.report, **{key: bad}), self.firmware, self.commit)
        for key, bad in (("dirty", 0), ("total", True), ("failed", 1), ("passed", -1)):
            with self.subTest(key=key, bad=bad):
                with self.assertRaises(ValueError):
                    receipt(self.report, dict(self.firmware, **{key: bad}), self.commit)

    def test_failed_result_not_promoted(self):
        report = dict(self.report, status="FAIL", jobs=[{"status": "ERROR"}])
        firmware = dict(self.firmware, status="FAIL", passed=0, failed=1)
        r, f = receipt(report, firmware, self.commit)
        self.assertEqual((r["status"], f["status"]), ("FAIL", "FAIL"))

    def test_export_only_expected_files(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "raw"
            output = Path(folder) / "public"
            source.mkdir()
            (source / "report.json").write_text(json.dumps(self.report), encoding="utf-8")
            (source / "firmware-host.json").write_text(json.dumps(self.firmware), encoding="utf-8")
            (source / "extra.json").write_text("SYNTHETIC_PRIVATE_VALUE", encoding="utf-8")
            export(source, output, self.commit)
            self.assertEqual({p.name for p in output.iterdir()}, {"report.json", "firmware-host.json"})
            for path in output.iterdir():
                self.assertNotIn("SYNTHETIC_PRIVATE_VALUE", path.read_text())
            with self.assertRaises(FileExistsError):
                export(source, output, self.commit)

    def test_missing_input_does_not_create_output(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "raw"
            source.mkdir()
            output = Path(folder) / "public"
            with self.assertRaises(ValueError):
                export(source, output, self.commit)
            self.assertFalse(output.exists())


if __name__ == "__main__":
    unittest.main()
