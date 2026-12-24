/**
 * extension.js
 * Main entry point for MicroPython Studio VS Code extension
 * @license MIT
 * @version 2.0
 * @author  Niwantha Meepage
 */

const vscode = require('vscode');
const { execFile, spawn, beginUse } = require('./environmentUse');
const path = require('path');
const fs = require('fs'); // Added fs import
const wsQueue = require('./wsQueue');
const runLifecycle = require('./runLifecycle');
const { setupVirtualEnv, getConfiguredPythonPath } = require('./setupEnv');
const { findPythonCommand } = require('./pythonCommand');
const { createNewProject } = require('./createNewProject');
const { getValidDevicePort, findProjectRoot } = require('./refreshSettings');
const { isSavedUsbPort } = require('./devicePortSelection');
const { getVenvPythonPathFolder, getVenvPythonPath, getVenvToolPath, getConfigValue, updateCfgComponent, redactDevicePort } = require('./commonFxn');
const { DeviceFileExplorerProvider, readDeviceFile, deleteDeviceFile, deleteDeviceFolder, renameDeviceFile, uploadToDeviceFolder, newDeviceFolder } = require('./deviceFileExplorer');
const { openPackageManager, openCircuitPythonPackageManager } = require('./packageManager');
const { downloadFirmware } = require('./flashFirmware');
const { BLOCKED_MESSAGE } = require('./firmwareReleasePolicy');
const { openDeviceDashboard } = require('./deviceDashboard');
const { openDeviceTerminal } = require('./deviceTerminal');
const connectionManager = require('./connectionManager');
const { findCircuitPyDrive, readCircuitPyBootInfo, copyToCircuitPyDrive, syncFromCircuitPyDrive } = require('./circuitpyDrive');
const { getConnectedDevices } = require('./runCommand');
const { initializeSecretStorage, getDeviceSecret } = require('./deviceSecrets');
const { AiAssistanceProvider } = require('./aiAssistance');
const { startDebugger, showDebuggerDetails } = require('./mpyDebugger');
const { registerNativeDebugger } = require('./nativeDebugger');
const { resolveReplPort } = require('./debugProjectConfig');
const { configureDebugPort, readDebugPortSelection } = require('./debugPortConfiguration');
const { chooseDebugAdapter, findPotentialDebugPorts, isEsp32C3Board, discoverDebugAdapters, classifyAdapter, adapterFingerprint } = require('./debugAdapterConfig');
const { MemoryAnalyzer } = require('./memoryAnalyzer');
const { registerMcuSidebar } = require('./mcuSidebar');
const { comparePythonSource, isInsideProject } = require('./deviceSourceCheck');
const { samePort } = require('./devicePortSelection');
const { fileRemotePath, folderRemotePath, countLocalUploadFiles } = require('./deviceUploadPaths');
const { createDeviceOperation } = require('./deviceOperationLog');
const { openWebReplTerminal } = require('./webreplBridge.js');
const { startSimulator, stopSimulator, simulatorState } = require('./simulator');
const virtualFiles = require('./simulatorFileSession');
const { registerSimulatorBoardView } = require('./simulatorBoardView');
const { TARGETS, DEFAULT_TARGET, getTarget, isTargetEnabled } = require('./simulatorTargets');

// Firmware downloads are now deliberate browser actions to board-specific CI artifacts.
// Never automatically flash an unvalidated debugger firmware or overwrite device files.

// ─── Global State ────────────────────────────────────────────────────────────

let outputChannel = require('./studioOutput').getStudioOutputChannel();

let gMpremoteTerminal = null;
let releaseMpremoteTerminal = null;
let gRemoteDevicePort = null;
let gDeviceCodeDir = null;
let gDeviceConfigPath = null;
let gDeviceFirmware = 'MicroPython'; // 'MicroPython' | 'CircuitPython'
let currentTarget = 'MCU';

// ─── Status Bar Items (stored for cleanup) ───────────────────────────────────

let deviceStatusBarItem = null;
let deviceFileExplorer = null;
let deviceFileTreeView = null;
let simulatorButton = null;
let debugAdapterStatusBarItem = null;
let debugAdapterStatusGeneration = 0;
const promptedDebugProjects = new Set();


/**
 * The only device.cfg to edit is the one refresh actually found. The code
 * directory can be nested: path.dirname(deviceCodeDir) is not necessarily
 * the project root. Resolve once and share across all port controls.
 */
async function getActiveDeviceConfigPath() {
    if (gDeviceConfigPath) return gDeviceConfigPath;
    const candidates = [
        gDeviceCodeDir,
        vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
    ];
    for (const directory of candidates) {
        if (!directory) continue;
        const root = await findProjectRoot(directory);
        if (root) {
            gDeviceConfigPath = path.join(root, 'device.cfg');
            return gDeviceConfigPath;
        }
    }
    throw new Error('Cannot save device port: no project device.cfg found. Refresh the project folder first.');
}

/** Save before changing the UI, so a failed write cannot claim success. */
async function saveSelectedDevicePort(port) {
    if (simulatorState() !== 'idle') throw new Error('Stop the simulator before selecting a physical device.');
    if (/^tcp:/i.test(String(port || '').trim())) throw new Error('Start Simulator to select its temporary port.');
    const configPath = await getActiveDeviceConfigPath();
    if (typeof port !== 'string' || !port.trim()) throw new Error('Choose a valid device port.');
    const selected = port.trim();
    if (/^wss?:/i.test(selected)) {
        // Keep WebREPL credentials exclusively in SecretStorage.
        await updateCfgComponent(configPath, 'device', 'run_transport', 'webrepl');
        return selected;
    }
    await updateCfgComponent(configPath, 'device', 'port', selected);
    await updateCfgComponent(configPath, 'device', 'run_transport', 'usb');
    const devices = await getConnectedDevices();
    const matched = devices.find(device => device.port?.toLowerCase() === selected.toLowerCase());
    if (matched?.vidpid && matched.vidpid !== '0000:0000') {
        // Informational metadata only. Refresh must not use VID:PID to
        // substitute another COM number for this explicitly selected port.
        await updateCfgComponent(configPath, 'device', 'deviceId', matched.vidpid);
    }
    return selected;
}

/** Keep debugger CDC visible separately from the REPL status. */
async function updateDebugAdapterStatusBar() {
    const item = debugAdapterStatusBarItem;
    if (!item) return;
    const generation = ++debugAdapterStatusGeneration;
    const current = () => item === debugAdapterStatusBarItem && generation === debugAdapterStatusGeneration;
    const activeShared = () => connectionManager.sharedSerial && connectionManager.isConnected;
    const render = (text, tooltip) => { if (current()) { item.text = text; item.tooltip = tooltip; } };
    if (activeShared()) {
        render('$(debug-alt) Shared: ' + connectionManager.portName, 'Active shared serial debugger.');
        return;
    }
    let selection, pinned;
    try {
        const cfg = await getActiveDeviceConfigPath();
        const repl = await getConfigValue(cfg, 'device', 'port') || gRemoteDevicePort;
        selection = await readDebugPortSelection(cfg, repl);
        pinned = await getConfigValue(cfg, 'debug', 'adapter_fingerprint') || '';
    } catch (_) { /* No active project yet. */ }
    if (!current() || activeShared()) return;
    const saved = selection?.port;
    if (!saved) {
        render('$(debug-alt) Adapter', 'Click to select a debug port.');
        return;
    }
    const selectedLabel = (selection.shared ? 'Shared: ' : 'Debug: ') + saved;
    // Do not alternate between a ready icon and warning on every USB poll.
    if (!item.text.endsWith(selectedLabel)) {
        render('$(warning) ' + selectedLabel, 'Checking selected port. Firmware is checked at attach.');
    }
    const inventory = await discoverDebugAdapters();
    if (!current() || activeShared()) return;
    const row = inventory.devices.find(d => d && samePort(d.port, saved));
    const kind = classifyAdapter(row);
    const fingerprint = adapterFingerprint(row);
    const ready = inventory.available && kind !== 'excluded' &&
        (selection.shared ? !!row : kind === 'usb' && !!fingerprint && fingerprint === pinned);
    const label = selection.shared ? 'Shared: ' : 'Debug: ';
    render((ready ? '$(debug-alt) ' : '$(warning) ') + label + saved,
        ready ? 'Port detected; firmware handshake still required. Click to configure.' :
            'Selected port missing, changed or unverified. Click to configure; no automatic COM substitution.');
}

/** Suggest a possible dual CDC only after checking both serial and VID:PID. */
async function offerDebugAdapterSetupOnDetection() {
    const configPath = gDeviceConfigPath;
    const replPort = gRemoteDevicePort;
    if (!configPath || !replPort || /^wss?:/i.test(replPort) ||
        gDeviceFirmware !== 'MicroPython' || promptedDebugProjects.has(configPath)) return;
    try {
        if (isEsp32C3Board(await getConfigValue(configPath, 'device', 'mcu'))) return;
        const saved = await getConfigValue(configPath, 'debug', 'adapter_port') ||
            await getConfigValue(configPath, 'debug', 'port');
        if (saved) return;
        const { devices } = await discoverDebugAdapters();
        const matches = findPotentialDebugPorts(replPort, devices);
        if (matches.length !== 1 || !adapterFingerprint(matches[0]) ||
            configPath !== gDeviceConfigPath || replPort !== gRemoteDevicePort) return;
        promptedDebugProjects.add(configPath);
        const action = await vscode.window.showInformationMessage(
            'Possible debug port ' + matches[0].port + ' found. Check it now?',
            'Configure Adapter', 'Later'
        );
        if (action !== 'Configure Adapter' || configPath !== gDeviceConfigPath || replPort !== gRemoteDevicePort) return;
        const port = await chooseDebugAdapter(configPath, replPort, { force: true });
        if (port) await updateDebugAdapterStatusBar();
    } catch (error) {
        outputChannel.appendLine('[Debug Adapter] Setup check failed: ' + error.message);
    }
}

// ─── Port picker (COM vs WebREPL) ────────────────────────────────────────────

/**
 * Build the list of selectable port options from device.cfg.
 * Always includes the USB COM port (if we have one) plus Wi-Fi if webrepl_enabled=true.
 * Returns null when there is no choice to offer (WebREPL not configured).
 */
async function _buildRunPortOptions() {
    const cfgPath = await getActiveDeviceConfigPath();
    const savedCom = await getConfigValue(cfgPath, 'device', 'port');
    const enabled = await getConfigValue(cfgPath, 'remote', 'webrepl_enabled');
    const ip = await getConfigValue(cfgPath, 'remote', 'webrepl_ip');
    const password = await getDeviceSecret(cfgPath, 'webrepl_password');

    if (enabled !== 'true' || !ip || !password) return null;

    const items = [];
    if (isSavedUsbPort(savedCom)) {
        items.push({ label: `[OK] USB — ${savedCom}`, port: savedCom });
    }
    const wirelessPort=await require('./deviceSecrets').authorizeWebReplEndpoint(cfgPath,ip,password);
    if(wirelessPort)items.push({label:`[OK] Wi-Fi — ${ip}`,port:wirelessPort});
    return items;
}

// ─── Terminal Management ─────────────────────────────────────────────────────



function runPythonProcess(exe, args, onComplete, options = {}) {
    const channel = outputChannel;
    channel.show(true);
    channel.appendLine('─'.repeat(50));

    // Do not start another process on the COM port until the daemon has
    // acknowledged releasing it. Always report the real process exit.
    (async () => {
        let suspended = false;
        let fullOutput = '';
        let code = null;
        try {
            if (connectionManager.isConnected && !connectionManager.isSuspended) {
                await connectionManager.suspend();
                suspended = true;
            }
            const verbose = vscode.workspace.getConfiguration('micropython-studio').get('verboseLogging', false);
            const finalArgs = [...args];
            if (verbose && finalArgs[0] && finalArgs[0].includes('mps_backend.py')) {
                finalArgs.splice(1, 0, '--verbose');
            }
            code = await new Promise(resolve => {
                let child;
                try { child = spawn(exe, finalArgs); }
                catch (err) {
                    channel.appendLine(`[ERROR] Failed to start: ${err.message}`);
                    resolve(null);
                    return;
                }
                let finished = false;
                const finish = result => {
                    if (finished) return;
                    finished = true;
                    resolve(result);
                };
                child.stdout?.on('data', d => { fullOutput += d.toString(); channel.append(d.toString()); });
                child.stderr?.on('data', d => { fullOutput += d.toString(); channel.append(d.toString()); });
                child.on('close', finish);
                child.on('error', err => {
                    channel.appendLine(`[ERROR] Process failed: ${err.message}`);
                    finish(null);
                });
            });
        } catch (err) {
            channel.appendLine(`[ERROR] Cannot claim serial port: ${err.message}`);
        } finally {
            if (suspended) {
                try { await connectionManager.resume(); }
                catch (err) {
                    code = null;
                    channel.appendLine(`[ERROR] REPL reconnect failed: ${err.message}`);
                }
            }
        }
        aiAssistanceProvider?.recordDeviceOutput(fullOutput);
        _notifyAiOnError(fullOutput, args);
        if (!options.suppressTaskSummary) {
            channel.appendLine(code === 0 ? '[SUCCESS] Task complete.' :
                `[ERROR] Task failed${code === null ? ' (connection or process error)' : ' with exit code ' + code}.`);
        }
        if (onComplete) onComplete(code);
    })().catch(err => {
        channel.appendLine(`[ERROR] Task failed unexpectedly: ${err.message}`);
        if (onComplete) onComplete(null);
    });
}

/**
 * Parse --port and --file from mps_backend.py args array for AI context.
 * @param {string[]} args
 */
function _parseArgContext(args) {
    const ctx = {};
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--port' && args[i + 1]) ctx.port = redactDevicePort(args[i + 1]);
        if (args[i] === '--file' && args[i + 1]) ctx.file = path.basename(args[i + 1]);
    }
    return ctx;
}

/**
 * If mpremote output contains a device error, show a notification and
 * optionally forward it to the AI chat for automatic investigation.
 * @param {string} output - Full stdout+stderr from the subprocess
 * @param {string[]} args  - Subprocess args (used to extract port/file context)
 */
async function _notifyAiOnError(output, args) {
    const errorText = _extractDeviceError(output);
    if (!errorText || !aiAssistanceProvider) return;

    const action = await vscode.window.showWarningMessage(
        '[ERROR] Device error detected. Investigate with AI?',
        'Investigate', 'Dismiss'
    );
    if (action !== 'Investigate') return;

    const ctx = _parseArgContext(args);
    ctx.firmware = gDeviceFirmware;
    await aiAssistanceProvider.autoInvestigateError(errorText, ctx);
}

/** Detect MicroPython/CircuitPython runtime errors in subprocess output */
function _extractDeviceError(output) {
    const errorPatterns = [
        /Traceback \(most recent call last\):/,
        /\w+Error:/,
        /SyntaxError/,
        /MemoryError/,
        /OSError/,
    ];
    if (errorPatterns.some(p => p.test(output))) {
        // Extract from first error line to end of output (strip emoji/status lines before it)
        const match = output.match(/(Traceback[\s\S]*|(?:\w+Error|SyntaxError|MemoryError|OSError)[\s\S]*)/);
        return match ? match[0].trim() : output.trim();
    }
    return null;
}


/**
 * Like runPythonProcess but returns a Promise<number|null> with the exit code.
 * Used by the ws: queue wrappers below so spawned processes can be serialised.
 * @param {string} exe
 * @param {string[]} args
 * @returns {Promise<number|null>}
 */
