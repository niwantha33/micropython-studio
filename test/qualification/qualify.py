"""Developer-only qualification report. No physical device access."""
import argparse
import html
import json
import ntpath
import os
import re
from pathlib import Path
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
TEST = ROOT / "test"
REPORT = ROOT / "reports" / "qualification"
REGISTRY = Path(__file__).with_name("features.json")


def git(*args):
    result = subprocess.run(["git", *args], cwd=ROOT, capture_output=True,
                            text=True, encoding="utf-8", errors="replace")
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or "git failed")
    return result.stdout.strip()


def checkout_state():
    """Fail closed on missing Git or any staged, modified or untracked file."""
    try:
        commit = git("rev-parse", "HEAD")
        dirty = bool(git("status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"))
        return commit, dirty or not commit
    except (OSError, RuntimeError):
        return "UNKNOWN", True


def impact(base, features):
    try:
        changes = set(git("diff", "--name-only", base + "...HEAD").splitlines())
        changes.update(git("diff", "--name-only", "HEAD").splitlines())
        changes.update(git("ls-files", "--others", "--exclude-standard").splitlines())
    except (OSError, RuntimeError):
        return None, {f["id"] for f in features}
    # Unknown/shared changes conservatively impact all features.
    known = {p for f in features for p in f["paths"]}
    all_affected = any(p not in known or p in
                       {"src/extension.js", "src/connectionManager.js", "package.json"}
                       for p in changes)
    return sorted(changes), {f["id"] for f in features
                             if all_affected or changes.intersection(f["paths"])}


def run_job(name, argv, timeout=300, env=None):
    start = time.monotonic()
    failure_kind = None
    try:
        p = subprocess.run(argv, cwd=ROOT, capture_output=True,
                           text=True, encoding="utf-8", errors="replace",
                           timeout=timeout, env=env)
        status = "PASS" if p.returncode == 0 else "FAIL"
        log = p.stdout + "\n" + p.stderr
    except subprocess.TimeoutExpired as error:
        status = "ERROR"
        def decoded(value):
            return value.decode("utf-8", errors="replace") if isinstance(value, bytes) else value or ""
        log = decoded(error.stdout) + "\n" + decoded(error.stderr)
        failure_kind = "TIMEOUT"
    except OSError as error:
        status, log = "ERROR", str(error)
        failure_kind = "LAUNCH_ERROR"
    print(f"{name}: {status}", flush=True)
    if status != "PASS" and name != "VS Code suite":
        # CI logs are otherwise name-only: the captured job log is the only
        # evidence of which target/assertion failed. VS Code suite output
        # stays withheld under the safe-diagnostics policy below.
        for line in log.splitlines()[-30:]:
            print(f"  [{name}] {line}", flush=True)
    return {"name": name, "status": status, "seconds": round(time.monotonic()-start, 3),
            "log": log, "failure_kind": failure_kind}


def python_job(filename):
    return run_job(filename, [sys.executable, "-m", "unittest", "discover",
                              "-s", "test", "-p", filename, "-v"], timeout=120)


def feature_status(required, results):
    if not required:
        return "NOT COVERED"
    statuses = [results.get(name, {}).get("status", "NOT RUN") for name in required]
    if "FAIL" in statuses or "ERROR" in statuses:
        return "FAIL"
    if all(s == "PASS" for s in statuses):
        return "PASS"
    return "NOT RUN"


def js_suite_results(files, records):
    grouped = {name: [] for name in files}
    for record in records:
        if record.get("file") in grouped:
            grouped[record["file"]].append(record)
    return {name: {"status": "FAIL" if any(r["status"] == "fail" for r in rows)
                   else "PASS" if rows and all(r["status"] == "pass" for r in rows)
                   else "NOT RUN", "tests": rows}
            for name, rows in grouped.items()}




