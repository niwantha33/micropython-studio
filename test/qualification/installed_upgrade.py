#!/usr/bin/env python3
"""REL-14F owner-local installed upgrade evidence. Never install, delete or flash."""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import sys
import uuid
import zipfile

EXTENSION = "niwantha33.micropython-studio"
SCENARIOS = (
    "legacy_setup_and_real_packages", "upgrade_without_manual_directory_rename",
    "cancel_preserves_original", "repair_consent_and_progress",
    "network_failure_and_retry", "locked_directory_and_recovery",
    "interrupted_setup_restart_and_retry", "second_window_and_active_tool_blocked",
    "healthy_setup_reuses_environment", "project_and_device_configuration_preserved",
    "studio_workflows_after_upgrade", "no_automatic_backup_reactivation",
)
HEX = re.compile(r"[0-9a-f]{64}\Z")
RETIRED = frozenset({"mpflash", "diskcache"})


def require(value, message):
    if not value:
        raise ValueError(message)


def baseline_retired(names):
    observed = sorted(RETIRED.intersection(names))
    require(observed, "Baseline must contain at least one actual retired package (MPFlash or DiskCache).")
    return observed


def validate_baseline_retired(receipt):
    observed = receipt.get("retired_packages")
    require(isinstance(observed, list) and observed and all(isinstance(name, str) for name in observed)
            and observed == sorted(set(observed)) and set(observed) <= RETIRED,
            "Invalid retired-package baseline; record a fresh baseline receipt.")
    return observed


def hash_file(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() if hasattr(hashlib, "file_digest") else hash_legacy(stream)


def hash_legacy(stream):
    digest = hashlib.sha256()
    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
        digest.update(chunk)
    return digest.hexdigest()


def git(*args):
    return subprocess.check_output(["git", *args], stderr=subprocess.DEVNULL, text=True).strip()


def private_dir():
    root = Path(git("rev-parse", "--show-toplevel")).resolve()
    directory = root / "private-evidence"
    require(not directory.is_symlink() and directory.resolve() == directory, "Unsafe private evidence directory.")
    directory.mkdir(mode=0o700, exist_ok=True)
    return root, directory


def output(directory, prefix, data):
    file = directory / (prefix + uuid.uuid4().hex + ".json")
    require(subprocess.run(["git", "check-ignore", "--quiet", "--", str(file)]).returncode == 0,
            "Evidence directory is not ignored.")
    with os.fdopen(os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as stream:
        json.dump(data, stream, indent=2, sort_keys=True)
        stream.write("\n")
    print("Private evidence:", file.name)
    print("SHA-256:", hash_file(file))


def package_identity(vsix, installed, version):
    """Check every packaged extension file, not just a version string."""
    with zipfile.ZipFile(vsix) as package:
        manifest = json.loads(package.read("extension/package.json"))
        require(manifest.get("publisher", "") + "." + manifest.get("name", "") == EXTENSION
                and manifest.get("version") == version, "Wrong VSIX identity.")
        seen = set()
        for member in package.infolist():
            if member.is_dir() or not member.filename.startswith("extension/"):
                continue
            relative = PurePosixPath(member.filename.removeprefix("extension/"))
            require(relative.parts and not relative.is_absolute() and ".." not in relative.parts
                    and "\\" not in str(relative) and ":" not in str(relative),
                    "Unsafe VSIX entry.")
            file = installed.joinpath(*relative.parts)
            require(relative not in seen and file.resolve().is_relative_to(installed.resolve())
                    and file.is_file(), "Installed extension file missing or duplicated.")
            seen.add(relative)
            data = package.read(member)
            if str(relative) == "package.json":
                actual = json.loads(file.read_bytes())
                # VS Code may attach local installation metadata to its manifest.
                actual.pop("__metadata", None)
                expected = json.loads(data)
                expected.pop("__metadata", None)
                require(actual == expected, "Installed package manifest mismatch.")
            else:
                require(file.read_bytes() == data, "Installed extension contents differ from VSIX.")
        require(bool(seen), "Empty extension package.")
        build = json.loads(package.read("extension/src/build_info.json")) if version == "2.8.0" else {}
    return {"version": version, "sha256": hash_file(vsix), "commit": build.get("commit")}


def metadata(root, python_version):
    sites = [root / "Lib" / "site-packages", root / "lib" / python_version / "site-packages"]
    result = {}
    for site in sites:
        if not site.is_dir():
            continue
        for entry in site.glob("*.dist-info/METADATA"):
            if entry.is_file():
                result[str(entry.relative_to(root)).replace("\\", "/")] = hash_file(entry)
    cfg = root / "pyvenv.cfg"
    require(cfg.is_file() and result, "Environment metadata missing.")
    result["pyvenv.cfg"] = hash_file(cfg)
    # Aggregate without storing private paths or package contents.
    return hashlib.sha256(json.dumps(result, sort_keys=True).encode()).hexdigest()


def plain_entry(file, directory=False):
    """Reject links, junctions and special entries rather than following them."""
    info = file.lstat()
    require(not stat.S_ISLNK(info.st_mode)
            and not (getattr(info, "st_file_attributes", 0) &
                     getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400))
            and (stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode)),
            "Unsafe evidence path or entry.")
    return info


