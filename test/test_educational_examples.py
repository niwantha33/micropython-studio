"""Host-only educational example checks; no attached hardware is accessed."""
import asyncio
import contextlib
import io
import os
from pathlib import Path
import runpy
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

EXAMPLES = Path(__file__).resolve().parents[1] / "examples" / "education"


def run_example(name, modules=None):
    output = io.StringIO()
    with patch.dict(sys.modules, modules or {}), contextlib.redirect_stdout(output):
        runpy.run_path(str(EXAMPLES / name), run_name="__main__")
    return output.getvalue()


class EducationalExamples(unittest.TestCase):
    def test_hello_and_circuitpython(self):
        fake_time = types.SimpleNamespace(sleep=lambda _: None)
        for path, prefix in [("01-hello/hello.py", "Hello"),
                             ("09-circuitpython/code.py", "CircuitPython")]:
            output = run_example(path, {"time": fake_time})
            self.assertEqual([line for line in output.splitlines()
                              if line.startswith(prefix + " ")],
                             [f"{prefix} {i}" for i in range(1, 6)])

    def test_led_finishes_off(self):
        calls = []

        class Pin:
            OUT = 1

            def __init__(self, name, mode):
                self.name = name
                self.mode = mode
                calls.append((name, mode))

            def on(self):
                calls.append("on")

            def off(self):
                calls.append("off")

        output = run_example("02-pico-led/blink.py", {
            "machine": types.SimpleNamespace(Pin=Pin),
            "time": types.SimpleNamespace(sleep=lambda _: None),
        })
        self.assertEqual(calls, [("LED", 1)] + ["on", "off"] * 5 + ["off"])
        self.assertIn("Blink 5", output)

    def test_periodic_wrap_safe(self):
        now = [950]
        modulus = 1024

        def sleep_ms(delay):
            now[0] = (now[0] + delay) % modulus

        fake_time = types.SimpleNamespace(
            ticks_ms=lambda: now[0],
            ticks_add=lambda a, b: (a + b) % modulus,
            ticks_diff=lambda a, b: (a - b + modulus // 2) % modulus - modulus // 2,
            sleep_ms=sleep_ms,
        )
        output = run_example("03-periodic-task/periodic.py", {"time": fake_time})
        self.assertEqual(output.splitlines(),
                         [f"Tick {i} lateness_ms 0" for i in range(1, 6)])
        self.assertEqual(now[0], 426)

    def test_async_completion(self):
        async def sleep_ms(_):
            await asyncio.sleep(0)

        # Keep the real asyncio module available to the host event-loop policy.
        with patch.object(asyncio, "sleep_ms", sleep_ms, create=True):
            output = run_example("04-asyncio/async_tasks.py")
        lines = output.splitlines()
        self.assertEqual([x for x in lines if x.startswith("fast ")],
                         [f"fast {i}" for i in range(1, 6)])
        self.assertEqual([x for x in lines if x.startswith("slow ")],
                         [f"slow {i}" for i in range(1, 4)])
        self.assertEqual(lines[-1], "Tasks complete")

    def test_logger_refuses_to_overwrite(self):
        original = Path.cwd()
        with tempfile.TemporaryDirectory() as folder:
            try:
                os.chdir(folder)
                run_example("05-file-logging/log_demo.py")
                csv = Path("mps_edu_log/samples.csv")
                self.assertEqual(csv.read_text(), "sample,value\n0,0\n1,1\n2,4\n3,9\n4,16\n")
                csv.write_text("preserve me")
                output = run_example("05-file-logging/log_demo.py")
                self.assertIn("no files written", output)
                self.assertEqual(csv.read_text(), "preserve me")
            finally:
                os.chdir(original)

    def test_wifi_restores_inactive_state(self):
        for initial in (False, True):
            state = [initial]
            changes = []

            def active(value=None):
                if value is not None:
                    changes.append(value)
                    state[0] = value
                return state[0]

            wlan = types.SimpleNamespace(active=active, scan=lambda: [1, 2])
            output = run_example("06-wifi-scan/scan.py", {
                "network": types.SimpleNamespace(STA_IF=0, WLAN=lambda _: wlan)})
            self.assertEqual(output.strip(), "Networks found: 2")
            self.assertEqual(state[0], initial)
            self.assertEqual(changes, [] if initial else [True, False])

    def test_wifi_restores_after_error(self):
        state = [False]

        def active(value=None):
            if value is not None:
                state[0] = value
            return state[0]

        def fail():
            raise OSError("scan failed")

        wlan = types.SimpleNamespace(active=active, scan=fail)
        with self.assertRaises(OSError):
            run_example("06-wifi-scan/scan.py", {
                "network": types.SimpleNamespace(STA_IF=0, WLAN=lambda _: wlan)})
        self.assertFalse(state[0])

    def test_memory_exercise_explicit_gc(self):
        allocated = iter([100, 700, 120])
        collected = []
        output = run_example("07-memory-gc/heap_demo.py", {
            "gc": types.SimpleNamespace(mem_alloc=lambda: next(allocated),
                                        mem_free=lambda: 900,
                                        collect=lambda: collected.append(True))})
        self.assertEqual(collected, [True])
        self.assertIn("Allocated after GC: 120", output)
        self.assertIn("Free after GC: 900", output)

    def test_debugger_reference_output(self):
        self.assertEqual(run_example("08-debugger/debug_demo.py").splitlines(),
                         ["Output 6", "Output 9", "Output 12"])


if __name__ == "__main__":
    unittest.main()
