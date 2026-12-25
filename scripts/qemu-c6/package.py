"""Package the exact patched C6 executable, ROM and runtime dependencies.

Only creates an isolated candidate ZIP and acceptance manifest. The shipped
manifest is never modified, and no release is published by this script.
"""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import zipfile

REVISION = "093b0c343e5457f16ead57d89cf2a75361cf3acf"
SCRIPT = Path(__file__).resolve().parent
ROOT = SCRIPT.parents[1]
source, output = map(lambda arg: Path(arg).resolve(), sys.argv[1:3])
if subprocess.check_output(["git", "-C", str(source), "rev-parse", "HEAD"], text=True).strip() != REVISION:
    raise SystemExit("Wrong QEMU source revision")
patch = SCRIPT / "esp32c6-micropython.patch"
subprocess.run(["git", "-C", str(source), "apply", "--reverse", "--check", str(patch)], check=True)
platform = "win32" if os.name == "nt" else "linux"
if platform == "linux" and sys.platform != "linux":
    raise SystemExit("Only Linux and Windows x64 candidates are supported")
import platform as host_platform
if host_platform.machine().lower() not in ("amd64", "x86_64"):
    raise SystemExit("Only x64 candidate builds are supported")

executable = "qemu-system-riscv32" + (".exe" if platform == "win32" else "")
folder = output / "package" / "qemu-c6"
bin_dir = folder / "bin"
bin_dir.mkdir(parents=True)
rom_dir = folder / "share" / "qemu"
rom_dir.mkdir(parents=True)
shutil.copy2(source / "build" / executable, bin_dir / executable)
subprocess.run(["strip", str(bin_dir / executable)], check=True)
shutil.copy2(source / "pc-bios" / "esp32c6-rom.bin", rom_dir)
shutil.copy2(source / "COPYING", folder)
shutil.copy2(patch, folder)
(folder / "SOURCE.txt").write_text(
    "Espressif QEMU, GPL-2.0-or-later\n"
    f"https://github.com/espressif/qemu/tree/{REVISION}\n"
    "Apply the included esp32c6-micropython.patch to that exact revision.\n"
    "See Studio scripts/qemu-c6/build.sh for configure flags.\n",
    encoding="utf-8",
)
# Record redistribution notices and the exact distro package source/version
# for every copied shared runtime library.
notices = folder / "dependency-notices"
notices.mkdir()
packages = set()
def record_dependency(library):
    if platform == "linux":
        # Debian usrmerge may report ownership at the old /lib pathname.
        candidates = [str(library), str(library.resolve()), str(library).removeprefix("/usr")]
        result = None
        for candidate in candidates:
            query = subprocess.run(["dpkg-query", "-S", candidate], text=True, capture_output=True)
            if query.returncode == 0:
                result = query.stdout.splitlines()[0].split(": ", 1)[0]
                break
        if not result:
            raise SystemExit("Cannot identify Linux dependency package: " + str(library))
        package = result
        if package in packages:
            return
        packages.add(package)
        details = subprocess.check_output(["dpkg-query", "-W", "-f=${binary:Package} ${Version} source=${source:Package} ${source:Version}\n", package], text=True)
        copyright_file = Path("/usr/share/doc") / package.split(":")[0] / "copyright"
        shutil.copy2(copyright_file, notices / (package.replace(":", "-") + ".copyright"))
    else:
        posix_path = subprocess.check_output(["cygpath", "-u", str(library)], text=True).strip()
        package = subprocess.check_output(["pacman", "-Qoq", posix_path], text=True).strip()
        if package in packages:
            return
        packages.add(package)
        details = subprocess.check_output(["pacman", "-Qi", package], text=True)
        # The full package file list includes all provided license notices.
        files = subprocess.check_output(["pacman", "-Qlq", package], text=True).splitlines()
        dest = notices / package
        dest.mkdir()
        for item in files:
            if "/share/licenses/" in item and not item.endswith("/"):
                # MSYS2 Python runs natively; translate POSIX paths.
                native = subprocess.check_output(["cygpath", "-w", item], text=True).strip()
                if Path(native).is_file():
                    shutil.copy2(native, dest / (str(len(list(dest.iterdir()))) + "-" + Path(native).name))
        if not list(dest.iterdir()):
            (dest / "source.txt").write_text("Package license and source: https://packages.msys2.org/package/" + package + "\n", encoding="utf-8")
        details += "\nPackage source and license: https://packages.msys2.org/package/" + package + "\n"
    with (notices / "packages.txt").open("a", encoding="utf-8") as handle:
        handle.write(details + "\n")

if platform == "linux":
    lib_dir = folder / "lib"
    lib_dir.mkdir()
    dependencies = subprocess.check_output(["ldd", str(bin_dir / executable)], text=True)
    for line in dependencies.splitlines():
        fields = line.split()
        if len(fields) < 3 or fields[1] != "=>":
            continue
        name, path = fields[0], fields[2]
        if path == "not":
            raise SystemExit("Missing dependency: " + name)
        if name.startswith(("libc.so", "libm.so", "libpthread.so", "libdl.so", "librt.so")):
            continue  # Host glibc ABI.
        record_dependency(Path(path))
        shutil.copy2(Path(path), lib_dir / name)
else:
    # Recursively bring MinGW dependencies next to the executable. Windows
    # system DLLs are intentionally supplied by Windows, not copied.
    mingw_bin = Path(shutil.which("gcc")).parent
    queued = [bin_dir / executable]
    seen = set()
    while queued:
        current = queued.pop()
        for line in subprocess.check_output(["objdump", "-p", str(current)], text=True).splitlines():
            if "DLL Name:" not in line:
                continue
            name = line.split("DLL Name:", 1)[1].strip()
            if name.lower() in seen:
                continue
            seen.add(name.lower())
            library = mingw_bin / name
            if library.is_file():
                record_dependency(library)
                destination = bin_dir / name
                shutil.copy2(library, destination)
                queued.append(destination)

archive = output / ("qemu-c6-" + ("windows" if platform == "win32" else "linux") + "-x64.zip")
with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as zip_file:
    for file in sorted(folder.rglob("*")):
        if file.is_file():
            zip_file.write(file, file.relative_to(folder.parent).as_posix())
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()

# This manifest is test-only: the unavailable URL is intentional so the test
# MUST seed exact archive bytes. No production release URL is advertised.
manifest = json.loads((ROOT / "resource/simulator-manifest.json").read_text(encoding="utf-8"))
manifest["targets"]["esp32c6"]["qualification"] = "qualified"
manifest["backends"]["qemu-riscv32-c6"] = {platform: {
    "url": "https://github.com/niwantha33/micropython-studio/releases/download/esp32c6-qemu-candidate/" + archive.name,
    "sha256": sha(archive),
    "executableSha256": sha(bin_dir / executable),
    "archiveType": "zip",
    "packagePath": "qemu-c6/bin/" + executable,
    "arch": "x64",
    "qualification": "qualified",
    "sourceCommit": REVISION,
    "patchSha256": sha(patch),
}}
(output / "candidate-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
print("Candidate staged; mandatory live qualification is still required:", archive)
