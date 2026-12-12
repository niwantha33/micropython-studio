/**
 * flashFirmware.js
 * mpflash integration — list boards, download firmware, flash devices
 * @license MIT
 * @version 1.0
 * @author  Niwantha Meepage
 */

const vscode = require('vscode');
const { destructiveFirmwareAllowed, requireDestructiveFirmwareAllowed, BLOCKED_MESSAGE } = require('./firmwareReleasePolicy');
const path = require('path');
const { createBackup, journal, compareAfter } = require('./firmwareBackup');
const { execFile } = require('child_process');
const { getVenvPythonPathFolder, getVenvToolPath } = require('./commonFxn');
const { selectDetectedBoard, sameDetectedBoard, validVersion } = require('./firmwareSafety');
const connectionManager = require('./connectionManager');
const { usbIdentity, sameUsbIdentity, picoProfile, scanUsb } = require('./firmwareIdentity');
const { probeRuntime, verifyRuntime, runtimeMatchesBoard } = require('./firmwareRuntime');
const { acquireFirmwareOperation } = require('./firmwareOperation');
let flashInProgress = false;

const FIRMWARE_VERSIONS = [
    'stable',
    'preview',
    '1.25.0',
    '1.24.1',
    '1.24.0',
    '1.23.0',
    '1.22.2',
    'Enter custom version...'
];

/**
 * Run `mpflash list --json` and return an array of board objects.
 * Falls back to empty array on any error.
 */
async function listBoards(outputChannel) {
    const mpflashExe = getVenvToolPath(getVenvPythonPathFolder(), 'mpflash');

    return new Promise((resolve) => {
        execFile(mpflashExe, ['list', '--json'],
            { timeout: 20000, maxBuffer: 1024 * 1024, windowsHide: true }, (error, stdout) => {
            if (error) {
                outputChannel.appendLine(`[mpflash] Board scan failed: ${error.message}`);
                outputChannel.appendLine('[TIP] If your ESP board is not detected, you can manually download the firmware and flash it using esptool.');
                resolve([]);
                return;
            }
            try {
                const parsed = JSON.parse(stdout);
                resolve(Array.isArray(parsed) ? parsed : []);
            } catch {
                outputChannel.appendLine('[mpflash] Could not parse board list JSON.');
                resolve([]);
            }
        });
    });
}

/**
 * Show a QuickPick for firmware version selection.
 * Handles "Enter custom version..." option.
 * @param {string} boardName - Board name for the placeholder label
 * @returns {Promise<string|null>}
 */
async function pickVersion(boardName, stableOnly = false) {
    const pick = await vscode.window.showQuickPick(
        FIRMWARE_VERSIONS.filter(v => !stableOnly || v !== 'preview').map(v => ({ label: v })),
        { placeHolder: `Select firmware version for ${boardName}` }
    );
    if (!pick) return null;

    if (pick.label === 'Enter custom version...') {
        const version = await vscode.window.showInputBox({
            prompt: 'Enter an exact stable firmware version',
            placeHolder: 'e.g. 1.24.0',
            validateInput: value => /^\d+\.\d+\.\d+$/.test(value) ? undefined : 'Use a numeric x.y.z release version.'
        });
        return validVersion(version, false) && version !== 'stable' ? version : null;
    }

    return pick.label;
}

/**
 * Show a board selector from mpflash list results.
 * Refuses ambiguous or absent targets; manual recovery is separate.
 * @returns {Promise<{port: string, board: string}|null>}
 */
async function pickBoard(boards, outputChannel) {
    const detected = boards.map(b => selectDetectedBoard(b, boards)).filter(Boolean);
    if (!detected.length) {
        outputChannel.appendLine('No unambiguous supported board detected. Use the board-specific manual recovery instructions.');
        vscode.window.showWarningMessage('No unambiguous detected board is available. Automatic flashing is blocked; use the exact board recovery instructions.');
        return null;
    }
    const pick = await vscode.window.showQuickPick(detected.map(board => ({
        label: board.port, description: board.board, detail: board.variant || '', target: board
    })), { placeHolder: 'Select the detected board to flash' });
    return pick ? pick.target : null;
}

/**
 * Standard flash wizard: detected board → confirmation → rescan → await tool result.
 * A successful process is not proof of runtime identity.
 * @param {vscode.OutputChannel} outputChannel
 * @returns {Promise<null>}
 */