def safe_js_diagnostics(files, records, source_dir, commands, job, progress=None):
    """Public CI diagnostics are a projection of repository-owned test labels.

    Never print report-supplied titles, errors, stacks, paths or process output.
    For dynamic or hook failures use an allowlisted suite and event ordinal.
    """
    allowed = set(files)
    states = {"pass", "fail", "pending"}
    counts = {status: 0 for status in sorted(states)}
    per_file = {}
    failures = []
    labels = {}
    for name in sorted(allowed):
        source = (source_dir / name).read_text(encoding="utf-8")
        # Only literal labels from the committed test source may be emitted.
        labels[name] = set(re.findall(
            r"""\btest\s*\(\s*(['"])([A-Za-z0-9 ._:/(),+&=-]{1,180})\1\s*,""",
            source))
        labels[name] = {value for _, value in labels[name]}
    if "extension.test.js" in labels:
        for command in commands:
            name = command.get("command")
            if isinstance(name, str) and re.fullmatch(r"micropython-ide\.[A-Za-z0-9_-]+", name):
                labels["extension.test.js"].add("registered " + name)
                labels["extension.test.js"].add("executed " + name)
    for row in records:
        if not isinstance(row, dict) or row.get("status") not in states:
            continue
        state = row["status"]
        counts[state] += 1
        file = row.get("file")
        if not isinstance(file, str) or file not in allowed:
            file = "UNKNOWN_SUITE"
        per_file[file] = per_file.get(file, 0) + 1
        if state == "pass":
            continue
        title = row.get("title")
        matches = [label for label in labels.get(file, set())
                   if isinstance(title, str) and (title == label or title.endswith(" " + label))]
        # Longest exact suffix is unambiguous for literal labels.
        label = max(matches, key=lambda value: (len(value), value)) if matches else "UNMAPPED_TEST_OR_HOOK"
        error = row.get("error")
        reason = "UNCLASSIFIED"
        if isinstance(error, str):
            if "Timed out:" in error or "Timeout of " in error:
                reason = "TIMEOUT"
            elif "Expected values to be strictly equal" in error or "Expected values to be strictly deep-equal" in error:
                reason = "ASSERT_EQUALITY"
            elif "Refusing to run desktop checks" in error:
                reason = "FIXTURE_HOME_MISMATCH"
            elif "EPERM" in error or "EBUSY" in error:
                reason = "FILE_ACCESS"
            elif "ENOENT" in error:
                reason = "MISSING_FILE_OR_COMMAND"
        failures.append({"suite": file, "event": per_file[file], "test": label,
                         "status": state.upper(), "reason": reason})
    missing = sorted(allowed - set(per_file))
    stage = "TEST_RESULTS_AVAILABLE" if records else "NO_TEST_RESULTS"
    log = job.get("log", "")
    if not records and isinstance(log, str):
        if "Could not create isolated qualification Python" in log or "Isolated qualification Python did not execute" in log:
            stage = "FIXTURE_PYTHON_SETUP"
        elif "Failed to run VS Code extension tests" in log:
            stage = "EXTENSION_HOST_LAUNCH_OR_EXIT"
        elif "ESLint" in log or "eslint" in log:
            stage = "LINT_OR_PRETEST"
    # Stage checkpoints contain no user data. Validate against repository
    # filenames and fixed phase names before publishing any diagnostic.
    if isinstance(progress, dict):
        phase = progress.get("stage")
        phases = {"PREPARE_FIXTURE", "PREPARE_PYTHON", "DOWNLOAD_VSCODE", "LAUNCH_VSCODE",
                  "LOAD_TESTS", "RUN_TESTS", "COMPLETE", "TEST_FAILURES", "HOST_EXITED", "FIXTURE_CLEANUP_FAILED", "HOST_CLEANED"}
        if isinstance(phase, str) and phase in phases:
            stage = phase
            file = progress.get("file")
            ordinal = progress.get("ordinal")
            if isinstance(file, str) and file in allowed and type(ordinal) is int and 0 < ordinal <= 100000:
                print("VS Code last test started:", json.dumps({"suite": file, "ordinal": ordinal}), flush=True)
    failure_kind = job.get("failure_kind")
    if failure_kind in ("TIMEOUT", "LAUNCH_ERROR"):
        print("VS Code termination:", failure_kind, flush=True)
    print("VS Code diagnostic counts:", json.dumps(counts, sort_keys=True), flush=True)
    print("VS Code diagnostic stage:", stage, flush=True)
    for row in failures:
        print("VS Code diagnostic:", json.dumps(row, sort_keys=True), flush=True)
    if missing:
        print("VS Code suites without results:", json.dumps(missing), flush=True)


