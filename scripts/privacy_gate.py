#!/usr/bin/env python3
"""SEC-PRIV-01: fail closed without exposing matched values or filenames."""
import argparse
import collections
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

HOME = re.compile(r"(?i)(?:[a-z]:[/\\]+users[/\\]+|(?<![\w/])/(?:home|users)/)([a-z0-9_.-]+)")
GENERIC = {"user", "username", "example", "public", "default", "runner"}
EMAIL = re.compile(r"(?i)[a-z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[a-z0-9.-]+\.[a-z]{2,63}")
MAC = re.compile(r"(?i)(?<![0-9a-f:])(?:[0-9a-f]{2}:){5}[0-9a-f]{2}(?![0-9a-f:])|(?<![0-9a-f-])(?:[0-9a-f]{2}-){5}[0-9a-f]{2}(?![0-9a-f-])")
DEVICE = re.compile(r"""(?ix)\b(?:serial_number|device_serial|device_id|hardware_id|usb_serial|mac_address|SER)\b["']?\s*[:=]\s*["']?([a-z0-9][a-z0-9:_-]{5,})""")
STATUS = {"PASS", "FAIL", "SKIP", "BLOCKED", "PENDING", "UNKNOWN", "ERROR"}
# Target explicit credential assignments even when the value is low entropy.
# Match quoted literals, not variable references or code generating a config.
CREDENTIAL = re.compile(r"""(?ix)
    ^\s*(?:(?:const|let|var|export)\s+)*
    ["']?(?:wifi_password|wifi_pass|wlan_password|webrepl_password|
    webworkflow_password|circuitpy_wifi_password|circuitpy_web_api_password|
    api_key|access_token|client_secret|password|token)["']?
    \s*[:=]\s*(?P<quote>["'])(?P<value>(?:\\.|(?!(?P=quote))[^\\\r\n])*)(?P=quote)
    \s*(?:[,;]\s*)?(?:\#.*|//.*)?$
    """)
PLACEHOLDERS = {"", "yourpassword", "your_password", "your_wifi_password",
                "replace_me", "changeme", "change_me", "<password>",
                "<your_password>", "<your_wifi_password>", "not_set"}
PRIVATE_NAMES = {"id_rsa", "id_ed25519", "device.cfg", ".python_history",
                 "secrets.py", "settings.toml", "webrepl_cfg.py", "wifi_secrets.py",
                 "credentials.json", "credentials.toml"}


def text_rules(text):
    if any(m.group(1).lower() not in GENERIC for m in HOME.finditer(text)):
        yield "personal-home-path"
    if any(m.group().rsplit("@", 1)[1].lower() not in {
        "example.com", "example.org", "example.net", "example.invalid",
        "users.noreply.github.com"} for m in EMAIL.finditer(text)):
        yield "email-address"
    if MAC.search(text):
        yield "mac-address"
    if any(any(c.isdigit() for c in m.group(1)) for m in DEVICE.finditer(text)):
        yield "literal-device-id"
    if any(m.group("value").lower() not in PLACEHOLDERS
           for line in text.splitlines() if (m := CREDENTIAL.match(line))):
        yield "literal-credential"
    if re.search(r"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----", text):
        yield "private-key"


def path_rules(path):
    p = path.replace("\\", "/").lower()
    name = p.rsplit("/", 1)[-1]
    if any("/" + prefix + "/" in "/" + p for prefix in
           ("reports/qualification", "private-evidence", "security-evidence")):
        yield "private-evidence-path"
    if (name.endswith((".raw", ".pcap", ".pcapng", ".dmp", ".key", ".pem", ".p12", ".pfx", ".log"))
        or name in PRIVATE_NAMES
        or (name.startswith(".env") and name not in {".env.example", ".env.sample", ".env.template"})):
        yield "private-file"
    yield from text_rules(path)


def git(*args):
    r = subprocess.run(["git", *args], stdout=subprocess.PIPE,
                       stderr=subprocess.DEVNULL, check=False)
    if r.returncode:
        raise RuntimeError("git operation failed")
    return r.stdout


def resolve(ref):
    return git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}").decode("ascii").strip()


def inspect_delta(args, counts):
    common = ["--no-renames", "--no-ext-diff", "--no-textconv", "--no-color"]
    names = git(*args, *common, "--name-only", "-z", "--diff-filter=ACMRT")
    for name in names.split(b"\0"):
        if name:
            counts.update(path_rules(os.fsdecode(name)))
    patch = git(*args, *common, "--patch", "--unified=0")
    for line in patch.decode("utf-8", errors="replace").splitlines():
        if line.startswith("+") and not line.startswith("+++ "):
            counts.update(text_rules(line[1:]))
        elif line.startswith("Binary files ") or line == "GIT binary patch":
            counts["opaque-binary-not-inspected"] += 1


def scan(mode, base=None, head=None):
    counts = collections.Counter()
    if mode == "staged":
        inspect_delta(["diff", "--cached"], counts)
    else:
        refs = ["--all"] if mode == "history" else [base + ".." + head]
        for commit in git("rev-list", *refs).decode("ascii").splitlines():
            inspect_delta(["diff-tree", "--root", "-r", "-m", "--no-commit-id", commit], counts)
    opaque = counts.pop("opaque-binary-not-inspected", 0)
    print("Privacy findings by rule:", json.dumps(dict(sorted(counts.items()))))
    print("Binary deltas requiring separate review:", opaque)
    return bool(counts)


