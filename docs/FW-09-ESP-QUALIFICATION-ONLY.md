# FW-09 — ESP hardware qualification only

This branch is not a release candidate. Do not merge or publish it. VSIX packaging is intentionally blocked. The regular installed extension and Pico write policy stay locked.

Run on a dedicated test board only:
1. Use a clean separate Git worktree of this branch, run npm ci, then open it using code --extensionDevelopmentPath=<absolute worktree path> in an Extension Development Host. Open the existing MicroPython project there, not in the normal extension host.
2. Disconnect Studio Shell/debugger and all other serial tools. Confirm the actual USB port and exact chip (do not assume COM16 or COM29). The board must have a readable idle MicroPython REPL and stable USB serial/location. Some USB-UART adapters cannot meet the identity guard.
3. Select the exact board-matched BIN and publisher offset. Simple mode only. Verify the publisher SHA-256 independently. START uses backup, chip probe, write, verify and runtime identity checks. Keep the local backup private.
4. Test wrong-chip/offset and cancellation without writing. Verify a successful write and file preservation on a dedicated board. Record board, transport, binary SHA-256, commit and observations privately.
5. Erase is a separate destructive qualification on a dedicated board. It removes firmware and files. The tool requires a readable runtime before writes and cannot restore a blank target. Have an independently verified bootloader recovery procedure before using Erase. Do not erase first when testing normal START.
6. Run npm run qualify:firmware for host coverage. Physical FW-09 is not passed until actual hardware evidence is reviewed. Keep all qualification changes off main.
