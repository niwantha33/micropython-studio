# Change Log

All notable changes to the "micropython-studio" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [2.9.0] — Simulator release candidate (not release-ready, do not publish)

- Enable the simulator in the pinned, hash-verified manifest for the qualified targets (RP2040, RP2350/Pico 2, ESP32, ESP32-S3, ESP32-C3, ESP32-C6 and MPS2), preserving the 2.8.2 simulator lifecycle fixes. x64 Windows and Linux only.
- Fix Pico 2 simulator boot: preserve early boot output and retry REPL readiness (PR #240), run the Pico emulator in an extension-host worker instead of spawning desktop VS Code as Node (PR #241), and repair corrupted persistent-flash boot blocks only where the exact non-filesystem UF2 payload differs from the pinned seed, with a byte-for-byte backup first (PR #243).
- ESP32-S3 file persistence is not yet activated in the shipped manifest: the current upstream S3 image still disables guest flash/NVS. Activation requires the recovery qualification workflow to pass and its promote commit to land the exact hash-pinned bundled UART-NOR firmware (`storage: uart-nor-v1`) plus manifest entry. Do not claim S3 persistence until that commit is present and restart persistence is checked.
- Mandatory live qualification still applies: real MicroPython raw REPL, duplicate Start, Stop during execution, TCP port release, cache restart, stale output, filesystem/package/restart checks per target. Do not publish until qualification passes and the maintainer says publish.

## [2.8.2]

### Fixed
- SIM-01–SIM-07: serialize simulator startup and shutdown, suppress stale output and callbacks, cancel pending startup, wait for confirmed process closure, reject occupied TCP port 4444 and prevent late connection completion from overriding Stop.
- Restore the previous device selection on simulator exit and ignore queued file listings from obsolete selections.
- Preserve the verified simulator asset manifest gate; this release does not enable unqualified QEMU assets.

## [2.8.0] — Release candidate (not yet published)

### Important upgrade instructions for existing users

- Before using Studio v2.8.0, stop active device tools and run **MicroPython: Setup Development Environment** from the Command Palette. Approve the environment update if prompted.
- If setup fails or reports an incompatible environment, run **MicroPython: Repair Development Environment**, confirm the repair and wait for **Environment ready**. Keep the automatically preserved backup until the replacement works. No manual environment-folder deletion is required.
- See the [upgrade instructions in the README](README.md#important-upgrading-from-an-older-studio-version). This is a release candidate notice, not a public release approval.

### Added
- Unified local/MCU file workflow: live device text editing, guarded direct save, opt-in per-file synchronization, read-only comparison, local syntax diagnostics, backup history and guarded copy transfers.
- Searchable Studio feature hub, native quick-access actions, compact/full toolbar and device lifecycle status.
- Integrated feature inventory audit, exact qualification-suite registry, offline production project creation tests and simulator asset safety tests.

### Safety and scope
- Guarded file workflow: supported UTF-8 text files up to 8 KiB, idle USB MicroPython, verified staged replacement and local recovery history. Auto-sync is opt-in; no automatic deletion or reset.
- Host CPython syntax checks are not exact firmware compatibility checks. Host backup files are not encrypted. Legacy transfer paths are not covered by guarded backup history.
- Serial status reflects acknowledged REPL state, not a physical heartbeat. Wi-Fi, simulator and CircuitPython liveness are unverified.
- Simulator remains disabled until approved pinned artifacts have been qualified.

### Validation
- Candidate source and manifest prepared; no publication, firmware approval or hardware pass claimed.
- Automated qualification, installed desktop workflow and physical Pico 2 W / ESP32-S3 acceptance remain release gates.

## [2.7.1] — Windows development environment hotfix

### Fixed
- Validate that a host Python executable can actually run CPython and import venv before creating the development environment.
- Prefer `python` on Windows, with `py -3` and `python3` fallbacks; retain the existing Linux/macOS preference.
- Recover from incomplete virtual environment directories that lack a Python executable without deleting existing environments.
- Report missing or unusable Python installations with actionable setup guidance.

### Added
- Optional machine-scoped `micropython-ide.pythonPath` setting for an absolute Python executable path.
- Six host Python discovery regression tests, registered in the automated qualification suite.

### Validation
- Maintainer reported successful Windows development environment setup with Python 3.13.14.
- Customer-specific confirmation remains pending; no firmware changes in this patch.

## [2.7.0] — Native debugging and MCU visibility

### Added
- Native VS Code Debug Adapter Protocol support through the existing firmware-first debugger bridge, with standard debugger panes and read-only expression lookup.
- Explicit Memory & Garbage Collection Analyzer with pre/post GC counters, on-demand measurement and CSV export.
- Firmware/board support qualification guide and focused regression tests.

- MCU Project and MCU Runtime views in Run and Debug: board configuration, separate CDC ports, passive connection status and scoped memory snapshots.
- Opt-in physical hardware qualification runner covering REPL, file transfers and debugger execution.
- Actual debugger and RTA screenshots in the README and website.

### Fixed
- Device Dashboard no longer triggers an unsolicited garbage collection before displaying heap metrics.
- Removed unregistered placeholder debug adapter that required an undeclared package.
- Updated Start Debug workflow and obsolete status-bar wording.

### Validation
- Reported physical RP2350 qualification passed with the 100-cycle configuration, including serial recovery, file integrity, paused scopes, stepping, RTA and reattach.
- Reported production dependency audit found zero vulnerabilities. Development dependency findings remain separate.
- Final release commit requires automated qualification and packaging checks. No additional board or firmware is approved by this change.

## [0.9.1] - 2026-04-23

### Fixed
- **MIP Installation Stability**: Implemented recursive directory creation (`mkdir -p`) on the device to support complex package structures during installation.
- **Robust File Operations**: Added device-side handle validation (`if '_f' in globals()`) to prevent "NameError cascades" when file operations fail due to filesystem limits.
- **Optimized Bulk Uploads**: Refactored directory creation to execute in a single device-side block, significantly reducing the overhead of nested path creation.

## [0.9.0] - 2026-04-23

### Added
- **Native High-Performance Serial Backend**: Migrated core operations to a native PySerial implementation (`mps`) for superior stability on Windows Dual-CDC devices.
- **Adaptive DTR Strategy**: Intelligent signaling that supports both MicroPython (DTR=False) and CircuitPython/RP2350 (DTR=True) automatically.
- **Professional ASCII UI**: Cleaned up all terminal outputs and documentation to a professional ASCII-only standard for maximum cross-platform compatibility.
- **Light Kick (Ctrl-B) Sync**: Improved synchronization for "Run on Host" commands to prevent `mpremote` handshake collisions.

## [0.8.1] - 2026-04-06

### Added
- **Enhanced AI Context Awareness**: Dynamically detects project root and connected device configuration to provide more accurate, hardware-specific guidance.
- **Interactive AI Code Actions**: Added "Insert", "Run", "New File", and "Copy" buttons directly in the AI Chat window for a seamless coding workflow.
- **Structured Prompt Engineering**: Improved AI response quality through structured context injection (`[device]`, `[filePath]`).
- **Stable WebREPL**: Resolved connection stability issues by enforcing mandatory WebSocket frame masking compliant with RFC 6455.
- **Robust Boot Configuration**: New `boot.py` template with improved Wi-Fi connectivity and a dedicated USB-detection window to prevent remote-access lockouts.

## [0.8.0] - 2026-04-05

### Added
- **Premium AI Assistance**: Completely redesigned UI with glassmorphism and modern aesthetics.
- **Conversation Memory**: Switched to multi-turn chat history (supports Ollama's `api/chat`).
- **History Persistence**: Chat sessions are saved and restored across VS Code reloads.
- **High-Performance Communication**: Refactored backend to use `stdin` data streams for large chat histories.

## [0.7.3] - 2026-04-04

### Added
- **Clean Terminal UI**: Implemented automatic terminal clearing that hides the long execution command echo, providing a professional, GUI-like experience.
- **Output Filtering**: Added logic to suppress noisy `mpremote` system messages (e.g., "is mounted at /remote") and absolute local paths to keep the terminal output focused on code results.

## [0.7.0] - 2026-03-29

### Added
- **CircuitPython Support**: Complete integration for CircuitPython devices, including auto-detection, library management with `circup`, and Web Workflow (wireless) support.
- **Enhanced Device Dashboard**: A central hub for hardware telemetry (RAM, Flash, CPU), Wi-Fi management, and Pinout diagrams.
- **Improved WebREPL**: A robust terminal for wireless communication and file transfer with MicroPython devices.
- **Device File Explorer**: A unified tree view for browsing, reading, and managing files on the device filesystem.
- **Package Management**: Integrated `mip` (MicroPython) and `circup` (CircuitPython) for easy library installation.
- **Flash Firmware**: Built-in tools for downloading and flashing firmware directly from VS Code.

### Changed
- Refactored file upload/download logic for significantly improved speed and reliability.
- Optimized telemetry polling to reduce impact on serial communication.
- Enhanced Workspace UI with dedicated "Device Files" and "MicroPython Studio" sidebars.