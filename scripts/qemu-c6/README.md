# Native ESP32-C6 simulator candidate

The existing C3 QEMU archive does not implement C6. This directory builds a
separate native backend from Espressif QEMU revision
`093b0c343e5457f16ead57d89cf2a75361cf3acf` with a GPL-compatible patch.
The official ESP32_GENERIC_C6 MicroPython 1.29.0 binary runs unchanged;
the patch models grounded one-shot ADC conversion for boot calibration,
fixes the SPI flash DIO mode phase and uses C6-specific UART FIFO and RX
timeout registers. No host filesystem substitution or C3 guest is used.

The Linux x64 candidate passed a real cold boot, actual raw REPL identity,
native LittleFS capacity and write, production daemon protected upload
to root and /lib, verified snapshot and readback, rename, restore, delete,
real official logging installation and import, persistent import after
restart, stale-run exclusion, shell input/interrupt/reconnect, backend
Run, and immediate Stop. The existing C3 and Pico 2 also passed upload, logging,
persistence, and lifecycle acceptance. These runs were seeded from
checksum-verified local archives; public cold download was not exercised.

The candidate workflow builds and runs those gates independently on Linux
and Windows x64. Its output is an Actions artifact, not a release.
The shipped manifest remains **candidate** until both platforms pass and
the exact artifact archives, checksums, complete corresponding source and
dependency license obligations have been reviewed and distributed at a
stable approved HTTPS release URL. In particular the test manifest is
temporary and its URL is not published. Do not copy that manifest into
a production VSIX. C3 uses its original backend and assets.

No Wi-Fi, Bluetooth, 802.15.4, analog accuracy or firmware source-level
debugger qualification is implied by the filesystem and lifecycle results.

## Local acceptance

With the host dependencies from the workflow installed, run
`bash scripts/qemu-c6/build.sh /absolute/path/to/empty/candidate-dir`.
Download the firmware from the pinned manifest URL as
`ESP32_GENERIC_C6.bin` into that directory. Set `MPS_QEMU_TARGET=esp32c6`,
`MPS_SIMULATOR_ASSETS` to that directory, `MPS_ESP_C6_QUALIFY_ARCHIVE` to
its ZIP, and `MPS_QUALIFY_PYTHON` to Python with mpremote and pyserial.
Run `node test/qualification/simulator-live.cjs /absolute/path/to/candidate-manifest.json`.
The installer and launcher independently verify the exact asset bytes.
