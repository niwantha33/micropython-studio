#!/usr/bin/env python3
"""SEC-PRIV-06: local owner review; never export values or rewrite history."""
import argparse
import collections
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import sys
import uuid

from history_privacy_audit import private_destination, write_index
from history_privacy_triage import MAX_TEXT_BYTES
from privacy_gate import git, path_rules, text_rules, scan_snapshot

GROUPS = ("privacy_groups", "secret_locations", "opaque_objects")
RULES = {"email-address", "literal-credential", "literal-device-id", "mac-address",
         "personal-home-path", "private-key", "private-file", "private-evidence-path"}
DECISIONS = {"PENDING_REVIEW", "FALSE_POSITIVE", "CREDENTIAL_INVALIDATED",
             "EXPOSURE_REMOVED", "RESIDUAL_RISK_ACCEPTED", "BINARY_REVIEWED"}
CREDENTIAL_RULES = {"literal-credential", "private-key"}
HEX = re.compile(r"(?:[0-9a-f]{40}|[0-9a-f]{64})\Z")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def identity():
    return {"head": git("rev-parse", "HEAD").decode("ascii").strip(),
            "refs_digest": digest(git("show-ref", "--head"))}


def read_private(root, path, prefix):
    directory = root / "private-evidence"
    path = Path(path)
    if not path.is_absolute():
        path = root / path
    if (directory.is_symlink() or directory.resolve() != directory or
            path.parent.resolve() != directory or path.is_symlink() or
            not path.name.startswith(prefix) or path.suffix != ".json" or not path.is_file()):
        raise ValueError("private evidence path required")
    git("check-ignore", "--quiet", "--", str(path))
    raw = path.read_bytes()
    return json.loads(raw), digest(raw)


def blob_lines(oid):
    if not isinstance(oid, str) or not HEX.fullmatch(oid):
        raise ValueError("invalid object")
    size = int(git("cat-file", "-s", oid))
    if size > MAX_TEXT_BYTES:
        return None
    raw = git("cat-file", "blob", oid)
    if len(raw) != size:
        raise RuntimeError("blob size mismatch")
    if b"\0" in raw:
        return None
    try:
        return raw.decode("utf-8").splitlines()
    except UnicodeDecodeError:
        return None


def current_index(head):
    paths = {}
    lines = set()
    skipped = 0
    seen = set()
    for item in git("ls-tree", "-r", "-z", "--full-tree", head).split(b"\0"):
        if not item:
            continue
        meta, raw = item.split(b"\t", 1)
        mode, kind, oid = meta.decode("ascii").split()
        name = os.fsdecode(raw)
        paths[name] = oid
        if kind != "blob" or oid in seen:
            if kind != "blob":
                skipped += 1
            continue
        seen.add(oid)
        content = blob_lines(oid)
        if content is None:
            skipped += 1
        else:
            lines.update(content)
    return paths, lines, skipped


def historical_line(location):
    commit, path, number = (location.get(key) for key in ("commit", "path", "line"))
    if (not isinstance(commit, str) or not HEX.fullmatch(commit) or
            not isinstance(path, str) or not path or type(number) is not int or number < 1):
        raise ValueError("invalid location")
    # Resolve the actual historical object; do not trust a supplied blob ID.
    oid = git("rev-parse", "--verify", "--end-of-options", commit + ":" + path).decode("ascii").strip()
    if location.get("object", oid) != oid:
        raise ValueError("historical blob mismatch")
    lines = blob_lines(oid)
    if lines is None or number > len(lines):
        raise ValueError("historical source unavailable")
    return lines[number - 1]


