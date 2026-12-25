"""Host contract checks for the frozen guest block driver; not live QEMU."""
import importlib.util
import pathlib
import sys
import types
import unittest
from unittest.mock import patch

SOURCE = pathlib.Path(__file__).resolve().parents[1] / "scripts/qemu-boards/mps_vnor.py"


class GuestNorTests(unittest.TestCase):
    def load_driver(self, blank, corrupt=False, platform=None):
        calls = []
        mount_options = {}
        class VfsLfs2:
            @staticmethod
            def mkfs(disk, **kwargs):
                calls.append("format")
            def __init__(self, disk, **kwargs):
                mount_options.update(kwargs)
                calls.append("open")
                if corrupt:
                    raise OSError(5)
        vfs = types.SimpleNamespace(VfsLfs2=VfsLfs2, mount=lambda *_: calls.append("mount"))
        spec = importlib.util.spec_from_file_location("guest_nor", SOURCE)
        module = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {"machine": types.SimpleNamespace(), "vfs": vfs}):
            spec.loader.exec_module(module)
        module.Nor = lambda: types.SimpleNamespace(blank=lambda: blank, uid=lambda: b"0123456789abcdef")
        if platform is not None:
            module.sys = types.SimpleNamespace(platform=platform, path=[])
        module.mount_options = mount_options
        return module, calls

    def test_only_blank_media_formatted(self):
        for blank, expected in ((True, ["format","open","mount"]), (False, ["open","mount"])):
            driver, calls = self.load_driver(blank)
            with patch.object(sys, "path", list(sys.path)):
                driver.mount()
            self.assertEqual(calls, expected)
            self.assertEqual(driver.uid(), b"0123456789abcdef")

    def test_mtime_only_on_guest_with_wall_clock(self):
        for platform, expected in (("qemu", False), ("esp32", True)):
            driver, _ = self.load_driver(False, platform=platform)
            driver.mount()
            self.assertIs(driver.mount_options["mtime"], expected)

    def test_corrupt_disk_never_formatted(self):
        driver, calls = self.load_driver(False, corrupt=True)
        with self.assertRaises(OSError):
            driver.mount()
        self.assertEqual(calls, ["open"])

    def test_block_request_header(self):
        driver, _ = self.load_driver(False)
        # Restore actual Nor class in a fresh module, then supply a UART stub.
        spec = importlib.util.spec_from_file_location("guest_nor", SOURCE)
        module = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {"machine":types.SimpleNamespace(),"vfs":types.SimpleNamespace()}):
            spec.loader.exec_module(module)
        sent = []
        class Uart:
            def write(self, data):
                sent.append(bytes(data))
                return len(data)
            def readinto(self, data):
                data[:] = b"\0" * len(data)
                return len(data)
        disk = module.Nor.__new__(module.Nor)
        disk.uart = Uart()
        disk.writeblocks(7, b"abc", 16)
        self.assertEqual(sent[0], b"MPS1\x02\x00\x00\x00\x07\x00\x00\x00\x10\x00\x00\x00\x03\x00\x00\x00")
        self.assertEqual(sent[1], b"abc")


class PrepareS3FreezeTests(unittest.TestCase):
    """Pinned upstream ESP32 manifest freezes the whole modules dir.

    Regression: searching boards/**/manifest.py for an explicit
    "_boot.py" list entry found zero manifests and exited, failing the
    s3 VFS build job and blocking Cortex-M3/M4/M7 activation.
    """

    def make_tree(self, root, board_manifest):
        source = root / "micropython"
        idf = root / "esp-idf"
        (source / "ports/esp32/modules").mkdir(parents=True)
        (source / "ports/esp32/boards").mkdir(parents=True)
        (idf / "components/esp_adc").mkdir(parents=True)
        (idf / "components/esp_adc/adc_common.c").write_text(
            "static __attribute__((constructor)) void adc_hw_calibration(void)\n{\n}\n")
        (source / "ports/esp32/main.c").write_text("    MICROPY_BOARD_STARTUP();\n")
        (source / "ports/esp32/boards/manifest.py").write_text(board_manifest)
        return source, idf

    def load_builder(self):
        builder = pathlib.Path(__file__).resolve().parents[1] / "scripts/build-simulator-vfs.py"
        spec = importlib.util.spec_from_file_location("build_simulator_vfs", builder)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        module.check_source = lambda *_: None
        return module

    def test_prepare_s3_accepts_whole_modules_freeze(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            source, idf = self.make_tree(
                pathlib.Path(tmp), 'freeze("$(PORT_DIR)/modules")\n')
            self.load_builder().prepare_s3(source, idf)
            modules = source / "ports/esp32/modules"
            self.assertTrue((modules / "mps_vnor.py").is_file())
            self.assertIn("from mps_vnor import mount",
                          (modules / "_boot.py").read_text())

    def test_prepare_s3_rejects_changed_freeze_shape(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            source, idf = self.make_tree(
                pathlib.Path(tmp), 'freeze("$(PORT_DIR)/modules", "_boot.py")\n')
            with self.assertRaises(SystemExit):
                self.load_builder().prepare_s3(source, idf)


if __name__ == "__main__":
    unittest.main()
