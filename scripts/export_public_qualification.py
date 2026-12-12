#!/usr/bin/env python3
"""Export only the fixed release-evidence schema; never copy raw logs."""
import argparse
import json
from pathlib import Path
import re
import sys


def require(condition):
    if not condition:
        raise ValueError("invalid qualification evidence")


def one_of(value, choices):
    require(isinstance(value, str) and value in choices)
    return value


def receipt(report, firmware, expected_commit):
    require(isinstance(expected_commit, str) and re.fullmatch(r"[0-9a-f]{40}", expected_commit))
    require(isinstance(report, dict) and isinstance(firmware, dict))
    require(report.get("commit") == firmware.get("commit") == expected_commit)
    jobs = report.get("jobs")
    require(isinstance(jobs, list) and bool(jobs))
    states = []
    for job in jobs:
        require(isinstance(job, dict))
        states.append(one_of(job.get("status"), ("PASS", "FAIL", "ERROR")))
    result = one_of(report.get("status"), ("AUTOMATED CHECKS PASS", "FAIL"))
    require((result == "AUTOMATED CHECKS PASS") == all(s == "PASS" for s in states))
    counts = {key: firmware.get(key) for key in ("total", "passed", "failed")}
    require(all(type(n) is int and n >= 0 for n in counts.values()))
    require(counts["total"] == counts["passed"] + counts["failed"])
    status = one_of(firmware.get("status"), ("PASS", "FAIL"))
    require((status == "PASS") == (counts["total"] > 0 and counts["failed"] == 0))
    require(type(firmware.get("dirty")) is bool)
    return (
        {"commit": expected_commit,
         "working_tree": one_of(report.get("working_tree"), ("clean", "dirty")),
         "mode": one_of(report.get("mode"), ("full", "quick")),
         "status": result, "jobs": [{"status": s} for s in states]},
        {"commit": expected_commit, "dirty": firmware["dirty"], "status": status, **counts},
    )


def export(source, output, expected_commit):
    # Only read the two required reports, never walk arbitrary evidence folders.
    require(source.is_dir() and not source.is_symlink())
    docs = []
    for name in ("report.json", "firmware-host.json"):
        path = source / name
        require(path.is_file() and not path.is_symlink())
        docs.append(json.loads(path.read_text(encoding="utf-8")))
    report, firmware = receipt(*docs, expected_commit)
    # Exclusive output directory: never reuse stale artifacts or copy extras.
    output.mkdir(parents=False, exist_ok=False)
    for name, data in (("report.json", report), ("firmware-host.json", firmware)):
        with (output / name).open("x", encoding="utf-8") as stream:
            json.dump(data, stream, sort_keys=True, indent=2)
            stream.write("\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--commit", required=True)
    args = parser.parse_args()
    try:
        export(args.source, args.output, args.commit)
    except Exception:
        print("Public qualification receipt: FAIL (details withheld)")
        return 1
    print("Public qualification receipt: PASS (export only)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
