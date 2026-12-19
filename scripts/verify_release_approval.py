"""Fail-closed validation of owner approval and candidate evidence.
No credentials, network access or publication in this module.
"""
import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path

# REL-14 implementation suites are registered and passed Windows/Linux main CI.
# Installed legacy-upgrade acceptance remains a separate mandatory owner gate.
REL14_IMPLEMENTATION_READY = True

FW09_CHIPS = ("esp32", "esp32s2", "esp32s3", "esp32c3")
FW09_SCENARIOS = (
    "backup_and_recovery", "flash_and_readback", "runtime_after_flash",
    "wrong_chip_rejected", "cancel_preserves_device", "erase_and_blank_board_recovery",
)
FW09_SCOPE = "OWNER_ATTESTED_PHYSICAL"
FW09_POLICY = "ESP_MANUAL_QUALIFIED"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(value):
    return isinstance(value, str) and re.fullmatch(r"[a-f0-9]{64}", value)


def require_environment_upgrade_ready():
    require(REL14_IMPLEMENTATION_READY is True,
            "REL-14: customer environment upgrade and repair not qualified")


def validate_fw09_receipt(receipt, commit, version, vsix_sha256):
    """Validate owner-attested physical scope, never infer it from host mocks."""
    require(isinstance(receipt, dict) and set(receipt) == {
        "schema", "scope", "status", "commit", "version", "vsix_sha256", "boards"
    }, "FW-09 physical receipt missing or invalid")
    require(type(receipt["schema"]) is int and receipt["schema"] == 1
            and receipt["scope"] == FW09_SCOPE and receipt["status"] == "PASS"
            and receipt["commit"] == commit and receipt["version"] == version
            and digest(vsix_sha256) and receipt["vsix_sha256"] == vsix_sha256,
            "FW-09 physical receipt must match exact candidate")
    boards = receipt["boards"]
    require(isinstance(boards, dict) and set(boards) == set(FW09_CHIPS),
            "FW-09 physical acceptance required for every enabled ESP chip")
    evidence_hashes = set()
    for chip in FW09_CHIPS:
        board = boards[chip]
        require(isinstance(board, dict) and set(board) == {
            "board_model", "flash_bytes", "image_sha256", "evidence_sha256", "scenarios"
        }, "FW-09 incomplete board receipt: " + chip)
        require(isinstance(board["board_model"], str)
                and 0 < len(board["board_model"].strip()) <= 100
                and type(board["flash_bytes"]) is int and board["flash_bytes"] > 0
                and digest(board["image_sha256"]) and digest(board["evidence_sha256"]),
                "FW-09 missing board, image or physical evidence: " + chip)
        require(board["evidence_sha256"] not in evidence_hashes,
                "FW-09 separate physical evidence required for each chip")
        evidence_hashes.add(board["evidence_sha256"])
        require(board["scenarios"] == dict.fromkeys(FW09_SCENARIOS, "PASS"),
                "FW-09 physical scenarios incomplete: " + chip)


def validate_rel14_receipt(receipt, commit, version, vsix_sha256):
    require(isinstance(receipt, dict)
            and type(receipt.get("schema")) is int and receipt["schema"] == 2
            and receipt.get("scope") == "WINDOWS_INSTALLED_OWNER_ATTESTED"
            and receipt.get("status") == "PASS" and receipt.get("upgrade_from") == "2.7.1"
            and receipt.get("commit") == commit and receipt.get("version") == version
            and receipt.get("vsix_sha256") == vsix_sha256
            and digest(receipt.get("baseline_receipt_sha256")),
            "REL-14 installed legacy upgrade receipt missing or stale")
    retired = receipt.get("baseline_retired_packages")
    require(isinstance(retired, list) and retired and all(isinstance(x, str) for x in retired)
            and set(retired) <= {"mpflash", "diskcache"}, "REL-14 missing retired-package baseline")
    tree = receipt.get("legacy_tree")
    require(isinstance(tree, dict) and set(tree) == {"sha256", "files", "directories", "bytes"}
            and digest(tree["sha256"]) and all(type(tree[k]) is int and tree[k] >= 0
            for k in ("files", "directories", "bytes")) and tree["files"] > 0,
            "REL-14 complete preserved backup evidence missing")
    checks = ("installed_files", "pins", "pip_check", "retired_absent", "journal",
              "backup_metadata", "backup_complete_tree")
    scenarios = ("legacy_setup_and_real_packages", "upgrade_without_manual_directory_rename",
                 "cancel_preserves_original", "repair_consent_and_progress",
                 "network_failure_and_retry", "locked_directory_and_recovery",
                 "interrupted_setup_restart_and_retry", "second_window_and_active_tool_blocked",
                 "healthy_setup_reuses_environment", "project_and_device_configuration_preserved",
                 "studio_workflows_after_upgrade", "no_automatic_backup_reactivation")
    require(receipt.get("checks") == dict.fromkeys(checks, "PASS")
            and receipt.get("owner_scenarios") == dict.fromkeys(scenarios, "PASS"),
            "REL-14 installed scenarios incomplete")


