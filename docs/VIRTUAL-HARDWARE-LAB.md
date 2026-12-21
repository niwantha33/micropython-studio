# MicroPython Studio Virtual Hardware Lab

Version 3 development track. LED only for milestone 1. Keep independent of the 2.8.x bug-fix release and do not change release metadata or simulator artifact verification.

| ID | Scope | Acceptance |
| --- | --- | --- |
| VHL-01 | Modern, responsive, accessible circuit panel | Command opens a single editor, keyboard-operable Low/High preview, theme-aware controls |
| VHL-02 | Reusable hardware state and source contract | Explicit preview/live distinction and session-scoped updates; unknown state until observed |
| VHL-03 | MPS2 AN385 LED telemetry adapter | Decode host QEMU FPGAIO LED writes/reset, bounded buffering, ignore unrelated records |
| VHL-04 | Verified QEMU integration | Pin firmware and executable, qualify log backend and trace format, bind decoder exclusively to the per-child host trace stream; close it on stop/exit |
| VHL-05 | End-to-end LED qualification | Firmware-controlled LED blinks, reset and stop clear state, rapid restart rejects old telemetry, no hardware required |

VHL-01–03 are the initial implementation. VHL-04–05 are not complete. The shipped simulator manifest explicitly disables runtime; the panel therefore opens in preview only and does not claim to execute firmware. The trace decoder is currently not connected to the simulator process.

## Architecture

```
Qualified QEMU machine (future)
  FPGAIO LED0 register
      -> dedicated host trace stream
      -> per-child bounded trace decoder
      -> session-scoped hardware model
      -> VS Code webview (read-only in live mode)
Manual preview input -> model (preview mode only)
```

The existing simulator targets `mps2-an385`, not an RP2040/Pico. The initial component is a green MPS2 USERLED0 controlled by FPGAIO LED0 at 0x40028000, bit zero. Do not represent it as GP15 or a physical GPIO pin. QEMU source references: [MPS2 board](https://github.com/qemu/qemu/blob/master/hw/arm/mps2.c), [FPGAIO](https://github.com/qemu/qemu/blob/master/hw/misc/mps2-fpgaio.c), [trace events](https://github.com/qemu/qemu/blob/master/hw/misc/trace-events). Confirm these against the exact approved binary before enabling live mode.

Next integration should keep trace messages separate from guest serial and normal console output. Do not derive state from arbitrary Python print statements. Require initial reset/sample evidence; keep unknown if missing. Scope the decoder and its token to the child process and invalidate them before stop or replacement. Do not weaken SHA-256 checks or expose a remote monitor. Do not open or interact with real MCU ports.

Open through the Command Palette: **MicroPython: Virtual Hardware Lab** or the Run & Simulation feature group. The preview changes the component visually without running any code.

Future components are out of scope until the LED is qualified. Extend the source/device contract and board capability mapping rather than adding special cases to the webview.
