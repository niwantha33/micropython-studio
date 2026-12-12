#!/usr/bin/env python3
"""REL-10A: bounded, read-only historical object inspection; local evidence only."""
import argparse
import collections
import hashlib
import html
import io
import json
import os
from pathlib import Path
import re
import struct
import sys
import uuid
import zipfile
import zlib

from history_privacy_audit import private_destination
from history_privacy_review import (
    HEX, GROUPS, current_index, historical_line, identity, prepare, read_private,
)
from privacy_gate import git, path_rules, text_rules

MAX_BLOB = 32 * 1024 * 1024
MAX_MEMBER = 2 * 1024 * 1024
MAX_ARCHIVE_BYTES = 8 * 1024 * 1024
MAX_MEMBERS = 200
MAX_STRINGS = 200000
MAX_STRING_CHARS = 2048
MAX_SCANNED_CHARS = 2 * 1024 * 1024
ASCII = re.compile(rb"[\x20-\x7e]{4,}")
UTF16 = re.compile(rb"(?:[\x20-\x7e]\x00){4,}")


def scan_strings(data, counts):
    """Count matching rules, not values; no execution or external decoders."""
    examined = 0
    budget = MAX_SCANNED_CHARS
    complete = True
    for regex, encoding in ((ASCII, "ascii"), (UTF16, "utf-16-le")):
        for match in regex.finditer(data):
            if examined >= MAX_STRINGS or budget <= 0:
                return examined, False
            examined += 1
            width = 2 if encoding == "utf-16-le" else 1
            chars = (match.end() - match.start()) // width
            take = min(chars, MAX_STRING_CHARS, budget)
            if take < chars:
                complete = False
            budget -= take
            value = data[match.start():match.start() + take * width].decode(encoding)
            # Avoid running expensive general-purpose patterns on strings with
            # no delimiters used by the existing privacy rules.
            if any(marker in value for marker in ("@", ":", "-", "=", "/", chr(92))):
                counts.update(text_rules(value))
    return examined, complete


def kind(data):
    for prefix, label in (
        (b"MZ", "PE candidate"), (b"\x7fELF", "ELF"),
        (b"\x89PNG\r\n\x1a\n", "PNG"), (b"\xff\xd8\xff", "JPEG"),
        (b"GIF87a", "GIF"), (b"GIF89a", "GIF"),
        (b"PK\x03\x04", "ZIP"), (b"PK\x05\x06", "ZIP"),
        (b"%PDF-", "PDF"), (b"\x1f\x8b", "gzip"),
        (b"7z\xbc\xaf\x27\x1c", "7z"), (b"UF2\n", "UF2"),
    ):
        if data.startswith(prefix):
            return label
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "WebP"
    if data[257:262] == b"ustar":
        return "tar"
    return "unrecognized"


def image_metadata(data, fmt):
    notes = []
    if fmt == "PNG":
        pos = 8
        chunks = collections.Counter()
        ended = False
        for _ in range(10000):
            if pos + 12 > len(data):
                break
            size = int.from_bytes(data[pos:pos+4], "big")
            tag = data[pos+4:pos+8]
            if size > len(data) - pos - 12:
                break
            if tag in {b"tEXt", b"zTXt", b"iTXt", b"eXIf", b"iCCP", b"tIME"}:
                chunks[tag.decode("ascii")] += 1
            if tag == b"IHDR" and size == 13:
                width, height = struct.unpack_from(">II", data, pos+8)
                notes.append("Dimensions: %d x %d" % (width, height))
            pos += size + 12
            if tag == b"IEND":
                ended = True
                break
        notes.append("Metadata chunk counts: " + json.dumps(dict(chunks), sort_keys=True))
        if not ended:
            notes.append("PNG structure incomplete or chunk limit reached")
    elif fmt == "JPEG":
        notes.append("EXIF signature: " + ("present" if b"Exif\x00\x00" in data else "not observed"))
        notes.append("XMP signature: " + ("present" if b"ns.adobe.com/xap/" in data else "not observed"))
    else:
        notes.append("No format-specific metadata parser")
    notes.append("Visual pixels and compressed metadata require independent review")
    return notes


def pe_metadata(data):
    if len(data) < 64:
        return ["PE header incomplete"]
    offset = struct.unpack_from("<I", data, 60)[0]
    if offset > len(data) - 24 or data[offset:offset+4] != b"PE\x00\x00":
        return ["PE signature not verified"]
    machine, sections = struct.unpack_from("<HH", data, offset+4)
    return ["PE machine: 0x%04X; sections: %d" % (machine, sections),
            "Authenticode, publisher origin and executable behavior not verified"]


