#!/usr/bin/env python3
"""Generate a local qualification-only manifest from all four built images."""
import argparse
import hashlib
import json
from pathlib import Path

root = Path(__file__).resolve().parent.parent
path = root / "resource/simulator-manifest.json"
manifest = json.loads(path.read_text())
targets = {
    "mps2-an385": "mps-vnor-an385.elf",
    "mps2-an386": "mps-vnor-an386.elf",
    "mps2-an500": "mps-vnor-an500.elf",
    "esp32s3": "mps-vnor-esp32s3.bin",
}
parser = argparse.ArgumentParser()
parser.add_argument("--target", choices=targets, action="append", help="Pin only the specified built candidates")
args = parser.parse_args()
for target in args.target or targets:
    name = targets[target]
    image = root / "resource/qemu" / name
    data = image.read_bytes()
    if target.startswith("mps2") and not data.startswith(b"\x7fELF"):
        raise SystemExit(f"Invalid ARM ELF: {name}")
    if target == "esp32s3" and not (data.startswith(b"\xe9") and len(data) <= 4 * 1024 * 1024):
        raise SystemExit(f"Invalid ESP32-S3 merged image: {name}")
    entry = {
        "bundled": "qemu/" + name,
        "sha256": hashlib.sha256(data).hexdigest(),
        "sourceCommit": "a129b2fba1a3348088c94d0462eef16d20874dea",
        "storage": "uart-nor-v1",
    }
    if target == "mps2-an385":
        manifest["firmware"] = entry
    else:
        manifest["targets"][target]["firmware"] = entry
path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
