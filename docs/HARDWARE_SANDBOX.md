# Hardware qualification sandbox — developer use only

Run from the repository root after installing Node dependencies and completing Studio's development environment setup:

```cmd
npm ci
npm run sandbox
```

The launcher prefers Studio's virtual environment; set `MPS_QUALIFY_PYTHON` to an absolute host Python executable with Tkinter and the requirements installed if needed. The sandbox is not included in the VSIX (test/ and docs/ are excluded).

## Automatic plug-and-test (recommended)
- Connect a dedicated board once, select its board profile, REPL and debugger COM (if available), enter the test network/WebREPL credentials and confirm dedicated hardware. Click **Arm plug-and-test**.
- USB enumeration is monitored once per second. Three stable observations of the enrolled USB identity trigger one complete run. A disconnected and reconnected enrolled board triggers the next run. Unrecognised/ambiguous USB devices are never opened. A change of firmware USB identity or physical socket may require re-enrolment. No role inference from COM ordering.
- Every run executes full host qualification (Python and real VS Code extension-host suites), then all applicable physical backend groups, with 100 cycles by default. Failure of host tests does not hide physical evidence. Missing debugger is BLOCKED, non-wireless features are NOT APPLICABLE only for a non-wireless profile. No untested host command, physical UI command or flash is marked PASS.
- Host evidence is unique per run in `host/`, linked from the main HTML report. Overall FAIL means a recorded failure; INCOMPLETE means coverage or release evidence is missing. It is deliberately impossible for this implementation to claim full release qualification while real UI commands and flashing evidence remain untested.
- The monitor runs only while the GUI is open and armed. Disarm clears the in-memory enrollment and credentials. It never starts a flash automatically. Close other serial clients and do not unplug while a run is active.

## Start a physical run
1. Use a **dedicated, backed-up, idle** board. Close the Studio shell/debugger and any other serial clients. Select Pico/Pico H/Pico W/Pico WH/Pico 2/Pico 2 H/Pico 2 W/Pico 2 WH or ESP32-S3. Header variants cannot be distinguished in firmware.
2. Refresh and select the REPL COM port, and a separate matching debug interface if applicable. A matching USB serial identity is mandatory for dual-port debugging; some S3 native USB/JTAG combinations cannot be correlated by the existing harness and will be rejected, not accepted by guesswork.
3. Enable the dedicated-board checkbox and select test groups. Start with 1–10 cycles; use 100 for repeatability. Debug execution requires the exact compatible debugger firmware. Do not disconnect or reset during a test.
4. Wireless boards: provide an optional SSID/password if not connected, and a 4–9 character WebREPL password. Existing Wi-Fi is left connected; credentials are not saved in the report. The harness tries to restore temporary Wi-Fi and runtime WebREPL changes. Use only a trusted test network; WebREPL is not encrypted.
5. Run selected tests. The GUI shows group results and the report path. Open the HTML report and the generated local sandbox project. All device writes are inside a unique owned directory except the existing debugger's uniquely named temporary fixture. No user main.py, boot.py or /lib overwrite. Report directories are retained for review.
6. The full host run launches VS Code in a temporary workspace and isolated profile. The command coverage tab separately records registration of every manifest command and actual host execution for sidebar refresh, opening device.cfg, and generating/preserving native debug configuration. Physical/visual UI remains NOT RUN; neither registration nor host command execution is physical UI PASS. Use the generated project for manual GUI checks.

## Coverage and limits
- Existing production daemon and debug bridge: physical REPL, stream/Stop, COM handoff, file transfer, heap/GC, compatible debugger attach, breakpoints, scopes, stepping, RTA and reattach.
- Generated host project, production serial upload/rename, updated code, device directory/file cleanup and exact run output.
- Production MIP backend installs umqtt.simple into a unique temporary library target and verifies the destination/import. Requires Internet/package availability. No global package install.
- Production Wi-Fi scan and WebREPL status/start scripts; production JS WebReplClient login, nonce execution and reconnect; production Python WebREPL upload plus byte verification. Production WebREPL binary download uses a temporary local file and requires the final device ACK before replacing the destination. The sandbox checks downloaded bytes against its fixture. Host regression tests cover malformed, fragmented and incomplete responses; physical download remains unqualified until a real-board run.
- All manifest commands are listed, including dashboards, pinout, firmware download, actual GUI project wizard, bytecode/flowchart, native UI DAP, AI, simulator, and all file UI workflows. These are not fully automated by this initial developer sandbox. No unsupported board/firmware receives a blanket qualification claim.
- Reports: `reports/qualification/sandbox/<run-id>/index.html` plus JSON and underlying hardware report. Hardware runs are not CI or release evidence unless actually executed on the stated board/image. No physical run has been performed by the implementation agent.

## QA-05 — Wi-Fi and WebREPL from the hardware CLI

Use an isolated/trusted LAN with the PC and dedicated test board on the same
network. Standard WebREPL is **unencrypted**. Close all other board clients.
This adds a separate report; it does not replace the QA-04 RTA evidence or
flash firmware.

For the existing Pico 2 W test connection (replace COM7 if it has changed):

