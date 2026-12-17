"""REG-04F host qualification. Never opens a physical device."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
RUNNER = ROOT / "test" / "qualification" / "backup-recovery.cjs"


class BackupRecoveryQualificationTests(unittest.TestCase):
    def test_host_fixture_native_hash_preserves_import_path(self):
        # Exercise the actual production helper, not a duplicate of its Python
        # code. The fixture must model sys.path and restore the same object.
        result = subprocess.run(
            ["node", "-e", "process.stdout.write(require('./src/fullMcuRestore').nativeSha256Code().join('\\n'))"],
            cwd=ROOT, capture_output=True, text=True, encoding="utf-8", timeout=10, check=True)
        sys.path.insert(0, str(RUNNER.parent))
        try:
            from backup_adapter import Fixture
        finally:
            sys.path.pop(0)
        with tempfile.TemporaryDirectory(prefix="mps-native-hash-") as folder:
            fixture = Fixture(folder, "esp32c3")
            original = fixture.sys.path
            imported_paths = []
            native_import = fixture.env["__builtins__"]["__import__"]

            def track_import(name, *args, **kwargs):
                if name == "hashlib":
                    imported_paths.append(list(fixture.sys.path))
                return native_import(name, *args, **kwargs)

            fixture.env["__builtins__"]["__import__"] = track_import
            self.assertEqual(
                fixture.code(result.stdout + "\nprint(_mps_sha256(b'abc').hexdigest())").strip(),
                hashlib.sha256(b"abc").hexdigest())
            self.assertEqual(imported_paths, [[]])
            self.assertIs(fixture.sys.path, original)
            self.assertEqual(original, ["", "/lib"])

            def failed_import(name, *args, **kwargs):
                if name == "hashlib":
                    raise ImportError("Injected native hash import failure")
                return native_import(name, *args, **kwargs)

            fixture.env["__builtins__"]["__import__"] = failed_import
            with self.assertRaises(ImportError):
                fixture.code(result.stdout)
            self.assertIs(fixture.sys.path, original)

    def test_host_production_workflows(self):
        with tempfile.TemporaryDirectory(prefix="mps-bkr-test-") as folder:
            report = Path(folder) / "result.json"
            result = subprocess.run(
                ["node", str(RUNNER), "--host", "--python", sys.executable,
                 "--board", "esp32c3", "--report", str(report)],
                cwd=ROOT, capture_output=True, text=True, encoding="utf-8", timeout=100)
            # Do not echo any generated filesystem content or private paths in CI.
            self.assertTrue(report.is_file(), "Backup qualification report missing")
            evidence = json.loads(report.read_text(encoding="utf-8"))
            self.assertEqual(evidence["scope"], "HOST CPYTHON COMPATIBILITY FIXTURE")
            self.assertEqual(evidence["physicalHardware"], "NOT RUN")
            self.assertEqual(evidence["managedFirmwareRelease"], "BLOCKED")
            self.assertEqual([row["id"] for row in evidence["checks"]],
                             ["BKR-%02d" % n for n in range(1, 13)])
            failed = [row["id"] for row in evidence["checks"] if row["status"] != "PASS"]
            self.assertEqual(failed, [], "Failed or unexecuted backup qualification checks")
            self.assertEqual(evidence["status"], "PASS")
            self.assertEqual(result.returncode, 0)

    def test_hardware_mode_requires_explicit_consent(self):
        result = subprocess.run(["node", str(RUNNER), "--port", "COM999",
                                 "--board", "esp32c3"],
                                cwd=ROOT, capture_output=True, timeout=10)
        self.assertNotEqual(result.returncode, 0)

    def test_host_mode_cannot_accept_a_port(self):
        result = subprocess.run(["node", str(RUNNER), "--host", "--port", "COM999"],
                                cwd=ROOT, capture_output=True, timeout=10)
        self.assertNotEqual(result.returncode, 0)


if __name__ == "__main__":
    unittest.main()
