"""Combine independently tested runtime assets; never enable on one host alone."""
import hashlib
import json
from pathlib import Path
import sys
import zipfile

root = Path(sys.argv[1])
tag = sys.argv[2]
output = Path(sys.argv[3])
manifest = json.loads(Path("resource/simulator-manifest.json").read_text(encoding="utf-8"))
target = manifest["targets"]["esp32c6"]
backend = {}
required = (
    "verified QEMU, real MicroPython raw REPL",
    "official logging package downloaded, protected upload, readback and import",
    "actual guest protected upload, readback and backup",
    "guest filesystem write, capacity, restart/import and removal",
    "production ConnectionManager disconnect, concurrent reconnect",
    "immediate Stop during startup",
)
for os_name, platform, suffix in (("Linux", "linux", "linux"), ("Windows", "win32", "windows")):
    folder = root / ("esp32c6-qualified-" + os_name + "-x64")
    candidate = json.loads((folder / "candidate-manifest.json").read_text(encoding="utf-8"))
    assert candidate["targets"]["esp32c6"]["firmware"] == target["firmware"]
    entry = candidate["backends"]["qemu-riscv32-c6"][platform]
    assert entry["qualification"] == "qualified" and entry["arch"] == "x64"
    assert entry["sourceCommit"] == "093b0c343e5457f16ead57d89cf2a75361cf3acf"
    assert entry["patchSha256"] == hashlib.sha256(Path("scripts/qemu-c6/esp32c6-micropython.patch").read_bytes()).hexdigest()
    archive = folder / ("qemu-c6-" + suffix + "-x64.zip")
    assert hashlib.sha256(archive.read_bytes()).hexdigest() == entry["sha256"]
    with zipfile.ZipFile(archive) as z:
        assert hashlib.sha256(z.read(entry["packagePath"])).hexdigest() == entry["executableSha256"]
        assert "qemu-c6/COPYING" in z.namelist()
    assert (folder / ("qemu-c6-" + suffix + "-source.tar.gz")).stat().st_size > 0
    report = (folder / "live-results.txt").read_text(encoding="utf-8")
    assert "FAIL" not in report
    assert all(marker in report for marker in required), (os_name, report)
    entry["url"] = f"https://github.com/niwantha33/micropython-studio/releases/download/{tag}/{archive.name}"
    backend[platform] = entry
manifest["backends"]["qemu-riscv32-c6"] = backend
target["qualification"] = "qualified"
output.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
