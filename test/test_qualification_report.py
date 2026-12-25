"""Qualification report logic checks without starting VS Code."""
import contextlib
import importlib.util
import io
import subprocess
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).parent / "qualification" / "qualify.py"
spec = importlib.util.spec_from_file_location("qualification_runner", SOURCE)
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)


class QualificationReportTests(unittest.TestCase):

    def test_vscode_fixture_cleanup_regressions(self):
        result = subprocess.run(
            ["node", "--test", str(SOURCE.parent.parent / "suite" / "qualificationCleanup.test.js")],
            capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_vscode_progress_checkpoint_regressions(self):
        result = subprocess.run(
            ["node", "--test", str(SOURCE.parent.parent / "suite" / "qualificationProgress.test.js")],
            capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_cleanup_stage_diagnostics(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                runner.safe_js_diagnostics([], [], root, [], {"log": ""},
                                           {"stage": "FIXTURE_CLEANUP_FAILED"})
            self.assertIn("VS Code diagnostic stage: FIXTURE_CLEANUP_FAILED", out.getvalue())

    def test_qualification_python_preserves_explicit_override_and_regular_path(self):
        with patch.object(runner.subprocess, "run") as run:
            self.assertEqual(runner.qualification_python("/usr/bin/python3", "linux", {}), "/usr/bin/python3")
            self.assertEqual(runner.qualification_python("ignored", "win32", {
                "MPS_QUALIFY_PYTHON": r"C:\Custom\python.exe"
            }), r"C:\Custom\python.exe")
            run.assert_not_called()

    def test_simulator_python_prefers_studio_venv_and_respects_override(self):
        with tempfile.TemporaryDirectory() as home, patch.object(runner.Path, "home", return_value=Path(home)):
            venv = Path(home) / ".micropython-studio" / ".venv" / "bin" / "python"
            self.assertEqual(runner.simulator_python("/usr/bin/python3", "linux", {}), "/usr/bin/python3")
            venv.parent.mkdir(parents=True)
            venv.touch()
            self.assertEqual(runner.simulator_python("/usr/bin/python3", "linux", {}), str(venv))
            self.assertEqual(runner.simulator_python("/usr/bin/python3", "linux", {
                "MPS_QUALIFY_PYTHON": "/custom/python"
            }), "/custom/python")

    def test_qualification_python_store_alias_requires_same_identity(self):
        executable = r"C:\Program Files\WindowsApps\PythonSoftwareFoundation.Python.3.13_fixture\python3.13.exe"
        local = r"C:\Users\user\AppData\Local"
        alias = local + r"\Microsoft\WindowsApps\python3.13.exe"
        with patch.object(runner.subprocess, "run", return_value=SimpleNamespace(
                returncode=0, stdout=executable + "\n")) as run:
            self.assertEqual(runner.qualification_python(executable, "win32", {"LOCALAPPDATA": local}), alias)
            self.assertEqual(run.call_args.args[0][0], alias)
        with patch.object(runner.subprocess, "run", return_value=SimpleNamespace(
                returncode=0, stdout=r"C:\Other\python.exe")):
            self.assertEqual(runner.qualification_python(executable, "win32", {"LOCALAPPDATA": local}), executable)
        with patch.object(runner.subprocess, "run", side_effect=PermissionError("denied")):
            self.assertEqual(runner.qualification_python(executable, "win32", {"LOCALAPPDATA": local}), executable)

    def test_checkout_state_includes_untracked_files_and_fails_closed(self):
        with patch.object(runner, "git", side_effect=["abc", ""]) as git:
            self.assertEqual(runner.checkout_state(), ("abc", False))
            git.assert_called_with("status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none")
        for status in ("?? backup.js", " M src/main.js", "M  src/main.js"):
            with patch.object(runner, "git", side_effect=["abc", status]):
                self.assertEqual(runner.checkout_state(), ("abc", True))
        with patch.object(runner, "git", side_effect=RuntimeError("Git failed")):
            self.assertEqual(runner.checkout_state(), ("UNKNOWN", True))

    def test_require_clean_rejects_dirty_checkout_before_launching_tests(self):
        with patch.object(runner.sys, "argv", ["qualify.py", "--require-clean"]), \
                patch.object(runner, "checkout_state", return_value=("abc", True)), \
                patch.object(runner, "run_job") as job, \
                patch.object(runner, "write_report") as report:
            self.assertEqual(runner.main(), 1)
            job.assert_not_called()
            report.assert_not_called()

    def test_desktop_workflow_evidence_requires_exact_real_host_results(self):
        rows = runner.desktop_workflow_evidence([])
        self.assertEqual(len(rows), 8)
        self.assertTrue(all(row["status"] == "NOT RUN" for row in rows))
        records = [{"file": "extension.test.js", "title": "IDE command qualification " + title,
                    "status": "pass"} for _, title in runner.DESKTOP_WORKFLOWS.values()]
        self.assertTrue(all(row["status"] == "PASS" for row in runner.desktop_workflow_evidence(records)))
        duplicate = records + [dict(records[0])]
        self.assertEqual(runner.desktop_workflow_evidence(duplicate)[0]["status"], "FAIL")
        wrong_suite = [dict(records[0], file="mock.test.js")]
        self.assertEqual(runner.desktop_workflow_evidence(wrong_suite)[0]["status"], "NOT RUN")
        self.assertEqual(runner.desktop_workflow_evidence([dict(records[0], status="fail")])[0]["status"], "FAIL")
        self.assertEqual(runner.desktop_workflow_evidence([dict(records[0], status="pending")])[0]["status"], "NOT RUN")

    def test_debug_fixture_cleanup_waits_for_completion_before_probe(self):
        source = SOURCE.parent / "hardware_execution.py"
        spec = importlib.util.spec_from_file_location("hardware_execution_test", source)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        events = []

        class Bridge:
            def reply(self, op, prefix, **fields):
                events.append(op)
            def send(self, op):
                events.append(op)

        class Session:
            def event(self, name):
                events.append(name)
                return {"success": True}
            def input(self, data):
                self.fail("Cleanup must not issue Ctrl+C concurrently")

        module.finish_fixture(Bridge(), Session(), 0, True)
        self.assertEqual(events, ["clear_bp", "continue", "terminal_run_finished", "pump_info"])

    def test_scope_step_candidate_identity_rejects_old_firmware(self):
        spec = importlib.util.spec_from_file_location("hardware_debug_test", SOURCE.parent / "hardware_debug.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        for value in ({}, {"scope_step_revision": None, "globals_api": False},
                      {"scope_step_revision": 1, "globals_api": False}):
            with self.assertRaises(RuntimeError):
                module.verify_fixed_firmware(value)
        good = {"scope_step_revision": 1, "globals_api": True}
        self.assertEqual(module.verify_fixed_firmware(good), good)

    def test_step_must_change_ip_and_execute_assignment(self):
        spec = importlib.util.spec_from_file_location("hardware_execution_test", SOURCE.parent / "hardware_execution.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)

        class Bridge:
            def __init__(self, rows):
                self.rows = iter(rows)
            def send(self, op):
                assert op == "step"
            def wait(self, predicate):
                ip, value = next(self.rows)
                self.value = value
                return {"evt": "bp_hit", "fun": 42, "ip": ip}
            def reply(self, op, prefix):
                return "depth=0 state=[None, %d]" % self.value

        with self.assertRaisesRegex(RuntimeError, "repeated instruction"):
            module.verify_step(Bridge([(7, 17321)]), 42, 7, 17322)
        rows = module.verify_step(Bridge([(8, 17321), (9, 17322)]), 42, 7, 17322)
        self.assertEqual(len(rows), 2)

    def test_rta_requires_exact_target_pairs_and_reports_missing_identity(self):
        source = SOURCE.parent / "hardware_execution.py"
        spec = importlib.util.spec_from_file_location("hardware_rta_test", source)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)

        class Bridge:
            def __init__(self, events):
                self.events = iter(events)

            def wait(self, predicate, timeout):
                for event in self.events:
                    if predicate(event):
                        return event
                raise TimeoutError("No matching event")

        def event(kind, fun, timestamp):
            return dict(evt=kind, fun=fun, ts=timestamp)

        other = [event("rta_entry", 9, 10), event("rta_exit", 9, 11)]
        target = [event("rta_entry", 42, 0xfffffffe), event("rta_exit", 42, 2)]
        evidence = module.collect_rta_calls(Bridge(other + target), 42, 43, expected=1)
        self.assertEqual(evidence["function"], 42)
        self.assertEqual(evidence["python_id"], 43)
        self.assertEqual(evidence["durations_us"], [4])
        self.assertEqual(evidence["other_events"], 2)
        with self.assertRaisesRegex(RuntimeError, r"breakpoint_function.*42.*completed_calls.*0"):
            module.collect_rta_calls(Bridge(other), 42, 43, expected=1)
        with self.assertRaisesRegex(RuntimeError, "exit without matching entry"):
            module.collect_rta_calls(Bridge(target[1:]), 42, 43, expected=1)
        with self.assertRaisesRegex(RuntimeError, "Invalid fixture duration"):
            module.collect_rta_calls(Bridge([event("rta_entry", 42, 0),
                                             event("rta_exit", 42, 1000000)]),
                                     42, 43, expected=1)

    def test_rta_stress_exclusive_segments_and_rollover(self):
        spec = importlib.util.spec_from_file_location(
            "hardware_rta_stress_test", SOURCE.parent / "hardware_rta_stress.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        ids = dict(zip(module.NAMES, range(1, len(module.NAMES) + 1)))
        def event(kind, name, ts):
            return dict(evt=kind, fun=ids[name], ts=ts)
        rows = [
            event("rta_entry", "stress_outer", 0xfffffffe),
            event("rta_exit", "stress_outer", 0xffffffff),
            event("rta_entry", "worker", 0xffffffff),
            event("rta_exit", "worker", 1),
            event("rta_entry", "stress_outer", 1),
            event("rta_exit", "stress_outer", 2),
            event("rta_entry", "stress_end", 3),
            event("rta_exit", "stress_end", 4),
        ]
        audit = module.TraceAudit(ids, "stress_outer", "worker", 1)
        audit.feed(dict(evt="rta_entry", fun=1234, ts=0))
        self.assertEqual([audit.feed(row) for row in rows],
                         [False, False, False, False, False, False, False, True])
        evidence = audit.evidence()
        self.assertEqual(evidence["target_events"], 8)
        self.assertEqual(evidence["functions"]["stress_outer"]["segments"], 2)
        self.assertEqual(evidence["other_events"], 1)
        self.assertEqual(evidence["functions"]["worker"]["max_observed_us"], 2)
        self.assertEqual(evidence["functions"]["stress_outer"]["max_observed_us"], 1)
        with self.assertRaisesRegex(RuntimeError, "Unexpected target segment"):
            audit.feed(rows[0])

        for corrupted in (rows[:2] + rows[3:], rows[:2] + rows[1:],
                          rows[:2] + [dict(rows[2], ts=-1)] + rows[3:]):
            audit = module.TraceAudit(ids, "stress_outer", "worker", 1)
            with self.assertRaises(RuntimeError):
                for row in corrupted:
                    audit.feed(row)
                audit.evidence()
        audit = module.TraceAudit(ids, "stress_outer", "worker", 1)
        for row in rows[:-1]:
            audit.feed(row)
        with self.assertRaisesRegex(RuntimeError, "Incomplete"):
            audit.evidence()
        with self.assertRaisesRegex(RuntimeError, "ambiguous"):
            module.TraceAudit(dict(ids, worker=ids["stress_outer"]),
                              "stress_outer", "worker", 1)

    def test_rta_stress_exception_requires_unwind(self):
        spec = importlib.util.spec_from_file_location(
            "hardware_rta_stress_test", SOURCE.parent / "hardware_rta_stress.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        ids = dict(zip(module.NAMES, range(1, len(module.NAMES) + 1)))
        audit = module.TraceAudit(ids, "stress_caught", "stress_raise", 1)
        audit.feed(dict(evt="rta_entry", fun=ids["stress_caught"], ts=1))
        audit.feed(dict(evt="rta_exit", fun=ids["stress_caught"], ts=2))
        audit.feed(dict(evt="rta_entry", fun=ids["stress_raise"], ts=2))
        with self.assertRaisesRegex(RuntimeError, "Unexpected target segment"):
            audit.feed(dict(evt="rta_entry", fun=ids["stress_caught"], ts=3))
        # A later matching sequence cannot erase an earlier wrong event.
        for kind, name, ts in [("rta_exit", "stress_raise", 3),
                               ("rta_entry", "stress_caught", 3),
                               ("rta_exit", "stress_caught", 4),
                               ("rta_entry", "stress_end", 5),
                               ("rta_exit", "stress_end", 6)]:
            audit.feed(dict(evt=kind, fun=ids[name], ts=ts))
        with self.assertRaisesRegex(RuntimeError, "invalid"):
            audit.evidence()
        # Exception return to the caller is a new execution segment.
        valid = module.TraceAudit(ids, "stress_caught", "stress_raise", 1)
        for index, (kind, name) in enumerate(valid.expected):
            valid.feed(dict(evt=kind, fun=ids[name], ts=index))
        self.assertEqual(valid.evidence()["target_events"], 8)

    def test_rta_completion_fence_preserves_deadline_and_exact_sequence(self):
        import queue
        import time
        spec = importlib.util.spec_from_file_location(
            "hardware_rta_stress_test", SOURCE.parent / "hardware_rta_stress.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        ids = dict(zip(module.NAMES, range(1, len(module.NAMES) + 1)))

        class Session:
            output = b"HIL_STRESS_DONE 1 100\r\n"
            def event(self, name):
                assert name == "terminal_run_finished"
                return {"success": True}

        class Bridge:
            def __init__(self, rows, release_tail):
                self.rows = rows
                self.release_tail = release_tail
                self.events = queue.Queue()
                self.sent = []
                for event in rows[:-2]:
                    self.events.put(event)
            def send(self, op):
                self.sent.append(op)
                assert op == "pump_info"
                if self.release_tail:
                    self.events.put({"evt": "reply", "text": "pump_info=5"})
                    for event in self.rows[-2:]:
                        self.events.put(event)
            def wait(self, predicate, timeout):
                deadline = time.monotonic() + timeout
                while time.monotonic() < deadline:
                    try:
                        event = self.events.get(timeout=max(.001, deadline - time.monotonic()))
                    except queue.Empty:
                        break
                    if predicate(event):
                        return event
                raise TimeoutError("marker deadline")

        module.CAPTURE_TIMEOUT_SECONDS = .25
        for release in (True, False):
            audit = module.TraceAudit(ids, "stress_outer", "worker", 1)
            rows = [dict(evt=kind, fun=ids[name], ts=index)
                    for index, (kind, name) in enumerate(audit.expected)]
            bridge = Bridge(rows, release)
            state = []
            elapsed, error, receipt = module.collect_completed_fixture(
                bridge, Session(), audit, 1, state.append)
            self.assertEqual(elapsed, 100)
            self.assertEqual(state, [False])
            self.assertEqual(bridge.sent, ["pump_info"])
            self.assertTrue(receipt["completion_probe_sent"])
            if release:
                self.assertIsNone(error)
                self.assertTrue(receipt["completion_probe_acknowledged"])
                self.assertFalse(receipt["marker_before_completion_probe"])
                self.assertEqual(audit.evidence()["target_events"], 8)
            else:
                self.assertEqual(error, "marker deadline")
                self.assertFalse(audit.done)
                self.assertIsNone(receipt["marker_host_seconds"])

    def test_rta_ring_telemetry_is_optional_but_never_fabricated(self):
        spec = importlib.util.spec_from_file_location(
            "hardware_rta_stress_test", SOURCE.parent / "hardware_rta_stress.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)

        class Session:
            def __init__(self, reply):
                self.reply = reply

            def code(self, source):
                return self.reply

        self.assertEqual(module.ring_snapshot(Session("UNAVAILABLE")),
                         {"status": "UNAVAILABLE"})
        self.assertEqual(module.ring_snapshot(Session("1 32767 12022")),
                         {"status": "OBSERVED", "revision": 1,
                          "capacity_bytes": 32767, "reservation_peak_bytes": 12022})
        with self.assertRaisesRegex(RuntimeError, "Invalid native ring telemetry"):
            module.ring_snapshot(Session("1 32767 32768"))

    def test_rta_transport_detects_loss_at_each_boundary(self):
        import copy
        spec = importlib.util.spec_from_file_location(
            "hardware_rta_stress_test", SOURCE.parent / "hardware_rta_stress.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        before = {
            "pump": {"revision": 2, "trace_drained": 100, "trace_written": 100,
                     "trace_dropped": 0, "reply_dropped": 0},
            "cdc": {"revision": 2, "accepted": 150, "completed": 150, "pending": 0,
                    "submit_errors": 0, "callback_errors": 0, "xfer_errors": 0},
            "host": {"received_bytes": 120, "discarded_bytes": 0, "frame_bytes": 120},
        }
        after = copy.deepcopy(before)
        for part, fields in (("pump", ("trace_drained", "trace_written")),
                             ("cdc", ("accepted", "completed")),
                             ("host", ("received_bytes", "frame_bytes"))):
            for key in fields:
                after[part][key] += 110
        self.assertEqual(module.verify_transport(before, after)["status"], "PASS")
        self.assertEqual(module.verify_transport(None, None), {"status": "UNAVAILABLE"})
        for part, key in (("pump", "trace_dropped"), ("pump", "reply_dropped"),
                          ("cdc", "submit_errors"), ("cdc", "callback_errors"),
                          ("cdc", "xfer_errors"), ("host", "discarded_bytes")):
            damaged = copy.deepcopy(after)
            damaged[part][key] += 1
            with self.assertRaisesRegex(RuntimeError, "integrity failure"):
                module.verify_transport(before, damaged)
        damaged = copy.deepcopy(after)
        damaged["host"]["received_bytes"] -= 22
        damaged["host"]["frame_bytes"] -= 22
        with self.assertRaisesRegex(RuntimeError, "integrity failure"):
            module.verify_transport(before, damaged)

    def test_status_never_invents_pass(self):
        self.assertEqual(runner.feature_status([], {}), "NOT COVERED")
        self.assertEqual(runner.feature_status(["a"], {}), "NOT RUN")
        self.assertEqual(runner.feature_status(["a", "b"], {"a": {"status": "PASS"}}), "NOT RUN")
        self.assertEqual(runner.feature_status(["a"], {"a": {"status": "FAIL"}}), "FAIL")
        self.assertEqual(runner.feature_status(["a"], {"a": {"status": "PASS"}}), "PASS")

    def test_unknown_change_impacts_every_feature(self):
        features = [{"id": "A", "paths": ["src/a.js"]},
                    {"id": "B", "paths": ["src/b.js"]}]
        with patch.object(runner, "git", side_effect=["src/new.js", "", ""]):
            _, affected = runner.impact("base", features)
        self.assertEqual(affected, {"A", "B"})

    def test_host_command_evidence_does_not_promote_registration(self):
        commands = [{"command": "a"}, {"command": "b"}, {"command": "c"}]
        def row(title, status, file="extension.test.js"):
            return {"file": file, "title": "IDE command qualification " + title, "status": status}
        evidence = runner.command_evidence(commands, [
            row("registered a", "pass"), row("executed a", "pass"),
            row("registered b", "pass"), row("executed b", "pass", "other.test.js"),
            row("registered c", "pass"), row("registered c", "pass"),
            row("executed c", "fail")])
        self.assertEqual([(r["registration_status"], r["host_command_status"]) for r in evidence],
                         [("PASS", "PASS"), ("PASS", "NOT RUN"), ("FAIL", "FAIL")])
        self.assertTrue(all("ui_status" not in r for r in evidence))

    def test_public_js_diagnostics_only_emit_repository_labels(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "known.test.js").write_text(
                "test('known static test', () => {});", encoding="utf-8")
            records = [
                {"file": "known.test.js", "title": "private dynamic prefix known static test",
                 "status": "fail", "error": "Timed out: private dynamic value"},
                {"file": "known.test.js", "title": "private dynamic title",
                 "status": "fail", "error": "private dynamic value"},
                {"file": "private-path.test.js", "title": "private dynamic title",
                 "status": "pending"},
            ]
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                runner.safe_js_diagnostics(
                    ["known.test.js"], records, root, [], {"log": "private raw log"})
            text = out.getvalue()
            self.assertIn("known static test", text)
            self.assertIn("TIMEOUT", text)
            self.assertIn("UNMAPPED_TEST_OR_HOOK", text)
            self.assertIn("UNKNOWN_SUITE", text)
            self.assertNotIn("private", text)

    def test_public_js_diagnostics_classify_missing_results(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "known.test.js").write_text("", encoding="utf-8")
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                runner.safe_js_diagnostics(["known.test.js"], [], root, [],
                    {"log": "Could not create isolated qualification Python: sensitive detail"})
            self.assertIn("FIXTURE_PYTHON_SETUP", out.getvalue())
            self.assertIn("known.test.js", out.getvalue())
            self.assertNotIn("sensitive detail", out.getvalue())

    def test_timeout_diagnostics_preserve_partial_output_without_public_leak(self):
        error = runner.subprocess.TimeoutExpired(
            ["test"], 600, output=b"private partial stdout", stderr=b"private stderr")
        with patch.object(runner.subprocess, "run", side_effect=error):
            with contextlib.redirect_stdout(io.StringIO()):
                result = runner.run_job("VS Code suite", ["test"])
        self.assertEqual(result["status"], "ERROR")
        self.assertEqual(result["failure_kind"], "TIMEOUT")
        self.assertIn("private partial stdout", result["log"])
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "known.test.js").write_text("", encoding="utf-8")
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                runner.safe_js_diagnostics(["known.test.js"], [], root, [], result,
                    {"stage": "RUN_TESTS", "file": "known.test.js", "ordinal": 3})
                runner.safe_js_diagnostics(["known.test.js"], [], root, [], result,
                    {"stage": "private phase", "file": "private file", "ordinal": 4})
            self.assertIn("VS Code termination: TIMEOUT", out.getvalue())
            self.assertIn("VS Code diagnostic stage: RUN_TESTS", out.getvalue())
            self.assertIn('"ordinal": 3', out.getvalue())
            self.assertNotIn("private", out.getvalue())

    def test_js_evidence_is_per_file(self):
        records = [{"file": "a.test.js", "status": "pass"},
                   {"file": "b.test.js", "status": "fail"}]
        result = runner.js_suite_results(["a.test.js", "b.test.js", "c.test.js"], records)
        self.assertEqual(result["a.test.js"]["status"], "PASS")
        self.assertEqual(result["b.test.js"]["status"], "FAIL")
        self.assertEqual(result["c.test.js"]["status"], "NOT RUN")
