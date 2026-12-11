"""QA-07 Pico firmware-target evidence matrix; no serial access on import/collection."""
import argparse
import json
import re
from pathlib import Path
import subprocess
import time

from sandbox_core import ROOT, PROFILES, runtime_identity
from hardware_rta_stress import CASES, read_transport, ring_snapshot

PICO_PROFILES = {name: (family, wireless) for name, (family, wireless, _) in PROFILES.items()
                 if family.startswith("rp")}
TARGETS = ("Pico", "Pico W", "Pico 2", "Pico 2 W")
HEADER_BASE = {"Pico H": "Pico", "Pico WH": "Pico W", "Pico 2 H": "Pico 2", "Pico 2 WH": "Pico 2 W"}
REPORTS = ROOT / "reports" / "qualification" / "pico-matrix"
CORE_IDS = {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 18, 19, 20, 28, 38, 39}
WIRELESS_IDS = set(range(30, 38))


def target(profile):
    return HEADER_BASE.get(profile, profile)


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def snapshot(session, profile):
    identity = runtime_identity(session, profile)
    from hardware_debug import require_fixed_firmware
    scope = require_fixed_firmware(session)
    native = session.code("import dbg; print(dbg.rta_transport_revision() if hasattr(dbg,'rta_transport_revision') else None)").strip()
    require(native == "1", "Expected native RTA transport revision 1")
    ring = ring_snapshot(session)
    family, _ = PICO_PROFILES[profile]
    if family == "rp2350":
        require(ring.get("revision") == 1 and ring.get("capacity_bytes") == 32767,
                "Expected RP2350 32 KiB candidate ring")
    elif ring["status"] == "OBSERVED":
        require(ring.get("revision") == 1, "Unknown RP2040 ring revision")
    transport = read_transport(session)
    require(transport is not None, "QA-07 requires debugger pump and CDC transport revision 2")
    return dict(identity, scope_step_revision=scope["scope_step_revision"],
                native_rta_transport_revision=int(native), pump_transport_revision=transport["pump"]["revision"],
                cdc_transport_revision=transport["cdc"]["revision"],
                ring={k: v for k, v in ring.items() if k != "reservation_peak_bytes"})


def validate(report):
    """Require full functional evidence, even if a report's top-level status says PASS."""
    profile = report.get("pico_profile")
    require(profile in PICO_PROFILES, "Unknown Pico profile")
    family, wireless = PICO_PROFILES[profile]
    require(report.get("board") == family and report.get("pico_firmware_target") == target(profile),
            "Profile/firmware target mismatch")
    require(report.get("status") == "PASS" and not report.get("error") and not report.get("cleanup_error"),
            "Hardware run failed")
    require(report.get("cycles") == 100 and report.get("rta_stress") is True and bool(report.get("debug_port")),
            "Full USB/debug stress workload missing")
    require(report.get("wifi_webrepl", False) is wireless, "Wireless coverage mismatch")
    require(report.get("port") and report["port"] != report["debug_port"] and
            report.get("debug_adapter_pairing") == "matching_usb_identity", "USB pairing evidence missing")
    rows = report.get("tests", [])
    require(isinstance(rows, list) and all(isinstance(row, dict) and row.get("status") == "PASS" for row in rows),
            "Failed or malformed hardware checks")
    names = [row.get("name", "") for row in rows]
    require(len(names) == len(set(names)), "Duplicate check names")
    by_name = {row["name"]: row.get("evidence") for row in rows}
    by_id = {}
    for row in rows:
        match = re.match(r"^HIL-(\d{3}) ", row["name"])
        require(match is not None, "Invalid HIL check ID")
        by_id.setdefault(int(match[1]), []).append(row.get("evidence"))
    expected = CORE_IDS | {21, 22, 23, 24, 25, 26, 27, 29} | (WIRELESS_IDS if wireless else set())
    require(set(by_id) == expected and all(len(v) == (6 if k == 29 else 1) for k, v in by_id.items()),
            "Missing/duplicate/unexpected HIL checks")
    start, end = by_id[38][0], by_id[39][0]
    require(isinstance(start, dict) and start == end and
            re.fullmatch(r"[0-9a-f]{64}", str(start.get("device_id_sha256", ""))) and
            isinstance(start.get("firmware_identity"), str), "Runtime identity changed or missing")
    from sandbox_core import validate_identity
    validate_identity(profile, start["firmware_identity"])
    require(start.get("scope_step_revision") == 1 and start.get("native_rta_transport_revision") == 1 and
            start.get("pump_transport_revision") == start.get("cdc_transport_revision") == 2,
            "Candidate firmware revision evidence missing")
    ring = start.get("ring")
    require(isinstance(ring, dict) and ring.get("status") in ("OBSERVED", "UNAVAILABLE"), "Missing ring telemetry")
    if family == "rp2350":
        require(ring.get("revision") == 1 and ring.get("capacity_bytes") == 32767, "Wrong RP2350 ring")
    total = 0
    for name, _, _, iterations, pace in CASES:
        evidence = by_name.get(name)
        count = iterations * 6 + 2
        require(isinstance(evidence, dict) and evidence.get("iterations") == iterations and
                evidence.get("pace_us") == pace and evidence.get("target_events") == count and
                evidence.get("observed_target_events") == count and evidence.get("fixture_finished") is True and
                evidence.get("ring_lost_delta_bytes") == 0 and evidence.get("rta_transport_revision") == 1,
                "Incomplete or lossy stress window: " + name)
        transport = evidence.get("transport", {})
        require(transport.get("status") == "PASS" and transport.get("revision") == 2, "Missing transport integrity: " + name)
        delta = transport.get("delta", {})
        pump, cdc, host = (delta.get(key, {}) for key in ("pump", "cdc", "host"))
        require(all(type(v) is int and v >= 0 for row in (pump, cdc, host) for v in row.values()) and
                pump.get("trace_drained", 0) > 0 and pump.get("trace_drained") == pump.get("trace_written") and
                pump.get("trace_dropped") == pump.get("reply_dropped") == 0 and
                cdc.get("submit_errors") == cdc.get("callback_errors") == cdc.get("xfer_errors") == 0 and
                cdc.get("accepted", 0) >= count * 11 and cdc.get("accepted") == cdc.get("completed") ==
                host.get("received_bytes") == host.get("frame_bytes") and host.get("discarded_bytes") == 0,
                "Transport byte conservation missing: " + name)
        total += count
    require({by_name.get("HIL-029 RTA reattach %d" % i, {}).get("cycle") for i in range(1, 7)} == set(range(1, 7)),
            "Missing debugger reconnect evidence")
    if wireless:
        require(by_id[32][0].get("usb_fixture_identity_verified") is True and
                by_id[33][0].get("explicit_rejection") is True and
                by_id[33][0].get("valid_login_after_rejection") is True and
                by_id[34][0].get("identity_verified_each_cycle") is True and
                by_id[34][0].get("cycles", 0) >= 5, "Wireless identity or reconnect evidence missing")
        up, down = by_id[35][0], by_id[36][0]
        require(up.get("bytes") == down.get("bytes") == 2048 and
                re.fullmatch(r"[0-9a-f]{64}", str(up.get("sha256", ""))) and
                up["sha256"] == down.get("sha256"), "Wireless file integrity missing")
        require(by_id[37][0].get("usb_reusable") is True and
                by_id[37][0].get("wlan_state_restored") is True and
                by_id[37][0].get("owned_files_removed") is True, "Wireless cleanup evidence missing")
    return {"profile": profile, "target": target(profile), "runtime": start, "target_events": total,
            "wireless": "PASS" if wireless else "NOT APPLICABLE"}


