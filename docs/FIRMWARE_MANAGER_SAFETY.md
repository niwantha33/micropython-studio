# Firmware Manager — development safety policy

**Not release qualified.** Managed installation remains unavailable until the exact
artifact can be bound to physical bootloader identity, verified writes and runtime
receipt. This document describes the draft FW-01 through FW-08 increments.

| Channel | Operation | Evidence |
| --- | --- | --- |
| Standard MicroPython stable | Download only | mpflash selection; not independently digest-verified |
| Approved debugger | Download only | Pinned Pico W v2.6.0 SHA-256 plus strict RP2040 UF2 preflight |
| Experimental debugger | Documentation only | No automated binary download or write |
| Expert standard | Legacy delegated mpflash write | USB/runtime selection guards; no exact image guarantee |
| Expert ESP | Single binary only | Chip header/boot offset checks; not full board or layout proof |

Use **MicroPython: Firmware Manager**. Existing download command IDs remain for
compatibility. A successful process exit is not proof of installed firmware.
Never record an unverified version as installed.

## Binary preflight limits

- RP2040 Pico/Pico W share a UF2 family ID; Pico 2/Pico 2 W also share the
  secure ARM family ID. Board and channel identity must come from a trusted
  exact-image record, never a filename or MCU family alone.
- Strict UF2 profile accepts ordinary 256-byte flash blocks with one family
  ID, complete unique block indices and nonoverlapping addresses within the
  board flash size. Other UF2 flags, partition formats and RISC-V images are
  intentionally unsupported pending separately qualified profiles.
- Expert ESP simple mode checks the first ESP-IDF bootloader header and its
  chip ID, accepts standard offsets only for ESP32/S2/S3/C3, and stages a
  private host copy for the writer. This does not establish actual chip
  identity, application integrity, actual flash capacity, module variant,
  partition layout or image channel.
- Advanced multi-file ESP writes and other chip profiles are blocked pending
  explicit qualified manifests. Follow board publisher recovery instructions.
  Erase remains a separate destructive expert action.
- No firmware has been promoted; no debugger image is automatically flashed.

## Qualification required

Run `npm run qualify` and the installed desktop workflow on Windows/Linux.
Test actual Pico W release download, corrupt/truncated images, wrong family,
same-family wrong board, wrong ESP chip/offset, multiple connected boards,
bootloader handoff, cancellation, disconnect, file preservation and rollback.
Pin standard release assets and provision a signing trust root before managed
writes. Physical acceptance is required per exact board, firmware and variant.

