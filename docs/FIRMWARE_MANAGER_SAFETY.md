# Firmware Manager — development safety policy

**Not release qualified.** Managed installation remains unavailable until the exact
artifact can be bound to physical bootloader identity, verified writes and runtime
receipt. This document describes the draft FW-01 through FW-06 increments.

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