def command_evidence(commands, records):
    """Per-command evidence from exact extension-host test titles, never backend PASS."""
    def result(title):
        matches = [r for r in records if r.get("file") == "extension.test.js"
                   and r.get("title") == "IDE command qualification " + title]
        if len(matches) != 1:
            return "FAIL" if matches else "NOT RUN"
        return {"pass": "PASS", "fail": "FAIL", "pending": "NOT RUN"}.get(
            matches[0].get("status"), "FAIL")

    return [{"command": c["command"],
             "registration_status": result("registered " + c["command"]),
             "host_command_status": result("executed " + c["command"])}
            for c in commands]


DESKTOP_WORKFLOWS = {
    "QA-06-01": ("Project sidebar/configuration", "executed micropython-ide.openMcuConfig"),
    "QA-06-02": ("Device file explorer command", "executed micropython-ide.openFileManager"),
    "QA-06-03": ("Live syntax diagnostic and actual editor save", "desktop workflow live syntax and editor save"),
    "QA-06-04": ("Syntax toggle and diagnostic lifecycle", "executed micropython-ide.togglePythonSyntax"),
    "QA-06-05": ("Manual syntax check while live checking disabled", "executed micropython-ide.checkPythonSyntax"),
    "QA-06-06": ("Settings editor opened", "executed micropython-ide.openStudioSettings"),
    "QA-06-07": ("Native debug launch generation and preservation", "executed micropython-ide.configureNativeDebug"),
    "QA-06-08": ("Help document opened", "executed micropython-ide.openStudioHelp"),
}


def desktop_workflow_evidence(records):
    rows = []
    for code, (name, title) in DESKTOP_WORKFLOWS.items():
        matches = [r for r in records if r.get("file") == "extension.test.js"
                   and r.get("title") == "IDE command qualification " + title]
        status = ("FAIL" if len(matches) > 1 else "NOT RUN" if not matches else
                  {"pass": "PASS", "fail": "FAIL", "pending": "NOT RUN"}.get(matches[0].get("status"), "FAIL"))
        rows.append({"id": code, "name": name, "status": status,
                     "scope": "isolated VS Code extension host; not visual or physical hardware"})
    return rows


