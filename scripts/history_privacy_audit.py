#!/usr/bin/env python3
"""Local-only historical remediation index. No history modification or upload."""
import collections
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import uuid

from privacy_gate import git, inspect_delta


def secret_locations(data):
    """Discard matched text, secrets, author details and commit messages."""
    if not isinstance(data, list):
        raise ValueError("invalid scanner report")
    rows = []
    for item in data:
        if not isinstance(item, dict):
            raise ValueError("invalid scanner finding")
        commit, path, rule, line = (item.get(key) for key in
                                    ("Commit", "File", "RuleID", "StartLine"))
        if not (isinstance(commit, str) and re.fullmatch(r"[0-9a-f]{40,64}", commit)
                and isinstance(path, str) and path
                and isinstance(rule, str) and re.fullmatch(r"[a-zA-Z0-9_-]+", rule)
                and type(line) is int and line > 0):
            raise ValueError("invalid finding location")
        rows.append({"commit": commit, "path": path, "rule": rule, "line": line})
    return rows


def history_locations():
    # Include merge-parent deltas and commits subsequently removed from a tree.
    rows = []
    opaque = 0
    commits = git("rev-list", "--all").decode("ascii").splitlines()
    if not commits:
        raise RuntimeError("no reachable commits")
    for commit in commits:
        counts = collections.Counter()
        inspect_delta(["diff-tree", "--root", "-r", "-m", "--no-commit-id", commit], counts)
        opaque += counts.pop("opaque-binary-not-inspected", 0)
        if counts:
            rows.append({"commit": commit, "rules": dict(sorted(counts.items()))})
    return len(commits), rows, opaque


def gitleaks_locations():
    with tempfile.TemporaryDirectory(prefix="privacy-audit-") as tmp:
        config = Path(tmp) / "default.toml"
        config.write_text("[extend]\nuseDefault = true\n", encoding="utf-8")
        report = Path(tmp) / "redacted.json"
        cmd = ["gitleaks", "git", "--config", str(config),
               "--gitleaks-ignore-path", tmp, "--ignore-gitleaks-allow",
               "--redact=100", "--exit-code", "23", "--no-banner",
               "--log-opts=--all", "--report-format", "json",
               "--report-path", str(report), "."]
        result = subprocess.run(cmd, stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, check=False)
        if result.returncode not in (0, 23):
            raise RuntimeError("secret scanner failed")
        rows = secret_locations(json.loads(report.read_text(encoding="utf-8"))) if report.is_file() else []
        if (result.returncode == 23) != bool(rows):
            raise RuntimeError("inconsistent secret scan")
        return rows


def private_destination(root):
    directory = root / "private-evidence"
    if directory.is_symlink() or (directory.exists() and directory.resolve() != directory):
        raise RuntimeError("unsafe evidence directory")
    path = directory / ("history-audit-" + uuid.uuid4().hex + ".json")
    git("check-ignore", "--quiet", "--", str(path))
    directory.mkdir(mode=0o700, exist_ok=True)
    return path


def write_index(path, data):
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600),
                   "w", encoding="utf-8") as stream:
        json.dump(data, stream, indent=2, sort_keys=True)
        stream.write("\n")


def main():
    try:
        if os.environ.get("CI") or os.environ.get("GITHUB_ACTIONS"):
            raise RuntimeError("local-only audit")
        if git("rev-parse", "--is-shallow-repository").strip() != b"false":
            raise RuntimeError("complete clone required")
        root = Path(os.fsdecode(git("rev-parse", "--show-toplevel").rstrip(b"\r\n"))).resolve()
        os.chdir(root)
        destination = private_destination(root)
        # A changing set of refs would make the two scans incomparable.
        refs = git("show-ref", "--head")
        commit_count, privacy, opaque = history_locations()
        secrets = gitleaks_locations()
        if refs != git("show-ref", "--head"):
            raise RuntimeError("refs changed during audit")
        data = {"schema": 1, "scope": "reachable-local-refs",
                "commits_examined": commit_count, "privacy_commits": privacy,
                "secret_locations": secrets, "opaque_deltas": opaque,
                "status": "REVIEW_REQUIRED" if privacy or secrets or opaque else "NO_PATTERN_FINDINGS"}
        write_index(destination, data)
        print("Historical audit complete. Private index saved under private-evidence; never publish it.")
        print("Commits:", commit_count, "Privacy commits:", len(privacy),
              "Secret findings:", len(secrets), "Opaque deltas:", opaque)
        return int(data["status"] == "REVIEW_REQUIRED")
    except Exception:
        print("Historical audit: ERROR (details withheld; no completed result)")
        return 2


if __name__ == "__main__":
    sys.exit(main())
