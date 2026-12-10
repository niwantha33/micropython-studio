# FM-01 / FM-02 — File manager and live editing (development candidate)

## Usage

- MicroPython Studio activity bar → Feature Menu → Project & Files → Open File Manager. The local Explorer and existing Device Files tree remain the two file-management panes.
- Open Shell on the selected MicroPython USB REPL, stop running code/debugging, refresh the Device Files tree, then right-click a text file → Edit Device File (USB). Click normally to preview using the original command. Save with Ctrl+S, and approve the explicit write prompt.
- The editor is a virtual document tied to the selected project, connection generation and board identity. It is not a local file. Save writes only this existing file, not the entire project. No reset or execution is requested. Raw REPL access can interrupt running firmware; confirm the board is idle.
- An external change blocks save. Keep the unsaved editor text (copy to a local file if necessary), close/reopen the device copy, compare manually. A disconnected or changed session cannot write from old editors.
- If the save result is uncertain, do not retry blindly. Inspect the target and the reported sibling .mps-*.bak and .mps-*.tmp files. The original is renamed to a backup only after staging is verified. Replacement is verified before removing the backup. Power loss or filesystem errors can leave recovery files; this is not a power-loss-atomic filesystem transaction.

## Feature visibility audit

All 46 manifest-contributed commands map exactly once to five Feature Menu headings. Context-dependent actions are linked to their appropriate Explorer context rather than invoked without a file/folder. Existing command palette, Explorer, Debug and welcome entries remain intact. The previously internal transport selection and WebREPL commands are now publicly contributed; runCodeSnippet remains an AI-internal argument-taking command. The MCU runtime dispatcher is context-only and opens Debug rather than silently invoking without an argument. Other internal command references and non-command webview controls need GUI qualification before claiming full discoverability. A manifest coverage test enforces exact membership, not correctness of every handler or live GUI operation.

### Project & Files

- setupEnvironment
- createNewProject
- openExistingProjectFolder
- openFileManager
- refreshDeviceFiles
- editDeviceFile
- readDeviceFile — device context
- newDeviceFolder
- renameDeviceFile — device context
- deleteDeviceFile — device context
- deleteDeviceFolder — device context
- uploadFileToDevice
- uploadFolderToDevice — local context
- uploadToDeviceFolder
- uploadProjectToDevice
- downloadFromDevice
- verifyDeviceMain

### Device & Firmware

- refreshMcuFolder
- updateDevicePort
- openShell
- openWebReplTerminal
- openDeviceDashboard
- openMcuConfig
- refreshMcuSidebar
- hardResetDevice
- flashFirmware
- downloadFirmware

### Run & Simulation

- chooseRunTarget
- chooseRunPort
- mountMainFolder
- runThisScriptOnMcuConsole
- stopRun
- startSimulator
- stopSimulator

### Debug & Runtime

- startDebug
- configureNativeDebug
- configureDebugAdapter
- flashDebugFirmware
- showDebuggerDetails
- openLegacyDebugPanel
- openMcuRuntimeTool — runtime context
- openMemoryAnalyzer

### Tools & AI

- installPackage
- compileToBytecode
- generateFlowchart
- enterAiAssistance

## Scope and qualification

FM-01 reuses local Explorer, existing device tree and file transfer commands. FM-02 supports explicitly opened existing UTF-8 text files up to 8 KiB over an already connected idle USB MicroPython REPL. No remote creation, folder mounting, Wi-Fi/CircuitPython live writes, background polling, automatic syncing, general diff UI or binary editing in this phase. Existing transfer and preview workflows are unchanged. Hardware and GUI qualification are required; a mocked acknowledgement is not hardware evidence. Check Pico/Pico 2 W and ESP32-S3: nested and empty file, normal save and readback, external edit conflict, disconnect and board replacement, running-script/debug block, low storage and interrupted save recovery, and all heading actions. Run npm run qualify before merge.
