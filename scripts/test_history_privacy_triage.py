"""Synthetic-only regression tests for local history triage."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from history_privacy_triage import triage, versions


class HistoryTriageTests(unittest.TestCase):
    def test_deduplication_and_opaque_inventory(self):
        previous = Path.cwd()
        with tempfile.TemporaryDirectory() as folder:
            os.chdir(folder)
            try:
                def git(*args):
                    return subprocess.check_output(["git", *args], stderr=subprocess.DEVNULL)
                git("init", "-q")
                git("config", "user.email", "test" + "@" + "example.com")
                git("config", "user.name", "Synthetic")
                line = "WIFI_" + 'PASSWORD = "' + 'synthetic-only' + '"\n'
                Path("sample.py").write_text(line, encoding="utf-8")
                Path("sample.bin").write_bytes(b"\x00\x01\x02")
                git("add", ".")
                git("commit", "-qm", "synthetic fixture")
                Path("sample.py").write_text(line + "pass\n", encoding="utf-8")
                git("commit", "-qam", "new version")
                git("mv", "sample.bin", "renamed.bin")
                git("commit", "-qm", "rename fixture")
                git("rm", "sample.py", "renamed.bin")
                git("commit", "-qm", "retire fixture")
                count, objects = versions()
                self.assertEqual(count, 4)
                groups, opaque = triage(objects)
                credential = [g for g in groups if g["rule"] == "literal-credential"]
                self.assertEqual(len(credential), 1)
                self.assertEqual(credential[0]["occurrences"], 2)
                self.assertNotIn("synthetic-only", repr(groups))
                self.assertEqual(len(opaque), 1)
                self.assertEqual({r["path"] for r in opaque[0]["locations"]},
                                 {"sample.bin", "renamed.bin"})
                self.assertEqual(opaque[0]["status"], "PENDING_REVIEW")
            finally:
                os.chdir(previous)


if __name__ == "__main__":
    unittest.main()
