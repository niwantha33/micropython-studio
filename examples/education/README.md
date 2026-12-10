# MicroPython Studio educational projects

Nine small, independent exercises for classrooms, hobbyists and embedded developers. Each script is finite and requires no external libraries or wiring. These are teaching examples, not certified firmware or real-hardware qualification results.

## Run an example

1. Install [MicroPython Studio](https://marketplace.visualstudio.com/items?itemName=niwantha33.micropython-studio), host Python 3 and the correct ordinary board firmware.
2. Run **MicroPython: Setup Development Environment**, then **MicroPython: Create New Project**. Choose your exact board and REPL/upload port. Use a new disposable project; back up your device files.
3. Copy the chosen script into the project code folder. Open it and run **MicroPython: Run Script on Device**. Verify the expected output in the device console. Close other serial tools first.
4. For the CircuitPython exercise, use a compatible CIRCUITPY board, and follow the separate instructions below. Do not run MicroPython-only modules on CircuitPython.

[Getting started](https://niwantha33.github.io/micropython-studio/getting-started.html) · [Board and debugger firmware status](https://niwantha33.github.io/micropython-studio/board-support.html)

| Exercise | Board / firmware | Expected result and learning objective |
|---|---|---|
| [01 Hello](01-hello/hello.py) | Ordinary MicroPython | Runtime name and five numbered messages; USB REPL and script execution |
| [02 Onboard LED](02-pico-led/blink.py) | Pico, Pico W, Pico 2, Pico 2 W with named LED on matching firmware | Five flashes, LED off at end; GPIO output |
| [03 Periodic task](03-periodic-task/periodic.py) | MicroPython with ticks APIs | Five 100 ms scheduled ticks with measured lateness; wrap-safe deadlines |
| [04 Async tasks](04-asyncio/async_tasks.py) | MicroPython with asyncio module | Five fast and three slow messages, then completion; cooperative concurrency |
| [05 File logging](05-file-logging/log_demo.py) | Writable MicroPython filesystem | New mps_edu_log/samples.csv, five deterministic rows; transfer and compare |
| [06 Wi-Fi scan](06-wifi-scan/scan.py) | Pico W, Pico 2 W, ESP32, ESP32-S3 with wireless-capable firmware | Network count only; no association or password |
| [07 Memory and GC](07-memory-gc/heap_demo.py) | MicroPython with gc.mem_alloc/free | Before, during and after allocation values; explicit GC |
| [08 Debugger](08-debugger/debug_demo.py) | Ordinary MicroPython for console; compatible debugger firmware for stepping | Outputs 6, 9, 12; inspect result, value, gain and call stack |
| [09 CircuitPython](09-circuitpython/code.py) | Compatible CircuitPython board | Five numbered serial messages; ordinary CircuitPython file workflow |

## Lab notes

- **Timing:** The periodic task demonstrates deadline arithmetic, not hard real-time performance. Async tasks are cooperative, not parallel threads. Measure real lateness on the board and explain variation.
- **Files:** Run the logger only on a disposable board filesystem. It refuses to reuse an existing demo directory and leaves its CSV for inspection. Use the device explorer to download it and compare with the five expected square values (0, 1, 4, 9, 16). Remove the demo directory manually only after checking its contents.
- **Wireless:** Scan only where permitted on a board you own. This may temporarily activate the WLAN interface; it does not connect or print SSIDs, and restores an initially inactive station interface.
- **Memory:** Run on an idle board. Explicit GC changes application timing and allocated counts vary by firmware. Compare Studio Memory & GC snapshots after the script has completed, not concurrently. Do not interpret a single sample as a leak.
- **Debugging:** First run the sample on ordinary firmware and verify 6, 9, 12. For native stepping, use a spare board with compatible debugger-enabled firmware from the support matrix. Set a breakpoint at the multiplication in scale(), run the script using the appropriate documented debugger/REPL workflow, inspect value and gain, step and continue. Select separate REPL and debug ports. Do not install an experimental firmware as production firmware.
- **CircuitPython:** Use a backed-up spare CIRCUITPY drive. Do not replace an existing code.py on a working application; use a disposable board/project. Copy the example as code.py only after confirming the target. Open its serial console to see the five lines. This does not demonstrate the native MicroPython debugger.

## Classroom exercises

1. Change the LED interval and predict the total duration.
2. Compare periodic deadlines with a simple repeated sleep.
3. Add a third cooperative task and count the messages.
4. Download the CSV and check every row against the generated data.
5. Identify the local variables and call stack at the debugger breakpoint.

## Verification

Host tests use fake hardware APIs to check control flow and expected outputs. Run from the repository root:

```sh
python -m unittest discover -s test -p test_educational_examples.py -v
```

Host results are not hardware test results. Record extension version/commit, board, firmware and actual console output when running each lab on a physical device.
