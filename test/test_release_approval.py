"""Host-only release approval rejection tests."""
import hashlib
import io
import zipfile
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from verify_release_approval import validate_approval, validate_run, validate_evidence, validate_host_evidence, require_environment_upgrade_ready, validate_firmware_policy


class ReleaseApprovalTests(unittest.TestCase):
    def setUp(self):
        self.commit = "a" * 40
        self.current_policy = (Path(__file__).resolve().parents[1] / "src" / "firmwareReleasePolicy.js").read_bytes()
        self.locked_policy = self.current_policy.replace(b"const ESP_EXPERT_FIRMWARE_ENABLED = true;",
                                                         b"const ESP_EXPERT_FIRMWARE_ENABLED = false;")
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as package:
            package.writestr("extension/package.json", json.dumps({"version": "2.8.0"}))
            package.writestr("extension/src/build_info.json", json.dumps({"version": "2.8.0", "commit": self.commit}))
            package.writestr("extension/src/firmwareReleasePolicy.js",
                             self.locked_policy)
        self.image = buffer.getvalue()
        self.approval = {
            "commit": self.commit, "version": "2.8.0",
            "ci_run_id": 1, "serial_run_id": 2, "privacy_run_id": 3,
            "vsix_sha256": hashlib.sha256(self.image).hexdigest(),
            "desktop_evidence_sha256": "b" * 64,
            "hardware_evidence_sha256": "c" * 64,
            "privacy_evidence_sha256": "e" * 64,
            "privacy_acceptance": "OWNER_REVIEW_COMPLETE",
            "environment_upgrade_evidence_sha256": "f" * 64,
            "environment_upgrade_acceptance": "PASS",
            "environment_upgrade_from": "2.7.1",
            "desktop_acceptance": "PASS", "hardware_acceptance": "PASS",
            "firmware_policy": "DOWNLOAD_ONLY", "owner_approved": True,
        }

    def test_explicit_exact_approval(self):
        validate_approval(self.approval, self.commit, "2.8.0")
        for key, value in [
            ("commit", "d" * 40), ("version", "2.7.1"), ("ci_run_id", True),
            ("serial_run_id", -1), ("privacy_run_id", 0),
            ("privacy_acceptance", "PENDING_REVIEW"), ("privacy_evidence_sha256", ""), ("vsix_sha256", ""), ("owner_approved", False),
            ("environment_upgrade_evidence_sha256", ""),
            ("environment_upgrade_acceptance", "NOT RUN"), ("environment_upgrade_from", "2.7.0"),
            ("desktop_acceptance", "NOT RUN"), ("hardware_acceptance", "NOT RUN"),
            ("firmware_policy", "FLASH_ENABLED"), ("hardware_evidence_sha256", ""),
        ]:
            with self.subTest(key=key):
                bad = {**self.approval, key: value}
                with self.assertRaises(ValueError):
                    validate_approval(bad, self.commit, "2.8.0")
        with self.assertRaises(ValueError):
            validate_approval({}, self.commit, "2.8.0")

    def test_environment_upgrade_hold_and_required_evidence(self):
        with patch("verify_release_approval.REL14_IMPLEMENTATION_READY", False):
            with self.assertRaisesRegex(ValueError, "REL-14"):
                require_environment_upgrade_ready()
        with patch("verify_release_approval.REL14_IMPLEMENTATION_READY", True):
            require_environment_upgrade_ready()
        for field in ("environment_upgrade_evidence_sha256", "environment_upgrade_acceptance",
                      "environment_upgrade_from"):
            approval = dict(self.approval)
            del approval[field]
            with self.subTest(field=field), self.assertRaises(ValueError):
                validate_approval(approval, self.commit, "2.8.0")

    def test_only_successful_exact_main_push_runs(self):
        run = {"id": 1, "name": "CI - Build, Test & Release", "head_sha": self.commit,
               "head_branch": "main", "event": "push", "status": "completed", "conclusion": "success"}
        validate_run(run, self.commit, run["name"], 1)
        for key, value in [
            ("id", 3), ("name", "Other"), ("head_sha", "d" * 40),
            ("head_branch", "other"), ("event", "pull_request"),
            ("status", "in_progress"), ("conclusion", "failure"),
        ]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                validate_run({**run, key: value}, self.commit, run["name"], 1)

    def test_esp_enabled_policy_blocks_publication(self):
        validate_firmware_policy(self.locked_policy, self.locked_policy)
        with self.assertRaisesRegex(ValueError, "FW-09"):
            validate_firmware_policy(self.current_policy, self.current_policy)
        with self.assertRaises(ValueError):
            validate_firmware_policy(self.locked_policy, self.current_policy)

    def test_report_and_package_must_match_approval(self):
        with patch("verify_release_approval.reviewed_firmware_policy", return_value=self.locked_policy), tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            reports = root / "reports"
            vsix = root / "vsix"
            reports.mkdir()
            vsix.mkdir()
            package = vsix / "candidate.vsix"
            package.write_bytes(self.image)
            report = {"commit": self.commit, "working_tree": "clean", "mode": "full",
                      "status": "AUTOMATED CHECKS PASS", "jobs": [{"status": "PASS"}]}
            firmware = {"commit": self.commit, "dirty": False, "status": "PASS",
                        "total": 40, "passed": 40, "failed": 0}
            def write(r, f):
                (reports / "report.json").write_text(json.dumps(r))
                (reports / "firmware-host.json").write_text(json.dumps(f))
            write(report, firmware)
            validate_host_evidence(self.commit, reports)
            validate_evidence(self.approval, self.commit, reports, vsix)
            for key, value in [("commit", "d" * 40), ("working_tree", "dirty"),
                               ("mode", "quick"), ("status", "FAIL"), ("jobs", [])]:
                write({**report, key: value}, firmware)
                with self.subTest(platform="windows", key=key), self.assertRaises(ValueError):
                    validate_host_evidence(self.commit, reports)
                with self.subTest(key=key), self.assertRaises(ValueError):
                    validate_evidence(self.approval, self.commit, reports, vsix)
            for key, value in [("commit", "d" * 40), ("dirty", True),
                               ("status", "FAIL"), ("failed", 1), ("passed", 39)]:
                write(report, {**firmware, key: value})
                with self.subTest(key=key), self.assertRaises(ValueError):
                    validate_evidence(self.approval, self.commit, reports, vsix)
            write(report, firmware)
            package.write_bytes(b"modified")
            with self.assertRaises(ValueError):
                validate_evidence(self.approval, self.commit, reports, vsix)
            package.write_bytes(self.image)
            (vsix / "other.vsix").write_bytes(self.image)
            with self.assertRaises(ValueError):
                validate_evidence(self.approval, self.commit, reports, vsix)


if __name__ == "__main__":
    unittest.main()
