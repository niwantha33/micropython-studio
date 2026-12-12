"""Verify the installed Studio host-tool versions without accessing hardware."""
import argparse
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path
import re
import sys


def read_pins(path):
    pins = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        match = re.fullmatch(r"([A-Za-z0-9_-]+)==([A-Za-z0-9.+-]+)", line)
        if not match:
            raise ValueError("Host requirements must use exact version pins: " + line)
        name, expected = match.groups()
        if name.lower().replace("_", "-") in pins:
            raise ValueError("Duplicate host requirement: " + name)
        pins[name.lower().replace("_", "-")] = expected
    if not pins:
        raise ValueError("Missing host requirements")
    return pins


def check_pins(pins, selected=(), lookup=version):
    failures = []
    # Older Studio environments may retain vulnerable MPFlash/DiskCache.
    # Do not silently uninstall packages from a user's existing environment.
    if not selected:
        for name in ("mpflash", "diskcache"):
            try:
                lookup(name)
            except PackageNotFoundError:
                continue
            except KeyError:
                continue
            failures.append(name + ": retired dependency present; preserve/rename the old Studio venv and run setup again")
    for name in selected or pins:
        if name not in pins:
            failures.append("Unknown host tool: " + name)
            continue
        try:
            installed = lookup(name)
        except PackageNotFoundError:
            installed = "NOT INSTALLED"
        if installed != pins[name]:
            failures.append(f"{name}: expected {pins[name]}, found {installed}")
    return failures


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("tools", nargs="*")
    args = parser.parse_args()
    pins = read_pins(Path(__file__).resolve().parents[1] / "requirements.txt")
    failures = check_pins(pins, args.tools)
    if failures:
        print("\n".join(failures), file=sys.stderr)
        return 1
    print("Studio host tool version check: PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