async function flashFirmware(outputChannel, context) {
    if (!destructiveFirmwareAllowed()) {
        vscode.window.showWarningMessage(BLOCKED_MESSAGE);
        return null;
    }
    if (flashInProgress) {
        vscode.window.showWarningMessage('A standard firmware operation is already in progress.');
        return null;
    }
    const release = acquireFirmwareOperation();
    if (!release) {
        vscode.window.showWarningMessage('Another firmware operation is in progress.');
        return null;
    }
    flashInProgress = true;
    let backup;
    let writeStarted = false;
    try {
        const mpflashExe = getVenvToolPath(getVenvPythonPathFolder(), 'mpflash');
        outputChannel.show(true);
        outputChannel.appendLine('── Standard MicroPython firmware (not debugger firmware) ──');
        if (connectionManager.isConnected || vscode.debug.activeDebugSession) {
            vscode.window.showWarningMessage('Stop debugging and disconnect the Studio REPL before flashing.');
            return null;
        }
        const selected = await pickBoard(await listBoards(outputChannel), outputChannel);
        if (!selected) return null;
        const initialUsb = usbIdentity(selected.port, await scanUsb());
        if (!initialUsb || ((initialUsb.vidpid.startsWith('2E8A:') || /^RPI_PICO/i.test(selected.board)) &&
            !picoProfile(selected.board, initialUsb))) {
            vscode.window.showErrorMessage('USB serial or exact Pico board identity is unavailable. Flash cancelled.');
            return null;
        }
        if (!picoProfile(selected.board, initialUsb)) {
            vscode.window.showErrorMessage('Standard runtime verification currently supports the four Pico profiles only. Use board-specific publisher instructions for other targets.');
            return null;
        }
        const version = await pickVersion(selected.board, true);
        if (!validVersion(version, false)) return null;
        const confirm = await vscode.window.showWarningMessage(
            `Install STANDARD MicroPython ${version} on ${selected.board} (${selected.port})${selected.variant ? ' variant ' + selected.variant : ''}? This can replace debugger firmware, remove debugging capability and affect device files. Studio requires two matching filesystem snapshots before writing. Backup is unencrypted host storage and may contain credentials. The idle-board REPL probe may interrupt running code. Studio delegates image selection to mpflash; exact image and readback are not independently verified.`,
            { modal: true }, 'Install Standard Firmware'
        );
        if (confirm !== 'Install Standard Firmware') return null;
        const rescanned = await listBoards(outputChannel);
        const currentUsb = usbIdentity(selected.port, await scanUsb());
        if (!sameUsbIdentity(initialUsb, currentUsb) || connectionManager.isConnected || vscode.debug.activeDebugSession ||
            !rescanned.some(b => sameDetectedBoard(selected, selectDetectedBoard(b, rescanned)))) {
            vscode.window.showErrorMessage('Target changed or became unavailable. Flash cancelled.');
            return null;
        }
        const guard = () => {
            if (connectionManager.isConnected || vscode.debug.activeDebugSession) throw new Error('Studio REPL or debugger became active');
        };
        const before = await probeRuntime(selected.port, initialUsb, guard);
        if (!runtimeMatchesBoard(before, selected.board)) throw new Error('Pre-flash runtime board mismatch');
        backup = await createBackup({root:path.join(context.globalStorageUri.fsPath,'firmware-backups'),
            port:selected.port,usb:initialUsb,before,board:selected.board,
            intent:{action:'standard-flash',version},guard});
        outputChannel.appendLine('Verified filesystem backup: ' + backup.file);
        const finalBefore = await probeRuntime(selected.port, initialUsb, guard);
        if (finalBefore.deviceId !== before.deviceId || !runtimeMatchesBoard(finalBefore, selected.board)) throw new Error('Target changed after backup');
        await journal(backup,'write-started');
        guard();
        requireDestructiveFirmwareAllowed();
        writeStarted = true;
        const args = ['flash', '--serial', selected.port, '--board', selected.board, '--version', version];
        if (selected.variant) args.push('--variant', selected.variant);
        await runMpflash(mpflashExe, args, outputChannel);
        outputChannel.appendLine('mpflash exited successfully; runtime identity is UNVERIFIED until the follow-up probe completes.');
        const after = await probeRuntime(selected.port, initialUsb, guard);
        const receipt = verifyRuntime({ before, after, board: selected.board, channel: 'standard', version });
        const filesystem = await compareAfter(backup, selected.port, initialUsb, guard);
        await journal(backup,'write-observed');
        outputChannel.appendLine('Filesystem comparison: ' + JSON.stringify(filesystem));
        if (!filesystem.unchanged) vscode.window.showWarningMessage('Device filesystem changed. Review the saved backup before restoring files.');
        outputChannel.appendLine('Runtime observation: ' + JSON.stringify(receipt));
        vscode.window.showWarningMessage('Same MCU and runtime board observed; version ' + receipt.version +
            '. Exact image and flash readback are unverified. No verified installation recorded.');
        return null; // Never return a verified flash receipt without runtime evidence.
    } catch (error) {
        if (backup && writeStarted) await journal(backup,'write-unknown').catch(() => {});
        outputChannel.appendLine('[ERROR] Flash failed or was interrupted: ' + error.message);
        if (backup) outputChannel.appendLine('Recovery backup retained: ' + backup.file);
        vscode.window.showErrorMessage(writeStarted ? 'Firmware operation failed or was interrupted. Device state is unknown; use board-specific recovery instructions.' : 'Firmware operation blocked before write: ' + error.message);
        return null;
    } finally {
        flashInProgress = false;
        release();
    }
}