References: [UF2 format](https://github.com/microsoft/uf2),
[Pico SDK family constants](https://github.com/raspberrypi/pico-sdk/blob/master/src/common/boot_uf2_headers/include/boot/uf2.h),
[ESP image header](https://docs.espressif.com/projects/esptool/en/latest/esp32s3/advanced-topics/firmware-image-format.html).

## FW-06 runtime observations

- Standard expert flashing is currently limited to the four exact Pico runtime profiles. An idle MicroPython REPL, stable USB identity and same hashed MCU UID before/after are required. Requested numeric version must match, and observed debugger markers reject standard mode. A `stable` alias is not an exact version pin. Absence of markers is not proof of standard firmware. Port/USB identity changes fail closed; no automatic port substitution.
- ESP expert simple write: require USB serial/location and idle readable MicroPython runtime, chip-matched `flash_id`, staged SHA-256 snapshot, `write_flash`, separate `verify_flash`, then same USB interface and same hashed MCU UID. Readback compares the selected local image, not a publisher-approved release. Blank-board recovery is outside this path. Cancellation or any failed stage after write marks device state unknown. Erase remains destructive and separate.
- Inspect installed Pico debugger firmware: read loaded pump metadata, compare protocol 5 and build `2026-10-07-rta-viewer-v5`. This is not a debugger CDC handshake, scope/step qualification, frozen-module attestation, or exact image identification. No firmware installed. Raw REPL may interrupt execution, even with mpremote `resume`.
- A local extension-host lease serializes these firmware operations; it is not an operating-system port lock or protection against concurrent external programs or all Studio connection paths.
- Logs are observations only. No verified installed-version metadata is persisted. Pico readback, managed signed/pinned standard artifacts, bootloader correlation, retries across USB re-enumeration, recovery and physical qualification remain release gates.


## FW-07 backup, preservation and recovery

- Before any Pico expert standard write, ESP expert write or ESP erase, Studio
  requires an idle readable MicroPython runtime, same MCU/USB identity, and two
  matching recursive snapshots of the mounted root filesystem. The raw REPL
  may interrupt code; concurrent device activity is unsupported. The snapshot
  includes regular binary/text files and directories, including empty files.
- Limits: 4 MiB total file data, 512 entries, directory depth 12, conservative
  portable ASCII paths; unknown file types, unsafe paths and case collisions
  block the operation rather than skip entries. Non-filesystem flash data,
  ESP NVS, unmounted volumes, timestamps and permissions are not included.
  Two matching reads detect ordinary concurrent changes, not atomicity or
  malicious firmware. External writes remain possible.
- Backups are local, unencrypted JSON under extension global storage
  `firmware-backups/fw-*/backup.json`. They can include passwords, tokens
  and other device secrets. Do not share or commit them. File permissions are
  best effort, OS-dependent. No automatic pruning; manually export or remove
  records when no longer needed. A failed backup or journal write prevents
  destructive operations. Per-file SHA-256, snapshot and metadata digests,
  and host readback detect accidental corruption, not malicious replacement.
- Recovery journal files: `write-started.json` (intent before invoking writer),
  `write-observed.json` (command/runtime observations), and when possible
  `write-unknown.json` (failure after invoking writer). A started record without
  a final observation must be treated as unknown; unknown takes precedence.
  No guarantee of durability after host or device power loss.
- After successful Pico/ESP write and runtime check, Studio compares the
  readable filesystem against the original snapshot, writes
  `filesystem-after.json`, and warns about missing/changed/added paths.
  Erase intentionally destroys the filesystem and does not attempt a
  post-erase runtime probe.
- **Firmware Manager → Recover files from firmware backup**: select backup.json,
  validate all digests and export into a newly created local folder, with
  verified file readback. No existing host files are overwritten. An export
  failure may leave a partial recovery folder. Inspect the recorded original
  board/MCU and manually restore compatible files; do not blindly restore
  boot.py/main.py or ABI-specific .mpy files. No on-device files are written
  by recovery export.
- This is **filesystem backup, not a backup of the installed firmware image**.
  Automatic reflash/rollback and automatic device restore are deliberately
  unavailable. Recovery of a blank or non-MicroPython target, raw flash
  backup, authenticated prior-image selection and verified restoration
  require additional board-specific implementation and hardware acceptance.


## FW-08 automated firmware qualification

Run `npm run qualify:firmware` from the repository root. This standalone Node
runner requires neither a connected board nor a VS Code download. It executes
the registered firmware tests, including production command handlers with
injected UI, process, network and USB fixtures. It writes a fresh
`reports/qualification/firmware-host.json` report and exits nonzero on failure.
Full and quick qualification both include the firmware job. Reports state
host-mock-only scope, Git revision and dirty state; physical hardware and
desktop qualification are not implied.

Fault coverage includes board/USB swaps, mismatched or corrupt images,
untrusted redirects and interrupted downloads, backup/storage failure,
wrong write/readback results, cancellation, runtime mismatch, filesystem
changes and recovery path collisions. No simulated successful write is
a hardware result. FW-09 must establish actual device behavior and the
remaining exact-image/rollback gates before managed release approval.


## FW-10 exact debugger distribution routing

All debugger download entry points (Start Debug → Download firmware,
debugger panel, command palette and Firmware Manager) use one exact-board
route allowlist. Sole distribution repository:
https://github.com/niwantha33/micropython_live_dbg_firmware

| Board | Approved release | Experimental destination |
| --- | --- | --- |
| Pico | None | TestBuilds/Pico |
| Pico W | v2.6.0 pinned UF2 | TestBuilds/Picow |
| Pico 2 | None | TestBuilds/Pico2 |
| Pico 2 W | None | TestBuilds/Pico2w |
| ESP32-S3 | None | v2.6.0-esp32s3-preview instructions or TestBuilds/ESP32S3 |
| ESP32-S2/C3 | None | No debugger download |

Weekly candidate directories are browse-only, not automatically downloaded
or flashed. Check LATEST.json and VERSION.txt against the selected exact board
and checksum. The December 7, 2026 distribution LATEST.json identifies all
five candidate paths and marks all five hardware_validated=false. Pico W
approved version, source commit, digest, binary name and page are checked
against the one-time release workflow. A catalog mismatch blocks navigation.
Normal MicroPython downloads open exact official micropython.org board pages and are separate from the debugger distribution. Do not use the development source repository as a download
destination. Release asset availability/actual bytes and installed desktop
workflow must still be verified; this navigation audit is not physical
firmware qualification.

## REL-04 release policy (supersedes expert write paths above)

For 2.8.0, built-in Pico and ESP firmware writes and ESP full-chip erase are disabled at both command entry and mutation boundaries. There is no customer-accessible override. Safe download, experimental documentation, runtime inspection and host backup recovery export remain available. Developer-only qualification fixtures may inject a mock policy; the shipped extension cannot enable destructive operations. Re-enable only with reviewed source changes and FW-09 acceptance.

## REL-06A security change

MPFlash is no longer installed or used by the public download/inspection paths: CI reported an unfixed DiskCache advisory in its dependency graph. Standard MicroPython uses the official board-specific browser page (manual stable firmware selection and download); the pinned verified Pico W debugger download still uses the dedicated firmware repository. Pico inspection uses USB inventory, an explicitly selected REPL interface and exact board, then checks runtime identity. Existing MPFlash/DiskCache environments must be preserved and renamed before setup creates a clean environment. Developer fault-injection fixtures retain the blocked legacy writer for regression testing only. No automatic flash is enabled.


## Owner-authorized main ESP tool restoration (FW-09 pending)

The existing manual ESP Flash Download Tool is available in main/local VSIX builds for ESP32, S2, S3 and C3. START and Erase require explicit consent and stable USB identity. The user may explicitly choose flashing or erasing without a backup, including a blank board; the bootloader path does not probe MicroPython. If the user chooses backup first, the previous verified filesystem backup, journal and runtime checks remain mandatory and failure blocks the operation. START validates the image header and offset, stages the image, checks the chip with esptool 5, writes using write-flash with flash-size keep and independently runs verify-flash. Runtime and exact image approval are not implied by readback. No automatic full erase, unsupported multi-file writes or Pico writer activation. The public download-only release gate rejects a VSIX with the ESP expert policy enabled until FW-09 is reviewed. Host mocks do not prove physical qualification.
