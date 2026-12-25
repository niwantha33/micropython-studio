# MicroPython Studio — MicroPython & CircuitPython IDE for VS Code

**Write, run, upload and debug embedded Python on Raspberry Pi Pico, ESP32 and compatible boards — directly from Visual Studio Code.** Start with a simple LED example, manage your device files, install libraries and use the interactive REPL. When you need more, explore real-device debugging and memory diagnostics on supported firmware.

[**Install from VS Code Marketplace**](https://marketplace.visualstudio.com/items?itemName=niwantha33.micropython-studio) · [**Watch the real-device debugger demo**](https://www.youtube.com/watch?v=or_aG-Rhnb8) · [**Read the debugger guide**](https://niwantha33.github.io/micropython-studio/micropython-live-debugger.html)

[![MicroPython](https://img.shields.io/badge/MicroPython-1.20%2B-blue?logo=micropython&logoColor=white)](https://micropython.org)
[![CircuitPython](https://img.shields.io/badge/CircuitPython-10.x-purple?logo=adafruit&logoColor=white)](https://circuitpython.org)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE.md)

**Quick start languages:** [English](https://niwantha33.github.io/micropython-studio/getting-started.html) · [Español](https://niwantha33.github.io/micropython-studio/getting-started-es.html) · [Deutsch](https://niwantha33.github.io/micropython-studio/getting-started-de.html) · [Français](https://niwantha33.github.io/micropython-studio/getting-started-fr.html) · [Português (Brasil)](https://niwantha33.github.io/micropython-studio/getting-started-pt-br.html) · [简体中文](https://niwantha33.github.io/micropython-studio/getting-started-zh-cn.html) · [日本語](https://niwantha33.github.io/micropython-studio/getting-started-ja.html)

## Announcement Center

Studio news and board photographs appear for 10 seconds in the Studio sidebar
or as a clickable status-bar notice, without opening an editor or interrupting
development. Use **MicroPython: Open Announcement Center** to browse or
dismiss messages manually. Disable automatic requests in Settings with
`micropython-ide.announcements.enabled`. Sponsored announcements are clearly
labelled and disabled until you opt in with
`micropython-ide.announcements.showSponsors`.

Content is maintained in the [public announcement-publish branch](https://github.com/niwantha33/micropython-studio/tree/announcement-publish/publish/announcements)
and can be changed independently of extension releases. Studio fetches a
strictly validated public HTTPS feed and checksum-verified images from that
fixed GitHub folder. No telemetry, tracking pixels, device or workspace data
are sent; GitHub receives normal network request information. Links open only
on explicit clicks.

## Quick Start — blink an LED

1. Install MicroPython Studio in VS Code and ensure host CPython 3.10 or newer with venv support is installed.
2. To run on hardware, connect a Raspberry Pi Pico 2 W running ordinary MicroPython firmware over USB using a data cable. If firmware is missing, follow the [board support guide](https://niwantha33.github.io/micropython-studio/board-support.html).
3. Open the Command Palette (Ctrl+Shift+P, or Cmd+Shift+P on macOS) and run **MicroPython: Setup Development Environment**.
4. Run **MicroPython: Create New Project**, select your board and COM/serial port, or choose **Continue offline** to create local project files without a board. Save this example in a Python file.

**No board?** You can create and edit projects offline. Use the simulator for MicroPython code on supported x64 hosts. Select a board or a generic Cortex-M target in the Command Palette.

```python
from machine import Pin
from time import sleep

led = Pin("LED", Pin.OUT)

for _ in range(10):
    led.toggle()
    sleep(0.5)
```

5. With the file active, run **MicroPython: Run Script on Device**. The onboard LED should toggle every half second for five on/off cycles.

The example uses the named LED on Pico 2 W; other boards may require a different GPIO or API. Ordinary editing, running and USB file transfer do not require special debugger firmware. To explore board files, run **MicroPython: Refresh Device Files**. For an interactive prompt, run **MicroPython: Open Device Shell**. To interrupt a running program, use **MicroPython: Stop Running Script**. If the board does not respond, close other serial tools, check the selected USB port and read the Studio output before retrying.

**Working with the 2.8.0 source?** The main branch is in defect-fix and qualification mode. The instructions below distinguish existing published firmware from test-only builds and local development functionality; they do not announce a new Marketplace release.

### Important: upgrading from an older Studio version

When upgrading to **v2.8.0**, update the Studio Python development environment before connecting, running or debugging a board. Older environments may contain incompatible Python packages.

1. Stop running scripts and debugging, disconnect Device Shell, and close other Studio windows.
2. In VS Code, open the Command Palette (`Ctrl+Shift+P` on Windows/Linux, `Cmd+Shift+P` on macOS).
3. Run **MicroPython: Setup Development Environment** and approve the update if prompted. If setup fails or the old environment is incompatible, use **MicroPython: Repair Development Environment**.
4. Wait for **Environment ready** before reconnecting your board.

Keep the old environment backup until the replacement is working. Studio preserves the old environment when you confirm repair; you do not need to manually delete or rename its folder. An internet connection may be required to install Python packages. If the update fails, use **Repair Development Environment** again after resolving the error; do not use a rejected environment.

## Supported boards and workflows

| Target | Everyday development | Live debugging |
|---|---|---|
| Raspberry Pi Pico / Pico 2 | USB REPL, projects and file tools | Board-specific test builds only |
| Raspberry Pi Pico W | USB REPL, projects and file tools | Approved v2.6.0 debugger UF2; newer test builds separate |
| Raspberry Pi Pico 2 W | USB REPL, projects and file tools | Hardware-tested workflow; archived and newer firmware candidates remain test-only |
| ESP32 (classic) / ESP32-S2 | Standard MicroPython and compatible USB serial tools | Debugger firmware unavailable |
| ESP32-S3 | Standard MicroPython and compatible USB serial tools | Board-specific preview and test builds; qualification pending |
| ESP32-C3 | Standard MicroPython and compatible USB serial tools | Pinned 4 MB shared-serial debugger preview; test-only |
| ESP32-C6 | Standard firmware download route; check device compatibility | Debugger firmware unavailable |
| CircuitPython-compatible boards | CIRCUITPY drive, libraries and Web Workflow where supported | Limited; not equivalent to the MicroPython native debugger |
| Digi XBee | Device-dependent project and library tools | Device dependent |

Check the [board and firmware support matrix](https://niwantha33.github.io/micropython-studio/board-support.html) before choosing firmware. Board-specific capabilities vary.

## Firmware Manager — download or install firmware

Open the **MicroPython Studio** sidebar or press Ctrl+Shift+P (Cmd+Shift+P on macOS) and run **MicroPython: Firmware Manager**.

### Download firmware

1. Choose **Download firmware**.
2. Select the exact board model (Pico, Pico W, Pico 2, Pico 2 W, ESP32, S2, S3, C3 or C6, as appropriate).
3. Choose **Standard MicroPython** for normal programming, or a debugger firmware option if available.
4. Follow the board-specific instructions. Downloading does not install or erase firmware.

Use the standard firmware if you only need to write, run and upload Python. Never substitute another board's debugger image. Only Pico W has an approved debugger download in the current catalog; the other debugger candidates are for testing. See the [firmware repository](https://github.com/niwantha33/micropython_live_dbg_firmware) and [pinned ESP32-C3 preview](https://github.com/niwantha33/micropython_live_dbg_firmware/tree/d98314db75a8d5f2554f9ee4bc438d6dfa1691a1/ESP32C3).

### ESP Flash Download Tool (main/local development builds)

1. Disconnect Device Shell, stop debugging and close other serial tools. Use an idle ESP board with a readable MicroPython runtime.
2. Open **Firmware Manager → ESP Flash Download Tool**.
3. Select the exact chip (ESP32, ESP32-S2, ESP32-S3 or ESP32-C3), USB port and one matching BIN in simple mode.
4. Check the publisher's checksum and flash address. Select **START**, review the warning and confirm only if the board and image are correct.

Studio requires a verified filesystem backup and stable USB identity before writing; it checks the chip, stages the image and verifies the written data. **Erase is not required before START.** Erase destroys all firmware and files; a blank board cannot use this backup-protected tool and needs a separate bootloader recovery method. A filesystem backup does not contain the old firmware image. This manual ESP workflow is enabled in main for hardware testing, not approved for public release. Pico automatic writes and managed firmware installation remain locked. See [firmware safety details](docs/FIRMWARE_MANAGER_SAFETY.md).

## Development features

| Feature | What you can do |
|---|---|
| Project setup and code editing | Create or open projects, configure a board, edit Python in VS Code and use templates |
| Device file management | Browse, read, upload, download, rename and delete files; create folders |
| Run and upload | Run the active script, mount and run a project, upload files or entire projects |
| Interactive serial REPL | Execute commands, inspect output and stop a running script |
| Library management | Install MicroPython packages with mip and manage CircuitPython libraries with circup |
| Firmware tools | Download firmware and flash supported targets; follow separate instructions for debug firmware |
| Wi-Fi and remote development | Connect through MicroPython WebREPL or CircuitPython Web Workflow on trusted networks |
| Code tools | Compile to .mpy bytecode and generate code flowcharts |
| Device diagnostics | Use the device dashboard, MCU project/runtime views and memory/GC analyzer |
| Native VS Code debugger | Breakpoints, stepping, variables and call stacks with compatible debugger-enabled firmware |
| Runtime analysis | Observe function timing and RTA trace events on compatible firmware |
| Private AI assistance | Optional local Ollama-based code and error assistance |
| Simulator | Cortex-M3/M4/M7, ESP32/S3/C3, Pico and Pico 2 |

## Tutorials and examples

[Board-specific tutorials for Pico, Pico W, Pico 2, Pico 2 W, ESP32 and ESP32-S3](https://niwantha33.github.io/micropython-studio/board-tutorials.html).

- [Nine educational projects: GPIO, periodic tasks, asyncio, files, Wi-Fi, memory, debugging and CircuitPython](https://github.com/niwantha33/micropython-studio/tree/main/examples/education).

- Start with the LED example above using ordinary MicroPython firmware.
- [Watch the real-device debugger demonstration](https://www.youtube.com/watch?v=or_aG-Rhnb8).
- [Native debugger and memory analyzer guide](https://github.com/niwantha33/micropython-studio/blob/main/docs/native-dap-memory.md).
- [MicroPython documentation and board examples](https://docs.micropython.org/).
- [CircuitPython documentation](https://docs.circuitpython.org/).

---

## Live hardware debugging — 2.7.0 evidence

![MicroPython Studio native VS Code debugging on Pico 2 W, paused at a source breakpoint with locals, call stack, MCU Project, MCU Runtime and REPL output](resource/mps_v270_debugger_main.png)

*Actual 2.7.0 development build: Pico 2 W, native Run and Debug with separate REPL and debugger CDC ports.*

![MicroPython Studio debugger details showing recorded RTA task and function timing, debug console, verified breakpoint and REPL output](resource/mps_v270_debugger_rta.png)

*Actual 2.7.0 development build: captured RTA statistics after tracing was switched off. Invalid trace events are reported, not counted as valid measurements.*

Physical hardware qualification passed on a dedicated RP2350 test board with compatible scope/step firmware, using the 100-cycle configuration and separate REPL/debug CDC ports. The reported checks covered raw execution, streaming and Ctrl+C recovery, COM handoff, heap sampling, GC recovery, file transfer integrity, breakpoint execution, paused locals/globals, stepping, RTA events and debugger reattach. This is evidence for the tested build and board, not blanket approval of every firmware, target or final release commit.


## Full MCU filesystem backup (REG-04A/B)

With a trusted, configured MicroPython project, select the exact USB device,
open Device Shell, stop running code/debugging and confirm the idle prompt.
Use **MicroPython: Backup Full MCU Filesystem** (also in Device Files).
Studio holds the existing daemon's operation queue, reads the visible root
filesystem twice in bounded chunks, validates the board identity on every
request and requires both snapshots to match. It does not reset, erase, flash
or write MCU files. Cancel stops the snapshot between bounded requests.

Use **MicroPython: Open MCU Filesystem Backups** to find each unique
`firmware-backups/fw-*/backup.json` under the extension's VS Code global
storage (not in the project). The manifest retains the observed runtime and
board, hashed MCU identity, directory paths, binary/empty files encoded as
base64, per-file SHA-256, snapshot SHA-256 and a metadata checksum. A complete
manifest is published only after local readback verification. No raw MCU UID
is stored in the standalone manifest. Full-file data may contain passwords
or private code; base64 is not encryption. Keep backups private and outside Git.

Initial support: Raspberry Pi Pico/Pico W/Pico 2/Pico 2 W, ESP32-C3 and ESP32-S3
MicroPython runtime identification. Limits: 4 MiB total file data, 512 entries,
12 directory levels and portable filenames. Unsupported names, oversized or
changing files, connection changes, cancellation and incomplete reads abort
without silently omitting entries. This is a visible-filesystem backup only,
not a raw flash, partition, frozen-module or firmware image backup. Hardware
qualification remains separate. The existing Firmware Manager recovery action
can export compatible manifests into a new local directory; full device restore
is provided by the separately guarded REG-04D workflow below.

**Browse MCU Backups (REG-04C):** Open the VS Code Command Palette or the
Device Files toolbar and select **MicroPython: Browse MCU Backups**.
Choose a verified snapshot by board, date, file count and size; browse its
files/folders, inspect metadata or open a private read-only text preview.
Compare two snapshots of the same physical MCU and board to see added,
removed, changed and unchanged entries; select an entry for VS Code's
side-by-side read-only diff. Binary and large files show size and SHA-256
instead of unreliable text conversion. The first selected snapshot is the
baseline. To compare with the current MCU, create a new verified snapshot
first. The browser works offline, checks integrity before use, excludes
invalid/incomplete records and reports its 200-folder scan limit. Export
creates a separate local directory and never writes to the MCU. Text
previews are limited to 128 KiB and require explicit privacy consent.

**Restore MCU Filesystem (REG-04D):** In Browse MCU Backups, choose
**Restore selected files to original MCU** or **Restore full snapshot to
original MCU (preserve extras)**. Select the original physical board over
USB with idle Shell and no active debugger. The first consent stops auto
file sync and creates a fresh verified pre-restore backup. The second
consent approves the planned changed or missing files and directories.
Selective folder restore includes descendants and required parents; full
restore copies all snapshot entries but never deletes unrelated files.
Identical files are skipped, type/case conflicts are blocked, and boot/main
files are restored last without resetting the board. Device SHA-256
support is required. Writes use bounded sibling staging files, baseline
and identity checks, readback and final whole-filesystem comparison.

Restore is not a whole-filesystem atomic transaction: a disconnect, full
filesystem or interruption can leave partially applied entries. Inspect
the pre-restore backup's restore-started/restore-entry/restore-uncertain
journals and any .mps-*.tmp/.bak files before manually retrying. Existing
unresolved staging files block restore. Never enable auto-sync, use the
Shell or start debugging while restoring. No flash/erase, automatic
rollback, raw flash restore, cross-board migration or automatic reset.
Physical restore qualification is still required.

**Automatic backup before managed mutations (REG-04E):** Studio's supported
MicroPython USB file/folder/project uploads, Device Files uploads,
delete, rename and intra-device move require a verified whole-filesystem
pre-operation backup. Standard USB package installation also requires the
backup; its device-side and PC fallback writes are bound to the same MCU
identity. The selected connected idle Shell is required. Auto-sync is stopped
and the same device operation queue is held through backup, mutation and
post-check. A failed backup blocks all mutation. Existing live text editing,
guarded copy/sync and selective restore keep their own verified recovery
mechanisms. The backup remains in global storage with operation intent and
write-started/write-observed/write-unknown journals; planned file operations
verify the expected filesystem, while package installs record the observed
filesystem after the installer completes (not an exact dependency lock).

If a previous package install was interrupted, the package workflow can preserve recoverable orphan `.mps-*.tmp` files as `.recovered` before installing, after a verified backup and recovery checks. It blocks ambiguous backup artifacts, conflicting recovery names or failed verification rather than deleting data. Keep the retained files until you have checked the result.

No automated cleanup or retention deletion is performed. Full backup limits
remain 4 MiB, 512 entries, 12 directory levels and supported portable paths.
These managed mutation routes block unsupported WebREPL/XBee/simulator or
disconnected targets rather than fall back to unprotected writes; package
installation needs normal USB Shell, not an active shared-serial debugger.
Direct Shell/user scripts, external CLI, CircuitPython drive/Web Workflow and
independent WebREPL console transfers are outside this automatic-backup
guarantee. The manual ESP Flash Tool is enabled in main for hardware testing;
Pico writes and public release approval remain blocked. Hardware qualification is
still required; interrupted operations may leave partial changes and staging
files. Review the retained backup and journal before retrying.

**Backup and recovery qualification (REG-04F):** Run the host-only test:

```powershell
npm run qualify:backup
```

This executes actual production-generated MicroPython snippets against an
isolated CPython compatibility fixture. The regular qualification suite
(`npm run qualify`) also runs this host test. It is not a MicroPython VM,
physical test or proof of USB timing. The standalone runner writes a fresh
JSON report in `reports/qualification/backup-recovery/`.

For physical USB testing, close Studio Shell, debuggers and all other
serial tools; use a dedicated idle test board with a small filesystem
(maximum initial 64 entries and 128 KiB). Create a private local directory
outside the repository for recovery backups. Use the Python interpreter
with pyserial installed (the Studio virtual environment is recommended):

```powershell
$python = "$env:USERPROFILE\.micropython-studio\.venv\Scripts\python.exe"
$private = Join-Path $env:LOCALAPPDATA "MPS-Private-Qualification"
New-Item -ItemType Directory -Force $private | Out-Null
npm run qualify:backup:hardware -- --python "$python" --board esp32c3 --port COM29 --private-dir "$private" --confirm-dedicated-board --confirm-idle-board
```

Supported profile arguments: RPI_PICO, RPI_PICO_W, RPI_PICO2, RPI_PICO2_W,
esp32c3, esp32s3. Replace the COM port with the actual enumerated USB REPL
interface. The physical test uses the production daemon, verifies the
runtime board, snapshots the existing filesystem, and only creates,
modifies, selectively restores and deletes its own randomly named fixture.
It verifies all original entries remain unchanged on success. On failure,
the fixture and private backups are retained; do not blindly rerun or
erase the device. The full-restore and injected-fault cases run only in
the host fixture to avoid modifying unrelated physical files. Package
installation, live shared-serial debugging, GUI acceptance and firmware
release approval are outside this qualification. No physical test runs
in CI. A physical report PASS covers only its executed checks, not the
entire board feature matrix. Backups include private files and must not
be committed, shared or uploaded as CI artifacts.





## Native VS Code debugging and memory diagnostics

- **MCU Project and MCU Runtime:** project-scoped board and saved port details, passive connection state and timestamped heap snapshots from the existing analyzer. Refreshing these views does not probe the MCU. Third-party Python views can be hidden manually.

- **Native Run and Debug:** use VS Code F5 / Run and Debug with MicroPython Studio's Debug Adapter Protocol (DAP) integration. Standard Breakpoints, Variables, Watch (read-only lookup), Call Stack, and stepping connect to the **existing frozen-firmware debugger bridge**, not a second serial transport. Source frames are displayed only when mapping is available. The existing RTA webview remains available while a native session runs.
- **Memory & Garbage Collection Analyzer:** open `MicroPython: Memory & Garbage Collection Analyzer` or the **Memory & GC** status-bar item. **Sample heap** reads `gc.mem_alloc()` and `gc.mem_free()` without forcing garbage collection. **Collect GC + compare** explicitly runs `gc.collect()`, reports reclaimed bytes and measured collection duration when supported. Export snapshots to CSV, compare observed peaks and growth.
- **Safe measurements:** the Memory Analyzer uses an already-connected, idle USB REPL or a selected WebREPL endpoint. It refuses competing console connections. Do not sample a busy application; evaluating code via REPL may interrupt user code. Sampling during a native debug session requires explicitly stopping the session first. Heap totals reflect the GC-managed heap, not every RAM allocation or physical memory bank. Rising samples alone do not establish a memory leak.


### Debugging in three steps

```text
  1. Prepare board             2. Connect                 3. Debug
  +-------------------+        +-----------------+        +--------------------+
  | Exact firmware    | -----> | Select USB port | -----> | Set breakpoint     |
  | Back up MCU files |        | Upload test.py  |        | Start Debug        |
  +-------------------+        +-----------------+        | Run / Step / Watch |
                                                         +--------------------+
```

**Pico family / ESP32-S3 — separate REPL and debug interfaces** (compatible firmware only):

```text
  VS Code / MicroPython Studio               MCU
  +--------------------------+              +------------------+
  | Shell / upload           | <-- USB ---> | REPL interface   |
  | F5 / DAP / RTA           | <-- USB ---> | Debug interface  |
  +--------------------------+              | Frozen debugger  |
                                            +------------------+
  Pico: one cable, two CDC ports. S3: two physical interfaces.
```

Select the real REPL port, connect Shell, and upload a small test script.
Select **MicroPython: Configure Debug Adapter (CDC)** and confirm the
distinct debug port. Set a breakpoint in a function, start **MicroPython:
Start Debug Session** (or F5 with the Studio configuration), wait for the
breakpoint to be verified, then execute the function on the MCU. Use Step
and Continue and inspect Variables / Call Stack. Attaching does not
automatically execute the uploaded script.

**ESP32-C3 — experimental shared serial** (matching credit-revision-2 firmware):

```text
  VS Code / Studio                             ESP32-C3
  +------------+    +------------------+      +------------------+
  | Shell      |<-->| Shared serial    | USB  | Shared mux +     |
  | DAP / RTA  |<-->| daemon / one COM |<---->| frozen debugger  |
  +------------+    +------------------+      +------------------+
```

Upload the test script using the normal USB Shell first, leaving an idle
friendly REPL. Use **MicroPython: Disconnect Device Shell** (closing its
panel is not enough). Select the physical C3 port and run **MicroPython:
Connect Shared Serial Debugger (Experimental)**. Confirm only if the exact
candidate firmware and idle REPL requirements are met. The command starts
the shared debug session; do not select a second COM or open external
serial tools. Set a breakpoint, execute the test function from the shared
Shell and use the debugger controls. After stopping, use **MicroPython:
Disconnect Shared Serial**, physically reset the MCU and follow the reset
confirmation instructions before reconnecting.

The [pinned ESP32-C3 preview](https://github.com/niwantha33/micropython_live_dbg_firmware/tree/d98314db75a8d5f2554f9ee4bc438d6dfa1691a1/ESP32C3) is available for ESP32_GENERIC_C3 with 4 MB flash only. It is **TEST ONLY**, not a stable release. Verify the image checksum and follow the firmware repository instructions; full physical qualification of the distributed binary remains pending.

**Minimal test file** (`test_debug.py`):

```python
def calculate(value):
    result = value * 2  # Set a breakpoint here
    return result + 1

def run():
    print(calculate(21))
```

From the connected Shell, after the breakpoint is verified:

```python
import test_debug
test_debug.run()
```

Expected output after continuing: `43`. The breakpoint must map to the
uploaded source and be supported by the firmware. If it remains unverified,
check the matching firmware, source file and selected adapter. Never retry
an uncertain debug command automatically. For shared serial, use only the
Studio-owned Shell.

- **Wireless memory and diagnostics (REG-05):** select the MicroPython WebREPL connection, close USB Shell and other WebREPL consoles, stop debugging and running scripts, and use a trusted workspace and isolated network. In Memory & GC select **Sample heap**, **Collect GC + compare** or **WebREPL diagnostics**. Each request requires explicit idle-board consent; the diagnostic verifies authentication, raw REPL entry, runtime identity and return to the friendly prompt, with bounded deadlines and elapsed time. Wireless history separates physical MCU identities even if an IP is reused. Credentials remain in the extension host, not CLI arguments or reports. No background polling, reset, automatic GC or file writes. This is stock unencrypted WebREPL, not WSS/TLS. Other apps, Studio windows and hostname/IP aliases cannot be reserved globally. Hardware qualification is still required.

Detailed workflow: [Native DAP and Memory Analyzer guide](docs/native-dap-memory.md).

---

## See what makes the debugger different

On compatible **debugger-enabled firmware**, MicroPython Studio provides source breakpoints, step/continue controls, local/global variable inspection, call stacks and live RTA function tracing, without requiring a separate JTAG probe for those software-debugging features. The [demo](https://www.youtube.com/watch?v=or_aG-Rhnb8) shows the debugger operating on a real Pico 2 W.

**Hardware-support status matters.** The existing Pico 2 W debugger workflow has been exercised on real hardware. The new Pico-family frozen-firmware builds and ESP32-S3 debugger improvements are under separate hardware qualification; the ESP32-C3 debugger has **not** been released as a stable version. A pinned ESP32-C3 shared-serial preview is available for testing only. Do not interpret a successful CI build as evidence that your board is supported. Read the [board-specific firmware and test status](https://github.com/niwantha33/micropython_live_dbg_firmware#releases) before flashing anything.

> **Experimental debugger firmware — for debugging and testing your own code ONLY. NOT FOR PRODUCTION USE.** This warning applies to unvalidated firmware in the [TestBuilds download directory](https://github.com/niwantha33/micropython_live_dbg_firmware/tree/main/TestBuilds), not to an approved, board-specific stable release. A successful CI build does not mean the image is hardware-approved. Verify the exact board model, back up your files and follow the matching firmware instructions before flashing. **Download Debug Firmware** opens the file or download page; Studio does **not** automatically flash the board or overwrite `boot.py`.

---

## Common Commands

| Command | What It Does |
|---------|--------------|
| `MicroPython: Setup Development Environment` | Creates the Python environment and installs required tools |
| `MicroPython: Repair Development Environment` | Preserves the old environment, creates and validates a clean replacement with your confirmation |
| `MicroPython: Create New Project` | Starts a guided project setup |
| `MicroPython: Open Existing Project` | Opens a project with existing device configuration |
| `MicroPython: Refresh Device Files` | Connects to the board and refreshes the device file tree |
| `MicroPython: Run Script on Device` | Runs the active Python file |
| `MicroPython: Open Device Shell` | Opens an interactive REPL |
| `MicroPython: Upload Current File to Device` | Copies one file to the board |
| `MicroPython: Upload Project to Device` | Copies the project to the board |
| `MicroPython: Start Debug Session` | Starts the live debugger setup/connect flow |
| `MicroPython: Stop Running Script` | Interrupts a running script |
| `MicroPython: Install Package` | Installs libraries using the supported package workflow |
| `MicroPython: Disconnect Device Shell` | Releases the normal Shell connection |
| `MicroPython: Firmware Manager` | Downloads board-specific firmware, opens the manual ESP tool and exports recovery files |
| `MicroPython: Backup Full MCU Filesystem` | Saves a verified snapshot of supported device files |

---

## Debugging

The debugger is designed for embedded Python workflows where JTAG is not always practical.

It supports:

- breakpoints
- stepping
- locals inspection
- call stack view
- runtime trace events

- live function/runtime tracing (observed elapsed-time share, **not** CPU utilisation)
- debugger-enabled firmware for supported board-specific configurations; existing published Pico firmware may need the legacy setup steps
- test-only frozen debugger images are not published as stable releases until hardware validation


For best results, start with a simple script first, confirm upload/run works, then enable the debugger.

### Debugger USB connections

For compatible debugger-enabled **test firmware**, the connection layout is board-specific:

| Board | Project REPL and file upload | Debugger + RTA | USB cables |
| --- | --- | --- | --- |
| Pico / Pico W / Pico 2 / Pico 2 W (frozen UF2 candidate) | CDC0 COM | CDC1 COM | One |
| ESP32-S3 test candidate | Physical Serial/JTAG COM | Physical native-USB debugger COM | Two |
| ESP32-C3 experimental shared serial | Same physical COM | Same physical COM via shared mux | One |

Firmware must match the exact board. See [board support and firmware status](https://niwantha33.github.io/micropython-studio/board-support.html) for stable versus experimental builds and connection guidance.

---

## Simulator

The simulator uses checksum-pinned runtimes and MicroPython firmware. Cortex-M
targets use QEMU, ESP32 targets use Espressif QEMU, and Pico targets use a
bundled RP2040/RP2350 emulator. See [simulator targets](#simulator-targets).

- Start or stop it from the status bar.
- Use Run for scripts and Shell for the interactive REPL.
- Use local `lib/` folders for script dependencies.
- Direct filesystem uploads are blocked. Each session uses temporary storage.
- Emulation has limited peripheral and networking coverage.

---

## Security and trusted-device guidance

- MicroPython WebREPL (ws://) and CircuitPython Web Workflow (HTTP) are not encrypted by their standard on-device protocols. Use them only on trusted, isolated networks or with a properly authenticated secure tunnel. Do not reuse your Wi-Fi password for the device REPL.
- Device passwords are stored using VS Code SecretStorage and are removed from legacy plaintext `device.cfg` entries on migration. Existing copies in git history, shared ZIP files or backups are **not** automatically erased: rotate any previously exposed password.
- New projects create a `.gitignore` excluding `device.cfg` and CircuitPython `settings.toml`. Existing projects must apply equivalent rules manually; ignoring a file does not remove it from past git commits.
- Native debugging runs code on your connected MCU; only attach boards and firmware you trust. Device-derived data and filenames are treated as untrusted by the extension.
- Simulator execution is intentionally blocked until signed or checksum-pinned dependencies are verified. Do not bypass this integrity check.

---

## Local AI Assistant

MicroPython Studio can use [Ollama](https://ollama.com) for private local AI help.

1. Install Ollama.
2. Open the MicroPython Studio AI view.
3. Let the extension prepare the local model.
4. Ask questions about your active file, device errors, or MicroPython APIs.

Your source code stays on your machine.

---

## Supported Workflows

| Platform | USB Serial | File Explorer | Packages | Wireless | Debugging |
|----------|------------|---------------|----------|----------|-----------|
| MicroPython | Yes | Yes | `mip` | WebREPL | Supported targets |
| CircuitPython | Yes | CIRCUITPY drive / Web Workflow | `circup` | Web Workflow | Limited |
| Digi XBee | Yes | Project/library support | Bundled helpers | Device dependent | Device dependent |
| Simulator (qualified hosts only) | TCP REPL | Read-only target | Local `lib/` | Local only | Requires verified QEMU/firmware manifest |

---

## Project Status

MicroPython Studio 2.8.0 development is focused on code freeze, defect fixes, clear beginner guidance and regression qualification, not new features. Host tests and physical hardware qualification are separate release gates. The current main branch enables the manual ESP Flash Tool for hardware testing; public release approval remains blocked pending FW-09 review. A version number or passing host suite alone does not establish release readiness.

If something breaks, please open an issue with:

- board name
- firmware type and version
- operating system
- selected port
- output from the **MicroPython IDE** or **MPy Debugger Setup** panel

---

## Developer qualification (host only)

Mocha 12 uses scoped npm overrides for its vulnerable development-only `glob` and `minimatch` dependencies. Keep the committed lockfile reproducible with `npm ci`; review upstream compatibility before removing the overrides. CI audits both production and full dependency graphs at the lowest severity threshold and runs host qualification on Linux and Windows.

Run the full automated suite from a clean checkout with Node.js and the supported Python tools installed:

```powershell
git status --short
npm ci
npm run qualify -- --require-clean
```

The optional clean-checkout gate refuses staged, modified or untracked files before running tests and checks that HEAD and the working tree are still clean at the end. A dirty preflight does not produce a new report. Keep local backups outside the repository or use a separate Git worktree; do not delete local work just to pass the gate. Review `reports/qualification/index.html` from the current run. Host checks do not certify physical boards, firmware flashing, shared-serial hardware, or visual GUI acceptance.

## Useful Links

- [Project Website](https://niwantha33.github.io/micropython-studio/)
- [Feature demonstrations and real-device gallery](https://github.com/niwantha33/micropython-studio/blob/main/docs/feature-demonstrations.md)
- [MicroPython Documentation](https://docs.micropython.org/)
- [CircuitPython Documentation](https://docs.circuitpython.org/)
- [Project Repository](https://github.com/niwantha33/micropython-studio)
- [Issue Tracker](https://github.com/niwantha33/micropython-studio/issues)
- [Contributing Guide](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [YouTube Channel](https://www.youtube.com/@NiwanthaDev)

---

## Simulator targets

Use **MicroPython: Select Simulator Target** in the Command Palette, then
**MicroPython: Start Emulated Simulator**. Stop the simulator before changing
targets. Open **Shell** after starting to use the interactive MicroPython
`>>>` prompt. Run and Stop share the same console connection.

| Target | Backend | Status |
|--------|---------|--------|
| Cortex-M3, M4, M7 | QEMU MPS2 | Qualified on Linux |
| ESP32, ESP32-C3 | Espressif QEMU | Qualified on Linux |
| ESP32-C6 | Independent patched Espressif QEMU | Qualified Linux and Windows x64; persistent device files |
| Pico, Pico 2 | RP2040/RP2350 emulator | Qualified on Linux |
| ESP32-S3 | Espressif QEMU, adapted generic firmware | Qualified on Linux |

Windows x64 artifacts are pinned, but Windows live qualification is still
required. Generic Cortex-M targets have no Pico or ESP32 pin mappings. Board
emulation has limited peripheral and Wi-Fi support. ESP32-S3 uses a
QEMU-only firmware adaptation that skips ADC calibration and flash/NVS
initialization. Its physical flash and ADC are unavailable. Use Shell for interactive
REPL access and Run for scripts. Direct filesystem uploads are blocked.

See [qualification details](docs/QEMU-2.9-QUALIFICATION.md).

## Acknowledgements

MicroPython Studio builds on excellent open source projects:

| Project | License | Used For |
|---------|---------|----------|
| [MicroPython](https://micropython.org/) | MIT | Runtime, REPL, tools |
| [mpremote](https://github.com/micropython/micropython/tree/master/tools/mpremote) | MIT | Device communication |
| [CircuitPython](https://github.com/adafruit/circuitpython) | MIT | CircuitPython support |
| [circup](https://github.com/adafruit/circup) | MIT | CircuitPython library management |
| [MicroPython WebREPL](https://github.com/micropython/webrepl) | MIT | Wireless REPL workflow |
| [websocket-client](https://github.com/websocket-client/websocket-client) | Apache 2.0 | WebREPL transport |
| [term.js](https://github.com/chjj/term.js) | MIT | Terminal UI |
| [FileSaver.js](https://github.com/eligrey/FileSaver.js) | MIT | Browser-side file save support |
| [xbee-micropython](https://github.com/digidotcom/xbee-micropython) | MIT | XBee stubs and helpers |
| [esptool](https://github.com/espressif/esptool) | GPL-2.0 | ESP firmware flashing |
| [pyserial](https://github.com/pyserial/pyserial) | BSD | Serial communication |
| [QEMU](https://www.qemu.org) | GPL-2.0-or-later, with component-specific licences | Simulator backend |
| [xPack QEMU Arm](https://github.com/xpack-dev-tools/qemu-arm-xpack) | QEMU and bundled dependency licences | Portable QEMU distribution |
| [Espressif QEMU](https://github.com/espressif/qemu) | GPL-2.0 with component-specific licences | ESP32 emulation |
| [rp2350js](https://github.com/wokwi/rp2350js) | MIT | Pico and Pico 2 emulation |
| [uf2](https://github.com/wokwi/uf2) | MIT | UF2 firmware loading |
| [Raspberry Pi boot ROM](resource/licenses/) | BSD-3-Clause | Pico emulator boot ROM |
| [libslirp](https://gitlab.freedesktop.org/slirp/libslirp) | BSD-3-Clause | Linux Espressif QEMU dependency |
| [MicroPython QEMU firmware](resource/qemu/MICROPYTHON-LICENSE.txt) | MIT | Cortex-M simulator firmware |
| [Ollama](https://ollama.com) | MIT | Local AI runtime |
| [Gemma](https://ai.google.dev/gemma) | Gemma Terms | Local AI model option |

All bundled third-party files retain their original license headers.

---

## Support

Questions, bugs, and ideas are welcome.

- Security issues: use the [private vulnerability reporting page](https://github.com/niwantha33/micropython-studio/security/advisories/new) if enabled; do not post credentials or private logs in public issues.
- Issues: [github.com/niwantha33/micropython-studio/issues](https://github.com/niwantha33/micropython-studio/issues)
- YouTube: [youtube.com/@NiwanthaDev](https://www.youtube.com/@NiwanthaDev)

---

## License

MicroPython Studio is licensed under the [MIT License](LICENSE.md).

XBee MicroPython type hints and libraries are sourced from [Digi International's xbee-micropython](https://github.com/digidotcom/xbee-micropython), also under the MIT License.

## Studio feature hub and quick actions

Open the **MicroPython Studio** activity-bar icon for Quick Actions and the grouped Feature Menu. Click the MPS version indicator or choose **MicroPython: Search Studio Features** to find commands by name. Set `micropython-ide.quickToolbarMode` to `full` to restore the extended status-bar shortcuts. Native VS Code view-title actions may appear in the overflow menu when space is limited.

### Verified board pinout references (REG-06)

The Device Dashboard distinguishes chip identity from the physical carrier. Manufacturer-documented references: Raspberry Pi Pico/Pico W/Pico 2/Pico 2 W (40 pins), Espressif ESP32-C3-DevKitM-1 (30 pins), ESP32-S3-DevKitC-1 v1.0/v1.1 (44 pins). ESP connector numbers follow J1/J3 manufacturer tables, not a board photograph. Select the exact PCB and revision in Pinout and confirm the reference; use Official source to check the documentation. A firmware-reported Pico model only suggests a reference, not physical verification. Unsupported and generic carrier layouts remain hidden, including unidentified dual-USB C3. Board selection is session-local and resets on refresh/transport change. GPIO cautions identify boot straps, USB/UART and possible flash/PSRAM conflicts. The project scanner overlays static numeric GPIO references only; it cannot measure the electrical state or prove a pin is available. Do not wire from the chip/module name alone. Sources: [Raspberry Pi Pico series](https://www.raspberrypi.com/documentation/microcontrollers/pico-series.html#board-layouts), [Espressif C3 DevKitM-1](https://docs.espressif.com/projects/esp-dev-kits/en/latest/esp32c3/esp32-c3-devkitm-1/user_guide.html#header-block), [S3 v1.0](https://docs.espressif.com/projects/esp-dev-kits/en/latest/esp32s3/esp32-s3-devkitc-1/user_guide_v1.0.html#header-block), [S3 v1.1](https://docs.espressif.com/projects/esp-dev-kits/en/latest/esp32s3/esp32-s3-devkitc-1/user_guide_v1.1.html#header-block). Physical PCB validation remains separate.

### Debug adapter discovery and reliability (REG-07)

Configure Debug Adapter now uses passive USB inventory (including interface metadata), excludes recognised Bluetooth/virtual serial endpoints, and checks the saved USB identity fingerprint before reusing a COM port. Old saved selections and changed identities require confirmation. An absent port in a successful scan is rejected; unavailable inventory or missing USB identity requires explicit manual approval of a known wired adapter. USB identity does not prove debugger firmware compatibility. Shared-serial firmware still requires its verified session, not a guessed second COM. The status bar warns about missing/unverified selections. Dedicated bridges claim the existing Studio serial owner lock, use bounded open/write timeouts and stop after uncertain writes without resending debug commands. Close the prior owner before retrying. If a forced process termination leaves a stale reservation, verify that the owner has exited before manual cleanup; the debugger does not steal a lock. No automatic COM substitution, reset, flash or application resume. Physical acceptance remains separate.

### Credential protection and wireless connection management (REG-08)

Project passwords remain in VS Code SecretStorage. First use of a new or changed WebREPL address requires explicit approval in a trusted workspace; the approved address is stored separately from the password. Studio-managed WebREPL selection uses only `ws:host` (no comma/password), and a project-bound host-memory credential binding is used for the console and wireless operations. A specific backend child receives an endpoint-bound environment credential, consumed before downstream subprocesses; no password in Studio's backend argv or lock filename. Secret rotation, disabling remote access and extension deactivation revoke cached bindings; changing the address revokes the old address. Reopen the Studio window if a second project requires the same host address. Close other applications before connecting. Wi-Fi setup uses an already-connected idle USB daemon instead of writing a temporary plaintext script, and password form fields are cleared after submission. Existing legacy CLI syntax remains supported for external users but may expose secrets in their own command history and process list; avoid it. CircuitPython settings.toml necessarily stores credentials on the MCU drive. Device backups and user scripts may themselves contain secrets: keep private, and do not upload them or diagnostic logs without review. Stock WebREPL and CircuitPython HTTP Web Workflow are unencrypted; use only a trusted isolated network, never forward these services to the Internet. The child environment and host memory are not protected against other privileged/same-user processes; this is credential exposure reduction, not end-to-end encryption. Existing plaintext credentials previously exposed in logs or history must be rotated separately. Hardware/network qualification remains pending.
