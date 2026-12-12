"""Synthetic tests; no real personal information."""
import contextlib
import io
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
from privacy_gate import text_rules, path_rules, scan, scan_snapshot, secret_scan, public_summary


class PrivacyTests(unittest.TestCase):
    def test_rules(self):
        home = "C:" + "\\" + "Users" + "\\" + "synthetic-person" + "\\file"
        mac = ":".join(["02", "00", "00", "00", "00", "01"])
        email = "synthetic" + "@" + "privacy-fixture.invalid"
        self.assertIn("personal-home-path", list(text_rules(home)))
        self.assertIn("mac-address", list(text_rules(mac)))
        self.assertIn("email-address", list(text_rules(email)))
        self.assertIn("literal-device-id", list(text_rules("SER=" + "TEST123456")))
        self.assertFalse(list(text_rules("example" + "@" + "example.com")))
        self.assertIn("private-file", list(path_rules("backup" + ".raw")))
        self.assertIn("private-evidence-path", list(path_rules("reports/qualification/a.json")))

    def test_literal_credentials_and_local_file_rules(self):
        value = "synthetic" + "-low-entropy"
        for key in ("WIFI_PASSWORD", "CIRCUITPY_WIFI_PASSWORD",
                    "webrepl_password", "api_key", "password"):
            self.assertIn("literal-credential", list(text_rules(
                key + ' = "' + value + '"')))
        self.assertFalse(list(text_rules('WIFI_PASSWORD = "YourPassword"')))
        self.assertFalse(list(text_rules("password = get_secret()")))
        self.assertFalse(list(text_rules('password = ""')))
        for name in ("secrets.py", "settings.toml", "webrepl_cfg.py",
                     "wifi_secrets.py", "credentials.json", "credentials.toml",
                     "local.pem", ".env.local"):
            self.assertIn("private-file", list(path_rules("nested/" + name)))
        self.assertNotIn("private-file", list(path_rules(".env.example")))

    def test_snapshot_reports_committed_content_only_and_redacts_values(self):
        old = Path.cwd()
        with tempfile.TemporaryDirectory() as folder:
            os.chdir(folder)
            try:
                def git(*args):
                    return subprocess.check_output(["git", *args], stderr=subprocess.DEVNULL)
                git("init", "-q")
                git("config", "user.email", "test" + "@" + "example.com")
                git("config", "user.name", "Synthetic")
                value = "synthetic" + "-credential"
                Path("sample.py").write_text("WIFI_PASSWORD = " + repr(value), encoding="utf-8")
                Path("opaque.bin").write_bytes(b"\0\x01")
                git("add", "sample.py", "opaque.bin")
                git("commit", "-qm", "synthetic baseline")
                bad = git("rev-parse", "HEAD").decode().strip()
                Path("sample.py").write_text("pass", encoding="utf-8")
                git("commit", "-qam", "remove synthetic finding")
                good = git("rev-parse", "HEAD").decode().strip()
                # Untracked files and uncommitted changes are not snapshot input.
                Path("secrets.py").write_text(value, encoding="utf-8")
                Path("sample.py").write_text("WIFI_PASSWORD = " + repr(value), encoding="utf-8")
                output = io.StringIO()
                with contextlib.redirect_stdout(output):
                    self.assertTrue(scan_snapshot(bad))
                    self.assertFalse(scan_snapshot(good))
                self.assertNotIn(value, output.getvalue())
                self.assertNotIn("sample.py", output.getvalue())
                self.assertIn("Binary or non-text entries requiring separate review: 1", output.getvalue())
                def inspect_export(mode, **kwargs):
                    self.assertEqual(mode, "snapshot")
                    root = kwargs["directory"]
                    self.assertEqual((root / "sample.py").read_text(encoding="utf-8"), "pass")
                    self.assertFalse((root / "secrets.py").exists())
                    return False
                with patch("privacy_gate.secret_scan", side_effect=inspect_export):
                    with contextlib.redirect_stdout(io.StringIO()):
                        self.assertFalse(scan_snapshot(good, with_secrets=True))
            finally:
                os.chdir(old)

    def test_snapshot_secret_scan_uses_directory_not_history(self):
        with tempfile.TemporaryDirectory() as folder:
            with patch("privacy_gate.subprocess.run", return_value=subprocess.CompletedProcess([], 23)) as run:
                with contextlib.redirect_stdout(io.StringIO()):
                    self.assertTrue(secret_scan("snapshot", directory=Path(folder)))
                command = run.call_args.args[0]
                self.assertEqual(command[:2], ["gitleaks", "dir"])
                self.assertEqual(command[-1], folder)
                self.assertNotIn("--log-opts=--all", command)
                self.assertIn("--redact=100", command)
                self.assertEqual(run.call_args.kwargs["stdout"], subprocess.DEVNULL)
                self.assertEqual(run.call_args.kwargs["stderr"], subprocess.DEVNULL)

    def test_summary_allowlist(self):
        data = {"status": "PASS", "path": "do not export", "checks": [
            {"status": "PASS", "name": "private"},
            {"status": "arbitrary sensitive string"}]}
        self.assertEqual(public_summary(data), {"schema": 1, "status": "PASS",
            "counts": {"PASS": 1, "UNKNOWN": 1}})

    def test_staged_and_history(self):
        old = Path.cwd()
        with tempfile.TemporaryDirectory() as folder:
            os.chdir(folder)
            try:
                def git(*args):
                    return subprocess.check_output(["git", *args], stderr=subprocess.DEVNULL)
                git("init", "-q")
                git("config", "user.email", "test" + "@" + "example.com")
                git("config", "user.name", "Synthetic")
                git("commit", "--allow-empty", "-qm", "base")
                base = git("rev-parse", "HEAD").decode().strip()
                value = "/" + "home/" + "synthetic-person/file"
                Path("sample.txt").write_text(value, encoding="utf-8")
                git("add", "sample.txt")
                out = io.StringIO()
                with contextlib.redirect_stdout(out):
                    self.assertTrue(scan("staged"))
                self.assertNotIn(value, out.getvalue())
                git("commit", "-qm", "synthetic finding")
                Path("sample.txt").write_text("generic", encoding="utf-8")
                git("commit", "-qam", "remove finding")
                head = git("rev-parse", "HEAD").decode().strip()
                with contextlib.redirect_stdout(io.StringIO()):
                    self.assertTrue(scan("range", base, head))
                    self.assertFalse(scan("staged"))
            finally:
                os.chdir(old)


if __name__ == "__main__":
    unittest.main()
