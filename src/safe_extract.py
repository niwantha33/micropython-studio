#!/usr/bin/env python3
"""Validated ZIP and TAR extraction used for portable simulator artifacts.

Rejects traversal and decompression bombs; TAR file aliases are materialized safely.
"""
import argparse
import pathlib
import re
import stat
import shutil
import tarfile
import sys
import zipfile

MAX_TOTAL_BYTES = 1024 * 1024 * 1024
MAX_FILE_BYTES = 512 * 1024 * 1024
MAX_FILES = 50000


def extract_tar(archive, destination):
    """Validate every member before extracting; materialize internal file aliases.

    xPack uses shared-library symlinks on Linux. Never create symlinks or
    hardlinks: only same-directory aliases to ordinary archived files are allowed.
    """
    root = pathlib.Path(destination).resolve()
    with tarfile.open(archive, "r:gz") as package:
        entries = {}
        aliases = {}
        total = 0
        for member in package:
            name = pathlib.PurePosixPath(member.name)
            if (name.is_absolute() or not name.parts or ".." in name.parts or
                    "\\" in member.name or ":" in member.name or name in entries or
                    len(entries) >= MAX_FILES):
                raise ValueError("Unsafe or duplicate TAR path")
            if not (member.isdir() or member.isfile() or member.issym()):
                raise ValueError("Unsupported TAR entry")
            if member.size > MAX_FILE_BYTES:
                raise ValueError("TAR entry exceeds size limit")
            entries[name] = member
            total += member.size
            if member.issym():
                target = pathlib.PurePosixPath(member.linkname)
                if len(target.parts) != 1 or target.is_absolute() or target.name in ("", ".", "..") or ":" in member.linkname or "\\" in member.linkname:
                    raise ValueError("Unsafe TAR alias")
                aliases[name] = name.parent / target
            if total > MAX_TOTAL_BYTES:
                raise ValueError("TAR exceeds total size limit")
        for name in entries:
            if any(parent in entries and not entries[parent].isdir() for parent in name.parents):
                raise ValueError("TAR member has non-directory ancestor")
        for target in aliases.values():
            if target not in entries or not entries[target].isfile():
                raise ValueError("TAR alias must reference an ordinary archived file")
            total += entries[target].size
            if total > MAX_TOTAL_BYTES:
                raise ValueError("TAR exceeds total size limit")
        root.mkdir(parents=True, exist_ok=True)
        if any(root.iterdir()):
            raise ValueError("TAR destination must be empty")
        # Sequential streaming pass avoids repeated decompression/seek.
        with tarfile.open(archive, "r:gz") as stream:
            for member in stream:
                target = root.joinpath(*pathlib.PurePosixPath(member.name).parts)
                if member.isdir():
                    target.mkdir(parents=True, exist_ok=True)
                elif member.isfile():
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with stream.extractfile(member) as source, target.open("xb") as output:
                        shutil.copyfileobj(source, output)
                    target.chmod(0o755 if member.mode & 0o111 else 0o644)
        for name, target in aliases.items():
            destination_path = root.joinpath(*name.parts)
            destination_path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(root.joinpath(*target.parts), destination_path)
            destination_path.chmod(0o755 if entries[target].mode & 0o111 else 0o644)


def extract_archive(archive, destination):
    if tarfile.is_tarfile(archive):
        return extract_tar(archive, destination)
    root = pathlib.Path(destination).resolve()
    with zipfile.ZipFile(archive) as package:
        infos = package.infolist()
        if len(infos) > MAX_FILES:
            raise ValueError("ZIP contains too many entries")
        total = 0
        for info in infos:
            name = info.filename.replace("\\", "/")
            parts = pathlib.PurePosixPath(name).parts
            if (not name or name.startswith("/") or
                    not parts or any(part in ("..", "") for part in parts) or
                    re.match(r"^[a-zA-Z]:", name)):
                raise ValueError("Unsafe ZIP path")
            mode = info.external_attr >> 16
            if stat.S_ISLNK(mode):
                raise ValueError("ZIP symlinks are not allowed")
            if info.file_size > MAX_FILE_BYTES:
                raise ValueError("ZIP entry exceeds size limit")
            total += info.file_size
            if total > MAX_TOTAL_BYTES:
                raise ValueError("ZIP exceeds total size limit")
            target = (root / name).resolve()
            try:
                target.relative_to(root)
            except ValueError:
                raise ValueError("ZIP entry escapes destination")
        root.mkdir(parents=True, exist_ok=True)
        package.extractall(root)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Safely extract QEMU simulator archive")
    parser.add_argument("archive")
    parser.add_argument("destination")
    args = parser.parse_args()
    try:
        extract_archive(args.archive, args.destination)
    except (OSError, ValueError, zipfile.BadZipFile, tarfile.TarError) as error:
        print("Simulator extraction failed: {}".format(error), file=sys.stderr)
        sys.exit(1)
