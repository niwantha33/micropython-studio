# MicroPython Studio 3.0 — QEMU Virtual Hardware Lab

Development feature, not released. The shipped manifest disables QEMU and
separately disables the debug lab until the exact QEMU/firmware tuple is
qualified. No binary or firmware is downloaded by the lab when disabled.
No physical board is touched.

## Architecture

    VS Code Virtual Hardware Lab            VS Code Run and Debug
    LED display / registers / memory       QEMU CPU adapter (instruction level)
                    │                                  │
                    └──── single owned QemuDebugLab ────┘
                         │                   │
                 QMP (loopback)         GDB RSP (loopback)
                 LED/RAM/CPU state      pause/resume/step/breakpoint
                         └───────── QEMU AN385 / Cortex-M3
                                     REPL TCP 4444

A cryptographically random QEMU instance name is checked through QMP before
the GDB connection is opened. Both debug endpoints are ephemeral loopback
ports; the existing REPL endpoint is checked before launch. No raw QMP/GDB
command entry or arbitrary register/memory writes are exposed. The VM starts
halted for the initial debugger handshake, then boots so the REPL is usable.
Pause from the panel or attach the separate CPU debugger. The panel becomes
read-only while the VS Code CPU debugger owns the execution controls.

## First component: LED

The AN385 FPGAIO LED0 register is at 0x40028000. Bits 0 and 1 control the
two modelled board LEDs. The panel samples the actual QEMU MMIO word at
most four times per second, including while the guest runs. Samples are
not cycle-accurate; pulses between samples can be missed. Loss of connection
invalidates the sample instead of displaying stale state as live.

On a qualified compatible MicroPython build that exposes machine.mem32:

```python
import machine
import time

LED0 = 0x40028000
while True:
    machine.mem32[LED0] = 1
    time.sleep_ms(500)
    machine.mem32[LED0] = 0
    time.sleep_ms(500)
```

This writes the *guest* register, not the host or a physical MCU. It is
specific to the MPS2-AN385 machine, not a Pico/ESP32 pin mapping. The example
must be qualified with the actual firmware; some ports may omit machine.mem32.

## Debugging

- Command Palette: MicroPython: Open Virtual Hardware Lab.
- Pause / Continue / Step instruction. Address breakpoints accept an even
  Thumb address within the four allowlisted AN385 RAM ranges.
- Halted register view displays R0–R15 (SP, LR, PC) and xPSR; no invented
  values are displayed if QEMU returns an incomplete CPU context.
- Read-only RAM inspector: 32 bytes in panel, up to 128 bytes per DAP request.
- Run and Debug: QEMU CPU Debug — Virtual Hardware Lab (attach).
- Python source breakpoints, locals, VM stack frames and Python stepping
  are **not supported by this CPU adapter**. Those require a qualified
  debugger-enabled MicroPython firmware and its independent VM protocol.
- No arbitrary SVD file import, real board access, peripheral writes,
  watchpoints, symbol/source mapping or timing guarantee in this milestone.

## Provenance

- QEMU official GDB documentation: https://www.qemu.org/docs/master/system/gdb.html
- QEMU MPS2 machine memory map and FPGAIO mapping:
  https://github.com/qemu/qemu/blob/master/hw/arm/mps2.c
- FPGAIO LED implementation:
  https://github.com/qemu/qemu/blob/master/hw/misc/mps2-fpgaio.c

Only a tiny hand-authored read-only peripheral description is included;
there are no third-party SVD files or copied peripheral definitions.

## Qualification gates

| Gate | Required evidence |
| --- | --- |
| QLAB-01 | Source unit tests for address policy, CPU/MEM parsing, malformed protocol, identity, timeout and cancellation. |
| QLAB-02 | Loopback mock QMP/GDB integration, breakpoint lifecycle, live LED changes and disconnect. |
| QLAB-03 | Real pinned QEMU binary + pinned AN385 ELF on all supported platforms; record digest, version and startup/stop evidence. |
| QLAB-04 | Prove guest writes drive LED and register values; test pause/resume/step and breakpoints against real CPU. |
| QLAB-05 | VS Code desktop UI, DAP integration, upgrade, existing simulator and MCU regressions. |
| QLAB-06 | Independently qualify debugger-enabled MicroPython VM firmware before adding Python source/debugger capabilities. |

QLAB-03 through QLAB-06 are required before publication of corresponding
capabilities. Do not enable the manifest by hand to bypass this process.
The existing physical-MCU SVD baseline is a separate engineering track.

### Isolated real-QEMU candidate command

Once the owner has an approved-to-test local QEMU executable and AN385
MicroPython ELF, run the following. The candidate JSON must contain their
exact SHA-256 values and the declared AN385 protocol. This does not change
the shipped manifest or enable the lab. Run separately for each platform.

```text
node test/qualification/qemu-lab.cjs <qemu executable> <AN385 firmware ELF> <candidate manifest.json> --confirm-isolated-candidate
```

The command verifies hashes, starts only a local isolated QEMU guest, steps
the CPU, checks instruction breakpoint registration, enters the actual raw
REPL, writes LED bits in the guest, reads back the FPGAIO register through
QMP, inspects RAM, and confirms process termination. It must report explicit
PASS/FAIL. Breakpoint hit qualification and the desktop acceptance matrix
are still separate gates. To enable the shipped debugLab manifest after
qualification, its firmwareSha256 and executables[platform] must match the
pinned firmware and QEMU executable hashes, not merely enabled=true.

### Python source-debug candidate

A separate QEMU-only firmware candidate is developed in
[MicroPython live debugger PR #37](https://github.com/niwantha33/micropython_live_debugger/pull/37).
It uses native VM line tracing with compiler-mapped local variables, not the
CPU program counter. The new **QEMU Python Debug — Virtual Hardware Lab**
launch configuration runs a saved single Python file with breakpoint
verification, line stepping, read-only locals/globals and a call stack.
The guest's second UART is isolated from its ordinary REPL. CPU control is
locked while a Python debug session holds the lab, but LED sampling remains
available. Imported files, native/ASM, expression evaluation and writes are
not supported by this candidate. A guest that cannot respond must be stopped
as a process.

The manifest's separate sourceDebug gate requires the exact approved AN385
firmware/executable SHA-256 tuple. It remains false until the real firmware
and supported platform/desktop end-to-end qualification passes. No physical
debug firmware or CDC behaviour is changed.
