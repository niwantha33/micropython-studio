"""Unit tests for the shipped host-tool version policy; no pip or devices."""
import importlib.metadata
import json
import shutil
from unittest.mock import patch
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
from host_tool_versions import read_pins, check_pins
sys.path.insert(0, str(ROOT / "test" / "qualification"))
from installed_upgrade import (baseline_retired, validate_baseline_retired, tree_digest,
                               validate_tree_receipt, assert_idle, assert_clean_candidate)


class HostToolVersionsTests(unittest.TestCase):
    def test_shipped_baseline_is_exact_and_includes_runtime_tools(self):
        pins = read_pins(ROOT / "requirements.txt")
        self.assertEqual(set(pins), {"pyserial", "esptool", "mpremote",
                         "circup", "websocket-client", "digi-xbee", "adafruit-ampy",
                         "requests", "code2flow", "setuptools"})
        self.assertNotIn("mpflash", pins)
        self.assertEqual(check_pins(pins, lookup=pins.__getitem__), [])

    def test_missing_and_wrong_versions_fail_closed(self):
        pins = {"circup": "3.2.1", "mpremote": "1.29.0"}
        def lookup(name):
            if name == "circup":
                return "3.0.0"
            raise importlib.metadata.PackageNotFoundError(name)
        failures = check_pins(pins, lookup=lookup)
        self.assertEqual(len(failures), 2)
        self.assertIn("expected 3.2.1, found 3.0.0", failures[0])
        self.assertIn("NOT INSTALLED", failures[1])
        self.assertEqual(check_pins(pins, ["unknown"], lookup=lookup),
                         ["Unknown host tool: unknown"])

    def test_retired_dependency_blocks_full_environment_validation(self):
        pins = {"circup": "3.2.1"}
        installed = {**pins, "mpflash": "1.29.4", "diskcache": "5.6.3"}
        self.assertEqual(len(check_pins(pins, lookup=installed.__getitem__)), 2)

    def test_installed_upgrade_accepts_each_retired_dependency_independently(self):
        for names, expected in [
            ({"mpflash", "pip"}, ["mpflash"]),
            ({"diskcache", "pip"}, ["diskcache"]),
            ({"mpflash", "diskcache"}, ["diskcache", "mpflash"]),
        ]:
            with self.subTest(names=names):
                self.assertEqual(baseline_retired(names), expected)
                self.assertEqual(validate_baseline_retired({"retired_packages": expected}), expected)
        with self.assertRaises(ValueError):
            baseline_retired({"pip", "mpremote"})
        for invalid in [None, [], ["pip"], ["mpflash", "mpflash"], ["mpflash", "diskcache"], [{}]]:
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                validate_baseline_retired({"retired_packages": invalid})

    def test_preserved_environment_fingerprint_covers_all_bytes_and_empty_directories(self):
        with tempfile.TemporaryDirectory() as tmp:
            original = Path(tmp) / "original"
            original.mkdir()
            (original / "pyvenv.cfg").write_text("isolated", encoding="utf-8")
            (original / "empty").mkdir()
            (original / "lib").mkdir()
            (original / "lib" / "module.bin").write_bytes(b"\x00\xff\x01")
            baseline = tree_digest(original)
            self.assertEqual((baseline["files"], baseline["directories"], baseline["bytes"]), (2, 2, 11))
            backup = Path(tmp) / "preserved"
            shutil.copytree(original, backup)
            self.assertEqual(tree_digest(backup), baseline)
            self.assertNotIn("module.bin", json.dumps(baseline))
            (backup / "lib" / "module.bin").write_bytes(b"\x00\xff\x02")
            self.assertNotEqual(tree_digest(backup), baseline)
            (backup / "lib" / "module.bin").write_bytes(b"\x00\xff\x01")
            (backup / "empty").rmdir()
            self.assertNotEqual(tree_digest(backup), baseline)
            (backup / "empty").mkdir()
            (backup / "extra").write_bytes(b"")
            self.assertNotEqual(tree_digest(backup), baseline)

    def test_tree_fingerprint_rejects_links_and_incomplete_receipts(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "root"
            root.mkdir()
            (root / "file").write_bytes(b"fixture")
            receipt = tree_digest(root)
            self.assertEqual(validate_tree_receipt(receipt), receipt)
            for invalid in [None, {}, {**receipt, "files": True},
                            {**receipt, "sha256": "invalid"}, {**receipt, "bytes": -1},
                            {**receipt, "path": "unexpected"}]:
                with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                    validate_tree_receipt(invalid)
            try:
                (root / "link").symlink_to(root / "file")
            except (OSError, NotImplementedError):
                return  # Windows may not permit unprivileged symlinks.
            with self.assertRaisesRegex(ValueError, "Unsafe evidence"):
                tree_digest(root)

    def test_installed_receipt_requires_idle_and_clean_exact_candidate(self):
        with tempfile.TemporaryDirectory() as tmp:
            studio = Path(tmp)
            assert_idle(studio)
            for name in (".environment-setup-v2", ".environment-use-v1"):
                lease = studio / name
                lease.mkdir()
                (lease / "fixture-owner").mkdir()
                with self.assertRaisesRegex(ValueError, "Active or interrupted"):
                    assert_idle(studio)
                (lease / "fixture-owner").rmdir()
                assert_idle(studio)
            (studio / ".environment-setup.lock").mkdir()
            with self.assertRaisesRegex(ValueError, "Close Studio"):
                assert_idle(studio)
        commit = "a" * 40
        with patch("installed_upgrade.git", side_effect=[commit, ""]):
            assert_clean_candidate(commit)
        for observed, status in [(commit, " M fixture"), ("b" * 40, "")]:
            with patch("installed_upgrade.git", side_effect=[observed, status]):
                with self.assertRaisesRegex(ValueError, "clean and match"):
                    assert_clean_candidate(commit)

    def test_unpinned_duplicate_and_empty_manifests_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp) / "requirements.txt"
            for data in ["", "# empty\n", "mpremote>=1.29.0\n",
                         "mpflash==1.29.4\nmpflash==1.29.4\n",
                         "some_tool==1\nsome-tool==2\n", "--extra-index-url https://example.invalid"]:
                with self.subTest(data=data):
                    file.write_text(data, encoding="utf-8")
                    with self.assertRaises(ValueError):
                        read_pins(file)


if __name__ == "__main__":
    unittest.main()
