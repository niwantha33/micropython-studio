"""Read-only local multi-board evidence dashboard. Never opens a serial port."""
import argparse
import html
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time

from sandbox_core import ROOT, REPORT, GROUPS, PROFILES, coverage_outcome, validate_hardware_evidence

MIN_CYCLES = 100


def backend_status(report):
    if (report.get("status") == "FAIL" or report.get("error") or report.get("cleanup_error") or
            any(v == "FAIL" for v in report["groups"].values())):
        return "FAIL"
    if report.get("working_tree") != "clean" or report.get("cycles") != MIN_CYCLES:
        return "INCOMPLETE"
    start, end = report.get("runtime_start"), report.get("runtime_end")
    if (not isinstance(start, dict) or start != end or
            not re.fullmatch(r"[0-9a-f]{64}", str(start.get("device_id_sha256", ""))) or
            not start.get("firmware_identity")):
        return "INCOMPLETE"
    exempt = {"wifi", "remote"} if not PROFILES[report["board_profile"]][1] else set()
    if any(report["groups"].get(group) != ("NOT APPLICABLE" if group in exempt else "PASS")
           for group, _ in GROUPS):
        return "INCOMPLETE"
    checks = report.get("tests", [])
    if not isinstance(checks, list) or any(not isinstance(row, dict) for row in checks):
        return "INCOMPLETE"
    core = [row for row in checks if row.get("name") == "Production hardware qualification"]
    if (len(core) != 1 or core[0].get("status") != "PASS" or
            not isinstance(core[0].get("evidence"), dict) or
            not validate_hardware_evidence(core[0]["evidence"], report, True)):
        return "INCOMPLETE"
    required = {
        "project": {"Project fixture and CRUD"},
        "package": {"Download and import umqtt.simple"},
        "wifi": {"Wi-Fi scan and connection"},
        "remote": {"WebREPL login / run / reconnect", "Wireless upload and byte verification",
                   "Wireless download integrity"},
    }
    for group, names in required.items():
        if group in exempt:
            continue
        rows = [row for row in checks if row.get("group") == group]
        if ({row.get("name") for row in rows} != names or len(rows) != len(names) or
                any(row.get("status") != "PASS" for row in rows)):
            return "INCOMPLETE"
    return "PASS" if report.get("status") == "SELECTED BACKEND CHECKS PASS" else "INCOMPLETE"


def collect(root, commit, *, now_ns=None):
    now_ns = time.time_ns() if now_ns is None else now_ns
    history, rejected = [], []
    root = Path(root)
    for path in sorted(root.glob("*/report.json")):
        run = path.parent.name
        if not re.fullmatch(r"[0-9a-f]{16}", run) or path.is_symlink() or path.parent.is_symlink():
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                raise ValueError("Invalid report object")
            if data.get("schema") != 2:
                raise ValueError("Legacy report; lacks current identity/cycle evidence")
            if data.get("run_id") != run or data.get("board_profile") not in PROFILES:
                raise ValueError("Invalid run or board profile")
            start, end = data.get("started_ns"), data.get("finished_ns")
            if type(start) is not int or type(end) is not int or not 0 < start <= end <= now_ns:
                raise ValueError("Invalid run timestamps")
            if not isinstance(data.get("groups"), dict) or set(data["groups"]) != {g for g, _ in GROUPS}:
                raise ValueError("Missing or unknown groups")
            if not (path.parent / "index.html").is_file() or (path.parent / "index.html").is_symlink():
                raise ValueError("Missing HTML evidence")
            if not re.fullmatch(r"[0-9a-f]{40}", str(data.get("commit", ""))):
                raise ValueError("Invalid source revision")
            backend = backend_status(data)
            release = coverage_outcome(data) if backend == "PASS" else backend
            if data.get("host_status") == "FAIL" or data.get("flash_status") == "FAIL":
                release = "FAIL"
            history.append({"run_id": run, "profile": data["board_profile"], "commit": data["commit"],
                            "finished_ns": end, "cycles": data.get("cycles"),
                            "runtime": data.get("runtime_start"), "groups": data["groups"],
                            "backend": backend, "release": release, "host": data.get("host_status", "NOT RUN"),
                            "flash": data.get("flash_status", "NOT RUN")})
        except (ValueError, OSError, TypeError, KeyError, AttributeError) as exc:
            rejected.append({"run_id": run, "reason": str(exc)})
    history.sort(key=lambda row: (row["finished_ns"], row["run_id"]), reverse=True)
    rows = []
    for profile in PROFILES:
        latest = next((row for row in history if row["profile"] == profile and row["commit"] == commit), None)
        rows.append(latest or {"profile": profile, "backend": "NOT RUN", "release": "NOT RUN",
                               "groups": {}, "run_id": None})
    def outcome(key):
        values = [row[key] for row in rows]
        if "FAIL" in values:
            return "FAIL"
        return "PASS" if not rejected and all(v == "PASS" for v in values) else "INCOMPLETE"
    return {"commit": commit, "minimum_cycles": MIN_CYCLES, "backend": outcome("backend"),
            "release": outcome("release"), "boards": rows, "history": history, "rejected": rejected}