def validate_approval(approval, commit, version):
    require(isinstance(approval, dict), "Approval must be a JSON object")
    require(re.fullmatch(r"[a-f0-9]{40}", commit), "Invalid candidate commit")
    require(approval.get("commit") == commit and approval.get("version") == version,
            "Owner approval does not match exact tagged source/version")
    for field in ("ci_run_id", "serial_run_id", "privacy_run_id"):
        require(type(approval.get(field)) is int and approval[field] > 0,
                "Invalid approved run ID: " + field)
    for field in ("vsix_sha256", "desktop_evidence_sha256", "hardware_evidence_sha256", "privacy_evidence_sha256", "environment_upgrade_evidence_sha256"):
        require(digest(approval.get(field)), "Missing or invalid evidence hash: " + field)
    require(approval.get("desktop_acceptance") == "PASS", "Installed desktop acceptance missing")
    require(approval.get("hardware_acceptance") == "PASS", "Physical acceptance missing")
    require(approval.get("privacy_acceptance") == "OWNER_REVIEW_COMPLETE", "Historical privacy owner review missing")
    require(approval.get("environment_upgrade_acceptance") == "PASS", "REL-14 installed upgrade acceptance missing")
    require(approval.get("environment_upgrade_from") == "2.7.1", "REL-14 legacy upgrade baseline missing")
    validate_rel14_receipt(approval.get("environment_upgrade_receipt"), commit, version, approval["vsix_sha256"])
    policy = approval.get("firmware_policy")
    require(policy in ("DOWNLOAD_ONLY", FW09_POLICY), "Unapproved firmware scope")
    if policy == FW09_POLICY:
        validate_fw09_receipt(approval.get("fw09_receipt"), commit, version, approval["vsix_sha256"])
    else:
        require("fw09_receipt" not in approval, "FW-09 receipt does not match download-only scope")
    require(approval.get("owner_approved") is True, "Explicit owner approval missing")


def validate_run(run, commit, expected_name, expected_id):
    require(run.get("id") == expected_id and run.get("name") == expected_name,
            "Wrong approved workflow run")
    require(run.get("head_sha") == commit and run.get("head_branch") == "main"
            and run.get("event") == "push" and run.get("status") == "completed"
            and run.get("conclusion") == "success",
            "Approved run is not a successful main push for the exact candidate")


def validate_host_evidence(commit, report_dir):
    report = json.loads((report_dir / "report.json").read_text(encoding="utf-8"))
    firmware = json.loads((report_dir / "firmware-host.json").read_text(encoding="utf-8"))
    require(report.get("commit") == commit and report.get("working_tree") == "clean"
            and report.get("mode") == "full" and report.get("status") == "AUTOMATED CHECKS PASS",
            "Full qualification evidence is missing, dirty, stale or failed")
    jobs = report.get("jobs", [])
    require(bool(jobs) and all(j.get("status") == "PASS" for j in jobs),
            "Qualification contains failed or missing jobs")
    require(firmware.get("commit") == commit and firmware.get("dirty") is False
            and firmware.get("status") == "PASS" and firmware.get("total", 0) > 0
            and firmware.get("total") == firmware.get("passed") and firmware.get("failed") == 0,
            "Firmware host qualification is not passing for exact candidate")


def validate_firmware_policy(policy, source_policy, approved_scope="DOWNLOAD_ONLY"):
    require(policy == source_policy, "VSIX firmware policy differs from reviewed source")
    require(approved_scope in ("DOWNLOAD_ONLY", FW09_POLICY), "Unapproved firmware scope")
    # Windows Git checkouts may use CRLF; retain exact byte equality above.
    generic = re.findall(rb"^const DESTRUCTIVE_FIRMWARE_ENABLED = (true|false);\r?$", policy, re.M)
    esp = re.findall(rb"^const ESP_EXPERT_FIRMWARE_ENABLED = (true|false);\r?$", policy, re.M)
    expected = b"true" if approved_scope == FW09_POLICY else b"false"
    require(generic == [b"false"] and esp == [expected],
            "FW-09 packaged firmware policy does not match owner-qualified scope")


def reviewed_firmware_policy():
    return (Path(__file__).resolve().parents[1] / "src" / "firmwareReleasePolicy.js").read_bytes()


def validate_evidence(approval, commit, report_dir, vsix_dir):
    validate_host_evidence(commit, report_dir)
    files = list(vsix_dir.glob("*.vsix"))
    require(len(files) == 1 and files[0].is_file(), "Expected one approved VSIX")
    actual = hashlib.sha256(files[0].read_bytes()).hexdigest()
    require(actual == approval["vsix_sha256"], "Approved VSIX SHA-256 mismatch")
    with zipfile.ZipFile(files[0]) as package:
        manifest = json.loads(package.read("extension/package.json"))
        build = json.loads(package.read("extension/src/build_info.json"))
        policy = package.read("extension/src/firmwareReleasePolicy.js")
    require(manifest.get("version") == approval["version"] and build.get("version") == approval["version"]
            and build.get("commit") == commit, "VSIX build identity does not match approval")
    # Recheck all owner evidence here too, even if invoked without CLI preflight.
    validate_approval(approval, commit, approval["version"])
    validate_firmware_policy(policy, reviewed_firmware_policy(), approval["firmware_policy"])


def main():
    # Secret is read from stdin; never print its contents.
    mode, commit, version, *paths = sys.argv[1:]
    require_environment_upgrade_ready()
    approval = json.load(sys.stdin)
    validate_approval(approval, commit, version)
    if mode == "ids":
        print(approval["ci_run_id"], approval["serial_run_id"], approval["privacy_run_id"])
    elif mode == "verify":
        ci, serial, privacy, reports, windows, vsix = map(Path, paths)
        validate_run(json.loads(ci.read_text()), commit, "CI - Build, Test & Release", approval["ci_run_id"])
        validate_run(json.loads(serial.read_text()), commit, "Serial behavioural baseline", approval["serial_run_id"])
        validate_run(json.loads(privacy.read_text()), commit, "SEC-PRIV-01 privacy gate", approval["privacy_run_id"])
        validate_host_evidence(commit, windows)
        validate_evidence(approval, commit, reports, vsix)
        print("Exact candidate, main CI evidence and owner-approved VSIX verified")
    else:
        raise ValueError("Unknown verification mode")


if __name__ == "__main__":
    main()
