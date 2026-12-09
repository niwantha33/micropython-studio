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