def inspect_zip(data, counts):
    notes = []
    inspected = 0
    skipped = 0
    total = 0
    complete = True
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            members = archive.infolist()
            notes.append("ZIP entries: %d" % len(members))
            for item in members[:MAX_MEMBERS]:
                counts.update(path_rules(item.filename))
                if item.is_dir():
                    continue
                # No extraction, nested unpacking, password handling or execution.
                if (item.flag_bits & 1 or item.file_size > MAX_MEMBER or
                        item.file_size > MAX_ARCHIVE_BYTES - total or
                        item.compress_type not in {zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED}):
                    skipped += 1
                    continue
                # Charge the declared expansion before opening, even on failure.
                total += item.file_size
                try:
                    with archive.open(item) as member:
                        payload = member.read(item.file_size + 1)
                    if len(payload) != item.file_size:
                        skipped += 1
                        continue
                    _, ok = scan_strings(payload, counts)
                    if not ok or kind(payload) in {"ZIP", "gzip", "tar", "7z"}:
                        complete = False
                    inspected += 1
                except (OSError, RuntimeError, ValueError, NotImplementedError, zipfile.BadZipFile, zlib.error):
                    skipped += 1
            skipped += max(0, len(members) - MAX_MEMBERS)
    except (OSError, ValueError, RuntimeError, zipfile.BadZipFile):
        notes.append("ZIP directory could not be parsed")
        complete = False
    notes.append("Members string-scanned: %d; skipped: %d; expansion budget used: %d" %
                 (inspected, skipped, total))
    notes.append("Nested archives and decoded document/image contents require review")
    return notes, complete and skipped == 0


def inspect_bytes(data):
    fmt = kind(data)
    counts = collections.Counter()
    n, complete = scan_strings(data, counts)
    notes = []
    if fmt == "PE candidate":
        notes.extend(pe_metadata(data))
    if fmt in {"PNG", "JPEG", "GIF", "WebP"}:
        notes.extend(image_metadata(data, fmt))
    if fmt == "ZIP":
        extra, zip_complete = inspect_zip(data, counts)
        notes.extend(extra)
        complete = complete and zip_complete
    elif fmt in {"gzip", "tar", "7z", "PDF"}:
        notes.append("No content decoder for this format; manual inspection required")
        complete = False
    return {"format": fmt, "sha256": hashlib.sha256(data).hexdigest(),
            "bytes": len(data), "strings_examined": n, "rule_counts": dict(sorted(counts.items())),
            "scan": "BOUNDED_STRING_SCAN" if complete else "PARTIAL_SCAN",
            "notes": notes}


def inspect_object(row):
    oid = row["object"]
    if not isinstance(oid, str) or not HEX.fullmatch(oid):
        raise ValueError("invalid object ID")
    if row.get("reason") == "external-submodule":
        return {"scan": "NOT_INSPECTED", "notes": ["External submodule not followed"]}
    if git("cat-file", "-t", oid).strip() != b"blob":
        raise ValueError("expected blob")
    size = int(git("cat-file", "-s", oid))
    if size != row["size"]:
        raise ValueError("object size mismatch")
    if size > MAX_BLOB:
        return {"scan": "NOT_INSPECTED", "bytes": size, "notes": ["Object exceeds inspection size limit"]}
    data = git("cat-file", "blob", oid)
    if len(data) != size:
        raise ValueError("incomplete object")
    return inspect_bytes(data)


def evidence(triage, expected, paths):
    by_id = {item["id"]: item for group in GROUPS for item in triage[group]}
    result = []
    for row in expected:
        item = by_id[row["id"]]
        locations = item.get("locations", [item])
        locs = [{"path": loc["path"], "commit": loc["commit"],
                 **({"line": loc["line"]} if "line" in loc else {})} for loc in locations]
        detail = {}
        if row["rule"] == "opaque-object":
            detail = inspect_object(item)
            detail["exact_object_in_HEAD"] = item["object"] in paths.values()
        elif row["category"] == "credential":
            detail["notes"] = ["Verify invalidation or false positive; no credential values displayed"]
            related = []
            for other in by_id.values():
                if other is item:
                    continue
                other_locs = other.get("locations", [other])
                if any((a.get("commit"), a.get("path"), a.get("line")) ==
                       (b.get("commit"), b.get("path"), b.get("line")) and a.get("line")
                       for a in locations for b in other_locs):
                    related.append(other["id"])
            detail["same_location_items"] = related
        else:
            detail["notes"] = ["Inspect original location locally; no matched source lines displayed"]
        if row["hint"] == "possible-synthetic-fixture":
            detail.setdefault("notes", []).append("Possible synthetic test fixture; verify before deciding")
        result.append({"id": row["id"], "locations": locs, "detail": detail})
    return result


def choices(row):
    if row["category"] == "credential":
        return ["PENDING_REVIEW", "FALSE_POSITIVE", "CREDENTIAL_INVALIDATED"]
    if row["category"] == "privacy":
        values = ["PENDING_REVIEW", "FALSE_POSITIVE", "RESIDUAL_RISK_ACCEPTED"]
        if row["current_exact_match"] == "NO":
            values.append("EXPOSURE_REMOVED")
        return values
    return ["PENDING_REVIEW", "BINARY_REVIEWED", "RESIDUAL_RISK_ACCEPTED"]