def write_report(data, report_dir=None):
    report_dir = REPORT if report_dir is None else report_dir
    report_dir.mkdir(parents=True, exist_ok=True)
    (report_dir / "report.json").write_text(json.dumps(data, indent=2), encoding="utf-8")
    e = lambda value: html.escape(str(value), quote=True)
    rows = "".join(
        "<tr><td>"+e(f["id"])+"</td><td>"+e(f["name"])+"</td><td>"+e(f["status"])+
        "</td><td>"+e("Yes" if f["affected"] else "No")+"</td><td>"+
        e(", ".join(f["evidence"]))+"</td></tr>" for f in data["features"])
    logs = "".join("<details><summary>"+e(j["name"])+" — "+e(j["status"])+
                   " ("+e(j["seconds"])+"s)</summary><pre>"+e(j["log"])+
                   "</pre></details>" for j in data["jobs"])
    page = """<!doctype html><html lang="en"><meta charset="utf-8">
<title>MicroPython Studio qualification</title><style>
body{font:15px system-ui;margin:40px auto;max-width:1100px;padding:0 20px;color:#192433}
table{border-collapse:collapse;width:100%}td,th{padding:10px;text-align:left;border-bottom:1px solid #d7dce2}
th{background:#eef2f6}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f3f5f7;padding:12px}
details{padding:8px;border-bottom:1px solid #ddd}small{color:#4b5563}
</style><h1>MicroPython Studio qualification</h1>"""
    page += "<p><strong>"+e(data["status"])+"</strong> | "+e(data["mode"])+" | "+e(data["commit"])+"</p>"
    page += "<p>Automated evidence only. PASS does not certify physical hardware or uncovered behaviour.</p>"
    page += "<p>Working tree: "+e(data["working_tree"])+" | Comparison: "+e(data["base"])+"</p>"
    page += "<details><summary>Changed files</summary><pre>"+e("\n".join(data["changes"]) if data["changes"] is not None else "Unavailable; all features impacted")+"</pre></details>"
    page += "<table><thead><tr><th>ID</th><th>Feature</th><th>Evidence status</th><th>Affected</th><th>Test suites</th></tr></thead><tbody>"+rows+"</tbody></table><h2>Test evidence</h2>"+logs+"</html>"
    command_table = "".join("<tr><td>"+e(c["command"])+"</td><td>"+e(c["registration_status"])+
                            "</td><td>"+e(c["host_command_status"])+"</td></tr>"
                            for c in data.get("ide_commands", []))
    page = page.removesuffix("</html>") + "<h2>IDE command evidence</h2><p>Host command execution is not physical or visual GUI qualification.</p><table><tr><th>Command</th><th>Registration</th><th>Host execution</th></tr>" + command_table + "</table></html>"
    desktop = "".join("<tr><td>"+e(w["id"])+"</td><td>"+e(w["name"])+"</td><td>"+e(w["status"])+"</td></tr>"
                      for w in data.get("desktop_host_workflows", []))
    page = page.removesuffix("</html>") + "<h2>QA-06 desktop host workflows</h2><p>Automated VS Code editor/API evidence only. Physical board interaction and visual acceptance remain NOT RUN.</p><table><tr><th>ID</th><th>Workflow</th><th>Status</th></tr>" + desktop + "</table></html>"
    inventory = data.get("feature_inventory") or {}
    if inventory:
        page = page.removesuffix("</html>") + "<h2>Feature inventory</h2><p>" + e(inventory.get("status")) + " | " + e(inventory.get("command_count")) + " contributed commands | " + e(inventory.get("test_suite_count")) + " test suites</p><p>Uncovered feature groups: " + e(", ".join(inventory.get("uncovered_features", []))) + "</p><p>Desktop / physical hardware: NOT RUN by this host-only runner.</p></html>"
    (report_dir / "index.html").write_text(page, encoding="utf-8")


def qualification_python(executable, platform, environ):
    """Keep explicit overrides; map Store package paths to verified launch aliases."""
    configured = environ.get("MPS_QUALIFY_PYTHON")
    if configured:
        return configured
    if platform != "win32" or not re.search(
            r"\\WindowsApps\\PythonSoftwareFoundation\.Python\.[^\\]+\\", executable, re.I):
        return executable
    local = environ.get("LOCALAPPDATA", "")
    if ntpath.isabs(local):
        aliases = ntpath.join(local, "Microsoft", "WindowsApps")
        for name in dict.fromkeys((ntpath.basename(executable), "python.exe")):
            command = ntpath.join(aliases, name)
            try:
                result = subprocess.run([command, "-I", "-c", "import sys; print(sys.executable)"],
                                        capture_output=True, text=True, encoding="utf-8",
                                        errors="replace", timeout=10)
                if result.returncode == 0 and ntpath.normcase(ntpath.normpath(result.stdout.strip())) == \
                        ntpath.normcase(ntpath.normpath(executable)):
                    return command
            except (OSError, subprocess.TimeoutExpired):
                continue
    # Let the existing launch diagnostics report failure rather than switch versions.
    return executable


def simulator_python(executable, platform, environ):
    """Use the Studio environment for the live daemon when available."""
    if environ.get("MPS_QUALIFY_PYTHON"):
        return environ["MPS_QUALIFY_PYTHON"]
    venv = Path.home() / ".micropython-studio" / ".venv"
    studio_python = venv / ("Scripts/python.exe" if platform == "win32" else "bin/python")
    if studio_python.is_file():
        return str(studio_python)
    return qualification_python(executable, platform, environ)


