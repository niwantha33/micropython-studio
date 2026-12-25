"""Host-only package staging tests; no network, no device required."""
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from simulatorPackageStage import StageTransport, MAX_BYTES

class StageTests(unittest.TestCase):
    def test_stage_and_reuse_identical_dependencies(self):
        with tempfile.TemporaryDirectory() as root:
            stage = StageTransport(root)
            stage.fs_writefile("/lib/pkg/a.py", b"x=1")
            stage.fs_writefile("/lib/pkg/a.py", b"x=1")
            self.assertEqual(Path(root, "lib/pkg/a.py").read_bytes(), b"x=1")
            with self.assertRaises(ValueError):
                stage.fs_writefile("/lib/pkg/a.py", b"x=2")

    def test_escape_case_and_size_rejected(self):
        with tempfile.TemporaryDirectory() as root:
            stage = StageTransport(root)
            for name in ("/lib/../outside", "/lib/CON.py", "/boot.py", "/lib/dir\\escape", "/lib/.mps-" + "a"*24 + ".tmp"):
                with self.assertRaises(ValueError):
                    stage.fs_writefile(name, b"bad")
            stage.fs_writefile("/lib/Foo.py", b"x")
            with self.assertRaises(ValueError):
                stage.fs_writefile("/lib/foo.py", b"x")
            with self.assertRaises(ValueError):
                stage.fs_writefile("/lib/large.py", b"x" * MAX_BYTES)

    def test_nonempty_staging_rejected(self):
        with tempfile.TemporaryDirectory() as root:
            Path(root, "foreign").write_text("keep")
            with self.assertRaises(ValueError):
                StageTransport(root)

if __name__ == "__main__":
    unittest.main()
