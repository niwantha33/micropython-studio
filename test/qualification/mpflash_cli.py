"""Check the installed MPFlash CLI without connecting to or flashing hardware."""
from importlib.metadata import version
from pathlib import Path
import os
import re
import subprocess
import sys
import sysconfig
import tempfile

def main():
    installed = version("mpflash")
    if installed != "1.29.4":
        raise RuntimeError(f"Expected MPFlash 1.29.4, got {installed}")
    exe = Path(sysconfig.get_path("scripts")) / ("mpflash.exe" if os.name == "nt" else "mpflash")
    if not exe.is_file():
        raise RuntimeError(f"MPFlash entry point missing: {exe}")
    def check(args, options):
        result = subprocess.run([str(exe), *args, "--help"], capture_output=True,
                                text=True, encoding="utf-8", errors="replace",
                                timeout=30, check=True,
                                env={**os.environ, "NO_COLOR": "1", "TERM": "dumb", "COLUMNS": "160"})
        output = re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", result.stdout + result.stderr)
        for option in options:
            if not re.search(r"(?<![\w-])" + re.escape(option) + r"(?![\w-])", output):
                raise RuntimeError(f"{' '.join(args)}: missing {option}\n{output}")
    with tempfile.TemporaryDirectory(prefix="mps mpflash ") as directory:
        check([], ["--dir"])
        check(["--dir", directory, "download"], ["--board", "--version"])
        check(["list"], ["--json"])
        check(["flash"], ["--serial", "--board", "--version", "--variant"])
    print(f"MPFlash {installed} CLI help contract: PASS (no hardware or firmware access)")
if __name__ == "__main__":
    main()