def ensure_simulator_deps(python):
    """CI installs requirements only as a dry-run, so live QEMU failed fast
    on missing pyserial/mpremote. Install the pinned pair into the chosen
    qualification Python when absent; no-op when already present."""
    probe = subprocess.run([python, "-I", "-c", "import serial, mpremote"],
                           capture_output=True, timeout=30)
    if probe.returncode == 0:
        return python
    subprocess.run([python, "-m", "pip", "install", "--quiet",
                    "pyserial==3.5", "mpremote==1.29.0"],
                   check=False, timeout=600)
    return python


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--quick", action="store_true")
    parser.add_argument("--require-clean", action="store_true",
                        help="Reject dirty checkout and verify unchanged Git identity after tests")
    parser.add_argument("--base", default=os.environ.get("QUALIFY_BASE", "origin/main"))
    parser.add_argument("--report-dir", type=Path, help="New report directory for an isolated run")
    args = parser.parse_args()
    commit, dirty = checkout_state()
    if args.require_clean and dirty:
        print("Git working tree: FAIL (dirty or Git identity unavailable; no new report produced)", file=sys.stderr)
        return 1
    report_dir = args.report_dir.resolve() if args.report_dir else REPORT
    if args.report_dir:
        # Exclusive directory creation prevents stale JS or host evidence.
        report_dir.mkdir(parents=True, exist_ok=False)
    features = json.loads(REGISTRY.read_text(encoding="utf-8"))["features"]
    python_files = sorted(p.name for p in TEST.glob("test_*.py"))
    js_files = sorted(p.name for p in TEST.glob("*.test.js"))
    mapped = {p for f in features for p in f["python"]}
    mapped_js = {p for f in features for p in f["js"]}
    if mapped != set(python_files) or mapped_js != set(js_files):
        raise SystemExit("Registry mismatch: " + repr((mapped ^ set(python_files),
                                                         mapped_js ^ set(js_files))))
    changes, affected = impact(args.base, features)
    results = {}
    results["Feature inventory audit"] = run_job("Feature inventory audit", ["node", "test/qualification/feature-audit.cjs"], timeout=30)
    results["Firmware safety host qualification"] = run_job("Firmware safety host qualification",
        ["node", "test/qualification/firmware.cjs", "--report", str(report_dir / "firmware-host.json")], timeout=180)
    selected = ({p for f in features if f["critical"] for p in f["python"]}
                if args.quick else set(python_files))
    for filename in sorted(selected):
        results[filename] = python_job(filename)
    js_results = {}
    command_rows = []
    desktop_rows = desktop_workflow_evidence([])
    if not args.quick:
        # v2.9.0 is the QEMU release candidate. A disabled or absent manifest
        # must fail this release gate; mocked lifecycle evidence is not enough.
        results["Live QEMU qualification"] = run_job("Live QEMU qualification",
            ["node", "test/qualification/simulator-matrix.cjs"], timeout=3900,
            env=dict(os.environ, MPS_QUALIFY_PYTHON=ensure_simulator_deps(simulator_python(sys.executable, sys.platform, os.environ))))
        # npm test invokes lint and the real VS Code extension host.
        # npm is a .cmd on Windows; use the Node CLI path supplied by npm,
        # avoiding shell interpolation of user-controlled strings.
        npm_cli = os.environ.get("npm_execpath")
        if npm_cli:
            argv = ["node", npm_cli, "test"]
        else:
            argv = ["npm.cmd" if os.name == "nt" else "npm", "test"]
        if sys.platform.startswith("linux") and not os.environ.get("DISPLAY"):
            argv = ["xvfb-run", "-a", *argv]
        report_dir.mkdir(parents=True, exist_ok=True)
        result_file = report_dir / "js-results.json"
        result_file.unlink(missing_ok=True)
        stage_file = report_dir / "js-stage.json"
        stage_file.unlink(missing_ok=True)
        env = dict(os.environ, MPS_QUALIFY_JS_RESULTS=str(result_file),
                   MPS_QUALIFY_JS_STAGE=str(stage_file),
                   MPS_QUALIFY_PYTHON=qualification_python(sys.executable, sys.platform, os.environ))
        results["VS Code suite"] = run_job("VS Code suite", argv, timeout=600, env=env)
        records = []
        commands = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["contributes"]["commands"]
        if result_file.exists():
            try:
                records = json.loads(result_file.read_text(encoding="utf-8"))
                js_results = js_suite_results(js_files, records)
                command_rows = command_evidence(commands, records)
                desktop_rows = desktop_workflow_evidence(records)
                required = {"micropython-ide.refreshMcuSidebar", "micropython-ide.openMcuConfig",
                            "micropython-ide.configureNativeDebug", "micropython-ide.openFileManager",
                            "micropython-ide.openStudioHelp", "micropython-ide.togglePythonSyntax",
                            "micropython-ide.checkPythonSyntax", "micropython-ide.openStudioSettings"}
                if (any(c["registration_status"] != "PASS" for c in command_rows) or
                        any(c["host_command_status"] != "PASS" for c in command_rows if c["command"] in required) or
                        not required.issubset({c["command"] for c in command_rows}) or
                        any(w["status"] != "PASS" for w in desktop_rows)):
                    results["VS Code suite"]["status"] = "FAIL"
            except (ValueError, OSError, TypeError, KeyError):
                results["VS Code suite"]["status"] = "ERROR"
        if not js_results or any(r["status"] != "PASS" for r in js_results.values()):
            if results["VS Code suite"]["status"] == "PASS":
                results["VS Code suite"]["status"] = "ERROR"
        if results["VS Code suite"]["status"] != "PASS":
            try:
                progress = None
                try:
                    progress = json.loads(stage_file.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    pass
                safe_js_diagnostics(js_files, records if isinstance(records, list) else [], TEST,
                                    commands, results["VS Code suite"], progress)
                for row in command_rows:
                    if row["registration_status"] != "PASS":
                        print("VS Code command registration:", row["command"], row["registration_status"])
                for row in desktop_rows:
                    if row["status"] != "PASS":
                        print("VS Code desktop evidence:", row["id"], row["status"])
            except (OSError, ValueError, TypeError, KeyError):
                print("VS Code diagnostics unavailable (details withheld)")
    audit_data = None
    try:
        audit_data = json.loads(results["Feature inventory audit"]["log"])
        if audit_data.get("status") != "PASS":
            results["Feature inventory audit"]["status"] = "FAIL"
        command_map = {row["command"]: row for row in command_rows}
        for row in audit_data.get("commands", []):
            evidence = command_map.get(row["command"], {})
            row["registration"] = evidence.get("registration_status", "NOT RUN")
            row["host_execution"] = evidence.get("host_command_status", "NOT RUN")
    except (ValueError, TypeError, KeyError, AttributeError):
        results["Feature inventory audit"]["status"] = "ERROR"
    rows = []
    for f in features:
        evidence = f["python"] + f["js"]
        rows.append({"id": f["id"], "name": f["name"],
                     "status": feature_status(evidence, {**results, **js_results}),
                     "affected": f["id"] in affected,
                     "evidence": f["python"] + f["js"]})
    if args.require_clean:
        final_commit, final_dirty = checkout_state()
        changed = final_dirty or final_commit != commit
        dirty = dirty or changed
        status = "FAIL" if changed else "PASS"
        results["Git working tree"] = {
            "name": "Git working tree", "status": status, "seconds": 0,
            "log": "Start: " + commit + "; end: " + final_commit +
                   ("; changed or dirty" if changed else "; clean at both checks")
        }
        print("Git working tree:", status)
    failed = any(j["status"] != "PASS" for j in results.values())
    data = {"mode": "quick" if args.quick else "full", "commit": commit,
            "working_tree": "dirty" if dirty else "clean", "base": args.base,
            "changes": changes, "status": "FAIL" if failed else "AUTOMATED CHECKS PASS",
            "features": rows, "jobs": list(results.values()), "js_results": js_results,
            "ide_commands": command_rows, "feature_inventory": audit_data,
            "desktop_host_workflows": desktop_rows,
            "desktop_host_status": ("NOT RUN" if args.quick else "PASS" if all(w["status"] == "PASS" for w in desktop_rows)
                                    and results["VS Code suite"]["status"] == "PASS" else "FAIL"),
            "desktop_qualification": "NOT RUN", "physical_hardware_qualification": "NOT RUN"}
    write_report(data, report_dir)
    print("Report:", report_dir / "index.html")
    return int(failed)


if __name__ == "__main__":
    sys.exit(main())

