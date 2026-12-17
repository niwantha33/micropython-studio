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
const { execFile } = require('./environmentUse');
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
const STANDARD_BOARDS = Object.freeze({
    RPI_PICO: 'Raspberry Pi Pico',
    RPI_PICO_W: 'Raspberry Pi Pico W',
    RPI_PICO2: 'Raspberry Pi Pico 2',
    RPI_PICO2_W: 'Raspberry Pi Pico 2 W',
    ESP32_GENERIC: 'ESP32 (classic)',
    ESP32_GENERIC_S2: 'ESP32-S2',
    ESP32_GENERIC_S3: 'ESP32-S3',
    ESP32_GENERIC_C3: 'ESP32-C3',
    ESP32_GENERIC_C6: 'ESP32-C6',
    ARDUINO_NANO_RP2040_CONNECT: 'Arduino Nano RP2040 Connect'
});
function standardBoardItems() {
    return [
        ...Object.entries(STANDARD_BOARDS).map(([board, label]) => ({label, board})),
        {label: 'Other board', board: null}
    ];
}
async function downloadFirmware(outputChannel, selectedBoard) {
    const pick = selectedBoard === undefined
        ? await vscode.window.showQuickPick(standardBoardItems(),
            {title: 'Step 1 — Choose your board', placeHolder: 'Choose the exact model printed on your board.'})
        : {board: selectedBoard};
    if (!pick) return;
    if (pick.board !== null && !Object.hasOwn(STANDARD_BOARDS, pick.board)) {
        vscode.window.showErrorMessage('Unknown standard firmware board.');
        return;
    }
    const url = 'https://micropython.org/download/' + (pick.board ? pick.board + '/' : '');
    const confirmed = await vscode.window.showWarningMessage(
        'Open the official firmware page for ' + (STANDARD_BOARDS[pick.board] || 'other boards') + '?',
        {modal:true, detail: '[1] Back up your files.\n[2] Choose the stable release for your exact board.\n[3] Follow the installation steps on the page.\nStandard firmware does not include Studio debugging. Studio will not flash the board.'},
        'Open Official Firmware Page');
    if (confirmed !== 'Open Official Firmware Page') return;
    const opened = await vscode.env.openExternal(vscode.Uri.parse(url));
    if (opened) outputChannel.appendLine('Opened official firmware page: ' + url);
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
        const inventory = await scanUsb();
        const ports = inventory.map(row => usbIdentity(row.port, inventory))
            .filter(identity => identity && identity.vidpid.startsWith('2E8A:'));
        const portPick = await vscode.window.showQuickPick(ports.map(usb => ({
            label: usb.port, description: 'Select REPL/upload interface, not debugger CDC', usb
        })), {placeHolder: 'Select idle Pico REPL port'});
        if (!portPick) return;
        const boardPick = await vscode.window.showQuickPick(
            STANDARD_BOARD_IDS.filter(board => board.startsWith('RPI_PICO')).map(board => ({label: board, board})),
            {placeHolder: 'Select exact physical Pico board model'});
        if (!boardPick) return;
        const usb = portPick.usb;
        const target = {port: usb.port, board: boardPick.board};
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
module.exports = { flashFirmware, downloadFirmware, inspectDebugFirmware, standardBoardItems };