SCRIPT = """
const data = JSON.parse(document.getElementById('review-data').textContent);
const rows = data.items;
const update = () => {
  let pending = 0;
  for (const [i, row] of rows.entries()) {
    row.decision = document.getElementById('d'+i).value;
    row.justification = document.getElementById('j'+i).value;
    if (row.decision === 'PENDING_REVIEW' || !row.justification.trim()) pending++;
  }
  document.getElementById('remaining').textContent = pending + ' items require review';
};
document.addEventListener('input', update);
document.getElementById('save').addEventListener('click', () => {
  update();
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], {type:'application/json'}));
  const a = document.createElement('a');
  a.href = url; a.download = document.getElementById('review-data').dataset.filename;
  a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
});
update();
"""


def render(review, details, filename):
    import base64
    escape = lambda x: html.escape(str(x), quote=True)
    script_hash = base64.b64encode(hashlib.sha256(SCRIPT.encode()).digest()).decode()
    payload = json.dumps(review, ensure_ascii=True).replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
    csp = "default-src 'none'; script-src 'sha256-" + script_hash + "'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'"
    out = ['<!doctype html><html lang="en"><meta charset="utf-8">',
           '<meta http-equiv="Content-Security-Policy" content="' + escape(csp) + '">',
           '<title>Private historical privacy review</title>',
           '<style>body{font:15px system-ui;max-width:1200px;margin:24px auto;padding:0 18px;color:#17212b}article{border:1px solid #ccc;border-radius:8px;padding:16px;margin:12px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f3f5f7;padding:10px}textarea{display:block;width:96%;min-height:70px}header{position:sticky;top:0;background:white;padding:12px 0}button,select{padding:8px}</style>',
           '<h1>Private historical privacy review</h1><p>Never publish. No automatic approvals. No execution, network requests or raw matched values. A bounded scan is not a clean-binary or malware verdict.</p>',
           '<header><strong id="remaining"></strong> <button id="save" type="button">Export review JSON</button><p>Save exported JSON into private-evidence; validate with the existing owner review manager. Do not enter secret values in justifications.</p></header>']
    for i, (row, item) in enumerate(zip(review["items"], details)):
        suggestion = ("Consider CREDENTIAL_INVALIDATED only if the credential is confirmed retired and not reused."
                      if row["category"] == "credential" else
                      "Consider FALSE_POSITIVE only after verifying the original fixture."
                      if row["hint"] == "possible-synthetic-fixture" else
                      "Inspect the original context and document the privacy disposition."
                      if row["category"] == "privacy" else
                      "Inspect the original object offline before selecting BINARY_REVIEWED.")
        options = "".join('<option value="' + escape(v) + '">' + escape(v) + '</option>' for v in choices(row))
        out.append('<article><h2>' + escape(row["id"] + " — " + row["category"]) + '</h2><p>' +
                   escape(row["rule"] + " | current exact match: " + row["current_exact_match"] + " | " + row["hint"]) +
                   '</p><p>' + escape(suggestion) + '</p><details><summary>Private locations and inspection evidence</summary><pre>' +
                   escape(json.dumps(item, ensure_ascii=True, indent=2)) + '</pre></details><label>Decision <select id="d' +
                   str(i) + '">' + options + '</select></label><label>Owner justification<textarea id="j' + str(i) +
                   '"></textarea></label></article>')
    out.append('<script type="application/json" id="review-data" data-filename="' + escape(filename) + '">' + payload + '</script>')
    out.append('<script>' + SCRIPT + '</script></html>')
    return "\n".join(out)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--triage", required=True, type=Path)
    args = parser.parse_args()
    try:
        if os.environ.get("CI") or os.environ.get("GITHUB_ACTIONS"):
            raise RuntimeError("local-only inspection")
        if git("rev-parse", "--is-shallow-repository").strip() != b"false":
            raise RuntimeError("complete clone required")
        root = Path(os.fsdecode(git("rev-parse", "--show-toplevel").rstrip(b"\r\n"))).resolve()
        os.chdir(root)
        binding = identity()
        triage, triage_digest = read_private(root, args.triage, "history-triage-")
        if (triage.get("schema") != 1 or triage.get("scope") != "reachable-local-refs" or
                any(triage.get(k) != v for k, v in binding.items())):
            raise ValueError("stale triage")
        current = current_index(binding["head"])
        expected = prepare(triage, current)
        details = evidence(triage, expected, current[0])
        if identity() != binding:
            raise RuntimeError("refs changed")
        token = uuid.uuid4().hex
        destination = private_destination(root).with_name("history-inspection-" + token + ".html")
        git("check-ignore", "--quiet", "--", str(destination))
        review = {"schema": 1, **binding, "triage_digest": triage_digest, "items": expected}
        page = render(review, details, "history-review-" + token + ".json")
        with os.fdopen(os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8", newline="\n") as stream:
            stream.write(page)
        print("Private HTML inspection saved under private-evidence; never publish it.")
        print("Review items:", len(expected))
        print("Inspection states:", dict(collections.Counter(x["detail"].get("scan", "SOURCE_REVIEW") for x in details)))
        return int(bool(expected))
    except Exception:
        print("Historical inspection: ERROR (details withheld; verify current triage and Git objects)")
        return 2


if __name__ == "__main__":
    sys.exit(main())
