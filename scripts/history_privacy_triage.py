#!/usr/bin/env python3
"""Local historical triage. No matched values, uploads, or history edits."""
import collections
import hmac
import hashlib
import os
from pathlib import Path
import secrets
import sys
import uuid

from history_privacy_audit import gitleaks_locations, private_destination, write_index
from privacy_gate import git, path_rules, text_rules

MAX_TEXT_BYTES = 16 * 1024 * 1024


def versions():
    """Index unique historical blobs with representative commit/path locations."""
    objects = {}
    commits = git("rev-list", "--all", "HEAD").decode("ascii").splitlines()
    for commit in commits:
        raw = git("diff-tree", "--root", "-r", "-m", "--no-commit-id",
                  "--raw", "-z", "--no-abbrev", "--no-renames",
                  "--diff-filter=ACMRT", commit)
        fields = raw.split(b"\0")
        if fields[-1] != b"" or (len(fields) - 1) % 2:
            raise RuntimeError("unexpected raw Git delta")
        for i in range(0, len(fields) - 1, 2):
            meta = fields[i].decode("ascii").split()
            if len(meta) != 5 or not meta[0].startswith(":"):
                raise RuntimeError("unexpected Git delta metadata")
            mode, oid = meta[1], meta[3]
            path = os.fsdecode(fields[i + 1])
            entry = objects.setdefault((mode == "160000", oid), {})
            # One representative commit per distinct path for this object.
            entry.setdefault(path, commit)
    return len(commits), objects


def triage(objects):
    # Ephemeral keyed fingerprints group equal source lines without retaining
    # either matched values or reusable hashes in the private index.
    key = secrets.token_bytes(32)
    groups = {}
    opaque = []

    def add(rule, kind, raw, location):
        fingerprint = hmac.digest(key, raw, "sha256")
        group = groups.setdefault((rule, kind, fingerprint), {
            "rule": rule, "kind": kind, "status": "PENDING_REVIEW",
            "occurrences": 0, "locations": []})
        group["occurrences"] += 1
        group["locations"].append(location)

    for (submodule, oid), paths in objects.items():
        locations = [{"commit": c, "path": p} for p, c in sorted(paths.items())]
        for location in locations:
            for rule in path_rules(location["path"]):
                add(rule, "path", os.fsencode(location["path"]), location)
        reason = None
        size = None
        if submodule:
            reason = "external-submodule"
        else:
            size = int(git("cat-file", "-s", oid))
            if size > MAX_TEXT_BYTES:
                reason = "size-limit"
            else:
                data = git("cat-file", "blob", oid)
                if len(data) != size:
                    raise RuntimeError("blob size changed")
                if b"\0" in data:
                    reason = "binary"
                else:
                    try:
                        decoded = data.decode("utf-8")
                    except UnicodeDecodeError:
                        reason = "non-utf8"
        if reason:
            opaque.append({"object": oid, "size": size, "reason": reason,
                           "locations": locations, "status": "PENDING_REVIEW"})
            continue
        for line_no, line in enumerate(decoded.splitlines(), 1):
            for rule in text_rules(line):
                # One location per distinct path for the matching blob.
                for location in locations:
                    add(rule, "source-line", line.encode("utf-8"),
                        {**location, "line": line_no, "object": oid})
    rows = list(groups.values())
    for i, row in enumerate(rows, 1):
        row["id"] = "P%06d" % i
    for i, row in enumerate(opaque, 1):
        row["id"] = "B%06d" % i
    return rows, opaque


def main():
    try:
        if os.environ.get("CI") or os.environ.get("GITHUB_ACTIONS"):
            raise RuntimeError("local-only audit")
        if git("rev-parse", "--is-shallow-repository").strip() != b"false":
            raise RuntimeError("complete clone required")
        root = Path(os.fsdecode(git("rev-parse", "--show-toplevel").rstrip(b"\r\n"))).resolve()
        os.chdir(root)
        path = private_destination(root).with_name("history-triage-" + uuid.uuid4().hex + ".json")
        git("check-ignore", "--quiet", "--", str(path))
        refs = git("show-ref", "--head")
        count, objects = versions()
        groups, opaque = triage(objects)
        findings = gitleaks_locations()
        if refs != git("show-ref", "--head"):
            raise RuntimeError("refs changed during triage")
        for i, row in enumerate(findings, 1):
            row.update(id="S%06d" % i, status="PENDING_REVIEW")
        data = {"schema": 1, "status": "REVIEW_REQUIRED" if groups or opaque or findings else "NO_PATTERN_FINDINGS",
                "scope": "reachable-local-refs", "commits_examined": count,
                "head": git("rev-parse", "HEAD").decode("ascii").strip(),
                "refs_digest": hashlib.sha256(refs).hexdigest(),
                "unique_objects": len(objects), "privacy_groups": groups,
                "secret_locations": findings, "opaque_objects": opaque}
        write_index(path, data)
        counts = collections.Counter(row["rule"] for row in groups)
        print("Private triage saved under private-evidence; never publish it.")
        print("Commits:", count, "Unique objects:", len(objects))
        print("Privacy groups by rule:", dict(sorted(counts.items())))
        print("Secret locations:", len(findings), "Opaque objects:", len(opaque))
        return int(data["status"] == "REVIEW_REQUIRED")
    except Exception:
        print("Historical triage: ERROR (details withheld)")
        return 2


if __name__ == "__main__":
    sys.exit(main())