def tree_digest(root):
    """Fingerprint every regular file and relative directory, not just metadata.

    Never follow links or junctions. Read only, and refuse a changing tree.
    The receipt contains only aggregate hashes and counts, never filenames.
    """
    plain_entry(root, directory=True)
    digest = hashlib.sha256()
    files = folders = total = 0

    def visit(folder):
        nonlocal files, folders, total
        initial = plain_entry(folder, directory=True)
        children = sorted(folder.iterdir(), key=lambda p: p.name)
        for file in children:
            info = file.lstat()
            relative = file.relative_to(root).as_posix()
            if stat.S_ISDIR(info.st_mode):
                plain_entry(file, directory=True)
                folders += 1
                digest.update(json.dumps(["directory", relative], ensure_ascii=True).encode() + b"\n")
                visit(file)
            else:
                before = plain_entry(file)
                content = hash_file(file)
                after = plain_entry(file)
                require((before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns) ==
                        (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns),
                        "Environment changed while fingerprinting.")
                files += 1
                total += before.st_size
                digest.update(json.dumps(["file", relative, before.st_size, content],
                                         ensure_ascii=True).encode() + b"\n")
        end = plain_entry(folder, directory=True)
        require(initial.st_mtime_ns == end.st_mtime_ns and initial.st_ino == end.st_ino
                and [p.name for p in children] == sorted(p.name for p in folder.iterdir()),
                "Environment directory changed while fingerprinting.")

    visit(root)
    require(files > 0, "Environment tree is empty.")
    return {"sha256": digest.hexdigest(), "files": files, "directories": folders, "bytes": total}


def validate_tree_receipt(value):
    require(isinstance(value, dict) and set(value) == {"sha256", "files", "directories", "bytes"}
            and isinstance(value["sha256"], str) and HEX.fullmatch(value["sha256"])
            and all(type(value[k]) is int and value[k] >= 0 for k in ("files", "directories", "bytes"))
            and value["files"] > 0, "Missing complete environment baseline; record a new baseline.")
    return value


def assert_idle(studio):
    lock = studio / ".environment-setup.lock"
    require(not lock.exists() and not lock.is_symlink(),
            "Close Studio and finish setup before inspection.")
    for name in (".environment-setup-v2", ".environment-use-v1"):
        folder = studio / name
        if folder.exists() or folder.is_symlink():
            plain_entry(folder, directory=True)
            require(not any(folder.iterdir()), "Active or interrupted Studio operation; recover before inspection.")


def assert_clean_candidate(commit):
    require(isinstance(commit, str) and re.fullmatch(r"[0-9a-f]{40}", commit)
            and git("rev-parse", "HEAD") == commit
            and not git("status", "--porcelain", "--untracked-files=all"),
            "Candidate checkout must be clean and match the exact VSIX commit.")


def run_python(python, *args):
    return subprocess.check_output([str(python), "-I", *args], stderr=subprocess.DEVNULL,
                                   text=True, timeout=120).strip()


def inspect(root):
    python = root / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    data = json.loads(run_python(python, "-c",
        'import json,sys,importlib.metadata as m; print(json.dumps({"version":"python%d.%d"%sys.version_info[:2],"isolated":sys.prefix!=sys.base_prefix,"names":sorted({d.metadata["Name"].lower().replace("_","-") for d in m.distributions() if d.metadata["Name"]})}))'))
    require(data["isolated"], "Expected virtual environment.")
    run_python(python, "-m", "pip", "check")
    return python, data


