# MicroPython Studio — feature demonstrations

Start with ordinary MicroPython firmware, then explore advanced diagnostics on qualified debugger-enabled firmware. These demonstrations are intended for the Marketplace, project website and tutorials.

## Watch now

[Watch the existing real-device debugger video](https://www.youtube.com/watch?v=or_aG-Rhnb8).

### Native VS Code debugger

![Pico 2 W debugger paused at a breakpoint, with variables and call stack](../resource/mps_v270_debugger_main.png)

Existing 2.7.0 development-build screenshot, on a real Pico 2 W. Compatible debugger-enabled firmware and a separate debugger CDC interface are required.

### Runtime analysis

![Recorded runtime function and task timing in the debugger panel](../resource/mps_v270_debugger_rta.png)

Existing 2.7.0 development-build screenshot. Observed elapsed-time share is not CPU utilisation; invalid events are excluded. See the [board support matrix](https://niwantha33.github.io/micropython-studio/board-support.html).

## Recording queue

New clips below are **not yet recorded or hardware-verified**. Do not publish placeholders or simulated results as hardware evidence.

| ID | Clip | Record these actions | Visible acceptance evidence |
|---|---|---|---|
| DEMO-01 | First project and LED | Create New Project; select Pico 2 W and USB port; run LED script | Script output and actual board LED toggling |
| DEMO-02 | Device files | Refresh Device Files; create a demo folder; upload a disposable file; refresh; download and compare contents | Device tree and matching downloaded contents |
| DEMO-03 | Serial REPL | Open Device Shell; print a value; run a short loop; interrupt with Ctrl+C | Returned output and responsive prompt |
| DEMO-04 | Libraries | Install Package using a reviewed, pinned demo package in a disposable project | Successful installation and import on target |
| DEMO-05 | Firmware tools | Download Firmware; select exact board; demonstrate supported flashing on spare board only | Firmware version readback after reconnect |
| DEMO-06 | Native debugging | Start Debug Session on compatible Pico 2 W; verify breakpoint; step and inspect variables | Verified breakpoint, real variable values and source location |
| DEMO-07 | Memory & GC | Stop debug; connect idle USB REPL; sample heap; explicitly collect GC and compare | Actual measurements and CSV export |
| DEMO-08 | Runtime analysis | Record trace on qualified firmware; stop trace; inspect function timings | Valid RTA events and timing units |
| DEMO-09 | Wi-Fi | Connect WebREPL on isolated test network; run a harmless command | Remote prompt and returned output |
| DEMO-10 | CircuitPython | Use compatible CIRCUITPY device; copy example; inspect output | Actual device file and execution output |
| DEMO-11 | Local AI | Use local Ollama model with a disposable example | Local model selection and response; no private source |
| DEMO-12 | Code tools | Generate Flowchart; compile to Bytecode (.mpy) where supported | Generated diagram and artifact |

### Reusable LED demo

On a Pico 2 W running ordinary MicroPython firmware, run:

```python
from machine import Pin
from time import sleep

led = Pin("LED", Pin.OUT)
for i in range(10):
    led.toggle()
    print("LED step", i)
    sleep(0.5)
```

Use a data-capable USB cable. Other boards may require a different LED pin. Record the board alongside the editor when demonstrating a physical outcome.

## Capture and publication workflow

1. Use a disposable workspace and spare board. Back up board files before writing or flashing. Record VS Code, Studio, firmware and board versions. For firmware flashing, verify the exact board and follow its official instructions; never demonstrate a test image as production firmware.
2. Record the actual VS Code window at 1920×1080 or 1280×720 using a local screen recorder. Enlarge editor text; hide notifications, credentials, serial numbers, network addresses and private paths. For the LED, record a separate camera view if necessary.
3. Keep individual GIFs to one short action (5–15 seconds). Retain the original recording separately. Trim to the meaningful section and produce a GIF using the utility below. No upload or publication is performed by the utility.
4. Review every frame for disclosure, readability and correct results. Record failed tests honestly; do not publish them as successful workflows. Use a caption specifying board, firmware, tested extension build and any limitations.
5. After review, commit only approved GIFs under `resource/demo-*.gif` and update the README/website links. Check image hosting and VSIX packaging; prefer a video link if an image is too large.

## GIF converter

Install FFmpeg from a trusted distribution and make it available on PATH. Requires Python 3; no additional Python packages.

```powershell
python test/marketing/make_demo_gif.py C:\captures\files.mp4 C:\captures\demo-files.gif --start 2 --duration 8 --width 800 --fps 8
```

The converter accepts an existing local recording, strips metadata and audio, limits clip duration to 20 seconds and rejects GIFs over 4 MiB. Reduce resolution, frame rate or duration if necessary. It never overwrites an existing output. It does not redact video pixels; human review is mandatory.

## Evidence record (one per published clip)

- Clip ID and filename:
- Studio version / commit:
- Board and firmware:
- Host OS and VS Code version:
- Exact commands and expected result:
- Actual result and recording date:
- Privacy review:
- Hardware qualification limitations:
- Reviewer:

The QEMU simulator is intentionally not in the recording queue while security qualification blocks execution. Experimental firmware and unsupported boards must remain clearly labelled.