def scan_snapshot(ref, with_secrets=False):
    """Inspect the committed tree, not the worktree or only added diff lines.

    Export regular blobs to a temporary private directory without checking out
    symlinks, running filters, or respecting export-ignore. Fail closed on an
    unsafe/unrepresentable path or a Git error. Binary content needs separate review.
    """
    counts = collections.Counter()
    scanned = 0
    opaque = 0
    with tempfile.TemporaryDirectory(prefix="mps-privacy-snapshot-") as tmp:
        root = Path(tmp)
        for entry in git("ls-tree", "-r", "-z", "--full-tree", ref).split(b"\0"):
            if not entry:
                continue
            metadata, raw_path = entry.split(b"\t", 1)
            mode, kind, oid = metadata.decode("ascii").split()
            name = os.fsdecode(raw_path)
            counts.update(path_rules(name))
            if kind != "blob":
                opaque += 1
                continue
            parts = name.split("/")
            if any(p in {"", ".", ".."} or "\\" in p or ":" in p for p in parts):
                raise RuntimeError("unsafe snapshot path")
            data = git("cat-file", "blob", oid)
            scanned += 1
            if b"\0" in data:
                opaque += 1
            else:
                try:
                    decoded = data.decode("utf-8")
                except UnicodeDecodeError:
                    opaque += 1
                else:
                    for line in decoded.splitlines():
                        counts.update(text_rules(line))
            if with_secrets:
                # Symlink blobs are exported as text, never followed.
                target = root.joinpath(*parts)
                target.parent.mkdir(parents=True, exist_ok=True)
                with target.open("xb") as handle:
                    handle.write(data)
        print("Tracked blobs inspected:", scanned)
        print("Privacy findings by rule:", json.dumps(dict(sorted(counts.items()))))
        print("Binary or non-text entries requiring separate review:", opaque)
        failed = bool(counts)
        if with_secrets:
            failed = secret_scan("snapshot", directory=root) or failed
        return failed


def secret_scan(mode, base=None, head=None, directory=None):
    # Do not trust repository-controlled exclusions or print raw tool output.
    with tempfile.TemporaryDirectory() as tmp:
        config = Path(tmp) / "default.toml"
        config.write_text("[extend]\nuseDefault = true\n", encoding="utf-8")
        cmd = ["gitleaks", "dir" if mode == "snapshot" else "git", "--config", str(config), "--gitleaks-ignore-path", tmp,
               "--ignore-gitleaks-allow", "--redact=100", "--exit-code", "23", "--no-banner"]
        if mode == "staged":
            cmd += ["--staged"]
        elif mode == "history":
            cmd += ["--log-opts=--all"]
        elif mode != "snapshot":
            cmd += ["--log-opts=" + base + ".." + head]
        result = subprocess.run(cmd + [str(directory) if mode == "snapshot" else "."], stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, check=False)
    if result.returncode == 23:
        print("Secret scan: FAIL (details withheld)")
        return True
    if result.returncode:
        raise RuntimeError("secret scanner failed")
    print("Secret scan: PASS")
    return False


def status(value):
    return value.upper() if isinstance(value, str) and value.upper() in STATUS else "UNKNOWN"


def public_summary(data):
    """Allowlist output: no original names, messages, paths or identifiers."""
    if not isinstance(data, dict):
        raise ValueError("expected report object")
    rows = data.get("checks", data.get("tests", []))
    if not isinstance(rows, list):
        rows = []
    counts = collections.Counter(status(row.get("status")) for row in rows if isinstance(row, dict))
    return {"schema": 1, "status": status(data.get("status")),
            "counts": dict(sorted(counts.items()))}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    group = p.add_mutually_exclusive_group(required=True)
    group.add_argument("--staged", action="store_true")
    group.add_argument("--range", nargs=2, metavar=("BASE", "HEAD"))
    group.add_argument("--history", action="store_true")
    group.add_argument("--snapshot", nargs="?", const="HEAD", metavar="REF",
                       help="Audit all tracked blobs at REF (default HEAD), excluding uncommitted files")
    group.add_argument("--ci", action="store_true")
    group.add_argument("--summary", type=Path)
    p.add_argument("--with-secrets", action="store_true")
    args = p.parse_args()
    try:
        if args.summary:
            print(json.dumps(public_summary(json.loads(args.summary.read_text(encoding="utf-8"))), sort_keys=True))
            return 0
        if args.snapshot is not None:
            failed = scan_snapshot(resolve(args.snapshot), args.with_secrets)
            print("SEC-PRIV-04 snapshot:", "FAIL" if failed else "PASS")
            return int(failed)
        base = head = None
        if args.ci:
            event = os.environ["GITHUB_EVENT_NAME"]
            data = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8"))
            if event == "pull_request":
                base, head = data["pull_request"]["base"]["sha"], resolve("HEAD")
            elif event == "push":
                base, head = data["before"], data["after"]
            elif event == "workflow_dispatch":
                args.history = True
            else:
                raise RuntimeError("unsupported event")
            if base and set(base) == {"0"}:
                args.history = True
            args.with_secrets = True
        elif args.range:
            base, head = args.range
        if args.history:
            mode = "history"
        elif args.staged:
            mode = "staged"
        else:
            mode, base, head = "range", resolve(base), resolve(head)
        failed = scan(mode, base, head)
        if args.with_secrets:
            failed = secret_scan(mode, base, head) or failed
        print("SEC-PRIV-01:", "FAIL" if failed else "PASS")
        return int(failed)
    except Exception:
        print("SEC-PRIV-01: ERROR (input, Git or scanner failure; details withheld)")
        return 2


if __name__ == "__main__":
    sys.exit(main())
