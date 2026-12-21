# QEMU 2.9.0 release qualification

Scope: standalone 2.9 release candidate based on 2.8.2; do not merge the v3
development branch. No SVD, source-level debugging or Virtual Hardware Lab.

## Blocking inputs

An approved release manifest must name the portable QEMU archive for each
supported host platform, the exact extracted executable SHA-256 and a compatible
MicroPython ELF with its SHA-256. The firmware must expose a raw REPL on UART0
of QEMU's MPS2-AN385 machine **without semihosting**. Publish immutable release
assets from reviewed source, check license notices, verify all hashes and
provenance on a trusted build machine. Do not use a mutable URL or substitute
a host CPython interpreter.

## Acceptance

1. Put the reviewed manifest in `resource/simulator-manifest.json` and enable it
   only after approving the artifacts. Run on Windows and Linux (and macOS
   before claiming macOS support).
2. Run `node test/qualification/simulator-live.cjs`. This starts the actual
   production launcher in an isolated temp directory, downloads and verifies
   the runtime and ELF, tests real raw REPL execution, duplicate Start, active
   loop termination, port release, restart with no stale A output, and immediate
   Stop during startup. TCP port 4444 must be free. No board is used.
3. Run `npm run qualify -- --require-clean`, which now includes the mandatory
   real QEMU gate. Run the installed desktop workflow with a clean VS Code
   profile: offline project creation, Start, run a loop, Stop, change code,
   restart, Run, and verify the prior device selection is restored.
4. Confirm USB workflows are unaffected; test on supported physical boards
   before release. Keep v3 features and publishing out of this candidate.

Never tag or publish based on mock simulator tests alone. A missing manifest,
unreachable asset, checksum mismatch, raw REPL failure or incomplete desktop
qualification is a release blocker.

## 2.9 runtime candidate

The isolated candidate uses upstream xPack QEMU ARM v9.2.4-1 x64 archives
(Linux TAR.GZ and Windows ZIP), pinned by the upstream published SHA-256 and
by the extracted executable SHA-256. It retains the upstream archive including
its license notices; the launcher caches the verified archive and extracts
a fresh runtime directory each session instead of trusting cached DLLs.

The ELF is built from MicroPython commit
`a129b2fba1a3348088c94d0462eef16d20874dea`, upstream MPS2_AN385 board
(Cortex-M3) and the two UART-only startup changes in
`scripts/build-qemu-2.9-firmware.py`. No v3 tracing, SVD, or virtual lab code.
The bundled ELF digest is pinned in the candidate manifest and its upstream
MIT license accompanies it. The candidate is not Pico or ESP32 hardware
emulation: examples using physical board pins or peripherals are not supported.

Candidate manifest: `test/qualification/qemu-2.9-candidate.json`.
The dedicated branch-only workflow tests the enabled manifest and full regression suite on both Linux and Windows before activation. Only the dependent activation job has write permission; it fast-forwards this exact branch after both test jobs pass. It does not publish a release or change any v3 branch.

## Multi-target candidate

The target selector supports generic MPS2 AN385 (M3), AN386 (M4) and
AN500 (M7). Each has its own pinned UART-only firmware. The ESP32,
ESP32-S3, ESP32-C3, RP2040 and RP2350 entries are placeholders and cannot
launch until a suitable emulator, firmware and qualification are supplied.
These targets do not provide Pico or ESP32 peripheral emulation.

Run `node test/qualification/simulator-matrix.cjs` to test every enabled
target with the production launcher. The full qualification invokes this
matrix. Port 4444 must be free and Studio's Python dependencies installed.
Set `MPS_QEMU_TARGET` when running `simulator-live.cjs` to test one target.

Build each firmware in a separate clean disposable MicroPython checkout at
the pinned commit using `scripts/build-qemu-2.9-firmware.py` with
`--target mps2-an386` or `--target mps2-an500` and `--output` pointing
to the desired ELF. The script patches startup in the disposable checkout.
The custom board configurations are in `scripts/qemu-boards`. Record
compiler version and resulting SHA-256 before updating the manifest.
