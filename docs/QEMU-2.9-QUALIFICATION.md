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
