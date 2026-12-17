/**
 * espFlashTool.js
 * esptool integration — flash ESP32/ESP8266 devices using a custom Webview Panel.
 * @license MIT
 * @version 1.0
 * @author  Niwantha Meepage
 */

const vscode = require('vscode');
const { espExpertFirmwareAllowed, requireEspExpertFirmwareAllowed, BLOCKED_MESSAGE } = require('./firmwareReleasePolicy');
const { execFile, spawn } = require('./environmentUse');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { createBackup, journal, compareAfter } = require('./firmwareBackup');
const { scanUsb, usbIdentity, sameUsbIdentity } = require('./firmwareIdentity');
const { probeRuntime, runtimeMatchesBoard, verifyRuntime } = require('./firmwareRuntime');
const { verifyEspBin } = require('./firmwareBinary');
const connectionManager = require('./connectionManager');
const { getVenvPythonPathFolder, getVenvPythonPath } = require('./commonFxn');

let activePanel = null;
let activeProcess = null;
let activeOperation = null;
const { acquireFirmwareOperation } = require('./firmwareOperation');
const { disconnectIdleShell, assertIdle } = require('./disconnectDeviceShell');
const { samePort } = require('./devicePortSelection');
const wsQueue = require('./wsQueue');

// The old panel was hidden while firmware writes were frozen. Reopening it
// must not weaken the host write policy or render untrusted USB/file text as HTML.
const CHIPS = ['esp32','esp32s2','esp32s3','esp32c3','esp32c6','esp32c2','esp32c5','esp32p4','esp32h2','esp8266'];
const BAUDS = ['115200','230400','460800','921600','1500000','2000000'];
function serialPort(value) {
    return typeof value === 'string' && value.length <= 256 && !value.includes('..') &&
        /^(?:COM[1-9][0-9]*|\/dev\/[A-Za-z0-9_./:-]+)$/i.test(value) ? value : '';
}
function cleanText(value, limit = 4096) {
    return typeof value === 'string' && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value) ? value : '';
}
function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[ch]);
}
function offsetForChip(chip) {
    return ['esp32','esp32s2'].includes(chip) ? '0x1000' :
        ['esp32p4','esp32c5'].includes(chip) ? '0x2000' : '0x0';
}
function safeSettings(value = {}) {
    const oneOf = (v, choices, fallback) => choices.includes(v) ? v : fallback;
    const chipType = oneOf(value.chipType, CHIPS, 'esp32');
    const defaults = [offsetForChip(chipType), '0x0', '0x8000', '0xe000'];
    const rows = Array.from({length: 4}, (_, i) => {
        const row = Array.isArray(value.rows) ? value.rows[i] : null;
        return {enabled: row ? row.enabled === true : i === 0,
            path: cleanText(row?.path),
            offset: typeof row?.offset === 'string' && /^0x[0-9a-f]{1,8}$/i.test(row.offset)
                ? row.offset : defaults[i]};
    });
    return { rows, chipType, port: serialPort(value.port),
        baudRate: oneOf(value.baudRate, BAUDS, '460800'),
        flashSize: oneOf(value.flashSize, ['detect','1MB','2MB','4MB','8MB','16MB','32MB'], 'detect'),
        spiSpeed: oneOf(value.spiSpeed, ['40m','26m','20m','80m'], '40m'),
        spiMode: oneOf(value.spiMode, ['dio','dout','qio','qout'], 'dio'),
        advanced: value.advanced === true };
}
function safePorts(value) {
    const seen = new Set();
    return (Array.isArray(value) ? value : []).flatMap(row => {
        const port = serialPort(row?.port);
        if (!port || seen.has(port.toLowerCase())) return [];
        seen.add(port.toLowerCase());
        return [{port, desc:cleanText(row.desc, 256), vendor:cleanText(row.vendor, 256)}];
    });
}

/**
 * Scan for connected serial ports using fast_port_scan.py.
 * @param {vscode.ExtensionContext} context
 * @returns {Promise<Array<{port: string, desc: string}>>}
 */
function scanComPorts(context) {
    return new Promise((resolve) => {
        const venvFolder = getVenvPythonPathFolder();
        const venvPython = getVenvPythonPath(venvFolder);
        const scanScript = path.join(context.extensionPath, 'src', 'fast_port_scan.py');

        if (!fs.existsSync(venvPython)) {
            resolve([]);
            return;
        }

        execFile(venvPython, [scanScript],
            { timeout: 15000, maxBuffer: 1024 * 1024, windowsHide: true }, (error, stdout) => {
            if (error) {
                console.error('[ESP Flash Tool] Port scan failed:', error);
                resolve([]);
                return;
            }
            try {
                const parsed = JSON.parse(stdout);
                resolve(safePorts(parsed));
            } catch (e) {
                console.error('[ESP Flash Tool] Could not parse port list JSON:', e);
                resolve([]);
            }
        });
    });
}

/**
 * Open the ESP Flash Download Tool Webview Panel.
 * @param {vscode.ExtensionContext} context
 * @param {vscode.OutputChannel} outputChannel
 * @param {string|null} currentDevicePort
 */
