"""Unit tests for the shipped host-tool version policy; no pip or devices."""
import importlib.metadata
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
from host_tool_versions import read_pins, check_pins
sys.path.insert(0, str(ROOT / "test" / "qualification"))
from installed_upgrade import baseline_retired, validate_baseline_retired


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
