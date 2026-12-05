# Hardware qualification sandbox — developer use only

Run from the repository root after installing Node dependencies and completing Studio's development environment setup:

```cmd
npm ci
npm run sandbox
```

The launcher prefers Studio's virtual environment; set `MPS_QUALIFY_PYTHON` to an absolute host Python executable with Tkinter and the requirements installed if needed. The sandbox is not included in the VSIX (test/ and docs/ are excluded).

## Start a physical run
1. Use a **dedicated, backed-up, idle** board. Close the Studio shell/debugger and any other serial clients. Select Pico/Pico H/Pico W/Pico WH/Pico 2/Pico 2 H/Pico 2 W/Pico 2 WH or ESP32-S3. Header variants cannot be distinguished in firmware.
2. Refresh and select the REPL COM port, and a separate matching debug interface if applicable. A matching USB serial identity is mandatory for dual-port debugging; some S3 native USB/JTAG combinations cannot be correlated by the existing harness and will be rejected, not accepted by guesswork.
3. Enable the dedicated-board checkbox and select test groups. Start with 1–10 cycles; use 100 for repeatability. Debug execution requires the exact compatible debugger firmware. Do not disconnect or reset during a test.
4. Wireless boards: provide an optional SSID/password if not connected, and a 4–9 character WebREPL password. Existing Wi-Fi is left connected; credentials are not saved in the report. The harness tries to restore temporary Wi-Fi and runtime WebREPL changes. Use only a trusted test network; WebREPL is not encrypted.
5. Run selected tests. The GUI shows group results and the report path. Open the HTML report and the generated local sandbox project. All device writes are inside a unique owned directory except the existing debugger's uniquely named temporary fixture. No user main.py, boot.py or /lib overwrite. Report directories are retained for review.
6. To check actual VS Code GUI commands, open the generated project in an extension development host and use the IDE-command coverage tab as a checklist. All real UI command statuses are NOT RUN until an actual UI harness is implemented; backend PASS is not UI PASS.

## Coverage and limits
- Existing production daemon and debug bridge: physical REPL, stream/Stop, COM handoff, file transfer, heap/GC, compatible debugger attach, breakpoints, scopes, stepping, RTA and reattach.
- Generated host project, production serial upload/rename, updated code, device directory/file cleanup and exact run output.
- Production MIP backend installs umqtt.simple into a unique temporary library target and verifies the destination/import. Requires Internet/package availability. No global package install.
- Production Wi-Fi scan and WebREPL status/start scripts; production JS WebReplClient login, nonce execution and reconnect; production Python WebREPL upload plus byte verification. **Known gap:** the existing WebReplConnection lacks get_file, so the wireless download check reports FAIL rather than simulating success. A later production fix must implement and qualify it.
- All manifest commands are listed, including dashboards, pinout, firmware download, actual GUI project wizard, bytecode/flowchart, native UI DAP, AI, simulator, and all file UI workflows. These are not fully automated by this initial developer sandbox. No unsupported board/firmware receives a blanket qualification claim.
- Reports: `reports/qualification/sandbox/<run-id>/index.html` plus JSON and underlying hardware report. Hardware runs are not CI or release evidence unless actually executed on the stated board/image. No physical run has been performed by the implementation agent.

## Firmware
ESP32-S3: explicit local .bin, independently obtained SHA-256 and documented sector-aligned offset, typed FLASH <COM> confirmation; esptool verifies chip before writing. No automatic erase, no force, no automatic image selection; flashing can still overwrite firmware/device data. Re-enumerate and run physical tests after flashing. Pico-family UF2 is a guided manual operation (BOOTSEL, verified board-specific image); the sandbox deliberately does not write a removable drive automatically. Never use an unvalidated debugger image as production firmware.

## Host-only checks
```cmd
python test/test_hardware_sandbox.py
npm run qualify
```

These validate sandbox safety and registry integration, not actual hardware or UI. Existing hardware CLI remains supported.
