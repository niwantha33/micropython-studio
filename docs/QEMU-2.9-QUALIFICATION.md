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

## Multi-target integration

| Target | Runtime | Current live result |
|--------|---------|---------------------|
| Cortex-M3, M4, M7 | xPack QEMU ARM | Qualified |
| ESP32 | Espressif QEMU Xtensa | Linux passed |
| ESP32-C3 | Espressif QEMU RISC-V | Linux passed |
| Pico, Pico 2 | rp2350js 2.0.1 | Linux passed |
| ESP32-S3 | Espressif QEMU Xtensa | Linux passed with QEMU-only adaptation |

The ESP32 and Pico firmware images are official MicroPython v1.29.0 releases.
The manifest pins their SHA-256 digests. Espressif archives are from
`esp-develop-9.2.2-20260417` and their archive and executable digests are
pinned. The Linux runtime includes a checksum-pinned libslirp dependency.
Windows x64 archives are pinned, with live Windows qualification required.

ESP32-S3 uses the pinned generic v1.29.0 image. The deterministic
`src/simulatorFirmware.js` adaptation skips the ADC calibration constructor
and MicroPython board startup flash/NVS initialization, which fail with this
QEMU and firmware combination. The original image and adapted image are both
SHA-256 checked. The adaptation runs only on a temporary emulated flash image.
ADC calibration, physical flash and NVS are unavailable on this target.

No physical board, networking fidelity or hardware debugger support is implied
by a successful REPL test.

Run `node test/qualification/simulator-matrix.cjs` to test all qualified
targets with the production launcher. The full qualification invokes this
matrix. Port 4444 must be free and Studio's Python dependencies installed.
Set `MPS_QEMU_TARGET` when running `simulator-live.cjs` to test one target.

The interactive Shell uses the Studio daemon over the loopback simulator
console. Run, Ctrl+C, Stop and reconnect are covered by the live matrix.
Cortex-M firmware polls UART at VM branch boundaries to deliver Ctrl+C.
The reproducible source patch is in `scripts/qemu-boards/console-interrupt.patch`.
Native code that does not return to the VM cannot be interrupted by that poll.

The Pico emulator runs in an isolated Node process and exposes the guest USB
CDC REPL over loopback. The bundled rp2350js 2.0.1 CommonJS build was produced
with esbuild 0.25.12 from `rp2350js/dist/cjs/index.js` using
`--bundle --platform=node --format=cjs`. The bundled code also includes uf2
2.0.0 and Raspberry Pi boot ROM data. Notices are in
`resource/licenses/`. Upstream QEMU archives retain their own notices.

Build each generic Arm firmware in a separate clean disposable MicroPython
checkout at the pinned commit using `scripts/build-qemu-2.9-firmware.py` with
`--target mps2-an386` or `--target mps2-an500` and `--output` pointing to the
desired ELF. The script patches startup in the disposable checkout.
The custom board configurations are in `scripts/qemu-boards`. Record
compiler version and resulting SHA-256 before updating the manifest.

## Persistent virtual filesystem candidate

ESP32 and ESP32-C3 now use a per-workspace, per-target, per-firmware mutable
flash image, outside the extracted runtime. The persistent image is never
silently reseeded. A simulator must own the console and pass a real guest
filesystem capacity and SHA-256 probe before Studio permits guarded file
transfers. Backups and recovery history are isolated by virtual disk;
identical emulated device IDs cannot authorize a restore to a different disk
or to USB hardware. Stopping, changing target or restarting invalidates the
session. The local package stage downloads source libraries on the host,
then uses the normal guarded upload path rather than a second guest socket.
Whole-device downloads use the verified backup/export path.

This is a candidate, not evidence that all targets have working flash.
Pico and Pico 2 now have a candidate NOR flash implementation at the bundled
boot ROM entry points, with board-sized, durable flash images. Host tests
exercise both actual emulator ROM tables, program/erase rules and reopen.
Live guest acceptance is still required. The Cortex-M3/M4/M7 and ESP32-S3
UART NOR candidate uses a separate emulated 4 MiB block peripheral on UART1,
with LittleFS mounted by frozen MicroPython startup code. UART0 remains the
console. The guest owns filesystem metadata and file operations; the host
only handles bounded, durable NOR reads, programs, erases and syncs. Blank
media can be formatted, but a damaged nonblank disk is never reformatted.
Cortex-M virtual disks omit LittleFS modification timestamps because the
QEMU port does not expose a wall-clock RTC.
ESP32-S3 physical SPI flash calibration and NVS remain unsupported by the
candidate; UART1 is reserved for the virtual flash on these four targets.

The candidate source and build recipe are not a qualification result. Until
the four firmware images are compiled and the complete live matrix passes,
the production manifest retains the existing firmware and does not enable
UART NOR. The candidate manifest generator pins the exact build outputs; it
does not change the remote production manifest. The branch-only candidate
workflow builds the four images and runs all eight live VFS targets and
the full qualification on Linux and Windows.

For ESP32, ESP32-C3, Pico and Pico 2, the opt-in live acceptance gate
`MPS_QUALIFY_VFS=1` extends `simulator-live.cjs` with actual guest write,
capacity, import after restart, deletion, protected upload/readback,
backup, rename and restore checks. Run on both Linux and Windows with the
pinned assets. A failure is a VFS release blocker. Mock host tests alone
do not qualify a virtual filesystem.
