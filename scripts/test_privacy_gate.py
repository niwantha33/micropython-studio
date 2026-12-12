"""Synthetic tests; no real personal information."""
import contextlib
import io
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from privacy_gate import text_rules, path_rules, scan, public_summary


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