def write_dashboard(root=REPORT, commit=None):
    root = Path(root)
    if commit is None:
        commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    data = collect(root, commit)
    root.mkdir(parents=True, exist_ok=True)
    e = lambda value: html.escape(str(value), quote=True)
    def link(row):
        run = row["run_id"]
        return '<a href="' + e(run) + '/index.html">' + e(run) + '</a>' if run else "NOT RUN"
    rows = "".join("<tr><td>" + e(row["profile"]) + "</td><td>" + link(row) + "</td><td>" +
                   e(row.get("cycles", "—")) + "</td>" +
                   "".join("<td>" + e(row["groups"].get(g, "NOT RUN")) + "</td>" for g, _ in GROUPS) +
                   "<td>" + e(row.get("host", "NOT RUN")) + "</td><td>" + e(row.get("flash", "NOT RUN")) +
                   "</td><td>" + e(row["backend"]) + "</td><td>" + e(row["release"]) + "</td></tr>"
                   for row in data["boards"])
    history = "".join("<tr><td>" + link(row) + "</td><td>" + e(row["profile"]) + "</td><td>" +
                      e(row["commit"]) + "</td><td><pre>" + e(json.dumps(row["runtime"], indent=2)) +
                      "</pre></td><td>" + e(row["backend"]) + "</td><td>" + e(row["release"]) + "</td></tr>"
                      for row in data["history"])
    page = ('<!doctype html><html lang="en"><meta charset="utf-8"><title>Hardware regression matrix</title>'
            '<style>body{font:14px system-ui;margin:24px;color:#172033;background:#f4f7fb}'
            'table{border-collapse:collapse;background:white;width:100%;margin-bottom:24px}'
            'td,th{border:1px solid #dbe2ea;padding:7px;text-align:left}th{background:#e7edf6}'
            'pre{white-space:pre-wrap;overflow-wrap:anywhere}</style><h1>MicroPython Studio — regression matrix</h1>'
            '<p>Commit: ' + e(commit) + ' | Required cycles: ' + str(MIN_CYCLES) +
            ' | Backend matrix: <strong>' + e(data["backend"]) + '</strong> | Release: <strong>' +
            e(data["release"]) + '</strong></p><p>Latest completed run per profile and commit; no merging of partial runs. '
            'Local evidence is not signed attestation; header variants are operator-selected.</p><table><tr>'
            '<th>Board</th><th>Run</th><th>Cycles</th>' + "".join("<th>" + e(g) + "</th>" for g, _ in GROUPS) +
            '<th>Host</th><th>Flash</th><th>Backend</th><th>Release</th></tr>' + rows +
            '</table><h2>History (all commits)</h2><table><tr><th>Run</th><th>Board</th><th>Commit</th>'
            '<th>Observed identity</th><th>Backend</th><th>Release</th></tr>' + history +
            '</table><h2>Rejected or legacy reports</h2><pre>' + e(json.dumps(data["rejected"], indent=2)) +
            '</pre></html>')
    for name, content in (("matrix.json", json.dumps(data, indent=2)), ("matrix.html", page)):
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=root, delete=False) as f:
            temp = Path(f.name)
            f.write(content)
        try:
            os.replace(temp, root / name)
        finally:
            temp.unlink(missing_ok=True)
    return data, root / "matrix.html"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reports", type=Path, default=REPORT)
    parser.add_argument("--require", choices=("backend", "release"))
    args = parser.parse_args()
    data, page = write_dashboard(args.reports)
    print(page, "Backend:", data["backend"], "Release:", data["release"])
    raise SystemExit(int(bool(args.require and data[args.require] != "PASS")))
