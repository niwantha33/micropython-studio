"""Install, verify and audit the Studio host environment in disposable CI venvs."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile


ROOT = Path(__file__).resolve().parents[2]
REPORT = ROOT / "security-evidence"


def run(python, *args, **kwargs):
    return subprocess.run([str(python), *map(str, args)], cwd=ROOT,
                          check=True, timeout=600, **kwargs)


def venv_python(folder):
    run(sys.executable, "-m", "venv", folder)
    return folder / ("Scripts/python.exe" if os.name == "nt" else "bin/python")


def main():
    REPORT.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="mps-security-") as tmp:
        target = venv_python(Path(tmp) / "target")
        auditor = venv_python(Path(tmp) / "auditor")
        run(target, "-m", "pip", "install", "--upgrade", "pip")
        run(target, "-m", "pip", "install", "-r", ROOT / "requirements.txt")
        run(target, "-m", "pip", "check")
        run(target, ROOT / "src/host_tool_versions.py")
        with (REPORT / "python-freeze.txt").open("w", encoding="utf-8") as out:
            run(target, "-m", "pip", "freeze", "--all", stdout=out)
        run(auditor, "-m", "pip", "install", "pip-audit==2.10.1")
        site = run(target, "-c", "import sysconfig; print(sysconfig.get_path('purelib'))",
                   capture_output=True, text=True).stdout.strip()
        plat = run(target, "-c", "import sysconfig; print(sysconfig.get_path('platlib'))",
                   capture_output=True, text=True).stdout.strip()
        paths = []
        for path in dict.fromkeys([site, plat]):
            paths.extend(["--path", path])
        run(auditor, "-m", "pip_audit", "--strict", *paths, "--format", "json",
            "--output", REPORT / "python-audit.json")
        # Help/argument contract checks only; no attached devices or writes.
        run(target, ROOT / "test/qualification/mpflash_cli.py")
        run(target, "-m", "mpremote", "--help")
        run(target, "-m", "esptool", "--help")
        scripts = target.parent
        suffix = ".exe" if os.name == "nt" else ""
        run(scripts / ("circup" + suffix), "--help")
        run(scripts / ("code2flow" + suffix), "--help")
    print("Host tool security and CLI checks: PASS")


if __name__ == "__main__":
    main()
