'use strict';
const virtualFiles = require('./simulatorFileSession');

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

function assertTransferReady(scope, connection, { disposed, trusted, debugActive }, { deviceOnlyPackage = false } = {}) {
    if (disposed) throw new Error('File recovery is closed. Reload the project.');
    if (!trusted) throw new Error('Trust this workspace before MCU transfers.');
    // Package installs target the verified connected MCU, not local project files.
    // All project-bound transfers retain the configured-project requirement.
    if (scope.firmware !== 'MicroPython' || (!scope.configPath && !deviceOnlyPackage && !virtualFiles.diskFor(scope.port))) {
        throw new Error('Open a configured MicroPython project before MCU transfers.');
    }
    if (!virtualFiles.transferPort(scope.port)) {
        if (/^tcp:/i.test(scope.port || '')) throw new Error('Select the USB device or open Simulator Shell and verify its persistent filesystem first.');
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
    const rootFor = (port, name = 'firmware-backups') => virtualFiles.backupRoot(context, port, name);
    require('./backupBrowser').registerBackupBrowser(context, {
        restore: restoreFilesystem, getRoot: () => rootFor(getSelection().port)
    });
    const writers = new Map();
    function writerFor(port) {
        const directory = rootFor(port, 'mcu-file-backups-v1');
        if (!writers.has(directory)) writers.set(directory, createGuardedWriter(connection, new BackupStore(directory)));
        return writers.get(directory);
    }
    const writer = { write(...args) {
        const scope = assertSession();
        return writerFor(scope.port).write(...args);
    }};
    let generation = 0, disposed = false, busy = false;
    let observedScope = { ...virtualFiles.selection(getSelection()) };
    const invalidate = () => { generation++; };
    for (const event of ['connected', 'disconnected', 'run-started']) connection.on(event, invalidate);
    function assertSession(session, deviceOnlyPackage = session?.deviceOnlyPackage === true) {
        const scope = virtualFiles.selection(getSelection());
        assertTransferReady(scope, connection, { disposed, trusted: vscode.workspace.isTrusted, debugActive: !!vscode.debug.activeDebugSession }, { deviceOnlyPackage });
        if (session && (session.generation !== generation || session.daemon !== connection.daemonProcess ||
            !sameScope(session.scope, scope))) throw new Error('Selected device or project changed.');
        return scope;
    }
    function selectionChanged() {
        const next = { ...virtualFiles.selection(getSelection()) };
        if (!sameScope(observedScope, next)) invalidate();
        observedScope = next;
    }
    function capture(deviceOnlyPackage = false) {
        const scope = assertSession(undefined, deviceOnlyPackage);
        observedScope = { ...scope };
        return { scope: { ...scope }, generation, daemon: connection.daemonProcess, deviceOnlyPackage };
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
            const selectedScope = virtualFiles.selection(getSelection());
            const store = new BackupStore(rootFor(selectedScope.port, 'mcu-file-backups-v1'));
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
            if (!sameScope(selectedScope, session.scope)) throw new Error('Device selection changed; reopen backup history.');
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
    async function backupFilesystem() {
        if (busy) return;
        busy = true;
        try {
            const session = capture();
            if (session.scope.deviceRoot !== '/') throw new Error('Full backup requires the root MicroPython filesystem.');
            const consent = await vscode.window.showWarningMessage(
                'Create a full MCU filesystem backup on this PC? Confirm the selected USB board is idle. ' +
                'Do not use Shell, reset or disconnect during the backup. Raw REPL may interrupt running code. ' +
                'Two read-only passes are required (up to 4 MiB and 512 entries). ' +
                'The backup includes private device files, potentially including Wi-Fi credentials. Keep it private. ' +
                'This does not back up the firmware or raw flash.',
                { modal: true }, 'Create Backup');
            if (consent !== 'Create Backup') return;
            assertSession(session);
            const root = rootFor(session.scope.port);
            const backup = await vscode.window.withProgress({
                location: vscode.ProgressLocation.Notification, title: 'Verifying MCU filesystem backup',
                cancellable: true
            }, async (_progress, token) => {
                const guard = () => {
                    if (token.isCancellationRequested) throw new Error('Backup cancelled');
                    assertSession(session);
                };
                return run(session, 'Full MCU filesystem backup', () =>
                    require('./fullMcuBackup').backupConnectedMcu({connection,root,guard}));
            });
            const entries = backup.record.entries;
            const count = entries.filter(e => e.type === 'file').length;
            const bytes = entries.reduce((sum,e) => sum + (e.type === 'file' ? e.size : 0),0);
            const action = await vscode.window.showInformationMessage(
                'Verified MCU backup: ' + count + ' files, ' + bytes + ' bytes; backup.json saved on this PC.',
                'Browse Backups', 'Open Backup Folder');
            if (action === 'Browse Backups') {
                // Do not retain the recovery busy flag while the browser is open.
                void vscode.commands.executeCommand('micropython-ide.browseMcuFilesystemBackups').then(undefined, () => {
                    void vscode.window.showErrorMessage('Could not open MCU backup browser.');
                });
            }
            if (action === 'Open Backup Folder') {
                await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(backup.file));
            }
        } catch (error) {
            if (!disposed) void vscode.window.showErrorMessage('MCU filesystem backup: ' + error.message);
        } finally { busy = false; }
    }
    async function restoreFilesystem(summary, mode, browserRoot) {
        if (busy) throw new Error('Another backup or recovery operation is active');
        busy = true;
        let attempted = false;
        try {
            const session = capture();
            if (session.scope.deviceRoot !== '/') throw new Error('Restore requires the root MicroPython filesystem.');
            const root = rootFor(session.scope.port);
            if (browserRoot && browserRoot !== root) throw new Error('Backup belongs to a different device storage.');
            const { loadBackup } = require('./backupBrowserCore');
            const source = await loadBackup(root, summary.id, summary.digest);
            assertSession(session);
            let selected = null;
            if (mode === 'selective') {
                const items = await vscode.window.showQuickPick(source.entries.map(entry => ({
                    label: entry.path, description: entry.type === 'directory' ? 'Directory and all descendants' : entry.size + ' bytes',
                    remote: entry.path
                })), { canPickMany: true, placeHolder: 'Select files or folders to restore (parents included)' });
                if (!items?.length) return;
                selected = items.map(item => item.remote);
            } else if (mode !== 'full') throw new Error('Unknown filesystem restore mode');
            const inspect = await vscode.window.showWarningMessage(
                'Inspect the selected idle USB MCU and create a fresh verified pre-restore backup? ' +
                'Only the original physical MCU is supported. Raw REPL may interrupt code. Do not use Shell, disconnect, reset or debug during restore. ' +
                'Auto file sync will be stopped. The next step will show a write plan for separate approval.',
                { modal: true }, 'Inspect and Back Up');
            if (inspect !== 'Inspect and Back Up') return;
            assertSession(session);
            await vscode.commands.executeCommand('micropython-ide.stopAllFileAutoSync');
            assertSession(session);
            const pinned = await loadBackup(root, summary.id, summary.digest);
            assertSession(session);
            const result = await vscode.window.withProgress({
                location: vscode.ProgressLocation.Notification, title: 'MCU filesystem restore', cancellable: true
            }, async (progress, token) => {
                const guard = () => {
                    if (token.isCancellationRequested) throw new Error('Restore cancelled');
                    assertSession(session);
                };
                return run(session, 'Verified MCU filesystem restore', () =>
                    require('./fullMcuRestore').restoreConnectedMcu({
                        connection, root, source: pinned, selected, guard,
                        confirm: async (plan, backup) => {
                            guard();
                            const files = plan.operations.filter(op => op.entry.type === 'file').length;
                            const dirs = plan.operations.length - files;
                            const boot = plan.operations.some(op => /^\/(?:boot|main)\.py$/.test(op.entry.path));
                            const choice = await vscode.window.showWarningMessage(
                                'Restore ' + files + ' changed or missing files and create ' + dirs + ' directories on the original MCU? ' +
                                plan.preserved + ' non-selected or extra entries will be preserved. ' +
                                (boot ? 'Boot entry files will be replaced; changes apply on the next restart. ' : '') +
                                'Verified pre-restore backup: ' + path.basename(backup.folder) + '. ' +
                                'This is not an atomic whole-filesystem transaction. An interruption can leave a partial restore and recovery files. No automatic reset or retry.',
                                { modal: true }, 'Restore Files');
                            guard();
                            if (choice !== 'Restore Files') return false;
                            attempted = true;
                            progress.report({ message: 'Restoring and verifying selected files' });
                            return true;
                        }
                    }));
            });
            if (result.status === 'cancelled') return;
            if (result.status === 'unchanged') {
                void vscode.window.showInformationMessage('Selected backup entries already match the MCU. No files changed.');
                return;
            }
            refresh();
            const action = await vscode.window.showInformationMessage(
                'Verified MCU restore: ' + result.restored + ' entries updated; extra files preserved. No reset performed.',
                'Open Pre-Restore Backup');
            if (action === 'Open Pre-Restore Backup') await vscode.commands.executeCommand(
                'revealFileInOS', vscode.Uri.file(result.backup.file));
        } catch (error) {
            if (!disposed) {
                if (attempted) refresh();
                // Only authored restore errors may be shown; never dump REPL output or backup bytes.
                const message = /^Restore interrupted or unconfirmed\. \d+ entries acknowledged\./.test(error.message) ||
                    /^(Restore requires|Unresolved MCU staging|Case-colliding|File\/directory conflict|Result exceeds|MCU changed after|MCU SHA-256|Selected entry|Restore cancelled|Open Device Shell|Stop the active debugger|Stop MCU execution|Trust this workspace|Select the USB device|Selected device|Full snapshot)/.test(error.message)
                    ? error.message : 'Restore blocked or failed. Check the selected USB MCU and verified backup.';
                void vscode.window.showErrorMessage('MCU restore: ' + message);
            }
        } finally { busy = false; }
    }
    async function protect(port, action, external) {
        if (busy) throw new Error('Another backup or recovery operation is active');
        busy = true;
        try {
            const deviceOnlyPackage = action?.kind === 'package' && typeof external === 'function';
            const session = capture(deviceOnlyPackage);
            const { assertProtectedTarget, protectMutation } = require('./protectedFileMutation');
            assertProtectedTarget(session.scope, port);
            if (action.virtualSession && action.virtualSession !== session.scope.virtualSession) throw new Error('Simulator session changed. Retry the operation.');
            if (external && connection.sharedSerial) throw new Error('Package installation requires the normal USB Shell; disconnect shared debugger first.');
            const answer = await vscode.window.showWarningMessage(
                'Before ' + action.kind + ', Studio must save a verified full MCU filesystem backup on this PC. ' +
                (action.kind === 'package' ? 'Interrupted staging .tmp files will be preserved as .recovered before installation. ' : '') +
                'Confirm the selected USB MCU is idle. Auto file sync will stop. Do not use Shell, reset or disconnect. ' +
                'Backups may contain credentials and are not encrypted. If backup fails, the operation is blocked.',
                { modal: true }, 'Back Up and Continue');
            if (answer !== 'Back Up and Continue') return {status:'cancelled'};
            assertSession(session);
            await vscode.commands.executeCommand('micropython-ide.stopAllFileAutoSync');
            assertSession(session);
            const root = rootFor(session.scope.port);
            const result = await vscode.window.withProgress({
                location:vscode.ProgressLocation.Notification, title:'Verified backup before MCU '+action.kind, cancellable:!external
            }, (_progress, token) => run(session, 'Backup and '+action.kind, () => protectMutation({
                connection,root,action,external,
                guard:()=>{
                    if(token.isCancellationRequested)throw new Error('Backup or mutation cancelled');
                    assertSession(session);
                }
            })));
            refresh();
            output.appendLine('[Recovery] Pre-operation backup retained: '+path.basename(result.backup.folder));
            return result;
        } finally {busy=false;}
    }
    async function openFilesystemBackups() {
        try {
            if (!vscode.workspace.isTrusted) throw new Error('Trust the workspace before opening device backups.');
            const root = rootFor(getSelection().port);
            await fs.promises.mkdir(root,{recursive:true,mode:0o700});
            await vscode.commands.executeCommand('revealFileInOS',vscode.Uri.file(root));
        } catch (error) {
            if (!disposed) void vscode.window.showErrorMessage('MCU filesystem backup: ' + error.message);
        }
    }
    context.subscriptions.push(
        vscode.commands.registerCommand('micropython-ide.backupMcuFilesystem', backupFilesystem),
        vscode.commands.registerCommand('micropython-ide.openMcuFilesystemBackups', openFilesystemBackups),
        vscode.commands.registerCommand('micropython-ide.manageDeviceBackups', manage),
        vscode.debug.onDidStartDebugSession(invalidate),
        vscode.workspace.onDidChangeWorkspaceFolders(invalidate),
        new vscode.Disposable(() => {
            disposed = true;
            for (const event of ['connected', 'disconnected', 'run-started']) connection.removeListener(event, invalidate);
        }));
    return { writer, capture, assertSession, run, connection, selectionChanged, protect };
}

module.exports = { registerFileRecovery, writeNewLocal, assertTransferReady };
