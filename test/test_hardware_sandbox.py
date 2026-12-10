"""Host-only sandbox safety and orchestration tests. No MCU required."""
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import struct
import unittest
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parent / "qualification"))
import sandbox_core as sandbox


def port(name, serial="board1", vid=0x2e8a, pid=1):
    return SimpleNamespace(device=name, vid=vid, pid=pid, serial_number=serial, location="1-1")


class HardwareSandboxTests(unittest.TestCase):
    def test_profiles_cover_all_picos_and_esp32s3(self):
        self.assertEqual(set(sandbox.PROFILES), {"Pico", "Pico H", "Pico W", "Pico WH",
                         "Pico 2", "Pico 2 H", "Pico 2 W", "Pico 2 WH", "ESP32-S3"})
        for name, (family, wireless, _) in sandbox.PROFILES.items():
            if name.startswith("Pico"):
                self.assertEqual(wireless, "W" in name)
                self.assertEqual(family, "rp2350" if "2" in name else "rp2040")

    def test_wrong_silicon_and_wireless_variants_rejected(self):
        sandbox.validate_identity("Pico 2 W", "micropython Raspberry Pi Pico 2 W with RP2350")
        sandbox.validate_identity("Pico WH", "micropython Raspberry Pi Pico W with RP2040")
        sandbox.validate_identity("ESP32-S3", "micropython ESP32S3 module with ESP32S3")
        for profile, identity in [
            ("Pico 2 W", "micropython Raspberry Pi Pico W with RP2040"),
            ("Pico 2", "micropython Raspberry Pi Pico 2 W with RP2350"),
            ("ESP32-S3", "micropython ESP32 module with ESP32"),
            ("Pico", "CPython Raspberry Pi Pico with RP2040")
        ]:
            with self.assertRaises(ValueError):
                sandbox.validate_identity(profile, identity)

    def test_debug_port_must_be_distinct_same_device(self):
        self.assertEqual(sandbox.validate_ports("Pico 2 W", "com5", "COM6",
                         [port("COM5"), port("COM6")]), "COM5")
        for debug, ports in [
            ("COM5", [port("COM5")]),
            ("COM6", [port("COM5"), port("COM6", serial="other")]),
            ("COM6", [port("COM5"), port("COM6", serial=None)]),
            ("COM6", [port("COM5"), port("COM6", pid=2)]),
        ]:
            with self.assertRaises(ValueError):
                sandbox.validate_ports("Pico 2 W", "COM5", debug, ports)
        with self.assertRaises(ValueError):
            sandbox.validate_ports("Pico", "COM5", "", [port("COM5", vid=0x303a)])

    def test_cleanup_only_owned_namespace(self):
        directory = sandbox.owned_path("0123456789abcdef")
        self.assertEqual(directory, "/mps_hil_0123456789abcdef")
        compile(sandbox.cleanup_script(directory), "<device cleanup>", "exec")
        for bad in ("/", "/lib", "/main.py", "/mps_hil_0123456789abcdef/..", "/mps_hil_OTHER"):
            with self.assertRaises(ValueError):
                sandbox.cleanup_script(bad)
        with self.assertRaises(ValueError):
            sandbox.owned_path("../something")

    def test_generated_project_never_overwrites_existing_directory(self):
        with tempfile.TemporaryDirectory() as root:
            project = Path(root) / "test"
            main = sandbox.generate_project(project, "Pico 2 W", "COM5")
            self.assertTrue((main / "lib" / "fixture.py").exists())
            self.assertEqual((main / ".mcu").read_text(), "Raspberry Pi Pico 2 W")
            self.assertIn("port = COM5", (project / "device.cfg").read_text())
            with self.assertRaises(FileExistsError):
                sandbox.generate_project(project, "Pico", "COM6")

    def test_project_upload_verifies_exact_bytes_not_terminal_newlines(self):
        for expected in (b"print(42)\n", b"print(42)\r\n", b"print(42)  \r\n"):
            session = SimpleNamespace(code=lambda source: expected.hex() + "\r\n")
            sandbox.verify_uploaded_bytes(session, "/fixture.py", expected)
            with self.assertRaisesRegex(RuntimeError, "content mismatch"):
                sandbox.verify_uploaded_bytes(session, "/fixture.py", expected + b" ")
        session = SimpleNamespace(code=lambda source: "not-hex\r\n")
        with self.assertRaisesRegex(RuntimeError, "Invalid uploaded file hex"):
            sandbox.verify_uploaded_bytes(session, "/fixture.py", b"abc")

    def test_flash_hash_board_and_offset_guards(self):
        with tempfile.TemporaryDirectory() as root:
            image = Path(root) / "firmware with space.bin"
            image.write_bytes(b"test image")
            sha = hashlib.sha256(image.read_bytes()).hexdigest()
            probe, write = sandbox.make_flash_args("ESP32-S3", "COM7", image, sha, "0x0")
            self.assertIn("flash_id", probe)
            self.assertIn("esp32s3", write)
            self.assertEqual(write[-1], str(image.resolve()))
            self.assertNotIn("erase_flash", write)
            for profile, digest, offset in [
                ("Pico", sha, "0x0"), ("ESP32-S3", "0" * 64, "0x0"),
                ("ESP32-S3", sha, "0x1"), ("ESP32-S3", sha, "0x1000000"),
            ]:
                with self.assertRaises(ValueError):
                    sandbox.make_flash_args(profile, "COM7", image, digest, offset)
            with patch.object(sandbox, "inventory") as inv:
                with self.assertRaises(ValueError):
                    sandbox.flash_esp("ESP32-S3", "COM7", image, sha, "0x0", "FLASH COM8", print)
                inv.assert_not_called()

    def test_uf2_preflight_rejects_wrong_family_duplicate_and_hash(self):
        def block(number, total, family=0xe48bff59):
            return (struct.pack("<8I", 0x0A324655, 0x9E5D5157, 0x2000,
                                0x10000000 + number * 256, 256, number, total, family)
                    + bytes(476) + struct.pack("<I", 0x0AB16F30))
        with tempfile.TemporaryDirectory() as root:
            image = Path(root) / "board.uf2"
            data = block(0, 2) + block(1, 2)
            image.write_bytes(data)
            digest = hashlib.sha256(data).hexdigest()
            result = sandbox.inspect_pico_uf2("Pico 2 W", image, digest)
            self.assertEqual(result["status"], "UF2 PREFLIGHT PASS")
            self.assertEqual(result["flash_status"], "NOT RUN")
            for profile, sha in [("Pico W", digest), ("Pico 2 W", "0"*64)]:
                with self.assertRaises(ValueError):
                    sandbox.inspect_pico_uf2(profile, image, sha)
            for bad in (block(0, 2) * 2, data[:-1], block(0, 2) + block(1, 2, 0xe48bff56)):
                image.write_bytes(bad)
                with self.assertRaises(ValueError):
                    sandbox.inspect_pico_uf2("Pico 2 W", image, hashlib.sha256(bad).hexdigest())

    def test_flash_receipt_requires_verified_write_matching_board_and_commit(self):
        observed = {"device_id_sha256": "a"*64}
        receipt = dict(status="FLASH VERIFIED", board="ESP32-S3", commit="abc",
                       write_verified=True, firmware_sha256="b"*64, device_id_sha256="a"*64)
        self.assertTrue(sandbox.flash_receipt_matches(receipt, "ESP32-S3", "abc", observed))
        for changed in (dict(status="FLASH TOOL PASS"), dict(write_verified=False),
                        dict(commit="old"), dict(device_id_sha256="c"*64),
                        dict(firmware_sha256="bad")):
            self.assertFalse(sandbox.flash_receipt_matches(dict(receipt, **changed),
                                                          "ESP32-S3", "abc", observed))
        self.assertFalse(sandbox.flash_receipt_matches(receipt, "Pico 2 W", "abc", observed))

    def test_flash_verify_failure_never_returns_receipt(self):
        import hardware
        class Session:
            def __init__(self, _port):
                pass
            def event(self, _name):
                return {"type": "connected"}
            def code(self, source):
                return "0123456789abcdef" if "unique_id" in source else "micropython ESP32-S3"
            def close(self):
                pass
        with tempfile.TemporaryDirectory() as root:
            image = Path(root) / "firmware.bin"
            image.write_bytes(b"fixture")
            sha = hashlib.sha256(image.read_bytes()).hexdigest()
            calls = []
            def process(argv, emit, timeout=None):
                calls.append(argv)
                if "verify_flash" in argv:
                    raise RuntimeError("verify failed")
            with patch.object(sandbox, "inventory", return_value=[port("COM7", vid=0x303a)]), \
                    patch.object(hardware, "Session", Session), \
                    patch.object(sandbox.subprocess, "check_output", return_value="abc"), \
                    patch.object(sandbox, "run_process", side_effect=process):
                with self.assertRaisesRegex(RuntimeError, "verify failed"):
                    sandbox.flash_esp("ESP32-S3", "COM7", image, sha, "0x0", "FLASH COM7",
                                      print, dedicated=True)
            self.assertEqual(len(calls), 3)
            self.assertIn("write_flash", calls[1])
            self.assertIn("verify_flash", calls[2])
            self.assertNotEqual(calls[1][-1], str(image))

    def test_preflight_rejects_non_dedicated_board_before_hardware_access(self):
        with patch.object(sandbox, "inventory") as inv:
            with self.assertRaisesRegex(ValueError, "dedicated"):
                sandbox.run_sandbox({"profile": "Pico 2 W", "groups": ["core"],
                                     "dedicated": False}, lambda _: None)
            inv.assert_not_called()

    def test_missing_hardware_report_is_not_a_pass(self):
        import hardware
        class Session:
            def __init__(self, _port):
                pass
            def event(self, _name):
                return {"type": "connected"}
            def code(self, _source):
                return "0123456789abcdef" if "unique_id" in _source else "micropython Raspberry Pi Pico 2 W with RP2350"
            def close(self):
                pass
        cfg = dict(profile="Pico 2 W", groups=["core"], dedicated=True,
                   port="COM5", debug_port="", cycles=1)
        with tempfile.TemporaryDirectory() as root, \
                patch.object(sandbox, "REPORT", Path(root)), \
                patch.object(sandbox, "inventory", return_value=[port("COM5")]), \
                patch.object(hardware, "Session", Session), \
                patch.object(sandbox.subprocess, "check_output", return_value="test-commit"), \
                patch.object(sandbox, "run_process", return_value="fake success without report"):
            report, page = sandbox.run_sandbox(cfg, lambda _: None)
            self.assertEqual(report["groups"]["core"], "FAIL")
            self.assertEqual(report["status"], "FAIL")
            self.assertTrue(page.exists())

    def test_hardware_receipt_requires_exact_run_and_completed_checks(self):
        report = dict(board_profile="Pico 2 W", port="COM5", commit="a"*40, cycles=100, debug_port="COM6")
        ids = (1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 18, 19, 20)
        child = dict(status="PASS", port="COM5", commit="a"*40, cycles=100, board="rp2350",
                     debug_port="COM6", tests=[{"name": "HIL-%03d fixture" % i, "status": "PASS"} for i in ids])
        self.assertTrue(sandbox.validate_hardware_evidence(child, report, True))
        for change in (dict(cycles=1), dict(tests=[]), dict(debug_port=None), dict(board="rp2040"),
                       dict(tests=child["tests"] + [child["tests"][0]]), dict(cleanup_error="failed")):
            self.assertFalse(sandbox.validate_hardware_evidence(dict(child, **change), report, True))

    def test_matrix_latest_failure_and_legacy_never_pass(self):
        from sandbox_matrix import collect
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            commit = "a"*40
            def write(run, end, **changes):
                path = root / run
                path.mkdir()
                report = dict(schema=2, run_id=run, started_ns=end-1, finished_ns=end,
                              board_profile="Pico 2 W", commit=commit, cycles=100, working_tree="clean",
                              status="SELECTED BACKEND CHECKS PASS", groups={g: "PASS" for g, _ in sandbox.GROUPS})
                report.update(changes)
                (path / "report.json").write_text(json.dumps(report), encoding="utf-8")
                (path / "index.html").write_text("test", encoding="utf-8")
            write("1"*16, 10)
            write("2"*16, 20, status="FAIL")
            write("3"*16, 30, commit="b"*40)
            write("4"*16, 40, schema=1)
            matrix = collect(root, commit, now_ns=100)
            row = next(r for r in matrix["boards"] if r["profile"] == "Pico 2 W")
            self.assertEqual(row["run_id"], "2"*16)
            self.assertEqual(row["backend"], "FAIL")
            self.assertEqual(matrix["backend"], "FAIL")
            self.assertEqual(len(matrix["rejected"]), 1)
            self.assertEqual(len(matrix["history"]), 3)

    def test_matrix_does_not_accept_pass_labels_without_identity_or_checks(self):
        from sandbox_matrix import backend_status
        report = dict(board_profile="Pico 2 W", groups={g: "PASS" for g, _ in sandbox.GROUPS},
                      cycles=100, working_tree="clean", status="SELECTED BACKEND CHECKS PASS")
        self.assertEqual(backend_status(report), "INCOMPLETE")
        report["runtime_start"] = report["runtime_end"] = {"device_id_sha256": "a"*64, "firmware_identity": "fixture"}
        self.assertEqual(backend_status(report), "INCOMPLETE")

    def test_gui_catalogue_never_implies_ui_pass_from_backend(self):
        commands = sandbox.command_catalogue()
        source = json.loads((sandbox.ROOT / "package.json").read_text())["contributes"]["commands"]
        self.assertEqual({c["command"] for c in commands}, {c["command"] for c in source})
        self.assertTrue(all(c["ui_status"] == "NOT RUN" for c in commands))

    def test_html_report_escapes_untrusted_device_output(self):
        with tempfile.TemporaryDirectory() as root:
            target = Path(root) / "index.html"
            sandbox.write_html_report({"status": "FAIL", "tests": [
                {"name": "<script>", "status": "FAIL", "error": "<img onerror=alert(1)>"}]}, target)
            page = target.read_text(encoding="utf-8")
            self.assertNotIn("<img onerror", page)
            self.assertIn("&lt;img", page)


    def test_enrolled_board_triggers_once_per_stable_insertion(self):
        from sandbox_auto import Enrollment, PlugTrigger
        a, b = port("COM5"), port("COM6")
        a.interface, b.interface = "REPL", "DEBUG"
        enrollment = Enrollment.create("Pico 2 W", "COM5", "COM6", [a, b])
        trigger = PlugTrigger(enrollment)
        other = port("COM7", serial="unapproved")
        for _ in range(5):
            self.assertIsNone(trigger.observe([other]))
        self.assertIsNone(trigger.observe([a, b, other]))
        self.assertIsNone(trigger.observe([a, b, other]))
        self.assertEqual(trigger.observe([a, b, other]), ("COM5", "COM6"))
        for _ in range(4):
            self.assertIsNone(trigger.observe([], busy=True))
        for _ in range(4):
            self.assertIsNone(trigger.observe([a, b]))
        # Partial disappearance is not a new insertion.
        for _ in range(4):
            self.assertIsNone(trigger.observe([a]))
        for _ in range(4):
            self.assertIsNone(trigger.observe([a, b]))
        for _ in range(3):
            self.assertIsNone(trigger.observe([]))
        a.device, b.device = "COM15", "COM16"
        self.assertIsNone(trigger.observe([a, b]))
        self.assertIsNone(trigger.observe([a, b]))
        self.assertEqual(trigger.observe([a, b]), ("COM15", "COM16"))

    def test_auto_never_guesses_ambiguous_or_unknown_usb(self):
        from sandbox_auto import Enrollment
        a, b = port("COM5"), port("COM6")
        with self.assertRaises(ValueError):
            Enrollment.create("Pico 2 W", "COM5", "COM6", [a, b])
        with self.assertRaises(ValueError):
            Enrollment.create("Pico 2 W", "COM5", "", [port("COM5", serial=None)])
        enrollment = Enrollment.create("Pico 2 W", "COM5", "", [a])
        self.assertIsNone(enrollment.resolve([a, b]))
        self.assertIsNone(enrollment.resolve([port("COM5", serial="wrong")]))
        self.assertEqual(enrollment.resolve([a]), ("COM5", ""))

    def test_full_plan_exposes_missing_debug_and_nonwireless_capability(self):
        from sandbox_auto import full_plan
        groups, blocked, na = full_plan("Pico 2", "")
        self.assertEqual(set(groups), {"core", "project", "package"})
        self.assertEqual(set(blocked), {"debug"})
        self.assertEqual(set(na), {"wifi", "remote"})
        groups, blocked, na = full_plan("ESP32-S3", "COM6")
        self.assertEqual(set(groups), {g for g, _ in sandbox.GROUPS})
        self.assertFalse(blocked)
        self.assertFalse(na)

    def test_release_outcome_cannot_pass_with_missing_ui_or_host_coverage(self):
        report = {"status": "SELECTED BACKEND CHECKS PASS", "host_status": "PASS",
                  "board_profile": "Pico 2 W",
                  "groups": {g: "PASS" for g, _ in sandbox.GROUPS},
                  "host_features": [dict(f, status="PASS") for f in sandbox.host_feature_catalogue()],
                  "flash_status": "PASS", "working_tree": "clean",
                  "ide_commands": sandbox.command_catalogue()}
        self.assertIn("INCOMPLETE", sandbox.coverage_outcome(report))
        for command in report["ide_commands"]:
            command["ui_status"] = "PASS"
        self.assertIn("INCOMPLETE", sandbox.coverage_outcome(report))
        report["flash_evidence"] = {"post_flash_qualification": "PASS"}
        self.assertEqual(sandbox.coverage_outcome(report), "PASS")
        missing = report["ide_commands"].pop()
        self.assertIn("INCOMPLETE", sandbox.coverage_outcome(report))
        report["ide_commands"].append(missing)
        missing_feature = report["host_features"].pop()
        self.assertIn("INCOMPLETE", sandbox.coverage_outcome(report))
        report["host_features"].append(missing_feature)
        report["groups"]["wifi"] = "NOT APPLICABLE"
        self.assertIn("INCOMPLETE", sandbox.coverage_outcome(report))
        report["groups"]["wifi"] = "PASS"
        report["groups"]["debug"] = "BLOCKED"
        self.assertIn("INCOMPLETE", sandbox.coverage_outcome(report))
        report["host_status"] = "FAIL"
        self.assertEqual(sandbox.coverage_outcome(report), "FAIL")


if __name__ == "__main__":
    unittest.main()