async function _spawnAsync(exe, args, { queueOwnsHandoff = false, runOwner = null } = {}) {
    const channel = outputChannel;
    channel.show(true);
    channel.appendLine('─'.repeat(50));
    const shouldResume = !queueOwnsHandoff && connectionManager.isConnected && !connectionManager.isSuspended;
    let fullOutput = '';
    let code = null;
    try {
        if (shouldResume) await connectionManager.suspend();
        const verbose = vscode.workspace.getConfiguration('micropython-studio').get('verboseLogging', false);
        const finalArgs = [...args];
        if (verbose && finalArgs[0] && finalArgs[0].includes('mps_backend.py')) {
            finalArgs.splice(1, 0, '--verbose');
        }
        code = await new Promise(resolve => {
            let child;
            try { child = spawn(exe, finalArgs); }
            catch (err) {
                channel.appendLine(`[ERROR] Cannot spawn backend: ${err.message}`);
                resolve(null);
                return;
            }
            let finished = false;
            const finish = result => {
                if (finished) return;
                finished = true;
                resolve(result);
            };
            const simulatorRun = runOwner?.port === 'tcp:127.0.0.1:4444' && simulatorState() !== 'idle';
            const visible = () => !simulatorRun || !runOwner.cancelled;
            child.stdout?.on('data', d => { if (visible()) { fullOutput += d.toString(); channel.append(d.toString()); } });
            child.stderr?.on('data', d => { if (visible()) { fullOutput += d.toString(); channel.append(d.toString()); } });
            child.on('close', finish);
            if (simulatorRun) {
                // TCP run_mcu is a direct Python backend, not a managed
                // mpremote process tree. Reap it when its simulator stops.
                runOwner.attachStop(() => { try { child.kill(); } catch (_) {} });
            } else if (runOwner?.managedBackend) {
                // The backend owns and reaps mpremote. Do not kill the
                // wrapper or release COM while its descendant may be alive.
                child.stdin?.on('error', err => {
                    channel.appendLine('[RUN] Control pipe: ' + err.message);
                });
                runOwner.attachStop(() => {
                    if (child.stdin && !child.stdin.destroyed && !child.stdin.writableEnded)
                        child.stdin.end('STOP\n');
                });
            }
            child.on('error', err => {
                if (visible()) channel.appendLine(`[ERROR] Backend failed: ${err.message}`);
                if (!simulatorRun) finish(null); // TCP ownership lasts until close.

            });
        });
        aiAssistanceProvider?.recordDeviceOutput(fullOutput);
        _notifyAiOnError(fullOutput, args);
    } catch (err) {
        channel.appendLine(`[ERROR] Cannot start device operation: ${err.message}`);
    } finally {
        if (shouldResume) {
            try { await connectionManager.resume(); }
            catch (err) {
                code = null;
                channel.appendLine(`[ERROR] Device port did not resume: ${err.message}`);
            }
        }
    }
    return code;
}

/**
 * Download via the ws: queue. Mirrors runDownload's conflict-resolution logic
 * but every spawn goes through wsQueue.
 * @param {string} exe
 * @param {string[]} baseArgs
 */
async function _runDownloadQueued(exe, baseArgs) {
    const { code, stdoutBuf } = await wsQueue.run(() => new Promise(async (resolve) => {
        await connectionManager.suspend();
        let buf = '';
        const channel = outputChannel;
        channel.show(true);
        channel.appendLine('─'.repeat(50));
        const verbose = vscode.workspace.getConfiguration('micropython-studio').get('verboseLogging', false);
        const finalArgs = [...baseArgs];
        if (verbose && finalArgs[0] && finalArgs[0].includes('mps_backend.py')) {
            finalArgs.splice(1, 0, '--verbose');
        }
        const proc = spawn(exe, finalArgs);
        proc.stdout.on('data', d => {
            const str = d.toString();
            buf += str;
            // Only append to the channel if it's NOT the machine-readable conflict JSON
            if (!str.trim().startsWith('{"conflicts":')) {
                channel.append(str);
            }
        });
        proc.stderr.on('data', d => channel.append(d.toString()));
        proc.on('error', async err => {
            await connectionManager.resume();
            channel.appendLine(`[ERROR] ${err.message}`);
        });
        proc.on('close', async c => {
            await connectionManager.resume();
            resolve({ code: c, stdoutBuf: buf });
        });
    }));

    if (code !== 3) return;

    let conflicts = [];
    for (const line of stdoutBuf.split('\n')) {
        try {
            const msg = JSON.parse(line.trim());
            if (msg.conflicts) { conflicts = msg.conflicts; break; }
        } catch (_) { }
    }

    const pick = await vscode.window.showQuickPick([
        { label: '[OK] Overwrite all', id: 'overwrite' },
        { label: '[OK] Keep (Rename)', id: 'rename' },
        { label: '[OK] Skip existing', id: 'skip' },
        { label: '[OK] Choose files', id: 'choose' }
    ], { placeHolder: `${conflicts.length} file(s) already exist locally. What should we do?` });

    if (!pick) return;

    const pickId = /** @type {any} */(pick).id;
    if (pickId === 'overwrite') {
        await wsQueue.run(() => _spawnAsync(exe, [...baseArgs, '--overwrite']));
    } else if (pickId === 'rename') {
        await wsQueue.run(() => _spawnAsync(exe, [...baseArgs, '--rename']));
    } else if (pickId === 'skip') {
        await wsQueue.run(() => _spawnAsync(exe, [...baseArgs, '--skip']));
    } else if (pickId === 'choose') {
        const items = /** @type {vscode.QuickPickItem[]} */ (
            conflicts.map(f => ({ label: /** @type {string} */ (f), picked: true }))
        );
        const chosen = /** @type {vscode.QuickPickItem[] | undefined} */ (
            await vscode.window.showQuickPick(items, {
                placeHolder: 'Select files to overwrite (unchecked = skip)',
                canPickMany: true
            })
        );
        if (!chosen || chosen.length === 0) return;
        const owf = chosen.map(i => i.label).join('|');
        await wsQueue.run(() => _spawnAsync(exe, [...baseArgs, '--overwrite-files', owf]));
    }
}


function getMpremoteTerminal() {
    if (!gMpremoteTerminal || gMpremoteTerminal.exitStatus) {
        if (releaseMpremoteTerminal) releaseMpremoteTerminal();
        releaseMpremoteTerminal = beginUse();
        try {
            gMpremoteTerminal = vscode.window.createTerminal({
                name: 'MicroPython Studio',
                hideFromUser: false
            });
        } catch (error) {
            releaseMpremoteTerminal();
            releaseMpremoteTerminal = null;
            throw error;
        }
    }
    return gMpremoteTerminal;
}

// ─── Helper Functions ────────────────────────────────────────────────────────

/**
 * Check if a file path is inside the given project folder.
 */
