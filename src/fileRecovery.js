'use strict';

const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const { BackupStore, createGuardedWriter } = require('./fileBackupStore');
const { samePort } = require('./devicePortSelection');
const { sameScope } = require('./fileSyncCore');
const { readRemote } = require('./liveDeviceProtocol');

function writeNewLocal(file, bytes) {
    const fd = fs.openSync(file, 'wx', 0o600);
    try {
        fs.writeFileSync(fd, bytes);
        fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
}

function assertTransferReady(scope, connection, { disposed, trusted, debugActive }) {
    if (disposed) throw new Error('File recovery is closed. Reload the project.');
    if (!trusted) throw new Error('Trust this workspace before MCU transfers.');
    if (scope.firmware !== 'MicroPython' || !scope.configPath) {
        throw new Error('Open a configured MicroPython project before MCU transfers.');
    }
    if (!scope.port || /^(ws:|wss:|tcp:)/i.test(scope.port)) {
        throw new Error('Select the USB device using Refresh Device Files.');
    }
    if (debugActive) {
        throw new Error('Stop the active debugger (Shift+F5) before guarded MCU transfers.');
    }
    if (connection.isScriptRunning || connection._foregroundPending) {
        throw new Error('Stop MCU execution before transferring files.');
    }
    if (connection.isSuspended || connection.isReconnecting) {
        throw new Error('Serial connection is busy or reconnecting. Retry after the operation finishes.');
    }
    if (!connection.isConnected || !connection.daemonProcess || !samePort(connection.portName, scope.port)) {
        throw new Error('Open Device Shell for the selected USB port and confirm the idle >>> prompt before retrying.');
    }
}

function registerFileRecovery(context, { connection, queue, getSelection, refresh, output }) {
    const store = new BackupStore(path.join(context.globalStorageUri.fsPath, 'mcu-file-backups-v1'));
    const writer = createGuardedWriter(connection, store);
    let generation = 0, disposed = false, busy = false;
    let observedScope = { ...getSelection() };
    const invalidate = () => { generation++; };
    for (const event of ['connected', 'disconnected', 'run-started']) connection.on(event, invalidate);
    function assertSession(session) {
        const scope = getSelection();
        assertTransferReady(scope, connection, { disposed, trusted: vscode.workspace.isTrusted, debugActive: !!vscode.debug.activeDebugSession });
        if (session && (session.generation !== generation || session.daemon !== connection.daemonProcess ||
            !sameScope(session.scope, scope))) throw new Error('Selected device or project changed.');
        return scope;
    }
    function selectionChanged() {
        const next = { ...getSelection() };
        if (!sameScope(observedScope, next)) invalidate();
        observedScope = next;
    }
    function capture() {
        const scope = assertSession();
        observedScope = { ...scope };
        return { scope: { ...scope }, generation, daemon: connection.daemonProcess };
    }
    function run(session, label, operation) {
        return queue.run(async () => {
            assertSession(session);
            return operation();
        }, label, true, session.scope.port);
    }
    async function manage() {
        if (busy) return;
        busy = true;
        try {
            if (!vscode.workspace.isTrusted) throw new Error('Trust the workspace before managing device backups.');
            const { records, invalid } = store.list();
            if (invalid) void vscode.window.showWarningMessage(invalid + ' backup record(s) are invalid; inspect the local backup directory before removing them.');
            if (!records.length) {
                const choice = await vscode.window.showInformationMessage(
                    'No verified host backup records yet. A guarded MCU file write creates a backup only when the file changes. Records are stored on this PC, not in the project.',
                    'Open Backup Folder');
                if (choice === 'Open Backup Folder') {
                    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(store.directory));
                }
                return;
            }
            const selected = await vscode.window.showQuickPick(records.map(record => ({
                label: record.remote, description: record.createdAt,
                detail: 'Board ' + record.identity + ' · ' + record.id + ' · pre-write snapshot / intended bytes',
                id: record.id
            })), { placeHolder: 'Choose a backup (write intent, not proof of completed transfer)' });
            if (!selected) return;
            const record = store.read(selected.id);
            const choices = [
                { label: 'Export intended version locally', action: 'export', bytes: record.intended },
                { label: 'Restore intended version to same MCU', action: 'restore', bytes: record.intended },
                { label: 'Open backup folder', action: 'folder' },
                { label: 'Delete this backup record', action: 'delete' }
            ];
            if (record.before !== null) choices.unshift(
                { label: 'Export previous version locally', action: 'export', bytes: record.before },
                { label: 'Restore previous version to same MCU', action: 'restore', bytes: record.before });
            const choice = await vscode.window.showQuickPick(choices, { placeHolder: 'Choose backup action' });
            if (!choice) return;
            if (choice.action === 'folder') {
                await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(store.directory));
                return;
            }
            if (choice.action === 'delete') {
                const confirm = await vscode.window.showWarningMessage('Permanently delete host backup ' + record.id + '?',
                    { modal: true }, 'Delete Backup');
                if (confirm === 'Delete Backup') store.remove(record.id);
                return;
            }
            if (choice.action === 'export') {
                const target = await vscode.window.showSaveDialog({ saveLabel: 'Export without overwriting' });
                if (!target) return;
                if (target.scheme !== 'file') throw new Error('Choose a local filesystem destination.');
                writeNewLocal(target.fsPath, choice.bytes);
                void vscode.window.showInformationMessage('Backup exported locally.');
                return;
            }
            const session = capture();
            const inspect = await vscode.window.showWarningMessage(
                'Inspect ' + record.remote + ' on the original board? Confirm the MCU is idle; raw REPL may interrupt code.',
                { modal: true }, 'Inspect MCU');
            if (inspect !== 'Inspect MCU') return;
            const current = await run(session, 'Inspect recovery target', () =>
                readRemote(connection, record.remote, { allowMissing: true }));
            assertSession(session);
            if (current.identity !== record.identity) throw new Error('Backup belongs to a different physical board.');
            if (current.bytes && current.bytes.equals(choice.bytes)) {
                void vscode.window.showInformationMessage('MCU already contains the selected version. Inspect any remaining staging files manually; reload the extension host after resolving an uncertain write.');
                return;
            }
            const confirm = await vscode.window.showWarningMessage(
                'Restore selected version of ' + record.remote + ' to board ' + record.identity +
                '? Current bytes will be backed up. Inspect any .mps recovery artifacts first. Boot code changes apply on restart.',
                { modal: true }, 'Restore to MCU');
            if (confirm !== 'Restore to MCU') return;
            await run(session, 'Restore MCU backup', () =>
                writer.write(record.remote, record.identity, current.bytes, choice.bytes, { recovery: true }));
            refresh();
            output.appendLine('[Recovery] Verified restoration: ' + record.remote);
            void vscode.window.showInformationMessage('MCU file restored and verified: ' + record.remote);
        } catch (error) {
            if (!disposed) void vscode.window.showErrorMessage('MCU backup: ' + error.message);
        } finally { busy = false; }
    }
    context.subscriptions.push(vscode.commands.registerCommand('micropython-ide.manageDeviceBackups', manage),
        vscode.debug.onDidStartDebugSession(invalidate),
        vscode.workspace.onDidChangeWorkspaceFolders(invalidate),
        new vscode.Disposable(() => {
            disposed = true;
            for (const event of ['connected', 'disconnected', 'run-started']) connection.removeListener(event, invalidate);
        }));
    return { writer, capture, assertSession, run, connection, selectionChanged };
}

module.exports = { registerFileRecovery, writeNewLocal, assertTransferReady };
