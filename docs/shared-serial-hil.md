# C3-USB-06: physical single-COM qualification

The dedicated host runner uses one production daemon and never launches
dbg_bridge.py as a second COM owner. The candidate is NOT a released firmware.
First download and extract the matching GitHub Actions artifact:
- C3 native USB: https://github.com/niwantha33/micropython_live_debugger/actions/runs/48975037346/artifacts/16617541427
- Classic ESP32 UART0: https://github.com/niwantha33/micropython_live_debugger/actions/runs/48975037346/artifacts/16617630542

Verify VERSION.txt and the binary; flash manually using the board's exact
flasher_args.json offsets, on a dedicated backed-up test board. Do not use
the old dedicated-UART1 C3 image. Close all serial tools, hardware reset
and confirm the friendly REPL is idle with an empty input line. Native C3
requires USB VID:PID 303a:1001, not an external USB-UART adapter.
The host command does not flash or reset the board.

PowerShell example (replace port and extracted paths):
```powershell
npm run qualify:shared-serial -- --board esp32c3 --port COM7 --firmware .\firmware_esp32c3-serial-debugger.bin --version-file .\VERSION.txt --confirm-dedicated-board --confirm-flashed-candidate --confirm-idle-friendly-repl
```

Classic ESP32 uses --board esp32, its own artifact, UART0 and 115200 baud.
Do not reduce the original seven stress workloads or accept drops as success.
All 25,598 target timing events must match exclusive segment ordering,
with zero native loss, zero pump drops and exact native/host byte conservation.
The 10-second capture deadline is preserved. UART0 may fail this requirement;
report it as FAIL rather than changing the acceptance criteria.
The runner checks 100 raw REPL cycles, 0/1/112/512/8192-byte file readback,
breakpoint function identity, paused locals/globals/stack, executed steps,
Continue, Ctrl+C and friendly prompt recovery, seven RTA windows, unique
fixture cleanup, final counters and acknowledged CLOSE + daemon exit.
A successful run proves these backend checks, not VS Code UI qualification,
automatic raw fallback, flash readback identity, OS-level COM reopen,
long-duration endurance, or hardware disconnect while paused. Those are
separate gates. File I/O tests exercise the logical REPL rather than the
GUI staging implementation. Exact binary SHA-256 is checked against VERSION.txt;
operator confirms the binary was flashed. Dirty host tree is reported, not
treated as a release-qualified build. A report is written to a unique path
under reports/qualification/shared-serial; do not overwrite it.
On failure, no automatic flash, reset, retry, or delete of user files.
Only the listed unique test fixtures may remain. Hardware reset is required
before reconnecting after CLOSE or fault; inspect fixtures after reset.
