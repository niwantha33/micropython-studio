# UI-03 / QA-01 / QA-02 — connection status and automated qualification

## Connection indicator
The status bar distinguishes no selection, selected port without active REPL, connecting, ownership transition, suspended, running, Studio debug session, queued/in-flight operations, and acknowledged open serial REPL. Wireless, simulator, CircuitPython and unknown transport states are explicitly unverified. Events plus 300 ms local state sampling update the label without probing the board, opening a serial port or sending REPL traffic. An acknowledged connection is not heartbeat or cable-presence evidence. Click for detection/selection, shell, transport and dashboard shortcuts. Wireless credentials do not appear in the indicator.

## Automated qualification
The previous five file/UI suites were not in the qualification registry. Register them and the two new suites, restoring exact inventory matching.
- npm run audit:features — deterministic manifest/catalog/menu/view/test/source inventory; reports uncovered groups and does not claim runtime execution.
- npm run qualify:quick — inventory audit plus critical Python suites; JavaScript host tests remain NOT RUN.
- npm run qualify — inventory audit, Python suites, isolated VS Code extension host and command registration evidence. Add host execution evidence for safe File Manager and documentation commands. HTML/JSON report includes inventory and explicit desktop/hardware NOT RUN status.
- npm run sandbox — existing interactive dedicated-board sandbox; use existing hardware qualification and review board-specific reports. This change does not add automatic physical testing of new FM/UI features.

## Remaining verification
62 contributed commands mapped; 27 feature groups registered. Registration evidence is separate from command execution, GUI behavior and hardware. PROJECT, SIM and HW have no mapped suites in the existing registry; retain NOT COVERED. Internal webview actions, desktop interactions, cable unplug detection, wireless transport liveness and guarded FM behavior require further qualification. Verify Pico 2 W and ESP32-S3 on dedicated boards; do not flash or mutate production devices. No merge without owner review.