```powershell
npm run qualify:hardware -- --port COM7 --board rp2350 --confirm-dedicated-board --cycles 100 --wifi-webrepl --confirm-trusted-network
```

If the board is not already connected to Wi-Fi, add `--wifi-join`.
Enter the test SSID and password only when prompted. Credentials are held
in memory and sent over subprocess stdin/USB, never CLI arguments or reports.
If WebREPL is stopped, the runner generates a temporary random password and
stops the listener after testing. If it is running, enter its existing
password (4–9 printable ASCII characters); the runner does not change it.
A wrong-password probe is required to receive explicit authentication denial,
not simply a disconnected socket.

Optional: `--wifi-reconnects 10` (1–20; default 5). The existing `--files`
and debugger flags may be combined, but are not necessary for wireless
file tests. Default output: `reports/qualification/hardware-rp2350-wifi-webrepl.json`.
If combined with RTA stress, the suffix is `-rta-stress-wifi-webrepl.json`.

| Check | Acceptance |
|---|---|
| HIL-030 | Production scan, valid WLAN IPv4 and preserved existing connection |
| HIL-031 | Runtime-only WebREPL setup, owned identity file, USB suspension |
| HIL-032 | Production JS login and exact USB-created identity challenge |
| HIL-033 | Wrong password explicitly rejected; correct login recovers |
| HIL-034 | Repeated new WebSocket sessions with identity checked every time |
| HIL-035 | Production upload, exact remote bytes and SHA-256 |
| HIL-036 | Production binary download with final ACK and matching bytes |
| HIL-037 | USB resume, same MCU identity, owned-file cleanup, WLAN/listener restoration |

The test transfers a 2,048-byte binary fixture into a unique /mps_wifi_…
directory. Upload may use the production supported fallback; do not claim
binary PUT-only coverage. GET exercises the production binary protocol.
No boot.py/webrepl_cfg.py modifications, MIP installation, Wi-Fi credential
persistence, firmware changes or remote native breakpoint/RTA transport.
Connection cycles are WebREPL reconnects, not repeated Wi-Fi association
or outage/reboot tests. The GUI sandbox's existing wireless tests remain
separate; this CLI qualifies the backend, not visual UI. Cleanup failures
fail the report and may require manual recovery of the named owned directory.

Host regression: `python -m unittest discover -s test -p test_hardware_wifi.py -v`.

### Recover an existing WebREPL listener (QA-05)

The pinned MicroPython library can retain a closed socket object in
`webrepl.listen_s` after `webrepl.stop()`. Studio now polls socket state
without consuming network data, and clears closed handles after its own
successful stop. A listener object alone is not a successful login.

For a dedicated board with repeated login failures, explicitly allow an
existing listener to restart:

```powershell
npm run qualify:hardware -- --port COM7 --board rp2350 --confirm-dedicated-board --wifi-webrepl --confirm-trusted-network --wifi-join --webrepl-restart
```

This disconnects existing WebREPL clients and uses the entered password
as the runtime password. Enter the original password to retain it; a
previously running listener is left running. A stopped listener instead
gets an isolated random password and is stopped at cleanup. No boot.py,
webrepl_cfg.py or firmware changes. Verify actual login and original
listener state separately. The new diagnostics distinguish TCP connection,
HTTP upgrade, password prompt, and password acknowledgement timeouts.
For a TCP timeout, ensure Windows can reach the Pico's assigned IPv4
address on TCP 8266 (same reachable LAN; hotspot client isolation or
routing can block it). Do not expose WebREPL to the public Internet.

## QA-06 — Desktop GUI qualification

Run `npm run qualify` from the repository root (full mode, not quick).
The real VS Code extension-host run uses a disposable workspace, user
profile, Studio home and offline Python venv created without pip. The Python
used by the qualification launcher provisions the venv; direct `npm test`
can select an absolute executable via `MPS_QUALIFY_PYTHON`. No real device
port is selected, and no firmware, external packages or user project files
are changed.

The HTML/JSON report now contains `desktop_host_workflows` and
`desktop_host_status`. All eight QA-06 rows must have exact passing
extension-host test evidence. Tests open configuration, file explorer,
settings and help, exercise live syntax diagnostics and actual editor save,
toggle/manual syntax checking, and create/preserve the native debug launch.
The file explorer check exercises its command and verifies configuration
preservation; it does not inspect rendered pixels or read a board.

**Visual/physical acceptance still requires an operator.** Use a dedicated
backed-up board and the sandbox's generated project. Record board, firmware
hash, Studio commit, VS Code version and observations separately:

| Manual workflow | Required observation |
|---|---|
| Project wizard | Create a new offline project; select board; cancel a second creation without overwriting |
| Feature menu and toolbar | Expand all groups, search and navigate, verify layout and accessibility |
| File explorer | Refresh, upload/download a fixture, edit/save, rename and delete only test files |
| USB shell | Run a finite script, interrupt a loop, verify subsequent REPL operation |
| Native debugger | Attach, breakpoint, inspect scopes, step/continue and disconnect |
| RTA and memory | Start/stop trace, inspect observed VM time and heap/GC |
| Wireless GUI | Connect WebREPL, execute and transfer on trusted LAN |
| Settings and recovery | Reopen project, check settings retained, recover after reconnect |

