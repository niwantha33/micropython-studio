"""Host-only MicroPython package download into a bounded, private staging tree.

No device transport is opened; Studio verifies a backup and transfers the
result through its already-owned raw REPL.
"""
import argparse
import re
from pathlib import Path

MAX_BYTES = 4 * 1024 * 1024
MAX_ENTRIES = 512
SAFE_NAME = re.compile(r"[A-Za-z0-9_. -]{1,80}")
RESERVED = re.compile(r"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)", re.I)


class StageTransport:
    def __init__(self, root):
        self.root = Path(root).resolve(strict=True)
        if not self.root.is_dir() or any(self.root.iterdir()):
            raise ValueError("Package staging requires an empty private directory")
        self.entries = set()
        self.total = 0

    def _path(self, remote):
        if not isinstance(remote, str) or not remote.startswith("/lib") or len(remote) > 240:
            raise ValueError("Unsafe package destination")
        parts = remote[1:].split("/")
        if parts[0] != "lib" or len(parts) > 13 or any(
            not SAFE_NAME.fullmatch(p) or p in (".", "..") or p.endswith((".", " "))
            or RESERVED.match(p) or re.fullmatch(r"\.mps-[0-9a-f]{24}\.(?:tmp|bak)", p, re.I)
            for p in parts
        ):
            raise ValueError("Unsafe package path")
        return self.root.joinpath(*parts)

    def _register(self, target):
        relative = target.relative_to(self.root).as_posix()
        folded = relative.lower()
        if any(old.lower() == folded and old != relative for old in self.entries):
            raise ValueError("Case-colliding package paths")
        self.entries.add(relative)
        if len(self.entries) > MAX_ENTRIES:
            raise ValueError("Package entry limit")

    def fs_exists(self, path):
        return self._path(path).exists()

    def fs_mkdir(self, path):
        target = self._path(path)
        for part in reversed(target.parents):
            if part == self.root or self.root not in part.parents:
                continue
            self._register(part)
        self._register(target)
        target.mkdir(parents=True, exist_ok=True)

    def fs_writefile(self, path, data, progress_callback=None):
        target = self._path(path)
        if target == self.root / "lib":
            raise ValueError("Package cannot replace its root")
        self.fs_mkdir("/" + target.parent.relative_to(self.root).as_posix())
        self._register(target)
        data = bytes(data)
        if target.exists():
            if target.is_file() and target.read_bytes() == data:
                return
            raise ValueError("Conflicting package files")
        if self.total + len(data) > MAX_BYTES:
            raise ValueError("Package byte limit")
        with target.open("xb") as file:
            file.write(data)
        self.total += len(data)

    def fs_hashfile(self, path, method):
        self._path(path)
        return b"mismatch"

    def exec(self, code):
        return b""

    def eval(self, expr):
        return ["/lib"] if "sys.path" in expr else 0


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("directory")
    parser.add_argument("package")
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_.-]{1,120}", args.package):
        raise ValueError("Select an official MicroPython library name")
    import mpremote.mip
    transport = StageTransport(args.directory)
    mpremote.mip._install_package(transport, args.package, mpremote.mip._PACKAGE_INDEX.rstrip("/"), "/lib", None, False)
    if not any(p.is_file() for p in transport.root.rglob("*")):
        raise RuntimeError("Package download produced no files")


if __name__ == "__main__":
    main()