def validate_active_environment(studio, venv, installed):
    assert_idle(studio)
    python, data = inspect(venv)
    require(not RETIRED.intersection(data["names"]), "Retired dependencies still installed.")
    run_python(python, str(installed / "src" / "host_tool_versions.py"))
    journal_file = studio / ".environment-setup-state.json"
    require(plain_entry(journal_file).st_size <= 4096, "Unsafe setup journal.")
    journal = json.loads(journal_file.read_text(encoding="utf-8"))
    require(journal.get("schema") == 1 and journal.get("state") == "READY" and journal.get("phase") == "COMPLETE",
            "Setup journal is not ready.")
    assert_idle(studio)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage", choices=["baseline", "verify"])
    parser.add_argument("--vsix", type=Path, required=True)
    parser.add_argument("--installed-extension", type=Path, required=True)
    parser.add_argument("--baseline", type=Path)
    parser.add_argument("--confirm-disposable-account", action="store_true", required=True)
    args = parser.parse_args()
    require(not os.environ.get("CI") and not os.environ.get("GITHUB_ACTIONS"),
            "Installed acceptance is owner-local only.")
    require(os.name == "nt", "This installed upgrade acceptance requires Windows.")
    root, evidence = private_dir()
    os.chdir(root)
    studio = Path.home() / ".micropython-studio"
    venv = studio / ".venv"
    require(studio.is_dir() and not studio.is_symlink() and venv.is_dir() and not venv.is_symlink(),
            "Studio environment missing or unsafe.")
    plain_entry(studio, directory=True)
    plain_entry(venv, directory=True)
    assert_idle(studio)
    python, data = inspect(venv)
    names = set(data["names"])
    if args.stage == "baseline":
        package = package_identity(args.vsix, args.installed_extension, "2.7.1")
        observed = baseline_retired(names)
        original_tree = tree_digest(venv)
        assert_idle(studio)
        output(evidence, "rel14-baseline-", {
            "schema": 2, "legacy_tree": original_tree, "baseline": package, "legacy_metadata_sha256": metadata(venv, data["version"]),
            "python_version": data["version"], "retired_packages": observed, "status": "BASELINE_OBSERVED"})
        return
    require(args.baseline is not None and args.baseline.resolve().parent == evidence
            and not args.baseline.is_symlink() and args.baseline.name.startswith("rel14-baseline-"),
            "Use the matching private baseline receipt.")
    require(plain_entry(args.baseline).st_size <= 16384, "Unsafe baseline receipt.")
    baseline_digest = hash_file(args.baseline)
    baseline = json.loads(args.baseline.read_text(encoding="utf-8"))
    require(baseline.get("schema") == 2 and baseline.get("status") == "BASELINE_OBSERVED"
            and baseline.get("baseline", {}).get("version") == "2.7.1"
            and HEX.fullmatch(baseline.get("legacy_metadata_sha256", "")), "Invalid baseline receipt.")
    observed = validate_baseline_retired(baseline)
    original_tree = validate_tree_receipt(baseline.get("legacy_tree"))
    package = package_identity(args.vsix, args.installed_extension, "2.8.0")
    assert_clean_candidate(package["commit"])
    validate_active_environment(studio, venv, args.installed_extension)
    matches = []
    for backup in studio.glob(".venv-backup-*"):
        if not backup.is_dir() or backup.is_symlink():
            continue
        try:
            if (tree_digest(backup) == original_tree and
                    metadata(backup, baseline["python_version"]) == baseline["legacy_metadata_sha256"]):
                matches.append(backup)
        except ValueError:
            continue
    require(len(matches) >= 1, "No preserved backup matches the complete original environment.")
    print("Installed package, pins, pip check, ready journal and complete preserved baseline tree verified.")
    print("Confirm only scenarios actually performed on the disposable account. Any other answer blocks acceptance.")
    for scenario in SCENARIOS:
        require(input(scenario + " [type PASS]: ").strip() == "PASS", "Owner scenario acceptance incomplete.")
    assert_idle(studio)
    assert_clean_candidate(package["commit"])
    require(package_identity(args.vsix, args.installed_extension, "2.8.0") == package,
            "Installed candidate changed during acceptance.")
    validate_active_environment(studio, venv, args.installed_extension)
    require(any(tree_digest(backup) == original_tree for backup in matches),
            "Preserved backup changed during acceptance.")
    require(hash_file(args.baseline) == baseline_digest, "Baseline receipt changed during acceptance.")
    assert_idle(studio)
    assert_clean_candidate(package["commit"])
    output(evidence, "rel14-upgrade-acceptance-", {
        "schema": 2, "legacy_tree": original_tree, "status": "PASS", "scope": "WINDOWS_INSTALLED_OWNER_ATTESTED",
        "commit": package["commit"], "version": package["version"], "vsix_sha256": package["sha256"],
        "baseline_receipt_sha256": baseline_digest, "upgrade_from": "2.7.1",
        "baseline_retired_packages": observed,
        "checks": {"installed_files": "PASS", "pins": "PASS", "pip_check": "PASS",
                   "retired_absent": "PASS", "journal": "PASS", "backup_metadata": "PASS", "backup_complete_tree": "PASS"},
        "owner_scenarios": {name: "PASS" for name in SCENARIOS}
    })


if __name__ == "__main__":
    try:
        main()
    except (Exception, KeyboardInterrupt):
        print("REL-14F installed acceptance: NOT RECORDED (check inputs, installation and scenario evidence).")
        sys.exit(1)