function runMpflash(executable, args, outputChannel) {
    return new Promise((resolve, reject) => {
        execFile(executable, args, { timeout: 300000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
            (error, stdout, stderr) => {
                if (stdout) outputChannel.appendLine(stdout);
                if (stderr) outputChannel.appendLine(stderr);
                if (error) reject(error);
                else resolve();
            });
    });
}

/**
 * Download firmware only (no flashing).
 * @param {vscode.OutputChannel} outputChannel
 */
async function downloadFirmware(outputChannel, stableOnly = false) {
    const mpflashExe = getVenvToolPath(getVenvPythonPathFolder(), 'mpflash');

    outputChannel.show(true);
    outputChannel.appendLine('── Download Firmware ───────────────────────────────');

    // Board can come from a detected device or be entered manually
    const boards = await listBoards(outputChannel);
    let selectedBoard = null;

    if (boards.length > 0) {
        const items = [
            ...boards.map(b => ({
                label: b.board || b.board_id || 'Unknown',
                description: b.serialport || b.port || '',
                board: b.board || b.board_id
            })),
            { label: '$(pencil) Enter board name manually...', board: null }
        ];
        const pick = await vscode.window.showQuickPick(items, {
            placeHolder: 'Select board to download firmware for'
        });
        if (!pick) return;
        selectedBoard = pick.board;
    }

    if (!selectedBoard) {
        selectedBoard = await vscode.window.showInputBox({
            prompt: 'Enter board name',
            placeHolder: 'e.g. RPI_PICO, ESP32_GENERIC, ARDUINO_NANO_RP2040_CONNECT'
        });
        if (!selectedBoard) return;
    }

    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}$/.test(selectedBoard)) {
        vscode.window.showErrorMessage('Invalid board identifier.');
        return;
    }
    const version = await pickVersion(selectedBoard, stableOnly);
    if (!validVersion(version, !stableOnly)) return;

    const destUri = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        openLabel: 'Select Download Folder'
    });
    if (!destUri || !destUri.length) return;
    const destDir = destUri[0].fsPath;

    outputChannel.appendLine(`Downloading: ${selectedBoard}  version: ${version}${destDir ? `  → ${destDir}` : ''}`);

    try {
        await runMpflash(mpflashExe, ['--dir', destDir, 'download', '--board', selectedBoard, '--version', version], outputChannel);
        outputChannel.appendLine('Download completed; Studio has not verified image integrity or board compatibility. Do not flash an unverified file.');
    } catch (error) {
        outputChannel.appendLine('[ERROR] Download failed: ' + error.message);
        vscode.window.showErrorMessage('Firmware download failed.');
    }
}

async function inspectDebugFirmware(outputChannel) {
    if (flashInProgress || connectionManager.isConnected || vscode.debug.activeDebugSession) {
        vscode.window.showWarningMessage('Stop debugging and disconnect Studio REPL before inspecting firmware.');
        return;
    }
    const release = acquireFirmwareOperation();
    if (!release) {
        vscode.window.showWarningMessage('Another firmware operation is in progress.');
        return null;
    }
    flashInProgress = true;
    try {
        const target = await pickBoard(await listBoards(outputChannel), outputChannel);
        if (!target) return;
        const usb = usbIdentity(target.port, await scanUsb());
        if (!picoProfile(target.board, usb)) throw new Error('Exact Pico runtime and USB identity required');
        const choice = await vscode.window.showWarningMessage(
            'Inspect the idle board runtime on ' + target.port + '? Raw REPL can interrupt running code. No reset or flash is requested.',
            { modal: true }, 'Inspect Runtime');
        if (choice !== 'Inspect Runtime') return;
        const guard = () => {
            if (connectionManager.isConnected || vscode.debug.activeDebugSession) throw new Error('Studio REPL or debugger became active');
        };
        const after = await probeRuntime(target.port, usb, guard);
        const receipt = verifyRuntime({ after, board: target.board,
            channel: 'debug', protocol: 5, pumpBuild: '2026-10-07-rta-viewer-v5' });
        outputChannel.show(true);
        outputChannel.appendLine('Debugger runtime observation (not a flash receipt): ' + JSON.stringify(receipt));
        vscode.window.showInformationMessage('Debugger protocol 5 and expected pump build observed. Exact image, debug CDC handshake and flash readback are unverified.');
    } catch (error) {
        outputChannel.appendLine('[ERROR] Debugger runtime inspection: ' + error.message);
        vscode.window.showErrorMessage('Debugger runtime inspection failed: ' + error.message);
    } finally { flashInProgress = false; release(); }
}
module.exports = { flashFirmware, downloadFirmware, inspectDebugFirmware };