The backend HIL and host-only results cannot be substituted for these
visual/physical checks. Do not mark them passed based on screenshots of
command registration or a successful build. The report's existing
`desktop_qualification` and `physical_hardware_qualification` remain
NOT RUN by the host runner.

## QA-07 — Full Pico firmware-target regression

Use the matching frozen debugger firmware on each dedicated board. The four
firmware targets are Pico, Pico W, Pico 2 and Pico 2 W; H/WH header variants
share those images but must be selected explicitly and tested separately to
claim physical-profile coverage. Firmware cannot distinguish the header
variant. No automatic flash or firmware changes are made by this runner.

After plugging in the board, close other serial clients and enumerate ports:

```powershell
python -m serial.tools.list_ports -v
npm run qualify:hardware -- --pico-profile "Pico" --port COM7 --debug-port COM5 --confirm-dedicated-board
```

Replace the example COM ports with the actual REPL/debug pair. Use the
same command for "Pico 2". For "Pico W" and "Pico 2 W", add
`--confirm-trusted-network --wifi-join` (the join is optional if connected).
For example:

```powershell
npm run qualify:hardware -- --pico-profile "Pico W" --port COM7 --debug-port COM5 --confirm-dedicated-board --confirm-trusted-network --wifi-join
```

Profile mode selects 100 COM handoffs, USB files, native debugger,
all seven RTA stress windows (25,598 target events), and QA-05 on wireless
boards. It requires the scope/step API, native RTA revision 1, pump/CDC
transport revision 2, zero native loss, exact transport byte conservation,
and matching USB and runtime identity before and after. The RP2350 ring
must report revision 1 and usable capacity 32767. The existing RP2040 4 KiB
candidate may lack ring capacity telemetry; that is explicitly unavailable,
not an invented measurement. If it fails the unchanged burst workload,
retain the failure and diagnose before changing firmware.

Each report is stored in
`reports/qualification/pico-matrix/<run-id>/report.json`; prior QA-04 and
QA-05 files are not overwritten. To collect the latest evidence:

```powershell
python test/qualification/pico_matrix.py --require-pass
```

This read-only hardware collector writes matrix.json and exits nonzero
until all four firmware targets have passing complete runs from the
current source commit, clean working trees and distinct MCU identities.
A later failing run blocks that target. Dirty runs retain functional
evidence but cannot pass the matrix. The eight physical profiles are
reported individually; a passing target does not certify its header
variant. Use a clean checkout/worktree for the final matrix; do not
delete untracked developer files. Earlier archived Pico 2 W evidence
remains valid for its original scope, but cannot be combined as a
current-commit run. This does not establish actual flashed binary hash,
visual GUI acceptance, indefinite endurance or release qualification.

## Firmware
ESP32-S3: explicit local .bin, independently obtained SHA-256 and documented sector-aligned offset, typed FLASH <COM> confirmation. Qualification requires an existing readable MicroPython REPL and unambiguous USB identity. The sandbox snapshots and hashes the image, captures a digest of the MCU unique ID, probes the chip, writes and separately verifies the flash. No automatic erase, force, or image selection; flashing can still overwrite firmware/device data. Verification failure or interface change prevents a receipt. A successful receipt is retained in memory for the next manual run only. Refresh COM ports, select the same MCU and run the core group without intervening reflashes. Only matching MCU identity, source commit, clean working tree, successful core evidence and final runtime identity promote flash to PASS. The receipt is not cryptographic attestation of running firmware and cannot prove that no external reflash occurred. Recovery of blank or non-MicroPython targets is outside this qualification workflow.

Pico-family: select the exact release UF2 and independent SHA-256. The conservative preflight validates block structure, complete numbering and the RP2040 or RP2350 Arm Secure family. Other UF2 layouts are not accepted. W/non-W board variants still require operator selection. BOOTSEL copying remains manual; preflight never constitutes flash PASS. Pico readback/verification is pending. Never use an unvalidated debugger image as production firmware.

Protocol/tool reference: [Espressif verify_flash](https://docs.espressif.com/projects/esptool/en/release-v4/esp32s3/esptool/advanced-commands.html).

## Host-only checks
```cmd
python test/test_hardware_sandbox.py
npm run qualify
```

These validate sandbox safety and registry integration, not actual hardware or UI. Existing hardware CLI remains supported.

## Multi-board regression matrix
Use **Regression matrix** in the sandbox or `python test/qualification/sandbox_matrix.py`. It reads local completed reports only; no board is opened. The dashboard shows every supported profile, groups, host and flash status, observed runtime identity history, and separate backend/release verdicts. The current commit's latest run per profile must contain all applicable groups, 100 cycles, clean source, consistent MCU/firmware identity before/after and actual required child check evidence; partial runs cannot be combined. Header variants remain operator-selected. Older schema reports are listed as rejected/legacy and conservatively block a complete matrix until archived elsewhere. `--require backend` or `--require release` returns nonzero unless the selected matrix passes. Reports are local, not signed evidence. Actual physical tests and visual GUI coverage are still required.