async function openEspFlashTool(context, outputChannel, currentDevicePort) {
    // Opening a configuration panel is not a flash operation. The ESP-specific
    // policy is still enforced at every host mutation entry and writer.
    if (activePanel) {
        activePanel.reveal(vscode.ViewColumn.One);
        return;
    }

    const panel = vscode.window.createWebviewPanel(
        'espFlashTool',
        'ESP Flash Download Tool (MicroPython)',
        vscode.ViewColumn.One,
        {
            enableScripts: true,
            retainContextWhenHidden: true,
            localResourceRoots: []
        }
    );

    activePanel = panel;

    // Register disposal before asynchronous port enumeration, so closing
    // the panel during a slow scan cannot leave a stale singleton.
    panel.onDidDispose(() => {
        if (activeOperation && activeOperation.panel === panel) {
            activeOperation.cancelled = true;
            if (activeProcess) activeProcess.kill();
        }
        if (activePanel === panel) activePanel = null;
    });

    const settings = safeSettings({
        rows: context.globalState.get('espFlash.rows'),
        chipType: context.globalState.get('espFlash.chipType', 'esp32'),
        spiSpeed: context.globalState.get('espFlash.spiSpeed', '40m'),
        spiMode: context.globalState.get('espFlash.spiMode', 'dio'),
        flashSize: context.globalState.get('espFlash.flashSize', 'detect'),
        baudRate: context.globalState.get('espFlash.baudRate', '460800'),
        port: serialPort(context.globalState.get('espFlash.port')) || serialPort(currentDevicePort),
        advanced: context.globalState.get('espFlash.advanced', false)
    });
    let portsList = [];
    try { portsList = await scanComPorts(context); } catch (_) { /* Environment not ready. */ }
    if (activePanel !== panel) return;
    panel.webview.html = getWebviewContent(portsList, settings, espExpertFirmwareAllowed());

    // Helper functions to communicate with the webview
    function sendLog(text) {
        if (panel && panel.webview) {
            panel.webview.postMessage({ type: 'log', text });
        }
    }

    function sendProgress(percent, statusText) {
        if (panel && panel.webview) {
            panel.webview.postMessage({ type: 'progress', percent, statusText });
        }
    }

    // Prevent overlapping modal confirmations and a second destructive action.
    let pendingConsent = false;
    const supportedChip = value => ['esp32','esp32s2','esp32s3','esp32c3'].includes(value);
    const debugActive = () => !!vscode.debug.activeDebugSession;
    const shellOwned = () => !!(connectionManager.isConnected || connectionManager.daemonProcess);
    function checkHandoff(port) {
        assertIdle(connectionManager, wsQueue, debugActive());
        if (shellOwned() && !samePort(connectionManager.portName, port)) {
            throw new Error('Shell owns a different device. Disconnect that device first.');
        }
        // A connected flag without a tracked daemon is not verified ownership.
        if (connectionManager.isConnected && !connectionManager.daemonProcess) {
            throw new Error('Shell connection state is inconsistent. Reload VS Code before flashing.');
        }
        return shellOwned() ? connectionManager.daemonProcess : null;
    }
    // Message handler
    panel.webview.onDidReceiveMessage(async (message) => {
        if (activePanel !== panel || !message || typeof message.command !== 'string') return;
        switch (message.command) {
            case 'refreshPorts': {
                let newPorts = [];
                try { newPorts = await scanComPorts(context); } catch (_) { /* Environment not ready. */ }
                if (activePanel === panel) panel.webview.postMessage({ type: 'portsUpdated', ports: newPorts });
                break;
            }

            case 'browseFile':
                if (!Number.isInteger(message.rowIndex) || message.rowIndex < 0 || message.rowIndex > 3) break;
                const uris = await vscode.window.showOpenDialog({
                    canSelectFiles: true,
                    canSelectFolders: false,
                    canSelectMany: false,
                    filters: {
                        'Binary Files': ['bin'],
                        'All Files': ['*']
                    },
                    openLabel: 'Select Firmware Binary'
                });
                if (activePanel === panel && uris && uris.length > 0) {
                    panel.webview.postMessage({
                        type: 'fileSelected',
                        rowIndex: message.rowIndex,
                        filePath: uris[0].fsPath
                    });
                }
                break;

            case 'saveSettings': {
                if (!message.settings || typeof message.settings !== 'object') break;
                const value = safeSettings(message.settings);
                try {
                    for (const [key, setting] of Object.entries(value)) {
                        await context.globalState.update('espFlash.' + key, setting);
                    }
                } catch (_) {
                    if (activePanel === panel) vscode.window.showWarningMessage('Cannot save ESP Flash Tool settings.');
                }
                break;
            }

            case 'startFlash':
            case 'eraseFlash': {
                if (!espExpertFirmwareAllowed()) { vscode.window.showWarningMessage(BLOCKED_MESSAGE); break; }
                if (activeOperation || pendingConsent) break;
                const settings = message.settings;
                const erase = message.command === 'eraseFlash';
                if (!settings || !serialPort(settings.port) || !supportedChip(settings.chipType)) {
                    vscode.window.showWarningMessage('Choose a supported ESP32 chip and USB port first.');
                    break;
                }
                let shellOwner;
                try { shellOwner = checkHandoff(settings.port); }
                catch (error) { vscode.window.showWarningMessage(error.message); break; }
                if (!erase && (settings.advanced || !Array.isArray(settings.rows) ||
                    !cleanText(settings.rows[0]?.path) ||
                    path.extname(settings.rows[0].path).toLowerCase() !== '.bin' ||
                    typeof settings.rows[0].offset !== 'string' ||
                    !/^0x[0-9a-f]{1,8}$/i.test(settings.rows[0].offset))) {
                    vscode.window.showWarningMessage('Choose one firmware BIN file and the correct flash address in simple mode.');
                    break;
                }
                pendingConsent = true;
                try {
                    const action = erase ? 'Erase Now' : 'Flash Unverified Binary';
                    const detail = erase
                        ? 'This deletes all firmware and files. Studio cannot flash a blank board using this backup-protected workflow. Have a separate bootloader recovery method ready. A readable MicroPython runtime and verified host filesystem backup are required. The old firmware image is not backed up.'
                        : 'Check the exact board, firmware checksum and flash address against the publisher instructions. Use an idle board. Studio will back up device files, check the chip, write the BIN and verify the result. The host backup is unencrypted and may contain credentials. Physical qualification is incomplete.';
                    const title = erase ? 'Erase all flash on ' + settings.port + ' (' + settings.chipType + ')?'
                        : 'Install firmware on ' + settings.port + ' (' + settings.chipType + ')?';
                    const layout = erase ? '' : settings.rows[0].offset + ' : ' + path.basename(settings.rows[0].path) + '\n';
                    const answer = await vscode.window.showWarningMessage(title,
                        {modal:true,detail:layout+(shellOwner ? 'Studio will disconnect the idle Device Shell on this port before continuing.\n' : '')+detail}, action);
                    if (answer === action && activePanel === panel) {
                        await runEsptool(settings, erase ? 'erase' : 'flash', shellOwner);
                    }
                } finally {
                    pendingConsent = false;
                }
                break;
            }

            case 'stopProcess':
                if (activeOperation) {
                    activeOperation.cancelled = true;
                    sendLog('\n[ABORTED] Cancelling firmware operation; device state may be unknown.\n');
                    const processToStop = activeProcess;
                    if (processToStop) {
                        processToStop.kill('SIGINT');
                        setTimeout(() => { if (activeProcess === processToStop) processToStop.kill('SIGKILL'); }, 1000);
                    }
                }
                break;
        }
    });

    async function runEsptool(settings, action, approvedShellOwner) {
        if (!espExpertFirmwareAllowed()) { vscode.window.showWarningMessage(BLOCKED_MESSAGE); return; }
        if (activePanel !== panel) return;
        if (activeOperation) {
            vscode.window.showWarningMessage('A firmware operation is already in progress.');
            return;
        }
        // Reserve Studio serial operations across handoff, backup and write.
        const release = acquireFirmwareOperation({exclusiveSerial:true});
        if (!release) {
            vscode.window.showWarningMessage('Another firmware operation is in progress.');
            return;
        }
        const operation = { cancelled: false, panel };
        activeOperation = operation;
        let staged;
        let writeStarted = false;
        let backup;
        const guardCancelled = () => {
            if (operation.cancelled || activePanel !== panel) throw new Error('Firmware operation cancelled');
        };
        const guard = () => {
            guardCancelled();
            if (checkHandoff(settings.port)) throw new Error('Device Shell reopened during firmware operation.');
        };
        const setRunning = running => {
            if (activePanel === panel) panel.webview.postMessage({ type: 'processState', running });
        };
        const log = text => { if (activePanel === panel) sendLog(text); };
        const progress = (percent, status) => { if (activePanel === panel) sendProgress(percent, status); };
        let python;
        function phase(args, timeout) {
            guard();
            return new Promise((resolve, reject) => {
                const child = spawn(python, args, { windowsHide: true });
                activeProcess = child;
                let failure;
                const timer = setTimeout(() => {
                    failure = new Error('esptool phase timed out');
                    child.kill('SIGKILL');
                }, timeout);
                child.stdout.on('data', data => log(data.toString()));
                child.stderr.on('data', data => log(data.toString()));
                child.on('error', error => { failure = error; });
                child.on('close', code => {
                    clearTimeout(timer);
                    if (activeProcess === child) activeProcess = null;
                    if (failure || code !== 0 || operation.cancelled) reject(failure || new Error('esptool phase failed or cancelled (exit ' + code + ')'));
                    else resolve();
                });
            });
        }
        setRunning(true);
        try {
            guardCancelled();
            const owner = checkHandoff(settings.port);
            if (owner && owner !== approvedShellOwner) throw new Error('Shell connection changed after confirmation. Retry the firmware operation.');
            if (owner) {
                progress(0, 'Disconnecting Device Shell');
                const result = await disconnectIdleShell(connectionManager, wsQueue, debugActive,
                    async port => !operation.cancelled && activePanel === panel &&
                        samePort(port, settings.port) && connectionManager.daemonProcess === owner);
                if (result !== 'disconnected') throw new Error('Device Shell disconnect cancelled.');
            }
            guard();
            python = getVenvPythonPath(getVenvPythonPathFolder());
            if (!fs.existsSync(python)) throw new Error('Run Setup Environment first');
            if (!settings || typeof settings.port !== 'string' ||
                !/^(COM[1-9][0-9]*|\/dev\/[A-Za-z0-9_./:-]+)$/i.test(settings.port) ||
                settings.port.includes('..') || !['esp32','esp32s2','esp32s3','esp32c3'].includes(settings.chipType)) {
                throw new Error('Unsupported port or ESP chip profile');
            }
            const original = usbIdentity(settings.port, await scanUsb());
            if (!original || !original.location) throw new Error('Stable USB serial and location required');
            const checkUsb = async () => {
                guard();
                if (!sameUsbIdentity(original, usbIdentity(settings.port, await scanUsb()))) throw new Error('USB interface changed');
                guard();
            };
            async function preserve(before, intent) {
                if (!runtimeMatchesBoard(before, settings.chipType)) throw new Error('Pre-flash runtime chip mismatch');
                progress(8, 'Backing up device files twice');
                backup = await createBackup({root:path.join(context.globalStorageUri.fsPath,'firmware-backups'),
                    port:settings.port,usb:original,before,board:settings.chipType,intent,guard});
                log('Verified filesystem backup: ' + backup.file + '\n');
                const finalBefore = await probeRuntime(settings.port, original, guard, true);
                if (finalBefore.deviceId !== before.deviceId || !runtimeMatchesBoard(finalBefore, settings.chipType)) throw new Error('Target changed after backup');
            }
            const base = ['-m', 'esptool', '--chip', settings.chipType, '--port', settings.port];
            if (settings.baudRate && /^\d{4,7}$/.test(String(settings.baudRate))) base.push('--baud', String(settings.baudRate));
            if (action === 'erase') {
                progress(5, 'Checking MicroPython runtime');
                const before = await probeRuntime(settings.port, original, guard, true);
                await preserve(before,{action:'erase'});
                await checkUsb();
                await phase([...base, 'flash_id'], 90000);
                await checkUsb();
                await journal(backup,'write-started');
                await checkUsb();
                requireEspExpertFirmwareAllowed();
                writeStarted = true;
                await phase([...base, 'erase_flash'], 300000);
                await journal(backup,'write-observed');
                progress(100, 'Erase complete — firmware absent/unverified');
                return;
            }
            if (settings.advanced) throw new Error('Advanced multi-file layouts require a verified manifest');
            const row = settings.rows && settings.rows[0];
            if (!row || typeof row.path !== 'string' || path.extname(row.path).toLowerCase() !== '.bin') throw new Error('Select a single MicroPython BIN');
            const info = fs.statSync(row.path);
            if (!info.isFile() || info.size > 16 * 1024 * 1024) throw new Error('Invalid binary file size');
            const bytes = fs.readFileSync(row.path);
            verifyEspBin(bytes, settings.chipType, row.offset);
            const digest = crypto.createHash('sha256').update(bytes).digest('hex');
            staged = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-esp-'));
            const file = path.join(staged, 'firmware.bin');
            fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
            progress(5, 'Checking runtime and chip');
            const before = await probeRuntime(settings.port, original, guard, true);
            await preserve(before,{action:'esp-flash',localImageSha256:digest,offset:row.offset});
            await checkUsb();
            await phase([...base, 'flash_id'], 90000);
            await checkUsb();
            if (crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== digest) throw new Error('Staged image changed');
            progress(20, 'Writing firmware');
            await journal(backup,'write-started');
            await checkUsb();
            requireEspExpertFirmwareAllowed();
            writeStarted = true;
            // Preserve the publisher image header rather than rewriting it.
            // Use the same flash-size policy for write and independent verify.
            await phase([...base, 'write_flash', '-z', '--flash_size', 'keep', row.offset, file], 600000);
            await checkUsb();
            progress(75, 'Verifying flash bytes');
            if (crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== digest) throw new Error('Staged image changed');
            await phase([...base, 'verify_flash', '--flash_size', 'keep', row.offset, file], 600000);
            await checkUsb();
            progress(90, 'Checking runtime identity');
            const after = await probeRuntime(settings.port, original, guard, true);
            const receipt = verifyRuntime({ before, after, board: settings.chipType });
            guard();
            const filesystem = await compareAfter(backup,settings.port,original,guard);
            await journal(backup,'write-observed');
            log('Filesystem comparison: ' + JSON.stringify(filesystem) + '\n');
            if (!filesystem.unchanged) vscode.window.showWarningMessage('Device filesystem changed. Review the saved backup before restoring files.');
            log('Flash observation: ' + JSON.stringify({ ...receipt, writeReadbackVerified: true,
                localImageSha256: digest, approvedImage: false, offset: row.offset }) + '\n');
            progress(100, 'Readback and runtime observed — image approval unverified');
            log('[NOTICE] Same MCU and flash readback observed. Exact board/module, firmware channel and approved image remain UNVERIFIED.\n');
        } catch (error) {
            if (backup && writeStarted) await journal(backup,'write-unknown').catch(() => {});
            if (backup) log('Recovery backup retained: ' + backup.file + '\n');
            progress(0, writeStarted ? 'Failed — device state unknown' : 'Blocked');
            log('[ERROR] ' + error.message + (writeStarted ? '; device state unknown, use recovery instructions' : '; no write started') + '\n');
        } finally {
            if (staged) {
                try { fs.rmSync(staged, { recursive: true, force: true }); }
                catch (error) { log('[WARN] Temporary firmware cleanup failed: ' + error.message + '\n'); }
            }
            if (activeOperation === operation) activeOperation = null;
            release();
            setRunning(false);
        }
    }

}

