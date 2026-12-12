"""Synthetic historical audit fixtures only."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from history_privacy_audit import history_locations, private_destination, secret_locations, write_index


class HistoryPrivacyTests(unittest.TestCase):
    def test_secret_projection(self):
        raw = [{"Commit": "a" * 40, "File": "sample.py", "RuleID": "generic-api-key",
                "StartLine": 3, "Secret": "SYNTHETIC_ONLY", "Match": "SYNTHETIC_ONLY",
                "Author": "SYNTHETIC_ONLY", "Message": "SYNTHETIC_ONLY"}]
        self.assertEqual(secret_locations(raw), [{"commit": "a" * 40, "path": "sample.py",
                                                 "rule": "generic-api-key", "line": 3}])
        for key, value in (("Commit", ""), ("StartLine", True), ("RuleID", "invalid rule")):
            with self.assertRaises(ValueError):
                secret_locations([dict(raw[0], **{key: value})])

    def test_removed_credential_and_private_destination(self):
        previous = Path.cwd()
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            os.chdir(root)
            try:
                def git(*args):
                    return subprocess.check_output(["git", *args], stderr=subprocess.DEVNULL)
                git("init", "-q")
                git("config", "user.email", "test" + "@" + "example.com")
                git("config", "user.name", "Synthetic")
                with self.assertRaises(RuntimeError):
                    private_destination(root)
                (root / ".gitignore").write_text("private-evidence/\n", encoding="utf-8")
                (root / "sample.py").write_text("WIFI_" + 'PASSWORD = "' + 'synthetic-example' + '"\n',
                                                encoding="utf-8")
                git("add", ".")
                git("commit", "-qm", "synthetic fixture")
                old = git("rev-parse", "HEAD").decode().strip()
                (root / "sample.py").write_text("pass\n", encoding="utf-8")
                git("commit", "-qam", "retire synthetic fixture")
                count, rows, opaque = history_locations()
                self.assertEqual(count, 2)
                self.assertEqual(opaque, 0)
                self.assertTrue(any(row["commit"] == old and
                                    "literal-credential" in row["rules"] for row in rows))
                path = private_destination(root)
                write_index(path, {"privacy_commits": rows})
                self.assertNotIn("synthetic-example", path.read_text(encoding="utf-8"))
                self.assertEqual(json.loads(path.read_text())["privacy_commits"], rows)
                with self.assertRaises(FileExistsError):
                    write_index(path, {})
            finally:
                os.chdir(previous)


if __name__ == "__main__":
    unittest.main()