def binary_category(row):
    if row.get("reason") == "external-submodule":
        return "external-submodule"
    categories = set()
    for loc in row["locations"]:
        ext = PurePosixPath(loc["path"]).suffix.lower()
        if ext in {".png", ".jpg", ".jpeg", ".gif", ".bmp", ".ico", ".webp", ".svg"}:
            categories.add("image")
        elif ext in {".uf2", ".hex", ".elf", ".bin", ".dfu", ".mpy"}:
            categories.add("firmware-or-binary")
        elif ext in {".zip", ".gz", ".tar", ".7z", ".vsix", ".whl"}:
            categories.add("archive")
        elif ext in {".pdf", ".docx", ".xlsx", ".pptx"}:
            categories.add("document")
        elif ext in {".exe", ".dll", ".so", ".pyd"}:
            categories.add("executable")
        else:
            categories.add("other")
    return next(iter(categories)) if len(categories) == 1 else "mixed"


def fixture_hint(location, line):
    path = PurePosixPath(location["path"])
    fixture_path = (bool(path.parts) and path.parts[0] in {"test", "tests"}) or (
        bool(path.parts) and path.parts[0] == "scripts" and path.name.startswith("test_"))
    return fixture_path and "synthetic" in line.lower()


def prepare(triage, current):
    """Create review hints, never automatically accept or waive a finding."""
    paths, lines, skipped = current
    rows = []
    seen = set()
    for section, prefix in zip(GROUPS, "PSB"):
        items = triage.get(section)
        if not isinstance(items, list):
            raise ValueError("invalid triage group")
        for item in items:
            key = item.get("id")
            if (not isinstance(key, str) or not re.fullmatch(prefix + r"\d{6}", key)
                    or key in seen or item.get("status") != "PENDING_REVIEW"):
                raise ValueError("invalid triage item")
            seen.add(key)
            hint = "manual-review"
            if section == "opaque_objects":
                oid = item["object"]
                if not HEX.fullmatch(oid):
                    raise ValueError("invalid object")
                category = binary_category(item)
                present = oid in paths.values()
                rule = "opaque-object"
                hint = "inspect-offline"
            else:
                category = "credential" if section == "secret_locations" or item.get("rule") in CREDENTIAL_RULES else "privacy"
                rule = item["rule"]
                if section == "privacy_groups" and rule not in RULES:
                    raise ValueError("invalid privacy rule")
                if section == "secret_locations" and not re.fullmatch(r"[a-zA-Z0-9_-]+", rule):
                    raise ValueError("invalid secret rule")
                locations = [item] if section == "secret_locations" else item["locations"]
                if not locations:
                    raise ValueError("missing locations")
                if item.get("kind") == "path":
                    present = any(loc["path"] in paths and rule in path_rules(loc["path"])
                                  for loc in locations)
                else:
                    source = [historical_line(loc) for loc in locations]
                    present = any(line in lines for line in source)
                    if all(fixture_hint(loc, line) for loc, line in zip(locations, source)):
                        hint = "possible-synthetic-fixture"
            rows.append({"id": key, "rule": rule, "category": category,
                         "current_exact_match": "YES" if present else "UNKNOWN" if skipped else "NO",
                         "hint": hint, "decision": "PENDING_REVIEW", "justification": ""})
    return rows


