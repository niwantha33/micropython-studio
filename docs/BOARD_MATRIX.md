# Board support matrix — single source of truth

Status as of the `develop/3.0` branch. `main` stays at **2.8.1** (maintainer
hardware-tested, working) until the 3.0 release decision. Nothing here is a
release announcement.

Labels mean exactly this:

- **Proven** — release-ready debugger firmware, hardware-tested, hash recorded.
- **Hardware-exercised** — workflow ran on real hardware; firmware candidate
  is still test-only.
- **Preview / test-only** — exists for testing; not release-approved.
- **Unavailable** — no debugger firmware; run/files tools only where stated.

| Board | Everyday use (REPL / run / files) | Live debugger | Label |
|---|---|---|---|
| Raspberry Pi Pico W | Yes | Approved v2.6.0 debugger UF2 | Proven |
| Raspberry Pi Pico 2 W | Yes | Workflow hardware-exercised; candidates test-only | Hardware-exercised |
| Raspberry Pi Pico | Yes | Board-specific test builds only | Preview / test-only |
| Raspberry Pi Pico 2 | Yes | Board-specific test builds only | Preview / test-only |
| ESP32-S3 | USB serial tools | Preview builds; qualification pending | Preview / test-only |
| ESP32-C3 | USB serial tools | Pinned 4 MB shared-serial preview; no released dual-transport firmware | Preview / test-only |
| ESP32 (classic) | USB serial tools | No debugger firmware | Unavailable |
| ESP32-S2 | USB serial tools | No debugger firmware | Unavailable |
| ESP32-C6 | Standard firmware download route | No debugger firmware | Unavailable |
| CircuitPython boards | CIRCUITPY drive, libraries, Web Workflow where supported | Limited; not the MicroPython native debugger | Limited |
| Digi XBee | Device-dependent project/library tools | Device-dependent | Device-dependent |

Rules for keeping this honest:

- README and the board-support web page must match this table. If they
  disagree, this file wins and the other page is a bug.
- A board moves up a label only with recorded hardware evidence: exact
  firmware hash, exact extension commit, and the test result.
- Pico family is proven first for 3.0; every listed board gets either a
  proof pass or an honest label above before release.
