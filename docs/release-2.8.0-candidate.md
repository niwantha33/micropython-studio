# MicroPython Studio 2.8.0 release candidate

Status: **UNQUALIFIED / DO NOT PUBLISH** until the gates below have evidence for the candidate commit. The package version is prepared as 2.8.0; no tag, GitHub release, marketplace publication or firmware promotion is created by this PR. The owner decides when to release.

## Integration
PR #114 was merged into the UI branch rather than main. Main at ffaf4fc90c92acbce3da772e9f6b04b08708fa59 still had the registry mismatch that failed the Lint & Unit Test job (149326053754). The candidate incorporates the complete #114 tree and aligns main ancestry. Project and simulator host safety tests are now registered. Project tests exercise the production scaffold with isolated offline services and a temporary directory; simulator tests exercise manifest rejection and exact artifact hashing without downloading or executing QEMU. These do not establish bytecode/flowchart tool execution, interactive wizard behavior or actual emulation. HW stays explicitly NOT COVERED in the host registry.

## Release gates (all pending until evidence exists)
| Gate | Required evidence | Status |
|---|---|---|
| G1 source/inventory | Clean candidate revision, exact manifest/catalog/test registry, all audit checks | Pending |
| G2 automated qualification | CI lint, full npm run qualify, all registered extension-host commands, report.json and index.html, serial simulation jobs | Pending |
| G3 package | CI VSIX artifact, SHA-256, install into clean Windows VS Code, confirm build identity and upgrade from 2.7.1 | Pending |
| G4 installed desktop | Project creation/cancel, all feature headings/search, compact/full, connection indicator, file diff, syntax, sync, backup restore and real drag/drop | Pending |
| G5 physical USB | Dedicated Pico 2 W and ESP32-S3, correct REPL/debug ports, existing sandbox qualification plus guarded FM acceptance below | Pending |
| G6 release approval | Review limitations, owner approval, tag only the qualified main commit; existing CI publication gate | Pending |

## Commands on a clean candidate checkout
    npm ci
    npm run audit:features
    npm run qualify:quick
    npm run qualify
    npx --no-install vsce package --no-yarn

If vsce is not installed, use the CI-produced VSIX or install a reviewed version of @vscode/vsce. Review the qualification report and actual CI conclusions; never treat mere inventory coverage as a pass. Use npm run sandbox with a dedicated board and owner-selected profile; do not auto-flash production devices.

## New guarded file acceptance (run for each dedicated board)
- Create a unique test folder and text fixture; never use boot.py or main.py for destructive testing. Use safe upload, direct editor save, local save, compare, opt-in sync and download copies. Verify exact bytes after every operation.
- Change target externally, confirm guarded save blocks, verify original and local edits remain. Restore a selected host backup to the same device; wrong-board attempt must block.
- Test cancellation, disconnect, full backup history, invalid UTF-8 and 8 KiB boundaries; inspect ambiguous outcomes before retrying. Confirm no reset or unsolicited execution.
- Check status states, debug/run exclusion, both drag directions, no overwrite of local destination. Clean only the unique fixture directory after inspection.
- Record board, firmware, source commit, extension version, timestamps, results and observed recovery artifacts. Existing sandbox backend pass is not evidence for new extension-host FM paths.

## Remaining limitations
No approved simulator assets, physical qualification pending, no exact MicroPython compiler checks, no automatic wireless liveness, legacy transfers outside guarded backup history. No new hardware or firmware support claims.