def validate_review(review, expected):
    rows = review.get("items")
    if not isinstance(rows, list) or len(rows) != len(expected):
        raise ValueError("review inventory mismatch")
    counts = collections.Counter()
    for row, original in zip(rows, expected):
        if set(row) != set(original) or any(row[k] != v for k, v in original.items()
                                           if k not in {"decision", "justification"}):
            raise ValueError("review inventory changed")
        choice, reason = row["decision"], row["justification"]
        if choice not in DECISIONS or not isinstance(reason, str):
            raise ValueError("invalid disposition")
        if choice != "PENDING_REVIEW":
            if not reason.strip():
                raise ValueError("owner justification required")
            category = row["category"]
            if category == "credential" and choice not in {"FALSE_POSITIVE", "CREDENTIAL_INVALIDATED"}:
                raise ValueError("credentials require invalidation or false-positive review")
            if category not in {"credential", "privacy"} and choice not in {"BINARY_REVIEWED", "RESIDUAL_RISK_ACCEPTED"}:
                raise ValueError("opaque objects require explicit inspection or risk decision")
            if category == "privacy" and choice not in {"FALSE_POSITIVE", "EXPOSURE_REMOVED", "RESIDUAL_RISK_ACCEPTED"}:
                raise ValueError("invalid privacy disposition")
            if choice == "EXPOSURE_REMOVED" and row["current_exact_match"] != "NO":
                raise ValueError("removal not established")
        counts[choice] += 1
    return dict(sorted(counts.items()))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--triage", type=Path, required=True)
    parser.add_argument("--review", type=Path)
    parser.add_argument("--accept-owner", action="store_true",
                        help="Explicit owner attestation after all local reviews; not release approval")
    args = parser.parse_args()
    try:
        if os.environ.get("CI") or os.environ.get("GITHUB_ACTIONS"):
            raise RuntimeError("local-only review")
        if args.accept_owner and not args.review:
            raise ValueError("review required")
        if git("rev-parse", "--is-shallow-repository").strip() != b"false":
            raise RuntimeError("complete clone required")
        root = Path(os.fsdecode(git("rev-parse", "--show-toplevel").rstrip(b"\r\n"))).resolve()
        os.chdir(root)
        binding = identity()
        triage, source_digest = read_private(root, args.triage, "history-triage-")
        if (triage.get("schema") != 1 or triage.get("scope") != "reachable-local-refs" or
                any(triage.get(k) != v for k, v in binding.items())):
            raise ValueError("stale triage; rerun the historical triage")
        expected = prepare(triage, current_index(binding["head"]))
        if identity() != binding:
            raise RuntimeError("refs changed during review")
        if not args.review:
            dest = private_destination(root).with_name("history-review-" + uuid.uuid4().hex + ".json")
            git("check-ignore", "--quiet", "--", str(dest))
            write_index(dest, {"schema": 1, **binding, "triage_digest": source_digest, "items": expected})
            print("Private review checklist created under private-evidence; never publish it.")
            print("Review items:", len(expected))
            print("Current exact matches:", dict(collections.Counter(row["current_exact_match"] for row in expected)))
            print("Review categories:", dict(collections.Counter(row["category"] for row in expected)))
            return int(bool(expected))
        review, review_digest = read_private(root, args.review, "history-review-")
        if (review.get("schema") != 1 or review.get("triage_digest") != source_digest or
                any(review.get(k) != v for k, v in binding.items())):
            raise ValueError("review does not match the triage")
        counts = validate_review(review, expected)
        print("Review dispositions:", counts)
        if not args.accept_owner or counts.get("PENDING_REVIEW", 0):
            print("Historical acceptance: NOT RECORDED.")
            return int(bool(counts.get("PENDING_REVIEW", 0)))
        # Historical owner decisions cannot waive the independent current gate.
        if scan_snapshot(binding["head"], with_secrets=True) or identity() != binding:
            print("Historical acceptance: BLOCKED by current-source gate or changed refs.")
            return 1
        dest = private_destination(root).with_name("history-acceptance-" + uuid.uuid4().hex + ".json")
        git("check-ignore", "--quiet", "--", str(dest))
        write_index(dest, {"schema": 1, **binding, "triage_digest": source_digest,
                           "review_digest": review_digest, "owner_attested": True,
                           "counts": counts, "status": "OWNER_REVIEW_COMPLETE"})
        print("Historical acceptance: OWNER_REVIEW_COMPLETE (not release approval).")
        print("Aggregate acceptance:", json.dumps({"schema": 1, "status": "OWNER_REVIEW_COMPLETE",
                                                  "counts": counts}, sort_keys=True))
        return 0
    except Exception:
        print("Historical remediation: ERROR (details withheld; verify evidence, refs and dispositions)")
        return 2


if __name__ == "__main__":
    sys.exit(main())