def collect(directory, commit):
    history = []
    for path in sorted(Path(directory).glob("*/report.json")):
        if path.is_symlink() or path.parent.is_symlink():
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            require(isinstance(data, dict) and data.get("run_id") == path.parent.name and
                    re.fullmatch(r"[0-9a-f]{32}", path.parent.name), "Invalid run identity")
            require(data.get("pico_profile") in PICO_PROFILES and
                    re.fullmatch(r"[0-9a-f]{40}", str(data.get("commit", ""))), "Invalid profile or source commit")
            start, end = data.get("started_ns"), data.get("finished_ns")
            require(type(start) is int and type(end) is int and 0 < start <= end <= time.time_ns(),
                    "Invalid run timestamps")
            row = {"profile": data["pico_profile"], "target": target(data["pico_profile"]),
                   "commit": data["commit"], "run_id": data["run_id"], "finished_ns": end,
                   "working_tree": data.get("working_tree")}
            try:
                row.update(validate(data))
                row["status"] = "PASS" if data.get("working_tree") == "clean" else "INCOMPLETE"
                if row["status"] == "INCOMPLETE":
                    row["reason"] = "Functional checks passed; dirty source tree"
            except (RuntimeError, ValueError, KeyError, TypeError, AttributeError) as exc:
                row.update(status="FAIL", reason=str(exc))
            history.append(row)
        except (RuntimeError, ValueError, OSError, TypeError, KeyError) as exc:
            history.append({"run_id": path.parent.name, "status": "REJECTED", "reason": str(exc)})
    history.sort(key=lambda x: (x.get("finished_ns", 0), x["run_id"]), reverse=True)
    boards = []
    for profile in PICO_PROFILES:
        latest = next((x for x in history if x.get("profile") == profile and x.get("commit") == commit), None)
        boards.append(latest or {"profile": profile, "target": target(profile), "status": "NOT RUN"})
    targets = []
    for board in TARGETS:
        latest = next((x for x in history if x.get("target") == board and x.get("commit") == commit), None)
        targets.append(latest or {"target": board, "status": "NOT RUN"})
    # Do not treat re-labelled runs of the same MCU as distinct board targets.
    ids = [x["runtime"]["device_id_sha256"] for x in targets if x["status"] == "PASS"]
    duplicate = len(ids) != len(set(ids))
    status = ("FAIL" if duplicate or any(x["status"] == "FAIL" for x in targets) else
              "PASS" if all(x["status"] == "PASS" for x in targets) and
              not any(x["status"] == "REJECTED" for x in history) else "INCOMPLETE")
    return {"commit": commit, "status": status, "firmware_targets": targets, "physical_profiles": boards,
            "duplicate_target_mcu": duplicate, "history": history,
            "scope": "QA-07 functional firmware-target matrix; header variants operator-selected; flashed binary hash and release qualification not established"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reports", type=Path, default=REPORTS)
    parser.add_argument("--require-pass", action="store_true")
    args = parser.parse_args()
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    data = collect(args.reports, commit)
    args.reports.mkdir(parents=True, exist_ok=True)
    (args.reports / "matrix.json").write_text(json.dumps(data, indent=2), encoding="utf-8")
    for row in data["physical_profiles"]:
        print(row["profile"], ":", row["status"])
    print("QA-07 firmware targets:", data["status"], "\nReport:", args.reports / "matrix.json")
    return int(args.require_pass and data["status"] != "PASS")


if __name__ == "__main__":
    raise SystemExit(main())