function isFileInProjectFolder(filePath, projectFolder) {
    if (!projectFolder) return false;
    const relative = path.relative(projectFolder, filePath);
    return !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * Check if Python is available on the system.
 */
function checkPythonAvailability() {
    if (fs.existsSync(getVenvPythonPath(getVenvPythonPathFolder()))) return;
    findPythonCommand({ pythonPath: getConfiguredPythonPath() }).catch(error => {
        vscode.window.showWarningMessage(error.message);
    });
}

/**
 * Show the output channel to the user and return it.
 */
function getOutputChannel() {
    outputChannel.show(true);
    return outputChannel;
}

/**
 * Update the device status bar indicator.
 */
function currentDeviceStatus() {
    return require('./deviceStatusModel').deriveDeviceStatus({
        port: gRemoteDevicePort, firmware: gDeviceFirmware, connection: connectionManager,
        queuePending: wsQueue.pending,
        debugActive: vscode.debug.activeDebugSession?.type === 'micropython-studio'
    });
}

let refreshActions, refreshUsbActions;
let lastDeviceStatusKey = '';
function updateDeviceStatusBar() {
    updateRunTargetButton();
    if (!deviceStatusBarItem) return;
    const state = currentDeviceStatus();
    const key = JSON.stringify([state, currentRunPolicy()]);
    if (key === lastDeviceStatusKey) return;
    lastDeviceStatusKey = key;
    refreshActions?.();
    refreshUsbActions?.();
    deviceStatusBarItem.text = '$(' + state.icon + ') ' + state.text;
    deviceStatusBarItem.tooltip = state.detail + ' Click for connection actions.';
    deviceStatusBarItem.backgroundColor = state.warning
        ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    deviceStatusBarItem.accessibilityInformation = { label: state.text };
}

/**
 * Update the simulator status bar button visual style and action.
 */
let selectedSimulatorTarget = DEFAULT_TARGET;

function updateSimulatorButton(state) {
    if (!simulatorButton) return;
    if (state !== 'idle') {
        simulatorButton.text = state === 'starting' ? '$(sync~spin) Starting Sim' :
            state === 'stopping' ? '$(sync~spin) Stopping Sim' : '$(check) Sim Active';
        simulatorButton.tooltip = 'Stop MicroPython Simulator';
        simulatorButton.command = 'micropython-ide.stopSimulator';
        simulatorButton.backgroundColor = new vscode.ThemeColor('statusBarItem.prominentBackground');
    } else {
        simulatorButton.text = '$(play-circle) Simulator';
        simulatorButton.tooltip = 'Start ' + getTarget(selectedSimulatorTarget).label + ' simulator. Use Select Simulator Target to change it.';
        simulatorButton.command = 'micropython-ide.startSimulator';
        simulatorButton.backgroundColor = undefined;
    }
}

let aiAssistanceProvider = null;

// ─── Extension Activation ────────────────────────────────────────────────────


/**
 * Send a command to a terminal after clearing it for a clean, professional look.
 * @param {vscode.Terminal} terminal
 * @param {string} command
 */
async function sendCleanCommand(terminal, command) {
    terminal.show(true);

    // 1. Clear the terminal UI and scrollback for max polish
    await vscode.commands.executeCommand('workbench.action.terminal.clear');

    const isWindows = process.platform === 'win32';
    if (isWindows) {
        // 2. Hide the prompt and command echo on Windows (CMD/PowerShell)
        // By sending 'cls' on the same line as the command (cls & command for CMD, cls; command for PowerShell),
        // the terminal clears AFTER the shell has already 'printed' the echo.
        const shellPath = (vscode.env.shell || '').toLowerCase();
        const isCmd = shellPath.includes('cmd.exe');
        if (isCmd) {
            terminal.sendText(`cls & ${command}`);
        } else {
            // PowerShell needs command separator ';' and the call operator '&' if command starts with quotes
            let formattedCommand = command;
            if (command.trim().startsWith('"')) {
                formattedCommand = `& ${command}`;
            }
            terminal.sendText(`cls; ${formattedCommand}`);
        }
    } else {
        // macOS/Linux equivalent
        terminal.sendText(`clear; ${command}`);
    }
}

function activate(context) {
    const simulatorBoardView = registerSimulatorBoardView(context, () => ({
        id: selectedSimulatorTarget, status: simulatorState() === 'running' ? 'running' : 'preview'
    }));
    let fileSyncController = null;
    let fileRecovery = null;
    outputChannel = require('./studioOutput').getStudioOutputChannel();
    initializeSecretStorage(context);
    console.log('MicroPython Studio extension activated');
    checkPythonAvailability();
    registerNativeDebugger(context, () => gRemoteDevicePort, () => getVenvPythonPath(getVenvPythonPathFolder()));
    context.subscriptions.push(vscode.debug.onDidStartDebugSession(session => {
        if (session.type === 'micropython-studio') void updateDebugAdapterStatusBar();
    }));
    const memoryAnalyzer = new MemoryAnalyzer(context, () => gRemoteDevicePort);
    const mcuSidebar = registerMcuSidebar(context, {
        connection: connectionManager,
        getSelection: () => ({ configPath: gDeviceConfigPath, port: gRemoteDevicePort }),
        memoryAnalyzer
    });
    memoryAnalyzer.getSidebarScope = () => mcuSidebar.getScope();
    context.subscriptions.push({ dispose: () => memoryAnalyzer.dispose() });

    // Stop VS Code's Python extension from auto-typing the venv activate path
    // into our REPL terminal. This setting is workspace-scoped.
    try {
        const cfg = vscode.workspace.getConfiguration('python');
        if (cfg.get('terminal.activateEnvironment') !== false) {
            cfg.update('terminal.activateEnvironment', false, vscode.ConfigurationTarget.Workspace);
        }
    } catch (_) { /* ignore */ }

    const getAIAssistanceContext = async () => {
        // 1. Determine the active project root based on the current editor
        const editor = vscode.window.activeTextEditor;
        let activeUri = editor ? editor.document.uri : (vscode.workspace.workspaceFolders?.[0]?.uri);
        let projectRoot = activeUri ? vscode.workspace.getWorkspaceFolder(activeUri)?.uri.fsPath : null;

        // Fallback: If no folder found for active file, try first workspace folder
        if (!projectRoot && vscode.workspace.workspaceFolders?.length) {
            projectRoot = vscode.workspace.workspaceFolders[0].uri.fsPath;
        }

        // 2. Resolve Python environment dynamically for this workspace
        const config = vscode.workspace.getConfiguration('micropython-studio', activeUri);
        const customPython = config.get('pythonPath');

        const venvFolder = getVenvPythonPathFolder();
        const venvPythonWithFallback = customPython || getVenvPythonPath(venvFolder);

        const contextData = {
            port: gRemoteDevicePort || 'Not Connected',
            firmware: gDeviceFirmware || 'Unknown',
            projectDir: projectRoot || 'Not set',
            mcu: 'Unknown',
            sync_folder: 'device_code',
            root_folder: projectRoot ? path.basename(projectRoot) : 'Unknown',
            project_created: 'Unknown',
            last_sync: 'Unknown',
            deviceId: 'Unknown',
            ProjectFolder: projectRoot || 'Not set',
            deviceCodeDir: 'Not set',
            virtualEnv: venvFolder,
            virtualPython: venvPythonWithFallback,
            config: null,
            stubsPath: gDeviceFirmware === 'CircuitPython'
                ? path.join(process.env.USERPROFILE || process.env.HOME || '', '.micropython-studio', 'stubs', 'circuitpython-stubs')
                : null
        };

        if (projectRoot) {
            // Check for device.cfg in project root or main subfolder
            let cfgPath = path.join(projectRoot, 'device.cfg');
            if (!fs.existsSync(cfgPath)) {
                // Try parent if we are in 'main'
                const parentCfg = path.join(path.dirname(projectRoot), 'device.cfg');
                if (fs.existsSync(parentCfg)) {
                    cfgPath = parentCfg;
                    projectRoot = path.dirname(projectRoot);
                    contextData.projectDir = projectRoot;
                    contextData.ProjectFolder = projectRoot;
                }
            }

            if (fs.existsSync(cfgPath)) {
                try {
                    const rawConfig = fs.readFileSync(cfgPath, 'utf8');
                    contextData.config = rawConfig;

                    const getVal = (key) => {
                        const match = rawConfig.match(new RegExp(`^${key}\\s*=\\s*"?([^"\\r\\n]+)"?`, 'm'));
                        return match ? match[1] : null;
                    };

                    contextData.mcu = getVal('mcu') || contextData.mcu;
                    contextData.deviceId = getVal('deviceId') || contextData.deviceId;
                    contextData.project_created = getVal('project_created') || contextData.project_created;
                    contextData.last_sync = getVal('last_sync') || contextData.last_sync;
                    contextData.root_folder = getVal('root_folder') || contextData.root_folder;
                    contextData.sync_folder = getVal('sync_folder') || contextData.sync_folder;
                    contextData.deviceCodeDir = getVal('deviceCodeDir') || path.join(projectRoot, 'main');

                    // Update firmware if set in cfg
                    const cfgFirmware = getVal('device_firmware');
                    if (cfgFirmware) contextData.firmware = cfgFirmware;

                } catch (e) {
                    console.error('Failed to read device.cfg for AI context', e);
                }
            } else {
                // If no cfg found, try to guess deviceCodeDir
                const mainDir = path.join(projectRoot, 'main');
                contextData.deviceCodeDir = fs.existsSync(mainDir) ? mainDir : projectRoot;
            }

            const settingsPath = path.join(projectRoot, '.vscode', 'settings.json');
            if (fs.existsSync(settingsPath)) {
                try {
                    contextData.vscodeSettings = fs.readFileSync(settingsPath, 'utf8');
                } catch (e) {
                    console.error('Failed to read settings.json for AI context', e);
                }
            }
        }
        return contextData;
    };

    // ── Register AI Assistance Sidebar ──────────────────────────────────
    aiAssistanceProvider = new AiAssistanceProvider(context.extensionUri, context, getAIAssistanceContext);
    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider('micropython-ide-ai-chat', aiAssistanceProvider)
    );

    const pushAiContextUpdate = () => {
        if (!aiAssistanceProvider) return;
        const editor = vscode.window.activeTextEditor;
        const fileName = editor ? path.basename(editor.document.fileName) : 'No file open';
        aiAssistanceProvider.updateViewContext({
            fileName: fileName,
            firmware: gDeviceFirmware
        });
    };

    // Initial push once provider is ready or on editor switch
    setTimeout(() => pushAiContextUpdate(), 1000);

    // Listen for editor changes to update AI sidebar status
    context.subscriptions.push(
        vscode.window.onDidChangeActiveTextEditor(() => {
            pushAiContextUpdate();
        })
    );

    // Never silently rebuild a user's Ollama models on extension startup
    // or filesystem changes. Model creation is always an explicit AI action.

    // ── Create Status Bar ────────────────────────────────────────────────

    createStatusBar(context);
    // Public news waits until Studio is idle and does not interrupt a device transfer or
    // launches a second serial owner. Sponsors require user opt-in.
    require('./announcementCenter').registerAnnouncementCenter(context, {
        isBusy: () => !!(runLifecycle.active || wsQueue.pending ||
            connectionManager.isScriptRunning || connectionManager._foregroundPending ||
            connectionManager.isReconnecting || ['starting', 'stopping'].includes(simulatorState()))
    });

    // ── Register Commands ────────────────────────────────────────────────

    // Setup and explicit repair share the same recovery and maintenance path.
    async function runEnvironmentSetup(forceRepair) {
        const terminalActive = () => !!(gMpremoteTerminal && !gMpremoteTerminal.exitStatus);
        try {
            const ready = await require('./disconnectDeviceShell').prepareEnvironmentSetup(
                connectionManager, wsQueue, () => !!vscode.debug.activeDebugSession, terminalActive,
                (message, action) => action
                    ? vscode.window.showWarningMessage(message, action)
                    : vscode.window.showWarningMessage(message)
            );
            updateDeviceStatusBar();
            if (!ready) return null;
        } catch (error) {
            vscode.window.showErrorMessage(error.message);
            return null;
        }
        return vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: forceRepair ? 'MicroPython Studio: Repair Environment' : 'MicroPython Studio: Setup Environment',
            cancellable: false
        }, async progress => {
            try {
                const python = await setupVirtualEnv(context, getOutputChannel(), {
                    forceRepair, progress,
                    ensureIdle: () => {
                        if (gMpremoteTerminal && !gMpremoteTerminal.exitStatus) {
                            throw new Error('Close the MicroPython Studio terminal before repairing the environment.');
                        }
                    }
                });
                progress.report({ message: python ? 'Environment ready' : 'Setup cancelled or recovery deferred' });
                return python;
            } catch (_) {
                // setupVirtualEnv already presented actionable recovery guidance.
                return null;
            }
        });
    }
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.setupEnvironment', () => runEnvironmentSetup(false)),
        vscode.commands.registerCommand('micropython-ide.repairEnvironment', () => runEnvironmentSetup(true))
    );

    // Create New Project
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.createNewProject', async () => {
            await createNewProject(context);
        })
    );

    // Open Existing Project Folder
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.openExistingProjectFolder', async () => {
            const folderUri = await vscode.window.showOpenDialog({
                canSelectFiles: false,
                canSelectFolders: true,
                openLabel: 'Open MicroPython Project'
            });
            if (folderUri && folderUri.length > 0) {
                await vscode.commands.executeCommand('vscode.openFolder', folderUri[0], false);
            }
        })
    );

    // Refresh MCU Folder / Device Settings (with progress)
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.refreshMcuFolder', async (resource) => {
            await vscode.window.withProgress(
                {
                    location: vscode.ProgressLocation.Notification,
                    title: 'MicroPython Studio',
                    cancellable: false
                },
                async (progress) => {
                    if (simulatorState() !== 'idle') {
                        // Refresh must never silently replace an owned virtual port with USB.
                        if (simulatorState() !== 'running' || !require('./devicePortSelection').isSimulatorPort(gRemoteDevicePort)) {
                            vscode.window.showWarningMessage('Wait for the simulator to finish starting or stopping.');
                            return;
                        }
                        progress.report({ message: 'Refreshing simulator files…' });
                        const opened = await vscode.commands.executeCommand('micropython-ide.openShell');
                        if (opened && simulatorState() === 'running' && require('./devicePortSelection').isSimulatorPort(gRemoteDevicePort))
                            deviceFileExplorer?.refresh();
                        return;
                    }
                    progress.report({ message: '[1/2] Finding your board…' });
                    const comValues = await getValidDevicePort(resource);
                    if (simulatorState() !== 'idle') return;
                    gRemoteDevicePort = comValues[0];
                    gDeviceCodeDir = comValues[1];
                    gDeviceFirmware = comValues[2];
                    gDeviceConfigPath = comValues[3] || null;
                    fileSyncController?.selectionChanged();
                    fileRecovery?.selectionChanged();
                    await updateDebugAdapterStatusBar();
                    void offerDebugAdapterSetupOnDetection();

                    // Set context key so package.json `when` clauses can react
                    vscode.commands.executeCommand('setContext',
                        'micropythonStudio.isCircuitPython',
                        gDeviceFirmware === 'CircuitPython');

                    updateDeviceStatusBar();
                    pushAiContextUpdate();

                    // Update the device file explorer with the new port
                    const isCp = gDeviceFirmware === 'CircuitPython' || (gDeviceCodeDir && /^[A-Za-z]:[/\\]?$/.test(gDeviceCodeDir.replace(/[/\\]+$/, '') + '\\'));
                    if (deviceFileExplorer) {
                        if (deviceFileTreeView) deviceFileTreeView.message = undefined;
                        deviceFileExplorer.setPort(gRemoteDevicePort, gDeviceCodeDir, isCp);
                    }

                    if (gRemoteDevicePort && !isCp) {
                        // Wait for the real Shell/daemon handshake; never guess with a delay.
                        progress.report({ message: '[2/2] Opening Shell…' });
                        const opened = await vscode.commands.executeCommand('micropython-ide.openShell');
                        if (opened && deviceFileExplorer) deviceFileExplorer.refresh();
                    }

                    console.log('Device port:', redactDevicePort(gRemoteDevicePort), 'Code dir:', gDeviceCodeDir, 'Firmware:', gDeviceFirmware);
                }
            );
        })
    );

    // Open Shell (Advanced REPL on device)
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.openShell', async () => {
            const policy = currentRunPolicy();
            if (!policy.shell) {
                vscode.window.showWarningMessage(policy.reason || 'Shell is unavailable for this device.');
                return false;
            }
            try {
                // Never open a second COM owner during an exclusive operation.
                if (wsQueue.pending && (!connectionManager.isConnected ||
                    !samePort(connectionManager.portName, gRemoteDevicePort))) {
                    throw new Error('Device busy. Try Shell again after the operation.');
                }
                const port = gRemoteDevicePort;
                const recovering = connectionManager.requiresSharedReset(port);
                if (recovering) {
                    const confirmed = await vscode.commands.executeCommand('micropython-ide.confirmSharedSerialReset', port);
                    if (!confirmed) return false;
                    if (!samePort(port, gRemoteDevicePort) || wsQueue.pending ||
                        connectionManager.daemonProcess || connectionManager.isConnected)
                        throw new Error('Device selection or USB ownership changed. Open Shell again.');
                }
                await openDeviceTerminal(context, port);
                if (virtualFiles.diskFor(port) && !wsQueue.pending && !virtualFiles.transferPort(port)) {
                    try {
                        const capacity = await wsQueue.run(() => virtualFiles.probe(connectionManager, port), 'Probe simulator filesystem', true, port);
                        if (samePort(port, gRemoteDevicePort) && deviceFileTreeView) {
                            deviceFileTreeView.message = 'Virtual flash: ' + Math.floor(capacity.free / 1024) + ' KiB free of ' + Math.floor(capacity.bytes / 1024) + ' KiB';
                            deviceFileExplorer?.refresh();
                        }
                    } catch (_) {
                        if (samePort(port, gRemoteDevicePort) && deviceFileTreeView)
                            deviceFileTreeView.message = 'Guest filesystem unavailable. Run and Shell remain available.';
                    }
                }
                if (recovering && deviceFileExplorer) deviceFileExplorer.refresh();
                return true;
            } catch (error) {
                if (/busy|access is denied|in use|permissionerror/i.test(error.message)) {
                    vscode.window.showErrorMessage('[1] Close other serial tools. [2] Wait for transfers to finish. [3] Open Shell again.');
                } else {
                    vscode.window.showErrorMessage('Shell: ' + error.message);
                }
                return false;
            }
        })
    );

    // Run on Host (mpremote mount) or Run on MCU (using direct com)
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.mountMainFolder', async (uri, requestedTarget) => {
            let owner, operation;
            try {
            if (['mps-device', 'mps-compare'].includes((uri || vscode.window.activeTextEditor?.document.uri)?.scheme)) {
                vscode.window.showWarningMessage('Run requires a local file. Save device edits with Ctrl+S and download a local copy first.');
                return;
            }
            const filePath = uri ? uri.fsPath : vscode.window.activeTextEditor?.document.fileName;
            if (!filePath) {
                vscode.window.showWarningMessage('No file selected to run.');
                return;
            }


            const fileName = path.basename(filePath);

            const venvFolder = getVenvPythonPathFolder();
            const venvPython = getVenvPythonPath(venvFolder);

            // Both modes require a connected device
            if (!gRemoteDevicePort) {
                vscode.window.showWarningMessage(
                    'No device port set. Run "Refresh Device Files" first.'
                );
                return;
            }

            const runPort = gRemoteDevicePort;
            if (!runPort) return;
            const policy = currentRunPolicy();
            if (!policy.run) throw new Error(policy.reason || 'Select a device first.');
            const target = require('./runTargetPolicy').effectiveTarget(requestedTarget || currentTarget, policy);

            if (runLifecycle.active) throw new Error('Run or Stop already in progress. Wait for it to finish.');
            if (wsQueue.pending) throw new Error('Device busy. Wait for the current operation to finish.');
            if (connectionManager.isScriptRunning || connectionManager._foregroundPending)
                throw new Error('A program is already running. Press Stop first.');
            const isPythonSource = /\.py$/i.test(filePath);
            const direct = target === 'MCU' && policy.direct && isPythonSource && !isXBeeDevice();
            const host = target === 'Host' && policy.host && !/\.mpy$/i.test(filePath) && !isXBeeDevice();
            owner = runLifecycle.begin(runPort, { stoppable: direct || host, managedBackend: host });
            const checkRun = () => {
                owner.check();
                if (!samePort(gRemoteDevicePort, runPort))
                    throw new Error('Selected board changed. Run cancelled.');
            };
            operation = createDeviceOperation(outputChannel, 'Run ' + target, redactDevicePort(runPort));
            outputChannel.appendLine(`─`.repeat(50));
            outputChannel.appendLine(`[Run Command] Initiating execution process...`);
            outputChannel.appendLine(`[Run Command] Target File: ${filePath}`);
            outputChannel.appendLine(`[Run Command] Selected Target: ${target}`);
            outputChannel.appendLine(`[Run Command] Selected Port: ${redactDevicePort(runPort)}`);
            outputChannel.appendLine(`[Run Command] Firmware Mode: ${gDeviceFirmware}`);

            // ── CircuitPython: mpremote mount not supported — use mpremote run ──────
            // mpremote run uses raw REPL (identical protocol in CP and MP), so it
            // works on CircuitPython without any special handling.
            const isCpDrive = gDeviceCodeDir && /^[A-Za-z]:[/\\]?$/.test(gDeviceCodeDir.replace(/[/\\]+$/, '') + '\\');
            const isCircuitPython = gDeviceFirmware === 'CircuitPython' || isCpDrive;

            // Stream Python source through the same daemon as Shell. Subscribe
            // before Run so even immediate print() output is visible.
            if (direct) {
                const editor = vscode.window.activeTextEditor;
                const code = editor && editor.document.fileName === filePath
                    ? editor.document.getText() : fs.readFileSync(filePath, 'utf8');
                if (wsQueue.pending && (!connectionManager.isConnected ||
                    !samePort(connectionManager.portName, runPort))) {
                    throw new Error('Device busy. Try Run again after the operation.');
                }
                operation.progress('Opening Shell and confirming connection.');
                checkRun();
                await openDeviceTerminal(context, runPort);
                checkRun();
                operation.progress('Requesting MCU execution.');
                await wsQueue.run(async () => {
                    checkRun();
                    if (!samePort(gRemoteDevicePort, runPort) || !samePort(connectionManager.portName, runPort) ||
                        !connectionManager.isConnected || connectionManager.isSuspended ||
                        connectionManager.isReconnecting) throw new Error('Device connection changed or is busy. Try Run again.');
                    await connectionManager.runInTerminal(code);
                }, 'Run MCU Script', true, runPort, owner);
                operation.success('MCU acknowledged start; live output and completion in Shell.');
                return;
            }
            if (connectionManager.sharedSerial && samePort(connectionManager.portName, runPort))
                throw new Error('Shared debugging supports Python source Run only. Disconnect before running other file types.');

            if (isCircuitPython) {
                const scriptPath2 = path.join(context.extensionPath, 'src', 'mps_backend.py');
                const cpArgs = [
                    scriptPath2,
                    '--python', venvPython,
                    'run_mcu',
                    '--port', runPort,
                    '--file', filePath
                ];
                outputChannel.appendLine(`[Run Command] CircuitPython: Queueing backend run on ${redactDevicePort(runPort)}`);
                const exitCode = await wsQueue.run(() => {
                    checkRun();
                    return _spawnAsync(venvPython, cpArgs, { queueOwnsHandoff: true });
                }, 'Run CircuitPython Script', false, runPort, owner);
                require('./deviceOperationLog').assertSuccessfulExit(exitCode, 'Run CircuitPython Script');
                operation.success('Backend completed.');
                return;
            }

            const scriptPath = path.join(context.extensionPath, 'src', 'mps_backend.py');
            const isMpy = /\.mpy$/i.test(filePath);
            const isWireless = /^wss?:/i.test(runPort);
            let runArgs;

            const isSimulator = runPort.startsWith('tcp:');
            if (!isMpy && !isWireless && !isSimulator && !isXBeeDevice() && target === 'Host') {
                // Run on Host — mount project folder to device via USB, then run from host FS
                // .mpy files, XBee, and wireless (ws:) connections cannot use mount+run; always run_mcu
                if (gDeviceCodeDir && !isFileInProjectFolder(filePath, gDeviceCodeDir)) {
                    const choice = await vscode.window.showWarningMessage(
                        `File "${fileName}" is not in the main project folder.`,
                        'Run Anyway', 'Cancel'
                    );
                    if (choice !== 'Run Anyway') { operation.cancel('Run cancelled.'); return; }
                }
                runArgs = [
                    scriptPath,
                    '--python', venvPython,
                    'run',
                    '--port', runPort,
                    '--folder', gDeviceCodeDir,
                    '--file', filePath,
                    '--managed-run'
                ];
                outputChannel.appendLine(`[Run Command] Host Target (Mount): Queueing backend run on ${redactDevicePort(runPort)}`);
            } else {
                // Run on MCU — send file directly to device and run it (mpremote run <file>)
                // Always used for: .mpy bytecode, wireless (ws:) connections, MCU target mode
                runArgs = [
                    scriptPath,
                    '--python', venvPython,
                    'run_mcu',
                    '--port', runPort,
                    '--file', filePath
                ];
                outputChannel.appendLine(`[Run Command] MCU Target (CLI Run): Queueing backend run on ${redactDevicePort(runPort)}`);
            }
            // Do not log raw backend arguments: wireless ports contain WebREPL passwords.

            checkRun();
            const exitCode = await wsQueue.run(() => {
                checkRun();
                operation.progress('Backend starting; waiting for execution output.');
                return _spawnAsync(venvPython, runArgs, { queueOwnsHandoff: true, runOwner: owner });
            }, `Run ${target} Script`, false, runPort, owner);
            if (owner.cancelled) operation.cancel('Host process released; Stop will verify the REPL.');
            else {
                require('./deviceOperationLog').assertSuccessfulExit(exitCode, 'Run ' + target);
                operation.success('Backend completed.');
            }
            } catch (error) {
                if (owner?.cancelled) operation?.cancel('Stop requested: ' + error.message);
                else {
                    if (operation) operation.fail(error);
                    else outputChannel.appendLine('[ERROR] Run: ' + error.message);
                    outputChannel.show(true);
                    vscode.window.showErrorMessage('Run: ' + error.message);
                }
            } finally {
                if (owner) runLifecycle.finish(owner);
            }
        })
    );

    // Run This Script on MCU Console (alias for mountMainFolder)
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.runThisScriptOnMcuConsole', async (uri) => {
            await vscode.commands.executeCommand('micropython-ide.mountMainFolder', uri, 'MCU');
        })
    );

    // Stop must interrupt the MCU without resetting it or competing for COM.
    // Hard Reset is a separate, explicit command and remains available.
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.stopRun', async () => {
            try {
                if (gDeviceFirmware === 'CircuitPython') throw new Error('This Stop command requires MicroPython.');
                const stopping = vscode.window.setStatusBarMessage('$(sync~spin) Stopping program…');
                try {
                    const stopPort = gRemoteDevicePort;
                    outputChannel.appendLine('[REPL] Stop requested on ' + redactDevicePort(stopPort));
                    await runLifecycle.stop(stopPort, samePort, async () => {
                        if (!samePort(gRemoteDevicePort, stopPort))
                            throw new Error('Board selection changed during Stop.');
                        await require('./stopExecution').ensureStopped(stopPort);
                    });
                } finally {
                    stopping.dispose();
                }
                vscode.window.setStatusBarMessage('$(check) Program stopped. Shell is ready.', 3500);
                outputChannel.appendLine('[REPL] Stop complete. MCU returned to the REPL.');
            } catch (err) {
                outputChannel.appendLine('[ERROR] Stop failed: ' + err.message);
                outputChannel.show(true);
                vscode.window.showErrorMessage('Stop failed: ' + err.message);
            }
        })
    );

    /**
     * Upload one or more local files to the CircuitPython USB drive.
     * @param {string[]} localFiles   Absolute paths of files to copy
     * @param {string}   localRoot    Strip this prefix when computing dest relative path
     */
    async function cpUploadFiles(localFiles, localRoot) {
        const count = Array.isArray(localFiles) ? localFiles.length : 0;
        const operation = createDeviceOperation(outputChannel, 'File upload',
            count + ' CircuitPython file(s) from ' + String(localRoot || '(no source directory)'));
        let completed = 0;
        try {
            if (!localRoot || !fs.existsSync(localRoot)) {
                throw new Error('Local source directory does not exist: ' + localRoot);
            }
            if (!count) throw new Error('No local files selected for upload.');

            const drive = findCircuitPyDrive();
            if (drive) {
                for (const file of localFiles) {
                    const dest = copyToCircuitPyDrive(drive, file, localRoot);
                    completed++;
                    operation.progress(path.relative(localRoot, file) + ' → ' + dest);
                }
                if (deviceFileExplorer) deviceFileExplorer.refresh();
                operation.success(completed + '/' + count + ' file(s) copied to CIRCUITPY ' + drive);
                return true;
            }

            // CircuitPython Web Workflow is the fallback only when no USB drive
            // is mounted. Never report success on a failed HTTP file transfer.
            const cfgPath = gDeviceConfigPath || path.join(path.dirname(localRoot), 'device.cfg');
            const wwIp = await getConfigValue(cfgPath, 'remote', 'webworkflow_ip').catch(() => '');
            const wwPass = await getDeviceSecret(cfgPath, 'webworkflow_password').catch(() => '');
            const wwPort = parseInt(await getConfigValue(cfgPath, 'remote', 'webworkflow_port')
                .catch(() => '80') || '80', 10);
            if (!wwIp || !wwPass) {
                throw new Error('CIRCUITPY drive not found and Web Workflow is not configured.');
            }
            const { putFile, makeDir } = require('./circuitpyWebWorkflow');
            for (const file of localFiles) {
                const rel = path.relative(localRoot, file).replace(/\\/g, '/');
                if (!rel || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) {
                    throw new Error('Selected file is outside the configured source directory: ' + file);
                }
                const remotePath = '/' + rel;
                const remoteDir = path.posix.dirname(remotePath);
                if (remoteDir !== '/') await makeDir(wwIp, wwPass, remoteDir, wwPort);
                const content = fs.readFileSync(file);
                const success = await putFile(wwIp, wwPass, remotePath, content, wwPort);
                if (!success) throw new Error('Device did not confirm upload of ' + remotePath);
                completed++;
                operation.progress(file + ' → ' + remotePath);
            }
            if (deviceFileExplorer) deviceFileExplorer.refresh();
            operation.success(completed + '/' + count + ' file(s) uploaded via Web Workflow to ' + wwIp);
            return true;
        } catch (error) {
            operation.fail(error.message + ' (' + completed + '/' + count + ' file(s) completed)');
            vscode.window.showErrorMessage('CircuitPython upload failed: ' + error.message);
            return false;
        }
    }

    /**
     * Determine the correct local root folder for stripping paths during CircuitPython uploads.
     */
    function getLocalCodeRootCpy(targetPath) {
        const wsFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(targetPath));
        if (wsFolder) {
            const wsPath = wsFolder.uri.fsPath;
            // Many projects use a 'main' subfolder. If the target is in 'main', use 'main' as root.
            const mainPath = path.join(wsPath, 'main');
            if (targetPath === mainPath || targetPath.startsWith(mainPath + path.sep)) {
                return mainPath;
            }
            return wsPath;
        }
        return path.dirname(targetPath);
    }

    /**
     * Check if the current connected MCU is an XBee module.
     */
    function isXBeeDevice() {
        if (require('./devicePortSelection').isSimulatorPort(gRemoteDevicePort)) return false;
        try {
            if (gDeviceCodeDir) {
                const cfgPath = path.join(path.dirname(gDeviceCodeDir), 'device.cfg');
                if (require('fs').existsSync(cfgPath)) {
                    const rawConfig = require('fs').readFileSync(cfgPath, 'utf8');
                    const match = rawConfig.match(/^mcu\s*=\s*"?([^"\r\n]+)"?/m);
                    if (match && match[1].toLowerCase().includes('xbee')) {
                        return true;
                    }
                }
            }
        } catch (e) { }
        return false;
    }

    // Hard Reset Device (DTR/RTS)
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.hardResetDevice', async () => {
            if (!gRemoteDevicePort) {
                vscode.window.showWarningMessage('No device port set. Run "Refresh Device Files" first.');
                return;
            }
            const venvFolder = getVenvPythonPathFolder();
            const venvPython = getVenvPythonPath(venvFolder);
            const scriptPath = path.join(context.extensionPath, 'src', 'mps_backend.py');
            const resetPort = require('./devicePortSelection').normalizeSerialPort(gRemoteDevicePort);
            const project = gDeviceConfigPath;
            const answer = await vscode.window.showWarningMessage(
                'Restart ' + redactDevicePort(resetPort) + '?',
                { modal: true, detail: 'The program will stop. Unsaved changes in memory will be lost.' }, 'Reset Board');
            if (answer !== 'Reset Board') return;
            if (project !== gDeviceConfigPath || resetPort !== require('./devicePortSelection').normalizeSerialPort(gRemoteDevicePort)) {
                vscode.window.showWarningMessage('Board selection changed. Reset cancelled.');
                return;
            }
            if (require('./devicePortSelection').isSimulatorPort(resetPort)) {
                if (wsQueue.pending || runLifecycle.active || simulatorState() !== 'running') {
                    vscode.window.showWarningMessage('Stop running code and wait for transfers before resetting the simulator.');
                    return;
                }
                if (await vscode.commands.executeCommand('micropython-ide.stopSimulator'))
                    await vscode.commands.executeCommand('micropython-ide.startSimulator');
                return;
            }
            const hrArgs = [scriptPath, '--python', venvPython, 'hard_reset', '--port', resetPort];

            vscode.window.showInformationMessage(`Sending hard reset to ${redactDevicePort(gRemoteDevicePort)}...`);
            try {
                // Proven 2.6.1 serial daemon has no inline hard-reset
                // protocol. The queue releases its COM handle BEFORE the
                // backend opens it, then restores the shared REPL in finally.
                const code = await wsQueue.run(
                    () => _spawnAsync(venvPython, hrArgs, { queueOwnsHandoff: true }),
                    'Hard Reset (exclusive handoff)', false, resetPort
                );
                if (code !== 0) {
                    throw new Error('Reset backend failed; see MicroPython IDE Output for details.');
                }
            } catch (e) {
                vscode.window.showErrorMessage(`Hard reset failed: ${e.message}`);
            }
        })
    );

    async function uploadFolderProtected(localFolderPath, remoteDestPath, port, virtualSession) {
        const sources = [];
        const walk = (dir) => {
            for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, e.name);
                if (e.isSymbolicLink()) throw new Error('Linked upload entries are not supported.');
                if (e.isDirectory()) walk(full);
                else sources.push({local:full,remote:require('./deviceUploadPaths').remoteJoin(
                    remoteDestPath,path.relative(localFolderPath,full))});
                if (sources.length > 512) throw new Error('Upload exceeds backup entry limits.');
            }
        };
        const stat=fs.lstatSync(localFolderPath);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Choose a regular local upload folder.');
        walk(localFolderPath);
        if (!sources.length) throw new Error('Local upload folder is empty.');
        const entries=require('./protectedFileMutation').collectUploads(sources);
        return fileRecovery.protect(port,{kind:'upload',entries,virtualSession});
    }

    // Upload the selected local file to its mirrored device path.
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.uploadFileToDevice', async (uri) => {
            const uploadPort = gRemoteDevicePort;
            const uploadSession = /^tcp:/i.test(uploadPort || '') ? (virtualFiles.diskFor(uploadPort)?.sessionId || 'unavailable') : undefined;
            if (['mps-device', 'mps-compare'].includes((uri || vscode.window.activeTextEditor?.document.uri)?.scheme)) {
                vscode.window.showWarningMessage('This action requires a local file. Save device edits with Ctrl+S, or download a local copy.');
                return;
            }
            const filePath = uri ? uri.fsPath : vscode.window.activeTextEditor?.document.fileName;
            if (!filePath) {
                vscode.window.showWarningMessage('No file selected to upload.');
                return;
            }
            if (gDeviceFirmware === 'CircuitPython') {
                const localRoot = getLocalCodeRootCpy(filePath);
                await cpUploadFiles([filePath], localRoot);
                return;
            }
            if (!gRemoteDevicePort) {
                vscode.window.showWarningMessage('No device port set. Run "Refresh Device Files" first.');
                return;
            }
            if (gRemoteDevicePort.startsWith('tcp:') && !virtualFiles.transferPort(gRemoteDevicePort)) {
                vscode.window.showWarningMessage('Open Simulator Shell first. This target must expose a persistent filesystem.');
                return;
            }
            const operation = createDeviceOperation(outputChannel, 'File upload', filePath);
            try {
                const document = vscode.workspace.textDocuments.find(doc => doc.fileName === filePath && doc.isDirty);
                if (document && !(await document.save())) {
                    throw new Error('Save the edited local file before uploading.');
                }
                if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
                    throw new Error('Local upload file does not exist: ' + filePath);
                }
                const deviceRoot = isXBeeDevice() ? '/flash' : '/';
                const destPath = fileRemotePath(filePath, gDeviceCodeDir, deviceRoot);
                operation.progress(filePath + ' → ' + destPath +
                    ' (' + redactDevicePort(gRemoteDevicePort) + ')');

                const entries=require('./protectedFileMutation').collectUploads([{local:filePath,remote:destPath}]);
                const result=await fileRecovery.protect(uploadPort,{kind:'upload',entries,virtualSession:uploadSession});
                if (result.status==='cancelled') {
                    operation.cancel('Backup or upload not confirmed; existing device files unchanged.');
                    return;
                }
                operation.success(filePath + ' → ' + destPath);
            } catch (error) {
                operation.fail(error);
                vscode.window.showErrorMessage('Upload failed: ' + error.message);
            }
        })
    );

    // Upload a folder. The project's code root maps to device '/', not '/main'.
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.uploadFolderToDevice', async (uri) => {
            const uploadPort = gRemoteDevicePort;
            const uploadSession = /^tcp:/i.test(uploadPort || '') ? (virtualFiles.diskFor(uploadPort)?.sessionId || 'unavailable') : undefined;
            const folderPath = uri ? uri.fsPath : null;
            if (!folderPath) {
                vscode.window.showWarningMessage('No folder selected.');
                return;
            }
            if (gDeviceFirmware === 'CircuitPython') {
                const files = [];
                const walk = dir => {
                    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
                        const full = path.join(dir, e.name);
                        if (e.isDirectory()) walk(full);
                        else files.push(full);
                    }
                };
                walk(folderPath);
                await cpUploadFiles(files, getLocalCodeRootCpy(folderPath));
                return;
            }
            if (!gRemoteDevicePort) {
                vscode.window.showWarningMessage('No device port set. Run "Refresh Device Files" first.');
                return;
            }
            if (gRemoteDevicePort.startsWith('tcp:') && !virtualFiles.transferPort(gRemoteDevicePort)) {
                vscode.window.showWarningMessage('Open Simulator Shell first. This target must expose a persistent filesystem.');
                return;
            }
            const operation = createDeviceOperation(outputChannel, 'Folder upload', folderPath);
            try {
                if (!fs.existsSync(folderPath) || !fs.statSync(folderPath).isDirectory()) {
                    throw new Error('Local folder does not exist: ' + folderPath);
                }
                const fileCount = countLocalUploadFiles(folderPath);
                if (!fileCount) throw new Error('Local upload folder is empty: ' + folderPath);
                const deviceRoot = isXBeeDevice() ? '/flash' : '/';
                const dest = folderRemotePath(folderPath, gDeviceCodeDir, deviceRoot);
                operation.progress(folderPath + ' → ' + dest);
                const result=await uploadFolderProtected(folderPath,dest,uploadPort,uploadSession);
                if (result.status==='cancelled') {
                    operation.cancel('Backup or upload not confirmed; existing device files unchanged.');
                    return;
                }
                operation.success(fileCount + ' file(s): ' + folderPath + ' → ' + dest);
            } catch (error) {
                operation.fail(error);
                vscode.window.showErrorMessage('Upload failed: ' + error.message);
            }
        })
    );

    // Upload the configured project code root to device root.
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.uploadProjectToDevice', async () => {
            const uploadPort = gRemoteDevicePort;
            const uploadSession = /^tcp:/i.test(uploadPort || '') ? (virtualFiles.diskFor(uploadPort)?.sessionId || 'unavailable') : undefined;
            if (!gDeviceCodeDir) {
                vscode.window.showWarningMessage('No valid project code directory. Refresh Device Files and check device.cfg.');
                return;
            }
            if (gDeviceFirmware === 'CircuitPython') {
                let localTarget = gDeviceCodeDir;
                if (/^[A-Za-z]:[/\\]?$/.test(localTarget)) {
                    const folders = vscode.workspace.workspaceFolders;
                    if (!folders?.length) {
                        vscode.window.showWarningMessage('No local project folder to upload.');
                        return;
                    }
                    localTarget = path.join(folders[0].uri.fsPath, 'main');
                }
                const allFiles = [];
                const walk = dir => {
                    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
                        const full = path.join(dir, e.name);
                        if (e.isDirectory()) walk(full);
                        else allFiles.push(full);
                    }
                };
                walk(localTarget);
                await cpUploadFiles(allFiles, localTarget);
                return;
            }
            if (!gRemoteDevicePort) {
                vscode.window.showWarningMessage('No device port set. Run "Refresh Device Files" first.');
                return;
            }
            if (gRemoteDevicePort.startsWith('tcp:') && !virtualFiles.transferPort(gRemoteDevicePort)) {
                vscode.window.showWarningMessage('Open Simulator Shell first. This target must expose a persistent filesystem.');
                return;
            }
            const operation = createDeviceOperation(outputChannel, 'Project upload', gDeviceCodeDir);
            try {
                if (!fs.existsSync(gDeviceCodeDir) || !fs.statSync(gDeviceCodeDir).isDirectory()) {
                    throw new Error('Project code directory does not exist: ' + gDeviceCodeDir);
                }
                const fileCount = countLocalUploadFiles(gDeviceCodeDir);
                if (!fileCount) throw new Error('Project code directory is empty: ' + gDeviceCodeDir);
                const dest = isXBeeDevice() ? '/flash' : '/';
                operation.progress(gDeviceCodeDir + ' → ' + dest);
                const result=await uploadFolderProtected(gDeviceCodeDir,dest,uploadPort,uploadSession);
                if (result.status==='cancelled') {
                    operation.cancel('Backup or upload not confirmed; existing device files unchanged.');
                    return;
                }
                operation.success(fileCount + ' file(s): ' + gDeviceCodeDir + ' → ' + dest);
            } catch (error) {
                operation.fail(error);
                vscode.window.showErrorMessage('Upload failed: ' + error.message);
            }
        })
    );

    // Choose Run Target (Host / MCU)
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.chooseRunTarget', () => {
            const policy = currentRunPolicy();
            if (!policy.run) { vscode.window.showWarningMessage(policy.reason); return; }
            const options = [];
            if (policy.host) options.push({ label: '$(device-desktop) Run from PC files', target: 'Host' });
            options.push({ label: '$(circuit-board) Run on device', target: 'MCU' });

            const qp = vscode.window.createQuickPick();
            qp.items = options;
            qp.placeholder = `Current: Run on ${currentTarget}`;

            qp.activeItems = [options.find(item => item.target === currentTarget) || options[0]];
            qp.onDidAccept(() => {
                const selected = qp.selectedItems[0];
                if (!selected) return;
                const latest = currentRunPolicy();
                if (!latest.run || (selected.target === 'Host' && !latest.host)) {
                    qp.hide();
                    vscode.window.showWarningMessage('Run mode is no longer available for this device.');
                    return;
                }
                currentTarget = /** @type {any} */ (selected).target;
                updateRunTargetButton();
                console.log(`Run target changed to: ${currentTarget}`);
                qp.hide();
            });

            qp.onDidHide(() => qp.dispose());
            qp.show();
        })
    );

    // Choose Run Transport (USB / Wi-Fi)
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.chooseRunPort', async () => {
            if (simulatorState() !== 'idle') {
                vscode.window.showWarningMessage('Stop the simulator before selecting a physical device.');
                return;
            }
            if (!gRemoteDevicePort) {
                vscode.window.showWarningMessage('No device connected. Refresh first.');
                return;
            }
            const items = await _buildRunPortOptions();
            if (!items) {
                vscode.window.showInformationMessage(
                    'WebREPL is not enabled. Only USB is available.'
                );
                return;
            }
            const pick = await vscode.window.showQuickPick(items, {
                placeHolder: 'Choose run transport'
            });
            if (!pick) return;
            const newPort = /** @type {any} */ (pick).port;
            try {
                gRemoteDevicePort = await saveSelectedDevicePort(newPort);
                fileSyncController?.selectionChanged();
                fileRecovery?.selectionChanged();
            } catch (error) {
                vscode.window.showErrorMessage('Cannot save selected run port: ' + error.message);
                return;
            }

            updateDeviceStatusBar();
            if (deviceFileExplorer) {
                const isCp = gDeviceFirmware === 'CircuitPython' || (gDeviceCodeDir && /^[A-Za-z]:[/\\]?$/.test(gDeviceCodeDir.replace(/[/\\]+$/, '') + '\\'));
                deviceFileExplorer.setPort(gRemoteDevicePort, gDeviceCodeDir, isCp);
            }
        })
    );

    // Debug firmware download GUIDE: never flash unqualified firmware
    // automatically, and never upload debugger Python helpers to the device.
    // Match the exact board before opening a hardware-test build.
    function loadDebugFirmwareConfig() {
        const cfgPath = path.join(context.extensionPath, 'src', 'debug_firmware.json');
        try {
            const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
            return Array.isArray(cfg.boards) ? cfg.boards : [];
        } catch (e) {
            vscode.window.showErrorMessage('Cannot load debug firmware catalog: ' + e.message);
            return [];
        }
    }

    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.flashDebugFirmware', async (channel) => {
            const boards = loadDebugFirmwareConfig();
            if (!boards.length) return;
            // The published firmware repository is the only distribution
            // authority. Never directly download branch-tip or mutable
            // TestBuilds binaries through Studio's stable-release action.
            let routes;
            try {
                routes = require('./firmwareRoutes').firmwareRoutes(boards, channel);
            } catch (error) {
                vscode.window.showErrorMessage('Invalid debugger firmware catalog: ' + error.message);
                return;
            }
            const { standardBoardItems } = require('./flashFirmware');
            const filtered = (typeof channel === 'string' ? channel : channel?.channel) !== undefined;
            const boardItems = standardBoardItems().filter(item =>
                !filtered || routes.some(route => route.board.board_id === item.board));
            const selected = await vscode.window.showQuickPick(boardItems, {
                title: 'Step 1 — Choose your board',
                placeHolder: 'Choose the exact model printed on your board.'
            });
            if (!selected || !boardItems.includes(selected)) return;
            const boardRoutes = routes.filter(route => route.board.board_id === selected.board);
            const choices = [];
            if (!filtered) choices.push({
                label: 'Standard MicroPython',
                description: 'For normal Python programming',
                standard: true
            });
            for (const route of boardRoutes) {
                const multipleTests = boardRoutes.some(item => item.kind === 'preview') &&
                    boardRoutes.some(item => item.kind === 'experimental');
                const label = route.kind === 'approved' ? 'MicroPython with Debugger — Tested'
                    : route.kind === 'unavailable' ? 'Debugger — Not available'
                    : route.kind === 'experimental' && multipleTests ? 'MicroPython with Debugger — Newer test build'
                    : 'MicroPython with Debugger — Testing version';
                const description = route.kind === 'approved' ? 'For breakpoints and stepping'
                    : route.kind === 'unavailable' ? 'Use Standard MicroPython instead'
                    : route.kind === 'preview' && multipleTests ? 'Earlier test build — not fully tested'
                    : 'Not fully tested';
                choices.push({ label, description, route });
            }
            if (!filtered && !boardRoutes.length) choices.push({
                label: 'Debugger — Not available',
                description: 'Use Standard MicroPython instead'
            });
            const choice = await vscode.window.showQuickPick(choices, {
                title: 'Step 2 — Choose firmware for ' + selected.label,
                placeHolder: 'Choose normal programming or debugging.'
            });
            if (!choice || !choices.includes(choice)) return;
            if (choice.standard) {
                await downloadFirmware(outputChannel, selected.board);
                return;
            }
            if (!choice.route) {
                vscode.window.showInformationMessage('Debugger firmware is not available for this board. Use Standard MicroPython.');
                return;
            }
            const pick = choice.route;
            const board = pick.board;
            if (pick.kind === 'unavailable') {
                const action = await vscode.window.showWarningMessage(
                    board.label + ': Debugger firmware is not available.',
                    { modal: true, detail: '[1] Use Standard MicroPython instead.\n[2] Never install firmware for another board.' }, 'More information');
                if (action === 'More information') {
                    await vscode.env.openExternal(vscode.Uri.parse(pick.page));
                }
                return;
            }
            const approved = pick.kind === 'approved';
            const message = board.label + (approved ? ': Tested debugger firmware' : ': Debugger firmware — testing only');
            const detail = approved
                ? '[1] Check your exact board.\n[2] Back up your files.\n[3] Download and follow the installation instructions.\nStudio checks the file before saving. Studio never flashes debugger firmware automatically.'
                : '[1] Check your exact board.\n[2] Back up device files before any manual flashing.\n[3] Read the board instructions before installing.\nExperimental debugger firmware for debugging and testing your own code ONLY. NOT FOR PRODUCTION USE.\n' + pick.description;
            const answer = approved
                ? await vscode.window.showWarningMessage(message, { modal: true, detail }, 'Download firmware', 'Open instructions')
                : await vscode.window.showWarningMessage(message, { modal: true, detail }, 'Open instructions');
            if (!answer) return;
            if (approved && answer === 'Download firmware') {
                let folder;
                try {
                    const { approvedArtifact, saveVerifiedArtifact } = require('./firmwareArtifact');
                    const artifact = approvedArtifact(board);
                    const root = path.join(context.globalStorageUri.fsPath, 'verified-firmware');
                    await fs.promises.mkdir(root, { recursive: true });
                    folder = await fs.promises.mkdtemp(path.join(root, 'download-'));
                    const destination = path.join(folder, artifact.filename);
                    await saveVerifiedArtifact(board, destination);
                    const action = await vscode.window.showInformationMessage(
                        board.label + ' firmware downloaded and checked. Nothing installed on the board. Follow the board instructions.',
                        'Show Download');
                    if (action === 'Show Download') await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(destination));
                } catch (error) {
                    if (folder) await fs.promises.rm(folder, { recursive: true, force: true }).catch(() => {});
                    vscode.window.showErrorMessage('Verified firmware download failed: ' + error.message);
                }
                return;
            }
            const url = pick.page;
            const uri = vscode.Uri.parse(url);
            if (uri.scheme !== 'https' || uri.authority !== 'github.com' ||
                !uri.path.startsWith('/niwantha33/micropython_live_dbg_firmware/')) {
                vscode.window.showErrorMessage('Invalid firmware download URL.');
                return;
            }
            await vscode.env.openExternal(uri);
        })
    );

    // Native VS Code Run & Debug uses the existing firmware-first debug bridge.
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.disconnectDeviceShell', async () => {
            try {
                const result = await require('./disconnectDeviceShell').disconnectIdleShell(
                    connectionManager, wsQueue,
                    () => !!vscode.debug.activeDebugSession,
                    async port => (await vscode.window.showWarningMessage(
                        'Disconnect from Shell?',
                        { modal: true, detail: '[1] Stop your program first.\n[2] Disconnect ' + redactDevicePort(port || '') + '.\nThe board will not reset.' }, 'Disconnect Device')) === 'Disconnect Device'
                );
                if (result === 'disconnected') {
                    updateDeviceStatusBar();
                    vscode.window.showInformationMessage('Device Shell disconnected.');
                }
            } catch (error) {
                vscode.window.showErrorMessage('Disconnect device: ' + error.message);
            }
        }),
        vscode.commands.registerCommand('micropython-ide.connectSharedSerial', async () => {
            let activating = false;
            try {
                const folder = vscode.workspace.workspaceFolders?.[0];
                const port = await resolveReplPort('', gRemoteDevicePort, folder);
                if (!port || !(/^(?:COM[1-9][0-9]*|\/dev\/[^\s]+)$/i.test(port))) throw new Error('Select your ESP32 USB port first.');
                if (gDeviceFirmware === 'CircuitPython') throw new Error('Install the MicroPython shared serial debug firmware first.');
                if (vscode.debug.activeDebugSession || connectionManager.sharedSerial)
                    throw new Error('End the existing debug session first.');
                if ((connectionManager.isConnected || connectionManager.daemonProcess) &&
                    !samePort(connectionManager.portName, port))
                    throw new Error('Disconnect the other board first.');
                const consent = await vscode.window.showWarningMessage(
                    'Start shared serial debugger on ' + redactDevicePort(port) + '?',
                    { modal: true, detail: '[1] Stop running code and close other serial tools.\n[2] Use revision 2 shared serial debug firmware.\nStudio will disconnect Shell and use the same USB port. No automatic reset.' },
                    'Start Debug');
                if (consent !== 'Start Debug') return;
                if (!samePort(await resolveReplPort('', gRemoteDevicePort, folder), port) ||
                    vscode.debug.activeDebugSession || connectionManager.sharedSerial)
                    throw new Error('Board or debug session changed. Click Start Debug again.');
                if (connectionManager.isConnected || connectionManager.daemonProcess) {
                    if (!samePort(connectionManager.portName, port))
                        throw new Error('Disconnect the other board first.');
                    const result = await require('./disconnectDeviceShell').disconnectIdleShell(
                        connectionManager, wsQueue, () => !!vscode.debug.activeDebugSession,
                        async selected => samePort(selected, port)
                    );
                    if (result !== 'disconnected') return;
                }
                if (connectionManager.isConnected || connectionManager.daemonProcess ||
                    connectionManager._connectPromise || wsQueue.pending ||
                    vscode.debug.activeDebugSession ||
                    !samePort(await resolveReplPort('', gRemoteDevicePort, folder), port))
                    throw new Error('USB ownership changed. Click Start Debug again.');
                activating = true;
                await connectionManager.connect(port, 115200, { sharedSerial: true, confirmIdle: true });
                const result = await connectionManager.runCodeSilently('import mpy_studio_mux_start; mpy_studio_mux_start.start()');
                if (result.stderr && result.stderr.trim()) throw new Error(result.stderr);
                await openDeviceTerminal(context, port);
                const attached = await vscode.debug.startDebugging(folder, {
                    type: 'micropython-studio', request: 'attach',
                    name: 'MicroPython Studio: Shared Serial (Experimental)',
                    replPort: port, debugPort: port, sharedSerial: true
                });
                if (!attached) throw new Error('Debugger attach failed.');
            } catch (error) {
                if (activating && connectionManager.sharedSerial) {
                    try { await connectionManager.disconnect(); } catch (_) {}
                }
                vscode.window.showErrorMessage('Shared serial: ' + error.message);
            }
        }),
        vscode.commands.registerCommand('micropython-ide.confirmSharedSerialReset', async (requestedPort) => {
            const port = typeof requestedPort === 'string' ? requestedPort : gRemoteDevicePort;
            if (!port || !samePort(port, gRemoteDevicePort)) return false;
            if (!connectionManager.requiresSharedReset(port)) return true;
            if (connectionManager.daemonProcess || connectionManager.isConnected || connectionManager._connectPromise) {
                vscode.window.showErrorMessage('Wait for the debugger to disconnect before resetting the board.');
                return false;
            }
            const consent = await vscode.window.showWarningMessage(
                'Reset your board first.',
                { modal: true, detail: '[1] Press the board RESET button.\n[2] Click Board Reset Completed.' }, 'Board Reset Completed');
            if (consent !== 'Board Reset Completed' || !samePort(port, gRemoteDevicePort)) return false;
            try { connectionManager.confirmSharedReset(port); return true; }
            catch (error) { vscode.window.showErrorMessage(error.message); return false; }
        }),
        vscode.commands.registerCommand('micropython-ide.disconnectSharedSerial', async () => {
            if (!connectionManager.sharedSerial) return;
            try {
                await connectionManager.disconnect();
                await updateDebugAdapterStatusBar();
                vscode.window.showInformationMessage('Shared serial disconnected. Reset the board before reconnecting.');
            } catch (error) { vscode.window.showErrorMessage(error.message); }
        }),
        vscode.commands.registerCommand('micropython-ide.startDebug', async () => {
            try {
                const folder = vscode.workspace.workspaceFolders?.[0];
                const target = await require('./debugProjectConfig').resolveStartDebugTransport(folder, gRemoteDevicePort);
                if (!target.replPort) throw new Error('Select the board USB port first.');
                if (target.shared && !connectionManager.sharedSerial) {
                    await vscode.commands.executeCommand('micropython-ide.connectSharedSerial');
                    return;
                }
                await vscode.debug.startDebugging(folder, {
                    type: 'micropython-studio',
                    request: 'attach',
                    name: 'MicroPython Studio: Attach to hardware',
                    replPort: target.replPort,
                    ...(target.shared ? { debugPort: target.replPort, sharedSerial: true } : {})
                });
            } catch (error) {
                vscode.window.showErrorMessage('Start Debug: ' + error.message);
            }
        }),
        vscode.commands.registerCommand('micropython-ide.configureNativeDebug', async () => {
            const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            if (!folder) {
                vscode.window.showWarningMessage('Open a MicroPython project before configuring debugging.');
                return;
            }
            const root = await findProjectRoot(folder);
            if (!root) {
                vscode.window.showErrorMessage('No device.cfg found for this project.');
                return;
            }
            const vscodeDir = path.join(root, '.vscode');
            const launchPath = path.join(vscodeDir, 'launch.json');
            try {
                if (!fs.existsSync(launchPath)) {
                    fs.mkdirSync(vscodeDir, { recursive: true });
                    const launch = {
                        version: '0.2.0',
                        configurations: [{
                            type: 'micropython-studio',
                            request: 'attach',
                            name: 'MicroPython Studio: Attach to hardware',
                            replPort: '',
                            debugPort: ''
                        }]
                    };
                    fs.writeFileSync(launchPath, JSON.stringify(launch, null, 2) + '\n', {
                        encoding: 'utf8', flag: 'wx'
                    });
                } else {
                    // Existing launch.json may be JSONC. Never overwrite
                    // another debugger's configurations or comments.
                    vscode.window.showInformationMessage(
                        'Existing launch.json preserved. Use Add Configuration to add the MicroPython Studio attach profile.'
                    );
                }
                const doc = await vscode.workspace.openTextDocument(launchPath);
                await vscode.window.showTextDocument(doc);
            } catch (error) {
                vscode.window.showErrorMessage('Cannot configure MicroPython debugging: ' + error.message);
            }
        }),
        vscode.commands.registerCommand('micropython-ide.openLegacyDebugPanel', async () => {
            const venvPython = getVenvPythonPath(getVenvPythonPathFolder());
            try {
                const cfgPath = await getActiveDeviceConfigPath();
                const folder = vscode.workspace.workspaceFolders?.[0];
                const replPort = await resolveReplPort('', gRemoteDevicePort, folder);
                await startDebugger(context, replPort, venvPython, async repl => {
                    const port = await chooseDebugAdapter(cfgPath, repl);
                    if (port) await updateDebugAdapterStatusBar();
                    return port;
                });
            } catch (error) {
                vscode.window.showErrorMessage('Cannot configure legacy debugger: ' + error.message);
            }
        }),
        vscode.commands.registerCommand('micropython-ide.configureDebugAdapter', async () => {
            try {
                const cfgPath = await getActiveDeviceConfigPath();
                const folder = vscode.workspace.workspaceFolders?.[0];
                const replPort = await resolveReplPort('', gRemoteDevicePort, folder);
                if (!replPort || /^wss?:/i.test(replPort)) {
                    vscode.window.showWarningMessage('Select the board USB port first, then the debug port.');
                    return;
                }
                if (vscode.debug.activeDebugSession || connectionManager.sharedSerial)
                    throw new Error('Stop the debugger before changing its port.');
                const port = await configureDebugPort(cfgPath, replPort, {
                    canSave: async () => !vscode.debug.activeDebugSession && !connectionManager.sharedSerial &&
                        cfgPath === await getActiveDeviceConfigPath() &&
                        samePort(replPort, await resolveReplPort('', gRemoteDevicePort, folder))
                });
                if (!port) return;
                await updateDebugAdapterStatusBar();
                vscode.window.showInformationMessage('Debug port saved: ' + port);
            } catch (error) {
                vscode.window.showErrorMessage('Cannot save debug adapter: ' + error.message);
            }
        }),
        vscode.commands.registerCommand('micropython-ide.showDebuggerDetails', async () => {
            if (!showDebuggerDetails()) {
                vscode.window.showInformationMessage(
                    'No MicroPython debugger is connected. Click Start Debug first.'
                );
            }
        }),
        vscode.commands.registerCommand('micropython-ide.verifyDeviceMain', async () => {
            try {
                if (vscode.debug.activeDebugSession?.type === 'micropython-studio') {
                    vscode.window.showWarningMessage(
                        'Stop native debugging before comparing main.py. Reading the device REPL can interrupt paused execution.'
                    );
                    return;
                }
                const configPath = await getActiveDeviceConfigPath();
                const projectRoot = path.dirname(configPath);
                const editorDoc = vscode.window.activeTextEditor?.document;
                // Only canonical project entry-point locations qualify.
                // An unrelated nested lib/main.py must never be uploaded over
                // the device's root /main.py merely because it was active.
                const candidates = [
                    gDeviceCodeDir ? path.join(gDeviceCodeDir, 'main.py') : null,
                    path.join(projectRoot, 'main', 'main.py'),
                    path.join(projectRoot, 'main.py')
                ].filter(Boolean);
                const canonicalRoot = fs.realpathSync(projectRoot);
                const localPath = candidates.find(candidate =>
                    fs.existsSync(candidate) &&
                    isInsideProject(canonicalRoot, fs.realpathSync(candidate)));
                if (!localPath) {
                    vscode.window.showWarningMessage(
                        'No local main.py found. Open main/main.py in this MicroPython project first.'
                    );
                    return;
                }
                const localDoc = editorDoc?.fileName === localPath
                    ? editorDoc : await vscode.workspace.openTextDocument(localPath);
                const localSource = localDoc.getText();
                if (Buffer.byteLength(localSource, 'utf8') > 64 * 1024) {
                    throw new Error('main.py is over 64 KiB; use Device Files to compare larger programs.');
                }
                const port = gRemoteDevicePort;
                if (!connectionManager.isConnected || connectionManager.isSuspended ||
                    connectionManager.isReconnecting || !samePort(connectionManager.portName, port)) {
                    throw new Error('Open Shell on the saved USB REPL port before comparing /main.py.');
                }
                const approved = await vscode.window.showWarningMessage(
                    'Read /main.py from ' + port + ' and compare with the editor? The raw REPL may interrupt running MicroPython code. Check that the board is idle (>>>).',
                    { modal: true }, 'Compare Code'
                );
                if (approved !== 'Compare Code') return;
                let remote = null;
                try {
                    remote = await wsQueue.run(
                        () => connectionManager.catFile('/main.py'),
                        'Verify device main.py', true
                    );
                } catch (error) {
                    const message = String(error.message || error);
                    if (!/CAT_ERR:|ENOENT|no such file/i.test(message)) throw error;
                }
                const comparison = remote ? comparePythonSource(localSource, remote) : null;
                if (comparison?.same) {
                    vscode.window.showInformationMessage(
                        'Local main.py matches device /main.py. If import main was already executed, MicroPython may still use the cached module. Remove it from sys.modules and re-import, or deliberately reset when safe.'
                    );
                    return;
                }
                const choice = await vscode.window.showWarningMessage(
                    remote
                        ? 'The Pico /main.py differs from your editor copy. This explains why main.fxn() may return even though the local file contains while True.'
                        : 'The Pico has no readable /main.py. Upload the local main.py before running it.',
                    { modal: true }, 'Upload Local main.py', 'Show Device Copy'
                );
                if (choice === 'Show Device Copy' && remote) {
                    const remoteDoc = await vscode.workspace.openTextDocument({
                        language: 'python', content: remote.toString('utf8')
                    });
                    await vscode.commands.executeCommand('vscode.diff',
                        remoteDoc.uri, localDoc.uri, 'Pico /main.py (left) ↔ local main.py (right)');
                }
                if (choice !== 'Upload Local main.py') return;
                if (localDoc.isDirty && !(await localDoc.save())) {
                    throw new Error('Local main.py could not be saved; upload cancelled.');
                }
                await vscode.commands.executeCommand(
                    'micropython-ide.uploadFileToDevice', vscode.Uri.file(localPath)
                );
                // Upload commands can report success despite backend errors.
                // Read back the actual device file before saying it was fixed.
                const updated = await wsQueue.run(
                    () => connectionManager.catFile('/main.py'),
                    'Verify uploaded main.py', true
                );
                const diskSource = fs.readFileSync(localPath);
                if (!comparePythonSource(diskSource, updated).same) {
                    throw new Error('Upload verification failed: device /main.py still differs from local main.py.');
                }
                vscode.window.showInformationMessage(
                    'Verified: device /main.py now matches your project. A previous import main is still cached. At the idle REPL run: import sys; sys.modules.pop("main", None); import main; main.fxn().'
                );
            } catch (error) {
                vscode.window.showErrorMessage('Check MCU main.py: ' + error.message);
            }
        }),
        vscode.commands.registerCommand('micropython-ide.openMemoryAnalyzer', () => memoryAnalyzer.open())
    );

    try {
        selectedSimulatorTarget = getTarget(context.workspaceState?.get('simulatorTarget', DEFAULT_TARGET)).id;
    } catch (_) { selectedSimulatorTarget = DEFAULT_TARGET; }

    context.subscriptions.push(vscode.commands.registerCommand('micropython-ide.selectSimulatorTarget', async () => {
        if (simulatorState() !== 'idle') {
            vscode.window.showWarningMessage('Stop the simulator before changing its target.');
            return;
        }
        const fs = require('fs');
        const path = require('path');
        let manifest;
        try {
            manifest = JSON.parse(fs.readFileSync(path.join(context.extensionPath, 'resource', 'simulator-manifest.json'), 'utf8'));
        } catch (_) { manifest = null; }
        const items = TARGETS.map(target => ({
            label: target.label,
            description: target.id === selectedSimulatorTarget ? 'Selected' : '',
            detail: target.board + (isTargetEnabled(target, manifest) ? ' · Available' : ' · Not qualified'),
            target
        }));
        const choice = await vscode.window.showQuickPick(items, { placeHolder: 'Select a simulator target' });
        if (!choice) return;
        if (simulatorState() !== 'idle') return;
        if (!isTargetEnabled(choice.target, manifest)) {
            vscode.window.showWarningMessage(choice.target.label + ' is not yet qualified for this release.');
            return;
        }
        selectedSimulatorTarget = choice.target.id;
        simulatorBoardView.update(selectedSimulatorTarget, 'preview');
        await context.workspaceState?.update('simulatorTarget', selectedSimulatorTarget);
        updateSimulatorButton('idle');
    }));

    // Start QEMU Simulator
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.startSimulator', async () => {
            if (simulatorState() !== 'idle') return false;
            // A prior TCP client may still be unwinding after its QEMU exits.
            // Never let queued device operations reconnect to the replacement.
            if (wsQueue.pending || runLifecycle.active) {
                vscode.window.showWarningMessage('Wait for the previous device operation to finish before starting the simulator.');
                return false;
            }
            const previousPort = gRemoteDevicePort;
            const previousFirmware = gDeviceFirmware;
            const previousCodeDir = gDeviceCodeDir, previousConfigPath = gDeviceConfigPath;
            let simulatorPort;
            updateSimulatorButton('starting');
            try {
                const started = await startSimulator(context, outputChannel, async (newPort, signal) => {
                    const projectFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
                    const root = projectFolder ? await findProjectRoot(projectFolder) : null;
                    const config = root ? path.join(root, 'device.cfg') : null;
                    const localCode = config ? require('./deviceUploadPaths').resolveProjectCodeDir(root,
                        await getConfigValue(config, 'filePath', 'deviceCodeDir')) : null;
                    if (signal.aborted) return;
                    // Simulator ports are temporary. Never replace saved USB COM.
                    simulatorPort = newPort;
                    gRemoteDevicePort = newPort;
                    gDeviceFirmware = 'MicroPython';
                    gDeviceCodeDir = localCode;
                    gDeviceConfigPath = config;
                    if (deviceFileTreeView) deviceFileTreeView.message = virtualFiles.diskFor(newPort) ? 'Open Shell to check the virtual filesystem.' : 'This target does not yet have qualified persistent device files.';
                    fileSyncController?.selectionChanged();
                    fileRecovery?.selectionChanged();
                    updateDeviceStatusBar();
                    updateRunTargetButton();
                    deviceFileExplorer?.setPort(newPort, gDeviceCodeDir, false);
                    updateSimulatorButton('running');
                }, () => {
                    simulatorBoardView.update(selectedSimulatorTarget, 'stopped');
                    if (simulatorPort) {
                        cancelSimulatorRun();
                        if (samePort(connectionManager.portName, simulatorPort))
                            void connectionManager.disconnect().catch(error => console.warn('Simulator Shell disconnect:', error.message));
                    }
                    // Restore only the selection this simulator owned.
                    if (simulatorPort && gRemoteDevicePort === simulatorPort) {
                        gRemoteDevicePort = previousPort;
                        gDeviceFirmware = previousFirmware;
                        gDeviceCodeDir = previousCodeDir;
                        gDeviceConfigPath = previousConfigPath;
                        if (deviceFileTreeView) deviceFileTreeView.message = undefined;
                        fileSyncController?.selectionChanged();
                        fileRecovery?.selectionChanged();
                        updateDeviceStatusBar();
                        updateRunTargetButton();
                        const isCp = gDeviceFirmware === 'CircuitPython';
                        deviceFileExplorer?.setPort(gRemoteDevicePort, gDeviceCodeDir, isCp);
                    }
                    updateSimulatorButton('idle');
                }, selectedSimulatorTarget);
                if (started && simulatorState() === 'running') {
                    try { simulatorBoardView.show(selectedSimulatorTarget, 'running'); }
                    catch (error) { console.warn('Simulator board view:', error.message); }
                }
                if (started && simulatorState() === 'running' && virtualFiles.diskFor(gRemoteDevicePort))
                    await vscode.commands.executeCommand('micropython-ide.openShell');
                return started;
            } catch (error) {
                vscode.window.showErrorMessage('Simulator start failed: ' + error.message);
                updateSimulatorButton(simulatorState());
                return false;
            }
        })
    );

    // Stop QEMU Simulator
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.stopSimulator', async () => {
            if (simulatorState() === 'idle') return false;
            updateSimulatorButton('stopping');
            try {
                cancelSimulatorRun();
                const owner = runLifecycle.active;
                if (require('./devicePortSelection').isSimulatorPort(connectionManager.portName))
                    await connectionManager.disconnect();
                const stopped = await stopSimulator();
                if (owner?.port === 'tcp:127.0.0.1:4444') await owner.done;
                return stopped;
            } catch (error) {
                vscode.window.showErrorMessage('Simulator stop failed: ' + error.message);
                updateSimulatorButton(simulatorState());
                return false;
            }
        })
    );

    // Update Device Port (placeholder — coming soon)
    // Update Device Port (placeholder - coming soon)
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.updateDevicePort', async () => {
            if (simulatorState() !== 'idle') {
                vscode.window.showWarningMessage('Stop the simulator before selecting a physical device.');
                return;
            }
            const port = await vscode.window.showInputBox({
                prompt: 'Enter the device port manually',
                placeHolder: 'e.g. COM3, /dev/ttyUSB0',
                value: gRemoteDevicePort || ''
            });
            if (port) {
                try {
                    gRemoteDevicePort = await saveSelectedDevicePort(port);
                    fileSyncController?.selectionChanged();
                    fileRecovery?.selectionChanged();
                } catch (error) {
                    vscode.window.showErrorMessage('Device port was not saved: ' + error.message);
                    return;
                }

                updateDeviceStatusBar();
                if (deviceFileExplorer) {
                    const isCp = gDeviceFirmware === 'CircuitPython' || (gDeviceCodeDir && /^[A-Za-z]:[/\\]?$/.test(gDeviceCodeDir.replace(/[/\\]+$/, '') + '\\'));
                    deviceFileExplorer.setPort(gRemoteDevicePort, gDeviceCodeDir, isCp);
                }
                vscode.window.showInformationMessage(`Device port set to: ${redactDevicePort(port)}`);
            }
        })
    );

    // Compile .py to .mpy bytecode using mpy_cross
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.compileToBytecode', async (uri) => {
            if (['mps-device', 'mps-compare'].includes((uri || vscode.window.activeTextEditor?.document.uri)?.scheme)) {
                vscode.window.showWarningMessage('This action requires a local file. Save device edits with Ctrl+S, or download a local copy.');
                return;
            }
            // Accept file from right-click (uri) or from the active editor
            const filePath = uri ? uri.fsPath : vscode.window.activeTextEditor?.document.fileName;
            if (!filePath) {
                vscode.window.showWarningMessage('No Python file selected.');
                return;
            }
            if (!filePath.endsWith('.py')) {
                vscode.window.showWarningMessage('Only .py files can be compiled to bytecode.');
                return;
            }

            const venvFolder = getVenvPythonPathFolder();
            const venvPython = getVenvPythonPath(venvFolder);
            const outputFile = filePath.replace(/\.py$/, '.mpy');

            outputChannel.show(true);
            outputChannel.appendLine(`Compiling: ${path.basename(filePath)} → ${path.basename(outputFile)}`);

            execFile(venvPython, ['-m', 'mpy_cross', filePath],
                { timeout: 60000, maxBuffer: 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
                if (error) {
                    outputChannel.appendLine(`[ERROR] ${stderr || error.message}`);
                    vscode.window.showErrorMessage(`Compile failed: ${stderr || error.message}`);
                } else {
                    if (stdout) outputChannel.appendLine(stdout);
                    outputChannel.appendLine(`Done: ${outputFile}`);
                    vscode.window.showInformationMessage(`Compiled → ${path.basename(outputFile)}`);
                }
            });
        })
    );

    // Install package from micropython-lib via mip
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.installPackage', async () => {
            try {
                if (gDeviceFirmware === 'CircuitPython') {
                    // Resolve a real local destination — never the drive itself
                    let localDest = gDeviceCodeDir;
                    if (localDest && /^[A-Za-z]:[/\\]?$/.test(localDest.replace(/[/\\]+$/, '') + '\\')) {
                        const wsFolders = vscode.workspace.workspaceFolders;
                        const wsPath = wsFolders && wsFolders.length > 0 ? wsFolders[0].uri.fsPath : null;
                        const mainPath = wsPath ? path.join(wsPath, 'main') : null;
                        localDest = (mainPath && require('fs').existsSync(mainPath)) ? mainPath : wsPath;
                    }

                    const autoSync = vscode.workspace.getConfiguration('micropythonStudio.circuitpython')
                        .get('autoSyncAfterInstall', false);

                    /** Called only after circup exits successfully (code 0). */
                    const afterInstall = async () => {
                        if (deviceFileExplorer) deviceFileExplorer.refresh();
                        const drive = findCircuitPyDrive();
                        if (!drive || !localDest) return;

                        const syncFiles = (automatic = false) => {
                            const operation = createDeviceOperation(outputChannel,
                                'CircuitPython sync', drive + ' → ' + localDest);
                            try {
                                const result = syncFromCircuitPyDrive(drive, localDest);
                                const errors = Array.isArray(result.errors) ? result.errors : [];
                                if (errors.length) {
                                    throw new Error(errors.length + ' file(s) could not be synchronized: ' +
                                        errors.join('; '));
                                }
                                operation.success(result.copied + ' file(s) copied to local project' +
                                    (automatic ? ' (auto-sync)' : ''));
                            } catch (error) {
                                operation.fail(error);
                                vscode.window.showErrorMessage('CircuitPython sync failed: ' + error.message);
                            }
                        };
                        if (autoSync) {
                            syncFiles(true);
                            return;
                        }
                        const choice = await vscode.window.showInformationMessage(
                            'Package installed. Sync files from ' + drive +
                            ' to local main/ folder? (settings.toml excluded)',
                            'Sync Now', 'Enable Auto-Sync', 'Skip'
                        );
                        if (choice === 'Sync Now') {
                            syncFiles();
                        } else if (choice === 'Enable Auto-Sync') {
                            await vscode.workspace.getConfiguration('micropythonStudio.circuitpython')
                                .update('autoSyncAfterInstall', true, vscode.ConfigurationTarget.Global);
                            syncFiles(true);
                        }
                    };

                    await openCircuitPythonPackageManager(
                        gDeviceCodeDir,
                        runPythonProcess,
                        findCircuitPyDrive,
                        getConfigValue,
                        afterInstall,
                        outputChannel
                    );
                } else {
                    if (gRemoteDevicePort && gRemoteDevicePort.startsWith('tcp:') && !virtualFiles.transferPort(gRemoteDevicePort)) {
                        vscode.window.showWarningMessage(
                            'Open Simulator Shell first. Package installation needs a supported persistent filesystem.'
                        );
                        return;
                    }
                    await openPackageManager(context, gRemoteDevicePort, runPythonProcess, isXBeeDevice(), outputChannel,
                        (port, action, external) => fileRecovery.protect(port, action, external));
                }
                // Package-manager callbacks refresh only after a verified successful install.
            } catch (error) {
                outputChannel.show(true);
                outputChannel.appendLine('[ERROR] Package manager setup failed: ' + error.message);
                vscode.window.showErrorMessage('Package manager setup failed: ' + error.message);
            }
        })
    );

    // The firmware manager is the single discoverable entry point.
    // Existing download commands remain available for compatibility.
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.flashFirmware', async () => {
            const pick = await vscode.window.showQuickPick([
                {
                    label: '$(cloud-download) Download firmware',
                    description: 'Choose your board, then choose normal programming or debugging',
                    type: 'debug'
                },
                {
                    label: '$(search) Check installed Pico debugger firmware',
                    description: 'Check your board without installing anything',
                    type: 'inspect'
                },
                {
                    label: '$(history) Recover backed-up files',
                    description: 'Copy saved files to your computer',
                    type: 'recovery'
                },
                {
                    label: '$(tools) ESP Flash Download Tool',
                    description: 'Install or erase ESP32 firmware manually',
                    type: 'esp-flash'
                },
                {
                    label: '$(shield) Install other firmware',
                    description: 'Use the board instructions',
                    type: 'blocked'
                }
            ], { title: 'Firmware Manager • Choose what you need', placeHolder: 'Download firmware, open ESP Flash Tool or recover files.' });
            if (!pick) return;
            if (pick.type === 'recovery') {
                try {
                    const { readRecord, exportBackup } = require('./firmwareBackup');
                    const root = path.join(context.globalStorageUri.fsPath, 'firmware-backups');
                    await fs.promises.mkdir(root, { recursive: true });
                    const files = await vscode.window.showOpenDialog({ defaultUri: vscode.Uri.file(root),
                        canSelectMany: false, canSelectFiles: true, canSelectFolders: false,
                        filters: { 'Backup manifest': ['json'] }, openLabel: 'Choose backup.json' });
                    if (!files || !files.length) return;
                    const record = await readRecord(files[0].fsPath);
                    const consent = await vscode.window.showWarningMessage(
                        'Export ' + record.entries.length + ' entries from backup for ' + record.board +
                        ' to a new local folder? Files may contain credentials. No device will be written and firmware rollback is not performed.',
                        { modal: true }, 'Export Recovery Files');
                    if (consent !== 'Export Recovery Files') return;
                    const destination = await vscode.window.showOpenDialog({ canSelectFiles:false, canSelectFolders:true,
                        canSelectMany:false, openLabel:'Choose recovery destination' });
                    if (!destination || !destination.length) return;
                    const folder = await exportBackup(record, destination[0].fsPath);
                    outputChannel.appendLine('Verified recovery export: ' + folder);
                    const action = await vscode.window.showInformationMessage(
                        'Recovery files exported and checked. Review before manually restoring to the original board.',
                        'Show Recovery Folder');
                    if (action === 'Show Recovery Folder') await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(folder));
                } catch (error) { vscode.window.showErrorMessage('Recovery export failed: ' + error.message); }
            } else if (pick.type === 'esp-flash') {
                try {
                    const { openEspFlashTool } = require('./espFlashTool');
                    await openEspFlashTool(context, outputChannel, gRemoteDevicePort);
                } catch (error) {
                    vscode.window.showErrorMessage('Cannot open ESP Flash Tool: ' + error.message);
                }
            } else if (pick.type === 'inspect') {
                const { inspectDebugFirmware } = require('./flashFirmware');
                await inspectDebugFirmware(outputChannel);
            } else if (pick.type === 'debug') {
                // The manager must show the entire validated catalog. Keep
                // explicit channel filters for existing internal callers only.
                await vscode.commands.executeCommand('micropython-ide.flashDebugFirmware');
            } else {
                vscode.window.showWarningMessage(BLOCKED_MESSAGE);
            }
        })
    );

    // Download firmware only (no flash)
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.downloadFirmware', async () => {
            await downloadFirmware(outputChannel);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.openDeviceDashboard', async () => {
            await openDeviceDashboard(context, outputChannel, gRemoteDevicePort, async (newPort) => {
                gRemoteDevicePort = await saveSelectedDevicePort(newPort);
                fileSyncController?.selectionChanged();
                fileRecovery?.selectionChanged();

                updateDeviceStatusBar();
                if (deviceFileExplorer) {
                    const isCp = gDeviceFirmware === 'CircuitPython' || (gDeviceCodeDir && /^[A-Za-z]:[/\\]?$/.test(gDeviceCodeDir.replace(/[/\\]+$/, '') + '\\'));
                    if (isCp && gDeviceCodeDir) {
                        deviceFileExplorer.setPort(null, null, false);
                    } else {
                        deviceFileExplorer.setPort(newPort, gDeviceCodeDir, isCp);
                    }
                }
            });
        })
    );

    // Download all files from device → local main/ folder
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.downloadFromDevice', async () => {
            if (require('./devicePortSelection').isSimulatorPort(gRemoteDevicePort)) {
                await vscode.commands.executeCommand('micropython-ide.backupMcuFilesystem');
                return;
            }
            if (!gRemoteDevicePort) {
                vscode.window.showWarningMessage('No device connected. Refresh first.');
                return;
            }
            if (!gDeviceCodeDir) {
                vscode.window.showWarningMessage('No project detected. Open a project first.');
                return;
            }

            let dest = gDeviceCodeDir;
            // If gDeviceCodeDir is a drive root (CircuitPython), use the local project 'main' folder instead
            if (/^[A-Za-z]:[/\\]?$/.test(dest)) {
                const workspaceFolders = vscode.workspace.workspaceFolders;
                if (workspaceFolders && workspaceFolders.length > 0) {
                    dest = path.join(workspaceFolders[0].uri.fsPath, 'main');
                }
            }

            const venvPython = getVenvPythonPath(getVenvPythonPathFolder());
            const scriptPath = path.join(context.extensionPath, 'src', 'mps_backend.py');
            if (connectionManager.sharedSerial) {
                vscode.window.showWarningMessage('Whole-device download is not yet available in shared serial mode. Use Device Files to download individual files, or disconnect and reset first.');
                return;
            }
            const dlArgs = [scriptPath, '--python', venvPython, 'download', '--port', gRemoteDevicePort, '--dest', dest];

            _runDownloadQueued(venvPython, dlArgs);
        })
    );

    // Open WebREPL Terminal (browser-based terminal for ws: connections)
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.openWebReplTerminal', async () => {
            if (gDeviceFirmware === 'CircuitPython') {
                vscode.window.showInformationMessage(
                    'WebREPL is not available on CircuitPython. Use Web Workflow instead — configure Wi-Fi in Device Dashboard → Wi-Fi Manager.',
                    'Open Dashboard'
                ).then(choice => {
                    if (choice === 'Open Dashboard') {
                        vscode.commands.executeCommand('micropython-ide.openDeviceDashboard');
                    }
                });
                return;
            }
            await openWebReplTerminal(context, gRemoteDevicePort);
        })
    );

    // Generate flowchart from .py file using code2flow
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.generateFlowchart', async (uri) => {
            if (['mps-device', 'mps-compare'].includes((uri || vscode.window.activeTextEditor?.document.uri)?.scheme)) {
                vscode.window.showWarningMessage('This action requires a local file. Save device edits with Ctrl+S, or download a local copy.');
                return;
            }
            const filePath = uri ? uri.fsPath : vscode.window.activeTextEditor?.document.fileName;
            if (!filePath) {
                vscode.window.showWarningMessage('No Python file selected.');
                return;
            }
            if (!filePath.endsWith('.py')) {
                vscode.window.showWarningMessage('Only .py files can be used to generate a flowchart.');
                return;
            }

            const venvFolder = getVenvPythonPathFolder();
            const code2flowExe = getVenvToolPath(venvFolder, 'code2flow');
            const outputFile = filePath.replace(/\.py$/, '.png');

            outputChannel.show(true);
            outputChannel.appendLine(`Generating flowchart: ${path.basename(filePath)} → ${path.basename(outputFile)}`);

            execFile(code2flowExe, [filePath, '--output', outputFile],
                { timeout: 60000, maxBuffer: 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
                if (error) {
                    outputChannel.appendLine(`[ERROR] ${stderr || error.message}`);
                    vscode.window.showErrorMessage(`Flowchart generation failed: ${stderr || error.message}`);
                } else {
                    if (stdout) outputChannel.appendLine(stdout);
                    outputChannel.appendLine(`Done: ${outputFile}`);
                    vscode.window.showInformationMessage(
                        `Flowchart saved → ${path.basename(outputFile)}`,
                        'Open'
                    ).then(choice => {
                        if (choice === 'Open') {
                            vscode.commands.executeCommand('vscode.open', vscode.Uri.file(outputFile));
                        }
                    });
                }
            });
        })
    );

    // ── Device File Explorer ─────────────────────────────────────────────

    deviceFileExplorer = new DeviceFileExplorerProvider();
    fileRecovery = require('./fileRecovery').registerFileRecovery(context, {
        connection: connectionManager,
        queue: wsQueue,
        getSelection: () => ({
            port: gRemoteDevicePort, configPath: gDeviceConfigPath,
            codeDir: gDeviceCodeDir, firmware: gDeviceFirmware,
            deviceRoot: isXBeeDevice() ? '/flash' : '/'
        }),
        refresh: () => deviceFileExplorer.refresh(),
        output: outputChannel
    });
    deviceFileExplorer.protectMutation = (port, action) => fileRecovery.protect(port, action);
    const fileTransfers = require('./fileTransfers').registerFileTransfers(context, {
        recovery: fileRecovery, legacy: deviceFileExplorer,
        refresh: () => deviceFileExplorer.refresh()
    });
    deviceFileTreeView = vscode.window.createTreeView('micropython-ide-device-files', {
        treeDataProvider: deviceFileExplorer,
        showCollapseAll: true,
        dragAndDropController: fileTransfers
    });
    deviceFileExplorer.setTreeView(deviceFileTreeView);
    context.subscriptions.push(deviceFileTreeView);
    require('./liveDeviceEditor').registerLiveDeviceEditor(context, {
        writer: fileRecovery.writer,
        connection: connectionManager,
        queue: wsQueue,
        getSelection: () => ({ port: gRemoteDevicePort, configPath: gDeviceConfigPath, firmware: gDeviceFirmware }),
        refresh: () => deviceFileExplorer.refresh()
    });
    fileSyncController = require('./fileSync').registerFileSync(context, {
        writer: fileRecovery.writer,
        connection: connectionManager,
        queue: wsQueue,
        getSelection: () => ({
            port: gRemoteDevicePort, configPath: gDeviceConfigPath,
            codeDir: gDeviceCodeDir, firmware: gDeviceFirmware,
            deviceRoot: isXBeeDevice() ? '/flash' : '/'
        }),
        refresh: () => deviceFileExplorer.refresh(),
        output: outputChannel
    });
    require('./fileCompare').registerFileCompare(context, {
        connection: connectionManager,
        queue: wsQueue,
        getSelection: () => ({
            port: gRemoteDevicePort, configPath: gDeviceConfigPath,
            codeDir: gDeviceCodeDir, firmware: gDeviceFirmware,
            deviceRoot: isXBeeDevice() ? '/flash' : '/'
        })
    });
    require('./liveSyntax').registerLiveSyntax(context, {
        getPython: () => getVenvPythonPath(getVenvPythonPathFolder()),
        output: outputChannel
    });
    refreshActions = require('./featureMenu').registerFeatureMenu(context, id => {
        const state = currentDeviceStatus();
        return {
            status: id === 'showDeviceConnectionStatus' ? state.text : '',
            reason: require('./studioActions').unavailable(id, currentRunPolicy(), state)
        };
    });
    context.subscriptions.push({ dispose() { refreshActions = undefined; } });
    context.subscriptions.push(vscode.commands.registerCommand('micropython-ide.openFileManager', async () => {
        await vscode.commands.executeCommand('workbench.view.explorer');
        await vscode.commands.executeCommand('micropython-ide-device-files.focus');
    }));


    // Refresh device files tree
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.refreshDeviceFiles', async () => {
            // The tree toolbar is a real reconnect action, not just a cache clear.
            if (!gRemoteDevicePort || simulatorState() !== 'idle') {
                return vscode.commands.executeCommand('micropython-ide.refreshMcuFolder');
            }
            if (gDeviceFirmware !== 'CircuitPython' && !/^wss?:/i.test(gRemoteDevicePort) &&
                (!connectionManager.isConnected || !samePort(connectionManager.portName, gRemoteDevicePort) ||
                    connectionManager._disconnectPromise || connectionManager.isReconnecting)) {
                if (!await vscode.commands.executeCommand('micropython-ide.openShell')) return;
            }
            deviceFileExplorer.refresh();
        })
    );

    // Read a file from the device (triggered by clicking a file in tree)
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.readDeviceFile', async (deviceFilePath) => {
            const target = typeof deviceFilePath === 'string' ? deviceFilePath : deviceFilePath?.devicePath;
            if (target) await readDeviceFile(gRemoteDevicePort, target);
            else vscode.window.showWarningMessage('Select a file in Device Files.');
        })
    );

    // Delete a file from the device (right-click context menu)
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.deleteDeviceFile', async (item) => {
            if (item && item.devicePath) {
                await deleteDeviceFile(gRemoteDevicePort, item.devicePath, deviceFileExplorer);
            }
        })
    );

    // Delete a folder (and all contents) from the device
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.deleteDeviceFolder', async (item) => {
            if (item && item.devicePath) {
                await deleteDeviceFolder(gRemoteDevicePort, item.devicePath, deviceFileExplorer);
            }
        })
    );

    // Rename a file or folder on the device
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.renameDeviceFile', async (item) => {
            if (item && item.devicePath) {
                await renameDeviceFile(gRemoteDevicePort, item.devicePath, deviceFileExplorer);
            }
        })
    );

    // Upload files directly to a folder
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.uploadToDeviceFolder', async (item) => {
            const path = item ? item.devicePath : '/';
            await uploadToDeviceFolder(gRemoteDevicePort, path, deviceFileExplorer, outputChannel);
        })
    );

    // Create a new folder
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.newDeviceFolder', async (item) => {
            const path = item ? item.devicePath : '/';
            await newDeviceFolder(gRemoteDevicePort, path, deviceFileExplorer);
        })
    );

    // ── Listen for terminal close events ─────────────────────────────────

    context.subscriptions.push(
        vscode.window.onDidCloseTerminal(terminal => {
            if (terminal === gMpremoteTerminal) {
                if (releaseMpremoteTerminal) releaseMpremoteTerminal();
                releaseMpremoteTerminal = null;
                gMpremoteTerminal = null;
            }
        })
    );

    // Run Code Snippet (from AI Chat)
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.runCodeSnippet', async (code) => {
            if (!gRemoteDevicePort) {
                vscode.window.showWarningMessage('No device port set. Connect a device first.');
                return;
            }

            const tempDir = path.join(context.extensionPath, 'tmp');
            if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir);
            const tempFile = path.join(tempDir, 'ai_snippet.py');
            fs.writeFileSync(tempFile, code);

            const venvFolder = getVenvPythonPathFolder();
            const venvPython = getVenvPythonPath(venvFolder);
            const terminal = getMpremoteTerminal();
            const scriptPath = path.join(context.extensionPath, 'src', 'mps_backend.py');

            const cmd = [
                `"${venvPython}"`, `"${scriptPath}"`,
                `--python "${venvPython}"`,
                `run_mcu`,
                `--port "${gRemoteDevicePort}"`,
                `--file "${tempFile}"`
            ].join(' ');

            sendCleanCommand(terminal, cmd);
        })
    );
}