/**
 * Return Webview HTML content.
 */
function getWebviewContent(ports, initialSettings, writesAllowed) {
    const nonce = crypto.randomBytes(24).toString('hex');
    const selected = initialSettings.port;
    const rows = safePorts(ports);
    // Never silently replace the last selected target with another COM.
    const found = rows.some(row => row.port === selected);
    const placeholder = '<option value=""' + (!found ? ' selected' : '') + '>Select your USB port</option>';
    const finalPortOptions = placeholder + rows.map(row => {
        const label = row.vendor ? row.port + ' (' + row.vendor + ')' : row.port + ' - ' + row.desc;
        return '<option value="' + escapeHtml(row.port) + '"' +
            (row.port === selected ? ' selected' : '') + '>' + escapeHtml(label) + '</option>';
    }).join('');

    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline';">
    <title>ESP Flash Download Tool</title>
    <style>
        :root {
            --bg-primary: #0a0b10;
            --bg-secondary: #131520;
            --bg-card: rgba(30, 32, 50, 0.6);
            --border-color: rgba(255, 255, 255, 0.08);
            --text-main: #e2e8f0;
            --text-secondary: #94a3b8;
            
            --accent-cyan: #06b6d4;
            --accent-cyan-hover: #0891b2;
            
            --accent-purple: #7c3aed;
            --accent-purple-hover: #6d28d9;
            --accent-purple-glow: rgba(124, 58, 237, 0.3);

            --accent-yellow: #eab308;
            --accent-yellow-hover: #ca8a04;

            --accent-red: #ef4444;
            --accent-red-hover: #dc2626;

            --accent-green: #10b981;
        }

        body {
            background-color: var(--bg-primary);
            color: var(--text-main);
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
            margin: 0;
            padding: 20px;
            box-sizing: border-box;
        }

        .header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            margin-bottom: 20px;
            border-bottom: 1px solid var(--border-color);
            padding-bottom: 12px;
        }

        .header h1 {
            font-size: 1.25rem;
            font-weight: 700;
            margin: 0;
            background: linear-gradient(135deg, #a78bfa 0%, #06b6d4 100%);
            -webkit-background-clip: text;
            -webkit-text-fill-color: transparent;
        }

        .header-subtitle {
            font-size: 0.8rem;
            color: var(--text-secondary);
        }

        .container {
            display: grid;
            grid-template-columns: 1fr;
            gap: 20px;
            max-width: 900px;
            margin: 0 auto;
        }

        @media (min-width: 768px) {
            .container {
                grid-template-columns: 3fr 2fr;
            }
            .full-width {
                grid-column: span 2;
            }
        }

        .card {
            background: var(--bg-card);
            border: 1px solid var(--border-color);
            border-radius: 12px;
            padding: 16px;
            backdrop-filter: blur(12px);
            box-shadow: 0 8px 32px 0 rgba(0, 0, 0, 0.3);
            transition: all 0.3s ease;
        }

        .card h2 {
            font-size: 0.95rem;
            font-weight: 600;
            margin-top: 0;
            margin-bottom: 14px;
            color: var(--text-main);
            display: flex;
            align-items: center;
            gap: 8px;
        }

        .card h2 svg {
            color: var(--accent-cyan);
        }

        /* Rows Table styling */
        .binary-row-grid {
            display: flex;
            flex-direction: column;
            gap: 10px;
        }

        .binary-row {
            display: grid;
            grid-template-columns: auto 1fr auto auto;
            align-items: center;
            gap: 8px;
        }

        .binary-row.simple-view {
            grid-template-columns: minmax(0, 1fr) auto auto;
        }
        .policy-notice {
            border: 1px solid var(--accent-yellow);
            padding: 12px;
            border-radius: 6px;
            margin-bottom: 16px;
            color: var(--text-main);
        }
        .btn:disabled {
            opacity: .45;
            cursor: not-allowed;
            transform: none;
            box-shadow: none;
        }

        .binary-row input[type="checkbox"] {
            width: 18px;
            height: 18px;
            cursor: pointer;
            accent-color: var(--accent-purple);
        }

        .binary-row input[type="text"].file-path {
            background: rgba(15, 16, 26, 0.8);
            border: 1px solid var(--border-color);
            border-radius: 6px;
            color: #fff;
            padding: 8px 10px;
            font-size: 0.8rem;
            outline: none;
            transition: border-color 0.2s;
        }

        .binary-row input[type="text"].file-path:focus {
            border-color: var(--accent-purple);
        }

        .binary-row input[type="text"].offset {
            width: 80px;
            background: rgba(15, 16, 26, 0.8);
            border: 1px solid var(--border-color);
            border-radius: 6px;
            color: #fff;
            padding: 8px 10px;
            font-size: 0.8rem;
            font-family: 'JetBrains Mono', Consolas, monospace;
            text-align: center;
            outline: none;
            transition: border-color 0.2s;
        }

        .binary-row input[type="text"].offset:focus {
            border-color: var(--accent-purple);
        }

        .btn {
            background: rgba(255, 255, 255, 0.05);
            border: 1px solid var(--border-color);
            color: var(--text-main);
            padding: 8px 12px;
            border-radius: 6px;
            font-size: 0.8rem;
            cursor: pointer;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 6px;
            transition: all 0.2s;
        }

        .btn:hover {
            background: rgba(255, 255, 255, 0.1);
            border-color: rgba(255, 255, 255, 0.2);
        }

        .btn-primary {
            background: linear-gradient(135deg, var(--accent-purple) 0%, #4f46e5 100%);
            border: none;
            color: #fff;
            font-weight: 600;
            box-shadow: 0 4px 12px var(--accent-purple-glow);
        }

        .btn-primary:hover {
            opacity: 0.95;
            transform: translateY(-1px);
        }

        .btn-primary:active {
            transform: translateY(0);
        }

        .btn-danger {
            background: linear-gradient(135deg, var(--accent-red) 0%, #b91c1c 100%);
            border: none;
            color: #fff;
            font-weight: 600;
        }

        .btn-danger:hover {
            opacity: 0.95;
            transform: translateY(-1px);
        }

        .btn-danger:disabled {
            background: rgba(255, 255, 255, 0.05);
            border: 1px solid var(--border-color);
            color: var(--text-secondary);
            cursor: not-allowed;
            transform: none;
            box-shadow: none;
            opacity: 0.5;
        }

        .btn-warning {
            background: linear-gradient(135deg, var(--accent-yellow) 0%, var(--accent-yellow-hover) 100%);
            border: none;
            color: #000;
            font-weight: 600;
        }

        .btn-warning:hover {
            opacity: 0.95;
            transform: translateY(-1px);
        }

        /* Form Grid styling */
        .form-grid {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 12px;
        }

        .form-item {
            display: flex;
            flex-direction: column;
            gap: 6px;
        }

        .form-item label {
            font-size: 0.75rem;
            color: var(--text-secondary);
            font-weight: 500;
        }

        .form-item select, .form-item input {
            background: rgba(15, 16, 26, 0.8);
            border: 1px solid var(--border-color);
            border-radius: 6px;
            color: #fff;
            padding: 8px 10px;
            font-size: 0.8rem;
            outline: none;
            width: 100%;
            box-sizing: border-box;
        }

        .form-item select:focus, .form-item input:focus {
            border-color: var(--accent-purple);
        }

        .select-row {
            display: flex;
            gap: 8px;
            align-items: center;
        }

        /* Console Output styling */
        .console-wrap {
            margin-top: 14px;
        }

        .console-container {
            background-color: #07080d;
            border: 1px solid var(--border-color);
            border-radius: 8px;
            padding: 12px;
            height: 180px;
            overflow-y: auto;
            font-family: 'JetBrains Mono', 'Fira Code', Consolas, monospace;
            font-size: 0.75rem;
            color: #a6adbb;
            white-space: pre-wrap;
            line-height: 1.4;
        }

        /* Progress Bar styling */
        .progress-section {
            margin-top: 14px;
            display: flex;
            flex-direction: column;
            gap: 8px;
        }

        .progress-header {
            display: flex;
            justify-content: space-between;
            font-size: 0.75rem;
            font-weight: 600;
        }

        .progress-bar-bg {
            background: rgba(255, 255, 255, 0.05);
            border: 1px solid var(--border-color);
            border-radius: 8px;
            height: 12px;
            overflow: hidden;
            position: relative;
        }

        .progress-bar-fill {
            background: linear-gradient(90deg, var(--accent-cyan) 0%, var(--accent-purple) 100%);
            width: 0%;
            height: 100%;
            border-radius: 8px;
            transition: width 0.3s ease;
            box-shadow: 0 0 10px rgba(6, 182, 212, 0.5);
        }

        .actions-bar {
            display: flex;
            justify-content: flex-end;
            gap: 10px;
            margin-top: 20px;
            border-top: 1px solid var(--border-color);
            padding-top: 14px;
        }

        .checkbox-container {
            display: flex;
            align-items: center;
            gap: 6px;
            font-size: 0.75rem;
            color: var(--text-secondary);
        }

        /* Spinner */
        .spinner {
            border: 2px solid rgba(255,255,255,0.1);
            border-top-color: var(--accent-cyan);
            border-radius: 50%;
            width: 14px;
            height: 14px;
            animation: spin 0.8s linear infinite;
            display: inline-block;
        }

        @keyframes spin {
            to { transform: rotate(360deg); }
        }

        /* Advanced elements styling */
        .advanced-only {
            transition: all 0.3s ease;
        }

        .hidden-advanced {
            display: none !important;
        }
    </style>
</head>
<body>

    <header class="header">
        <div>
            <h1>ESP Flash Download Tool</h1>
            <div class="header-subtitle">Choose your ESP chip, firmware file and USB port</div>
        </div>
        <div class="checkbox-container">
            <label style="display: flex; align-items: center; gap: 8px; cursor: pointer; font-size: 0.85rem; user-select: none;">
                <input type="checkbox" id="advanced-toggle" ${initialSettings.advanced ? 'checked' : ''} data-change="toggleAdvancedMode" style="width: 16px; height: 16px; accent-color: var(--accent-purple); cursor: pointer;">
                Advanced Mode
            </label>
        </div>
    </header>

    ${writesAllowed ? '<div class="policy-notice" role="status"><strong>Manual ESP firmware installation — hardware testing incomplete.</strong> Stop running code and debugging first. Studio disconnects an idle Shell on the selected port after confirmation. Select the exact chip, USB port and matching BIN. START installs firmware; erase is not required first. Erase removes all firmware and files and requires a separate recovery method.</div>' : '<div class="policy-notice" role="status"><strong>Flashing and erasing are disabled.</strong> You can prepare settings and choose a firmware file. Follow your board instructions to install firmware. Hardware safety testing is not complete.</div>'}

    <div class="container">
        <!-- Binary Files table -->
        <div class="card full-width">
            <h2>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="15" y1="3" x2="15" y2="21"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/></svg>
                Download Path Config
            </h2>
            <div class="binary-row-grid">
                <!-- Row 1 -->
                <div class="binary-row ${initialSettings.advanced ? '' : 'simple-view'}" id="row-wrap-0">
                    <input type="checkbox" id="check-0" class="advanced-only ${initialSettings.advanced ? '' : 'hidden-advanced'}" ${initialSettings.rows[0].enabled ? 'checked' : ''} data-change="saveConfig">
                    <input type="text" class="file-path" id="path-0" value="${escapeHtml(initialSettings.rows[0].path)}" placeholder="Select MicroPython bin file..." data-change="saveConfig">
                    <button class="btn btn-sm" data-browse="0">Browse...</button>
                    <input type="text" class="offset" id="offset-0" aria-label="Flash address" title="Flash address from the board instructions" value="${escapeHtml(initialSettings.rows[0].offset)}" placeholder="0x1000" data-change="saveConfig">
                </div>
                <!-- Row 2 -->
                <div class="binary-row advanced-only ${initialSettings.advanced ? '' : 'hidden-advanced'}" id="row-wrap-1">
                    <input type="checkbox" id="check-1" ${initialSettings.rows[1].enabled ? 'checked' : ''} data-change="saveConfig">
                    <input type="text" class="file-path" id="path-1" value="${escapeHtml(initialSettings.rows[1].path)}" placeholder="Additional binary (e.g. bootloader)..." data-change="saveConfig">
                    <button class="btn btn-sm" data-browse="1">Browse...</button>
                    <input type="text" class="offset" id="offset-1" value="${escapeHtml(initialSettings.rows[1].offset)}" placeholder="0x0" data-change="saveConfig">
                </div>
                <!-- Row 3 -->
                <div class="binary-row advanced-only ${initialSettings.advanced ? '' : 'hidden-advanced'}" id="row-wrap-2">
                    <input type="checkbox" id="check-2" ${initialSettings.rows[2].enabled ? 'checked' : ''} data-change="saveConfig">
                    <input type="text" class="file-path" id="path-2" value="${escapeHtml(initialSettings.rows[2].path)}" placeholder="Additional binary (e.g. partitions)..." data-change="saveConfig">
                    <button class="btn btn-sm" data-browse="2">Browse...</button>
                    <input type="text" class="offset" id="offset-2" value="${escapeHtml(initialSettings.rows[2].offset)}" placeholder="0x8000" data-change="saveConfig">
                </div>
                <!-- Row 4 -->
                <div class="binary-row advanced-only ${initialSettings.advanced ? '' : 'hidden-advanced'}" id="row-wrap-3">
                    <input type="checkbox" id="check-3" ${initialSettings.rows[3].enabled ? 'checked' : ''} data-change="saveConfig">
                    <input type="text" class="file-path" id="path-3" value="${escapeHtml(initialSettings.rows[3].path)}" placeholder="Additional binary (e.g. ota)..." data-change="saveConfig">
                    <button class="btn btn-sm" data-browse="3">Browse...</button>
                    <input type="text" class="offset" id="offset-3" value="${escapeHtml(initialSettings.rows[3].offset)}" placeholder="0xe000" data-change="saveConfig">
                </div>
            </div>
        </div>

        <!-- Port, Chip & Speed Config -->
        <div class="card">
            <h2>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M12 22c5.523 0 10-4.477 10-10S17.523 2 12 2 2 6.477 2 12s4.477 10 10 10z"/><path d="M12 6v6l4 2"/></svg>
                Device &amp; Port Config
            </h2>
            <div class="form-grid">
                <div class="form-item" style="grid-column: span 2;">
                    <label for="chip-type">Chip Type</label>
                    <select id="chip-type" data-change="onChipTypeChange">
                        <option value="esp32" ${initialSettings.chipType === 'esp32' ? 'selected' : ''}>ESP32</option>
                        <option value="esp32s2" ${initialSettings.chipType === 'esp32s2' ? 'selected' : ''}>ESP32-S2</option>
                        <option value="esp32s3" ${initialSettings.chipType === 'esp32s3' ? 'selected' : ''}>ESP32-S3</option>
                        <option value="esp32c3" ${initialSettings.chipType === 'esp32c3' ? 'selected' : ''}>ESP32-C3</option>
                        <option value="esp32c6" ${initialSettings.chipType === 'esp32c6' ? 'selected' : ''}>ESP32-C6</option>
                        <option value="esp32c2" ${initialSettings.chipType === 'esp32c2' ? 'selected' : ''}>ESP32-C2</option>
                        <option value="esp32c5" ${initialSettings.chipType === 'esp32c5' ? 'selected' : ''}>ESP32-C5</option>
                        <option value="esp32p4" ${initialSettings.chipType === 'esp32p4' ? 'selected' : ''}>ESP32-P4</option>
                        <option value="esp32h2" ${initialSettings.chipType === 'esp32h2' ? 'selected' : ''}>ESP32-H2</option>
                        <option value="esp8266" ${initialSettings.chipType === 'esp8266' ? 'selected' : ''}>ESP8266</option>
                    </select>
                </div>
                <div class="form-item">
                    <label for="com-port">COM Port</label>
                    <div class="select-row">
                        <select id="com-port" data-change="saveConfig">
                            ${finalPortOptions}
                        </select>
                        <button class="btn" data-click="refreshPorts" title="Rescan Ports">
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/></svg>
                        </button>
                    </div>
                </div>
                <div class="form-item">
                    <label for="baud-rate">Baud Rate</label>
                    <select id="baud-rate" data-change="saveConfig">
                        <option value="115200" ${initialSettings.baudRate === '115200' ? 'selected' : ''}>115200</option>
                        <option value="230400" ${initialSettings.baudRate === '230400' ? 'selected' : ''}>230400</option>
                        <option value="460800" ${initialSettings.baudRate === '460800' ? 'selected' : ''}>460800</option>
                        <option value="921600" ${initialSettings.baudRate === '921600' ? 'selected' : ''}>921600</option>
                        <option value="1500000" ${initialSettings.baudRate === '1500000' ? 'selected' : ''}>1500000</option>
                        <option value="2000000" ${initialSettings.baudRate === '2000000' ? 'selected' : ''}>2000000</option>
                    </select>
                </div>
            </div>
        </div>

        <!-- SPI Configuration (Advanced Only) -->
        <div class="card advanced-only ${initialSettings.advanced ? '' : 'hidden-advanced'}">
            <h2>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="2" y="2" width="20" height="8" rx="2" ry="2"/><rect x="2" y="14" width="20" height="8" rx="2" ry="2"/><line x1="6" y1="6" x2="6.01" y2="6"/><line x1="6" y1="18" x2="6.01" y2="18"/></svg>
                SPI Flash Config
            </h2>
            <div class="form-grid">
                <div class="form-item" style="grid-column: span 2;">
                    <label for="flash-size">Flash Size</label>
                    <select id="flash-size" data-change="saveConfig">
                        <option value="detect" ${initialSettings.flashSize === 'detect' ? 'selected' : ''}>Detect automatically</option>
                        <option value="1MB" ${initialSettings.flashSize === '1MB' ? 'selected' : ''}>1 MB</option>
                        <option value="2MB" ${initialSettings.flashSize === '2MB' ? 'selected' : ''}>2 MB</option>
                        <option value="4MB" ${initialSettings.flashSize === '4MB' ? 'selected' : ''}>4 MB</option>
                        <option value="8MB" ${initialSettings.flashSize === '8MB' ? 'selected' : ''}>8 MB</option>
                        <option value="16MB" ${initialSettings.flashSize === '16MB' ? 'selected' : ''}>16 MB</option>
                        <option value="32MB" ${initialSettings.flashSize === '32MB' ? 'selected' : ''}>32 MB</option>
                    </select>
                </div>
                <div class="form-item">
                    <label for="spi-speed">SPI Speed</label>
                    <select id="spi-speed" data-change="saveConfig">
                        <option value="40m" ${initialSettings.spiSpeed === '40m' ? 'selected' : ''}>40 MHz</option>
                        <option value="26m" ${initialSettings.spiSpeed === '26m' ? 'selected' : ''}>26 MHz</option>
                        <option value="20m" ${initialSettings.spiSpeed === '20m' ? 'selected' : ''}>20 MHz</option>
                        <option value="80m" ${initialSettings.spiSpeed === '80m' ? 'selected' : ''}>80 MHz</option>
                    </select>
                </div>
                <div class="form-item">
                    <label for="spi-mode">SPI Mode</label>
                    <select id="spi-mode" data-change="saveConfig">
                        <option value="dio" ${initialSettings.spiMode === 'dio' ? 'selected' : ''}>DIO</option>
                        <option value="dout" ${initialSettings.spiMode === 'dout' ? 'selected' : ''}>DOUT</option>
                        <option value="qio" ${initialSettings.spiMode === 'qio' ? 'selected' : ''}>QIO</option>
                        <option value="qout" ${initialSettings.spiMode === 'qout' ? 'selected' : ''}>QOUT</option>
                    </select>
                </div>
            </div>
        </div>

        <!-- Progress and Console Logs -->
        <div class="card full-width">
            <h2>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
                Flashing Output &amp; Status
            </h2>
            <div class="progress-section">
                <div class="progress-header">
                    <span id="progress-status">${writesAllowed ? 'Idle' : 'Writing disabled'}</span>
                    <span id="progress-percent">0%</span>
                </div>
                <div class="progress-bar-bg">
                    <div class="progress-bar-fill" id="progress-bar"></div>
                </div>
            </div>
            <div class="console-wrap">
                <div class="console-container" id="console-output">${writesAllowed ? 'ESP Flash Download Tool initialized.' : 'Settings only. No firmware will be written.'}</div>
            </div>
            
            <div class="actions-bar">
                <button class="btn btn-warning" id="btn-erase" data-click="eraseFlash" ${writesAllowed ? '' : 'disabled'}>Erase Flash</button>
                <button class="btn btn-danger" id="btn-stop" data-click="stopProcess" disabled>STOP</button>
                <button class="btn btn-primary" id="btn-start" data-click="startFlash" ${writesAllowed ? '' : 'disabled'}>START</button>
            </div>
        </div>
    </div>

    <script nonce="${nonce}">
        const vscode = acquireVsCodeApi();
        const writesAllowed = ${writesAllowed};

        function getConfig() {
            return {
                rows: [
                    {
                        enabled: document.getElementById('check-0').checked,
                        path: document.getElementById('path-0').value,
                        offset: document.getElementById('offset-0').value
                    },
                    {
                        enabled: document.getElementById('check-1').checked,
                        path: document.getElementById('path-1').value,
                        offset: document.getElementById('offset-1').value
                    },
                    {
                        enabled: document.getElementById('check-2').checked,
                        path: document.getElementById('path-2').value,
                        offset: document.getElementById('offset-2').value
                    },
                    {
                        enabled: document.getElementById('check-3').checked,
                        path: document.getElementById('path-3').value,
                        offset: document.getElementById('offset-3').value
                    }
                ],
                chipType: document.getElementById('chip-type').value,
                flashSize: document.getElementById('flash-size').value,
                spiSpeed: document.getElementById('spi-speed').value,
                spiMode: document.getElementById('spi-mode').value,
                port: document.getElementById('com-port').value,
                baudRate: document.getElementById('baud-rate').value,
                advanced: document.getElementById('advanced-toggle').checked
            };
        }

        function saveConfig() {
            const settings = getConfig();
            vscode.postMessage({
                command: 'saveSettings',
                settings: settings
            });
        }

        function browseFile(rowIndex) {
            vscode.postMessage({
                command: 'browseFile',
                rowIndex: rowIndex
            });
        }

        function refreshPorts() {
            const btn = document.querySelector('button[data-click="refreshPorts"]');
            btn.innerHTML = '<span class="spinner"></span>';
            btn.disabled = true;
            vscode.postMessage({ command: 'refreshPorts' });
        }

        function startFlash() {
            if (!writesAllowed) return;
            clearConsole();
            saveConfig();
            vscode.postMessage({
                command: 'startFlash',
                settings: getConfig()
            });
        }

        function eraseFlash() {
            if (!writesAllowed) return;
            clearConsole();
            saveConfig();
            vscode.postMessage({
                command: 'eraseFlash',
                settings: getConfig()
            });
        }

        function stopProcess() {
            vscode.postMessage({ command: 'stopProcess' });
        }

        function clearConsole() {
            document.getElementById('console-output').textContent = '';
        }

        function appendToConsole(text) {
            const consoleEl = document.getElementById('console-output');
            consoleEl.textContent += text;
            consoleEl.scrollTop = consoleEl.scrollHeight;
        }

        function onChipTypeChange() {
            const chip = document.getElementById('chip-type').value;
            const offsetInput = document.getElementById('offset-0');
            const currentOffset = offsetInput.value.trim();
            const standardOffsets = ['', '0x0', '0x1000', '0x2000'];

            if (standardOffsets.includes(currentOffset)) {
                if (chip === 'esp32' || chip === 'esp32s2') {
                    offsetInput.value = '0x1000';
                } else if (chip === 'esp32p4' || chip === 'esp32c5') {
                    offsetInput.value = '0x2000';
                } else {
                    // esp32s3, esp32c3, esp32c6, esp32c2, esp32h2, esp8266
                    offsetInput.value = '0x0';
                }
            }
            saveConfig();
        }

        function toggleAdvancedMode() {
            const isAdvanced = document.getElementById('advanced-toggle').checked;
            
            // Toggle visibility of advanced elements
            const advElements = document.querySelectorAll('.advanced-only');
            advElements.forEach(el => {
                if (isAdvanced) {
                    el.classList.remove('hidden-advanced');
                } else {
                    el.classList.add('hidden-advanced');
                }
            });

            // Adjust the grid layout for row 0
            const row0 = document.getElementById('row-wrap-0');
            if (isAdvanced) {
                row0.classList.remove('simple-view');
            } else {
                row0.classList.add('simple-view');
            }
            
            saveConfig();
        }

        // Fixed handlers only; no inline event code or dynamic evaluation.
        const changes = {saveConfig, toggleAdvancedMode, onChipTypeChange};
        document.querySelectorAll('[data-change]').forEach(el => {
            el.addEventListener('change', changes[el.dataset.change]);
        });
        const clicks = {refreshPorts, startFlash, eraseFlash, stopProcess};
        document.querySelectorAll('[data-click]').forEach(el => {
            el.addEventListener('click', clicks[el.dataset.click]);
        });
        document.querySelectorAll('[data-browse]').forEach(el => {
            el.addEventListener('click', () => browseFile(Number(el.dataset.browse)));
        });

        // Receive messages from extension
        window.addEventListener('message', event => {
            const message = event.data;
            switch (message.type) {
                case 'portsUpdated':
                    const btn = document.querySelector('button[data-click="refreshPorts"]');
                    btn.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/></svg>';
                    btn.disabled = false;
                    
                    const select = document.getElementById('com-port');
                    const currentVal = select.value;
                    select.innerHTML = '';
                    
                    const placeholder = document.createElement('option');
                    placeholder.value = '';
                    placeholder.textContent = 'Select your USB port';
                    select.appendChild(placeholder);
                    if (Array.isArray(message.ports)) {
                        message.ports.forEach(p => {
                            const option = document.createElement('option');
                            option.value = p.port;
                            option.textContent = p.vendor ? (p.port + ' (' + p.vendor + ')') : (p.port + ' - ' + p.desc);
                            if (p.port === currentVal) {
                                option.selected = true;
                            }
                            select.appendChild(option);
                        });
                    }
                    // Keep an explicit selection only if still present.
                    select.value = Array.from(select.options).some(option => option.value === currentVal) ? currentVal : '';
                    saveConfig();
                    break;

                case 'fileSelected':
                    document.getElementById('path-' + message.rowIndex).value = message.filePath;
                    document.getElementById('check-' + message.rowIndex).checked = true;
                    saveConfig();
                    break;

                case 'log':
                    appendToConsole(message.text);
                    break;

                case 'progress':
                    document.getElementById('progress-bar').style.width = message.percent + '%';
                    document.getElementById('progress-percent').textContent = message.percent + '%';
                    document.getElementById('progress-status').textContent = message.statusText;
                    break;

                case 'processState':
                    document.getElementById('btn-start').disabled = !writesAllowed || message.running;
                    document.getElementById('btn-erase').disabled = !writesAllowed || message.running;
                    document.getElementById('btn-stop').disabled = !writesAllowed || !message.running;
                    
                    document.querySelectorAll('.binary-row input, .binary-row button, select').forEach(el => {
                        // Skip the abort button
                        if (el.id !== 'btn-stop') {
                            el.disabled = message.running;
                        }
                    });
                    break;
            }
        });
    </script>
</body>
</html>`;
}

module.exports = { openEspFlashTool };
