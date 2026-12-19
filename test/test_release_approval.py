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
sys.path.insert(0, str(Path(__file__).resolve().parent / 'qualification'))
import record_fw09
from verify_release_approval import validate_approval, validate_run, validate_evidence, validate_host_evidence, require_environment_upgrade_ready, validate_firmware_policy, FW09_CHIPS, FW09_POLICY, FW09_SCENARIOS, FW09_SCOPE


class ReleaseApprovalTests(unittest.TestCase):
    def setUp(self):
        self.commit = "a" * 40
        source_policy = (Path(__file__).resolve().parents[1] / "src" / "firmwareReleasePolicy.js").read_bytes()
        self.locked_policy = source_policy.replace(b"const ESP_EXPERT_FIRMWARE_ENABLED = true;",
                                                   b"const ESP_EXPERT_FIRMWARE_ENABLED = false;")
        self.current_policy = self.locked_policy.replace(b"const ESP_EXPERT_FIRMWARE_ENABLED = false;",
                                                         b"const ESP_EXPERT_FIRMWARE_ENABLED = true;")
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
        self.approval["environment_upgrade_receipt"] = {
            "schema": 2, "scope": "WINDOWS_INSTALLED_OWNER_ATTESTED", "status": "PASS",
            "upgrade_from": "2.7.1", "commit": self.commit, "version": "2.8.0",
            "vsix_sha256": self.approval["vsix_sha256"], "baseline_receipt_sha256": "1" * 64,
            "baseline_retired_packages": ["diskcache"],
            "legacy_tree": {"sha256": "2" * 64, "files": 1, "directories": 1, "bytes": 1},
            "checks": dict.fromkeys(("installed_files", "pins", "pip_check", "retired_absent",
                                    "journal", "backup_metadata", "backup_complete_tree"), "PASS"),
            "owner_scenarios": dict.fromkeys((
                "legacy_setup_and_real_packages", "upgrade_without_manual_directory_rename",
                "cancel_preserves_original", "repair_consent_and_progress",
                "network_failure_and_retry", "locked_directory_and_recovery",
                "interrupted_setup_restart_and_retry", "second_window_and_active_tool_blocked",
                "healthy_setup_reuses_environment", "project_and_device_configuration_preserved",
                "studio_workflows_after_upgrade", "no_automatic_backup_reactivation"), "PASS"),
        }

    def enable_esp_approval(self):
        self.approval["firmware_policy"] = FW09_POLICY
        self.approval["fw09_receipt"] = {
            "schema": 1, "scope": FW09_SCOPE, "status": "PASS", "commit": self.commit,
            "version": "2.8.0", "vsix_sha256": self.approval["vsix_sha256"],
            "boards": {chip: {"board_model": chip, "flash_bytes": 4194304,
                              "image_sha256": "3" * 64, "evidence_sha256": hashlib.sha256(chip.encode()).hexdigest(),
                              "scenarios": dict.fromkeys(FW09_SCENARIOS, "PASS")}
                       for chip in FW09_CHIPS}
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

    def test_firmware_policy_accepts_lf_and_crlf_without_relaxing_exact_byte_match(self):
        for scope, original in (("DOWNLOAD_ONLY", self.locked_policy),
                                (FW09_POLICY, self.current_policy)):
            lf = original.replace(b"\r\n", b"\n")
            crlf = lf.replace(b"\n", b"\r\n")
            for data in (lf, crlf):
                with self.subTest(scope=scope, crlf=b"\r\n" in data):
                    validate_firmware_policy(data, data, scope)
                    duplicate = data + b"\nconst ESP_EXPERT_FIRMWARE_ENABLED = true;\n"
                    with self.assertRaisesRegex(ValueError, "FW-09"):
                        validate_firmware_policy(duplicate, duplicate, scope)
            with self.assertRaisesRegex(ValueError, "differs from reviewed source"):
                validate_firmware_policy(lf, crlf, scope)

    def test_esp_policy_requires_exact_all_chip_physical_evidence(self):
        self.enable_esp_approval()
        validate_approval(self.approval, self.commit, "2.8.0")
        validate_firmware_policy(self.current_policy, self.current_policy, FW09_POLICY)
        for package in (self.locked_policy, self.current_policy.replace(
                b"const DESTRUCTIVE_FIRMWARE_ENABLED = false;", b"const DESTRUCTIVE_FIRMWARE_ENABLED = true;")):
            with self.assertRaises(ValueError):
                validate_firmware_policy(package, package, FW09_POLICY)
        for field, bad in (("scope", "HOST MOCKS ONLY"), ("status", "NOT RUN"),
                           ("commit", "b" * 40), ("vsix_sha256", "b" * 64), ("version", "2.7.1")):
            approval = json.loads(json.dumps(self.approval))
            approval["fw09_receipt"][field] = bad
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, "FW-09"):
                validate_approval(approval, self.commit, "2.8.0")
        for chip in FW09_CHIPS:
            approval = json.loads(json.dumps(self.approval))
            del approval["fw09_receipt"]["boards"][chip]
            with self.subTest(chip=chip), self.assertRaisesRegex(ValueError, "FW-09"):
                validate_approval(approval, self.commit, "2.8.0")
            for scenario in FW09_SCENARIOS:
                approval = json.loads(json.dumps(self.approval))
                approval["fw09_receipt"]["boards"][chip]["scenarios"][scenario] = "NOT RUN"
                with self.subTest(chip=chip, scenario=scenario), self.assertRaisesRegex(ValueError, "FW-09"):
                    validate_approval(approval, self.commit, "2.8.0")
        approval = dict(self.approval)
        del approval["fw09_receipt"]
        with self.assertRaisesRegex(ValueError, "FW-09"):
            validate_approval(approval, self.commit, "2.8.0")
        approval = json.loads(json.dumps(self.approval))
        rows = approval["fw09_receipt"]["boards"]
        rows["esp32s2"]["evidence_sha256"] = rows["esp32"]["evidence_sha256"]
        with self.assertRaisesRegex(ValueError, "separate physical evidence"):
            validate_approval(approval, self.commit, "2.8.0")
        for field, bad in (("flash_bytes", True), ("image_sha256", ""), ("evidence_sha256", ""),
                           ("board_model", "")):
            approval = json.loads(json.dumps(self.approval))
            approval["fw09_receipt"]["boards"]["esp32c3"][field] = bad
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, "FW-09"):
                validate_approval(approval, self.commit, "2.8.0")

    def test_rel14_requires_exact_installed_receipt_not_just_hash(self):
        for field, bad in (("commit", "b" * 40), ("vsix_sha256", "b" * 64),
                           ("upgrade_from", "2.7.0"), ("owner_scenarios", {}),
                           ("baseline_retired_packages", []), ("legacy_tree", {})):
            approval = json.loads(json.dumps(self.approval))
            approval["environment_upgrade_receipt"][field] = bad
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, "REL-14"):
                validate_approval(approval, self.commit, "2.8.0")
        approval = dict(self.approval)
        del approval["environment_upgrade_receipt"]
        with self.assertRaisesRegex(ValueError, "REL-14"):
            validate_approval(approval, self.commit, "2.8.0")

    def test_esp_packaged_candidate_requires_approved_physical_scope(self):
        self.enable_esp_approval()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            reports, vsix = root / "reports", root / "vsix"
            reports.mkdir()
            vsix.mkdir()
            package = vsix / "candidate.vsix"
            with zipfile.ZipFile(package, "w") as archive:
                archive.writestr("extension/package.json", json.dumps({"version": "2.8.0"}))
                archive.writestr("extension/src/build_info.json", json.dumps({"version": "2.8.0", "commit": self.commit}))
                archive.writestr("extension/src/firmwareReleasePolicy.js", self.current_policy)
            digest = hashlib.sha256(package.read_bytes()).hexdigest()
            self.approval["vsix_sha256"] = digest
            self.approval["fw09_receipt"]["vsix_sha256"] = digest
            self.approval["environment_upgrade_receipt"]["vsix_sha256"] = digest
            (reports / "report.json").write_text(json.dumps({
                "commit": self.commit, "working_tree": "clean", "mode": "full",
                "status": "AUTOMATED CHECKS PASS", "jobs": [{"status": "PASS"}]}))
            (reports / "firmware-host.json").write_text(json.dumps({
                "commit": self.commit, "dirty": False, "status": "PASS",
                "total": 40, "passed": 40, "failed": 0}))
            with patch("verify_release_approval.reviewed_firmware_policy", return_value=self.current_policy):
                validate_evidence(self.approval, self.commit, reports, vsix)
                bad = dict(self.approval)
                bad.pop("fw09_receipt")
                bad["firmware_policy"] = "DOWNLOAD_ONLY"
                with self.assertRaisesRegex(ValueError, "FW-09"):
                    validate_evidence(bad, self.commit, reports, vsix)

    def test_fw09_owner_recorder_rejects_unperformed_scenario_and_stale_inputs(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            installed = root / "installed"
            (installed / "src").mkdir(parents=True)
            (root / "src").mkdir()
            committed = self.current_policy.replace(b"\r\n", b"\n")
            (root / "src" / "firmwareReleasePolicy.js").write_bytes(committed.replace(b"\n", b"\r\n"))
            files = {
                "package.json": json.dumps({"publisher": "niwantha33", "name": "micropython-studio",
                                            "version": "2.8.0"}).encode(),
                "src/build_info.json": json.dumps({"commit": self.commit, "version": "2.8.0"}).encode(),
                "src/firmwareReleasePolicy.js": committed,
            }
            vsix = root / "candidate.vsix"
            with zipfile.ZipFile(vsix, "w") as archive:
                for path, data in files.items():
                    archive.writestr("extension/" + path, data)
                    (installed / path).write_bytes(data)
            args = ["record_fw09.py", "--vsix", str(vsix), "--installed-extension", str(installed),
                    "--confirm-dedicated-boards"]
            for chip in FW09_CHIPS:
                image, log = root / (chip + ".bin"), root / (chip + ".log")
                image.write_bytes(chip.encode())
                log.write_bytes(chip.encode() + b" fixture evidence")
                args.extend(["--board", chip, chip, "4194304", str(image), str(log)])
            with patch.object(record_fw09, "private_dir", return_value=(root, root)), \
                    patch.object(record_fw09, "assert_clean_candidate"), \
                    patch.object(record_fw09.subprocess, "check_output", return_value=committed) as git_show, \
                    patch.object(record_fw09, "output") as output, \
                    patch.object(sys, "argv", args), \
                    patch.dict("os.environ", {"CI": "", "GITHUB_ACTIONS": ""}):
                with patch("builtins.input", return_value="NOT RUN"), self.assertRaisesRegex(ValueError, "incomplete"):
                    record_fw09.main()
                output.assert_not_called()
                with patch("builtins.input", return_value="PASS") as prompt:
                    record_fw09.main()
                    self.assertEqual(prompt.call_count, len(FW09_CHIPS) * len(FW09_SCENARIOS))
                receipt = output.call_args.args[2]
                self.assertEqual(git_show.call_args.args[0], ["git", "show", self.commit + ":src/firmwareReleasePolicy.js"])
                self.assertEqual(receipt["vsix_sha256"], hashlib.sha256(vsix.read_bytes()).hexdigest())
                output.reset_mock()
                (installed / "src" / "build_info.json").write_bytes(b"modified")
                with self.assertRaisesRegex(ValueError, "contents differ"):
                    record_fw09.main()
                output.assert_not_called()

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