// ─── Status Bar Creation ─────────────────────────────────────────────────────

/** Reference to the Run Target button for updates */
let runTargetButton = null;
let shellButton = null;
let scriptRunButton = null;
function currentRunPolicy() {
    return require('./runTargetPolicy').runTargetPolicy({
        port: gRemoteDevicePort, firmware: gDeviceFirmware, codeDir: gDeviceCodeDir,
        shared: connectionManager.sharedSerial
    });
}
function updateRunTargetButton() {
    const policy = currentRunPolicy();
    if (!policy.host) currentTarget = 'MCU';
    if (runTargetButton) {
        const host = currentTarget === 'Host';
        runTargetButton.text = host ? '$(device-desktop) PC files' : '$(circuit-board) MCU';
        runTargetButton.tooltip = host ? 'Run from PC files. Click to switch.' :
            'Run on device. Click to switch.';
        // Hide a selector with no alternative mode.
        if (policy.host) runTargetButton.show(); else runTargetButton.hide();
    }
    if (shellButton) { if (policy.shell) shellButton.show(); else shellButton.hide(); }
    if (scriptRunButton) { if (policy.run) scriptRunButton.show(); else scriptRunButton.hide(); }
}


function createStatusBar(context) {
    // Priority determines ordering: higher = more to the left

    // 0. Extension version label
    const version = context.extension.packageJSON.version;
    const versionItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 106);
    versionItem.text = `$(circuit-board) MPS v${version}`;
    versionItem.tooltip = `MicroPython Studio v${version} — Search all Studio features`;
    versionItem.command = 'micropython-ide.searchStudioFeatures';
    versionItem.show();
    context.subscriptions.push(versionItem);

    // 1. Device connection indicator
    deviceStatusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 105);
    deviceStatusBarItem.command = 'micropython-ide.showDeviceConnectionStatus';
    lastDeviceStatusKey = '';
    updateDeviceStatusBar();
    deviceStatusBarItem.show();
    context.subscriptions.push(deviceStatusBarItem);
    // Local lifecycle sampling only: never opens a port or sends REPL traffic.
    const refreshLostSimulator = () => {
        if (!require('./devicePortSelection').isSimulatorPort(gRemoteDevicePort)) return;
        if (deviceFileTreeView) deviceFileTreeView.message = 'Disconnected. Refresh Device Files to reconnect.';
        deviceFileExplorer?.refresh();
    };
    connectionManager.on('disconnected', refreshLostSimulator);
    const statusEvents = ['connected', 'disconnected', 'run-started', 'run-finished', 'reconnecting'];
    for (const event of statusEvents) connectionManager.on(event, updateDeviceStatusBar);
    const statusTimer = setInterval(updateDeviceStatusBar, 300);
    context.subscriptions.push(
        vscode.debug.onDidStartDebugSession(updateDeviceStatusBar),
        vscode.debug.onDidTerminateDebugSession(updateDeviceStatusBar),
        { dispose() {
            clearInterval(statusTimer);
            for (const event of statusEvents) connectionManager.removeListener(event, updateDeviceStatusBar);
            connectionManager.removeListener('disconnected', refreshLostSimulator);
            deviceStatusBarItem = null;
            lastDeviceStatusKey = '';
        } },
        vscode.commands.registerCommand('micropython-ide.showDeviceConnectionStatus', async () => {
            const state = currentDeviceStatus();
            const actions = [
                { label: 'Detect / Select Device', command: 'micropython-ide.refreshMcuFolder' },
                { label: 'Set Device Port', command: 'micropython-ide.updateDevicePort' },
                { label: 'Open Shell / REPL', command: 'micropython-ide.openShell' },
                ...(connectionManager.sharedSerial
                    ? [{ label: 'Disconnect Shared Serial', command: 'micropython-ide.disconnectSharedSerial' }]
                    : connectionManager.isConnected || connectionManager.daemonProcess
                        ? [{ label: 'Disconnect Device Shell', command: 'micropython-ide.disconnectDeviceShell' }]
                        : []),
                { label: 'Choose Run Transport', command: 'micropython-ide.chooseRunPort' },
                { label: 'Open Device Dashboard', command: 'micropython-ide.openDeviceDashboard' }
            ];
            const choice = await vscode.window.showQuickPick(actions, {
                title: state.text, placeHolder: state.detail
            });
            if (choice) await vscode.commands.executeCommand(choice.command);
        })
    );

    // 2. Open Shell button
    shellButton = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 104);
    shellButton.text = '$(terminal) Shell';
    shellButton.tooltip = 'Open MicroPython shell (REPL)';
    shellButton.command = 'micropython-ide.openShell';
    context.subscriptions.push(shellButton);

    // 3. Run Target selector
    runTargetButton = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 103);
    runTargetButton.command = 'micropython-ide.chooseRunTarget';
    updateRunTargetButton();
    context.subscriptions.push(runTargetButton);

    // 4. Run button (green accent)
    const runButton = scriptRunButton = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 102);
    runButton.text = '$(play) Run';
    runButton.tooltip = 'Run current script';
    runButton.command = 'micropython-ide.mountMainFolder';
    runButton.backgroundColor = new vscode.ThemeColor('statusBarItem.prominentBackground');
    updateRunTargetButton();
    context.subscriptions.push(runButton);

    // 5. Stop button (warning accent)
    const stopButton = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 101);
    stopButton.text = '$(debug-stop) Stop';
    stopButton.tooltip = 'Interrupt running script without resetting the MCU';
    stopButton.command = 'micropython-ide.stopRun';
    stopButton.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    function updateUsbActions() {
        const { direct } = currentRunPolicy();
        for (const item of [stopButton, startDebugButton]) {
            if (direct) item.show(); else item.hide();
        }
    }
    context.subscriptions.push(stopButton);

    // 6. Flash firmware button
    const flashButton = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 97);
    flashButton.text = '$(flame) Firmware';
    flashButton.tooltip = 'Choose firmware or recover files. Flashing and erasing are disabled.';
    flashButton.command = 'micropython-ide.flashFirmware';
    flashButton.show();
    context.subscriptions.push(flashButton);

    // Verify that the on-device module matches the local editor before
    // investigating a breakpoint or an unexpectedly short-running loop.
    const sourceCheckButton = vscode.window.createStatusBarItem(
        vscode.StatusBarAlignment.Left, 99.6
    );
    sourceCheckButton.text = '$(diff) Check MCU Code';
    sourceCheckButton.tooltip = 'Compare local main.py with Pico /main.py; offer a confirmed upload if different';
    sourceCheckButton.command = 'micropython-ide.verifyDeviceMain';
    sourceCheckButton.show();
    context.subscriptions.push(sourceCheckButton);

    // 6.5 Start MPy Debugger Button
    const startDebugButton = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 99.5);
    startDebugButton.text = '$(debug-alt) Start Debug';
    startDebugButton.tooltip = 'Attach the debugger without running main.py.';
    startDebugButton.command = 'micropython-ide.startDebug';
    updateUsbActions();
    refreshUsbActions = updateUsbActions;
    context.subscriptions.push({ dispose: () => { refreshUsbActions = undefined; } });
    context.subscriptions.push(startDebugButton);

    debugAdapterStatusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 99.4);
    debugAdapterStatusBarItem.command = 'micropython-ide.configureDebugAdapter';
    debugAdapterStatusBarItem.text = '$(debug-alt) Adapter';
    debugAdapterStatusBarItem.tooltip = 'Select the shared or dedicated debug port.';
    debugAdapterStatusBarItem.show();
    context.subscriptions.push(debugAdapterStatusBarItem);
    void updateDebugAdapterStatusBar();
    let pollingDebugPorts = false;
    const debugPortTimer = setInterval(async () => {
        if (pollingDebugPorts) return;
        pollingDebugPorts = true;
        try { await updateDebugAdapterStatusBar(); }
        finally { pollingDebugPorts = false; }
    }, 5000);
    context.subscriptions.push({ dispose() {
        clearInterval(debugPortTimer);
        debugAdapterStatusGeneration++;
        debugAdapterStatusBarItem = null;
    } });

    const memoryButton = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 99.3);
    memoryButton.text = '$(pulse) Memory & GC';
    memoryButton.tooltip = 'Manual MicroPython heap snapshots and garbage collection analysis';
    memoryButton.command = 'micropython-ide.openMemoryAnalyzer';
    memoryButton.show();
    context.subscriptions.push(memoryButton);

    // 7. Device Dashboard Button
    const dashboardButton = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 99);
    dashboardButton.text = '$(dashboard) Dashboard';
    dashboardButton.tooltip = 'Open the MicroPython Device Dashboard UI';
    dashboardButton.command = 'micropython-ide.openDeviceDashboard';
    dashboardButton.show();
    context.subscriptions.push(dashboardButton);

    // 8. WebREPL Terminal Button
    const webReplButton = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 98);
    webReplButton.text = '$(remote) WebREPL';
    webReplButton.tooltip = 'Open WebREPL Terminal (Wi-Fi)';
    webReplButton.command = 'micropython-ide.openWebReplTerminal';
    webReplButton.show();
    context.subscriptions.push(webReplButton);

    // 9. Simulator Button
    simulatorButton = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    simulatorButton.text = '$(play-circle) Simulator';
    simulatorButton.tooltip = 'Start ' + getTarget(selectedSimulatorTarget).label + ' simulator. Use Select Simulator Target to change it.';
    simulatorButton.command = 'micropython-ide.startSimulator';
    simulatorButton.show();
    context.subscriptions.push(simulatorButton);

    // Keep core development controls visible; secondary actions are in
    // Quick Actions and the searchable feature catalog. Full mode preserves
    // the original status bar layout without recreating items.
    const secondaryToolbar = [flashButton, sourceCheckButton, debugAdapterStatusBarItem,
        memoryButton, dashboardButton, webReplButton, simulatorButton];
    const applyToolbarMode = () => {
        const mode = vscode.workspace.getConfiguration('micropython-ide').get('quickToolbarMode', 'compact');
        const full = require('./featureMenuModel').isFullToolbar(mode);
        for (const item of secondaryToolbar) {
            if (full) item.show();
            else item.hide();
        }
    };
    applyToolbarMode();
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration('micropython-ide.quickToolbarMode')) applyToolbarMode();
    }));


    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.enterAiAssistance', () => {
            vscode.commands.executeCommand('micropython-ide-ai-chat.focus');
        })
    );
}

// ─── Extension Deactivation ──────────────────────────────────────────────────

function cancelSimulatorRun() {
    const owner = runLifecycle.active;
    if (owner?.port === 'tcp:127.0.0.1:4444') {
        owner.cancelled = true;
        owner.signalBackend();
    }
}

async function deactivate() {
    console.log('MicroPython Studio extension deactivated');
    require('./wirelessCredentials').clearBindings();

    // Stop simulator if running
    try {
        if (simulatorState() !== 'idle') cancelSimulatorRun();
        await stopSimulator();
    } catch (_) {}

    // Clean up the terminal
    if (gMpremoteTerminal) {
        gMpremoteTerminal.dispose();
        gMpremoteTerminal = null;
    }

    // Await the owned daemon's exit before a reactivated extension opens COM.
    // Disposing a terminal only removes its listeners; it does not close USB.
    await connectionManager.disconnect();

    // Dispose the shared channel and allow a fresh one on reactivation.
    require('./studioOutput').disposeStudioOutputChannel();
}

module.exports = { activate, deactivate };
