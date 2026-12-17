"""Fail-closed validation of owner approval and candidate evidence.
No credentials, network access or publication in this module.
"""
import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path

# REL-14 / issue #164: remove this hard hold only in a reviewed implementation
# PR after the upgrade/recovery regression suite is integrated and passes CI.
REL14_IMPLEMENTATION_READY = False


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(value):
    return isinstance(value, str) and re.fullmatch(r"[a-f0-9]{64}", value)


def require_environment_upgrade_ready():
    require(REL14_IMPLEMENTATION_READY is True,
            "REL-14: customer environment upgrade and repair not qualified")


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
    require(approval.get("firmware_policy") == "DOWNLOAD_ONLY", "Unapproved firmware scope")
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


def validate_firmware_policy(policy, source_policy):
    require(policy == source_policy and b"const DESTRUCTIVE_FIRMWARE_ENABLED = false;" in policy
            and b"const ESP_EXPERT_FIRMWARE_ENABLED = false;" in policy,
            "VSIX does not contain the reviewed download-only release policy; FW-09 ESP qualification pending")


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
    validate_firmware_policy(policy, reviewed_firmware_policy())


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
