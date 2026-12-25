'use strict';
const virtualFiles = require('./simulatorFileSession');

const vscode = require('vscode');
const { inspectLocal, keyFor, isBootFile, sameScope, SavePump } = require('./fileSyncCore');
const { readRemote } = require('./liveDeviceProtocol');
const { samePort } = require('./devicePortSelection');

function registerFileSync(context, { connection, queue, getSelection, refresh, output, writer }) {
    const entries = new Map();
    const uncertain = new Map();
    let generation = 0;
    let setupBusy = false;
    let disposed = false;
    let observedScope = { ...virtualFiles.selection(getSelection()) };
    const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 48);
    status.command = 'micropython-ide.showFileSyncStatus';

    function updateStatus() {
        if (disposed) return;
        status.text = entries.size ? '$(sync) MCU Sync: ' + entries.size : '$(circle-slash) MCU Sync: Off';
        status.tooltip = 'Opt-in local save → MCU. Click to view or stop mappings.';
        status.show();
    }
    function log(message) { output.appendLine('[File Sync] ' + message); }
    function remove(entry, reason) {
        entry.pump.stop();
        if (entries.get(entry.key) === entry) entries.delete(entry.key);
        if (reason) log(entry.remote + ': ' + reason);
        updateStatus();
    }
    function stopAll(reason) {
        generation++;
        for (const entry of entries.values()) remove(entry, reason);
        updateStatus();
    }
    function selectionChanged() {
        const next = { ...virtualFiles.selection(getSelection()) };
        if (!sameScope(observedScope, next)) stopAll('Selected project or device changed.');
        observedScope = next;
    }
    const disconnected = () => stopAll('Connection changed; re-enable explicitly.');
    const running = () => stopAll('Execution started; re-enable when idle.');
    connection.on('connected', disconnected);
    connection.on('disconnected', disconnected);
    connection.on('run-started', running);

    function assertSession(session) {
        const current = virtualFiles.selection(getSelection());
        if (disposed) throw new Error('File sync is closed. Reload the project.');
        if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace before MCU file sync.');
        if (current.firmware !== 'MicroPython' || !current.configPath || !current.codeDir) {
            throw new Error('Open a configured MicroPython project before MCU file sync.');
        }
        if (!virtualFiles.transferPort(current.port)) {
            throw new Error('MCU file sync requires USB. Choose Run Transport → USB, then open Device Shell. For Wi-Fi transfers use the WebREPL console.');
        }
        if (vscode.debug.activeDebugSession) throw new Error('Stop debugging (Shift+F5) before MCU file sync.');
        if (connection.isScriptRunning || connection._foregroundPending) throw new Error('Stop running MCU code before file sync.');
        if (connection.isSuspended || connection.isReconnecting) throw new Error('Serial connection is busy or reconnecting. Retry after the operation finishes.');
        if (!connection.isConnected || !connection.daemonProcess || !samePort(connection.portName, current.port)) {
            throw new Error('Open Device Shell for the selected USB port and confirm the idle >>> prompt before file sync.');
        }
        if (session && (session.generation !== generation || session.daemon !== connection.daemonProcess ||
            !sameScope(session.scope, current))) throw new Error('Selected project or device session changed.');
        return current;
    }
    function selectFile(uri) {
        const resource = uri || vscode.window.activeTextEditor?.document.uri;
        if (!resource || resource.scheme !== 'file') throw new Error('Select a saved local project file.');
        const document = vscode.workspace.textDocuments.find(doc => doc.uri.toString() === resource.toString());
        if (document?.isDirty) throw new Error('Save the local file first, then run this command.');
        return resource.fsPath;
    }
    function localFor(session, file) {
        assertSession(session);
        return inspectLocal(session.scope, file);
    }
    function uncertainKey(identity, remote) { return identity + ':' + remote.toLowerCase(); }
    function verifyUncertain(identity, remote) {
        const prior = uncertain.get(uncertainKey(identity, remote));
        if (prior) throw new Error('A previous write outcome is uncertain. Inspect recovery files and reload the extension host only after resolving it. ' + prior);
    }
    function rememberFailure(identity, remote, error) {
        if (/uncertain|Unknown (save|creation) result/i.test(error.message)) {
            uncertain.set(uncertainKey(identity, remote), error.message);
        }
    }
    function assertNoCompetingMapping(local, except) {
        for (const entry of entries.values()) {
            if (entry !== except && (entry.key === local.key ||
                entry.remote.toLowerCase() === local.remote.toLowerCase())) {
                throw new Error('This file or destination already has an active sync mapping. Disable it first.');
            }
        }
    }

    async function setup(uri, auto) {
        if (setupBusy) throw new Error('Another file sync setup is in progress.');
        setupBusy = true;
        try {
            const scope = assertSession();
            observedScope = { ...scope };
            const session = { scope: { ...scope }, daemon: connection.daemonProcess, generation };
            const local = localFor(session, selectFile(uri));
            assertNoCompetingMapping(local);
            if (auto && entries.size >= 16) throw new Error('Maximum 16 auto-sync files per session.');
            if (auto && isBootFile(local.remote)) throw new Error('boot.py is manual-save only; automatic boot changes are disabled.');
            const approved = await vscode.window.showWarningMessage(
                'Inspect MCU ' + local.remote + '? Raw REPL may interrupt running firmware. Confirm the selected board is idle.',
                { modal: true }, 'Inspect MCU');
            if (approved !== 'Inspect MCU') return;
            const remote = await queue.run(async () => {
                assertSession(session);
                return readRemote(connection, local.remote, { allowMissing: true });
            }, 'Inspect sync destination', true, scope.port);
            assertSession(session);
            verifyUncertain(remote.identity, local.remote);
            const now = localFor(session, local.local);
            if (!now.bytes.equals(local.bytes) || now.remote !== local.remote) throw new Error('Local file changed during inspection. Retry explicitly.');
            if (auto) {
                if (!remote.bytes || !remote.bytes.equals(now.bytes)) {
                    throw new Error('Automatic sync requires identical existing local and MCU files. Use Save Local File to MCU first or reconcile manually.');
                }
                const consent = await vscode.window.showWarningMessage(
                    'Enable local-save → MCU for ' + local.remote + ' until this session stops? VS Code Auto Save also triggers transfers. No automatic reset or run. Changes on the MCU block syncing.',
                    { modal: true }, 'Enable Auto Sync');
                if (consent !== 'Enable Auto Sync') return;
                const entry = { ...session, ...local, identity: remote.identity, baseline: Buffer.from(remote.bytes) };
                const confirmed = await queue.run(async () => {
                    assertSession(session);
                    const latest = localFor(session, local.local);
                    if (!latest.bytes.equals(entry.baseline)) throw new Error('Local file changed before enabling.');
                    const check = await readRemote(connection, entry.remote);
                    if (check.identity !== entry.identity || !check.bytes.equals(entry.baseline)) throw new Error('MCU changed before enabling.');
                    assertSession(session);
                    return true;
                }, 'Confirm sync baseline', true, scope.port);
                if (!confirmed) return;
                assertSession(session);
                assertNoCompetingMapping(local);
                entry.pump = new SavePump(() => syncEntry(entry), error => {
                    rememberFailure(entry.identity, entry.remote, error);
                    remove(entry, 'Auto sync stopped: ' + error.message);
                    if (!disposed) void vscode.window.showWarningMessage('MCU auto sync stopped for ' + entry.remote + ': ' + error.message);
                });
                entries.set(entry.key, entry);
                updateStatus();
                log('Enabled ' + entry.remote);
                // Catch a save that occurred while baseline confirmation was pending.
                void entry.pump.request();
                return;
            }
            if (remote.bytes && remote.bytes.equals(now.bytes)) {
                void vscode.window.showInformationMessage('MCU file already matches the saved local file.');
                return;
            }
            const action = remote.bytes === null ? 'Create MCU File' : 'Replace MCU File';
            const confirm = await vscode.window.showWarningMessage(
                action + ' ' + local.remote + ' using the saved local file? ' +
                (isBootFile(local.remote) ? 'This changes boot code for the next restart. ' : '') +
                (remote.bytes === null ? 'The parent folder must already exist.' : 'The original is staged for recovery and replacement is verified.'),
                { modal: true }, action);
            if (confirm !== action) return;
            await queue.run(async () => {
                assertSession(session);
                const latest = localFor(session, local.local);
                if (latest.remote !== local.remote || !latest.bytes.equals(now.bytes)) throw new Error('Local file changed during confirmation; save cancelled.');
                try {
                    await writer.write(local.remote, remote.identity, remote.bytes, latest.bytes);
                } catch (error) {
                    rememberFailure(remote.identity, local.remote, error);
                    throw error;
                }
            }, 'Save local file to MCU', true, scope.port);
            refresh();
            log('Verified manual write: ' + local.remote);
            void vscode.window.showInformationMessage('MCU file saved and verified: ' + local.remote);
        } finally {
            setupBusy = false;
        }
    }

    async function syncEntry(entry) {
        if (entries.get(entry.key) !== entry || entry.pump.stopped) return;
        assertSession(entry);
        await queue.run(async () => {
            if (entries.get(entry.key) !== entry || entry.pump.stopped) return;
            assertSession(entry);
            verifyUncertain(entry.identity, entry.remote);
            const latest = localFor(entry, entry.local);
            if (latest.remote !== entry.remote) throw new Error('File mapping changed.');
            if (entry.baseline.equals(latest.bytes)) return;
            // The protocol checks identity and baseline again on the device,
            // stages, verifies and replaces in one serialized REPL operation.
            await writer.write(entry.remote, entry.identity, entry.baseline, latest.bytes);
            entry.baseline = Buffer.from(latest.bytes);
            if (!disposed) {
                refresh();
                log('Verified auto sync: ' + entry.remote);
            }
        }, 'Auto sync local save', true, entry.scope.port);
    }
    function register(id, handler) {
        return vscode.commands.registerCommand('micropython-ide.' + id, async (...args) => {
            try { await handler(...args); }
            catch (error) { if (!disposed) void vscode.window.showErrorMessage('MCU file sync: ' + error.message); }
        });
    }
    context.subscriptions.push(status,
        register('saveLocalToDevice', uri => setup(uri, false)),
        register('enableFileAutoSync', uri => setup(uri, true)),
        register('disableFileAutoSync', uri => {
            const resource = uri || vscode.window.activeTextEditor?.document.uri;
            if (!resource || resource.scheme !== 'file') throw new Error('Select an enrolled local file.');
            const entry = entries.get(keyFor(resource.fsPath));
            if (entry) remove(entry, 'Disabled by user; an already dispatched write may finish.');
            else void vscode.window.showInformationMessage('No active auto-sync mapping for this file.');
        }),
        register('stopAllFileAutoSync', () => stopAll('Stopped by user; an already dispatched write may finish.')),
        register('showFileSyncStatus', async () => {
            const items = [...entries.values()].map(entry => ({
                label: entry.remote, description: entry.local, entry
            }));
            if (!items.length) {
                void vscode.window.showInformationMessage('MCU auto sync is off. Enable it for a saved local file.');
                return;
            }
            const selected = await vscode.window.showQuickPick(items, { placeHolder: 'Select a mapping to disable' });
            if (selected?.entry) remove(selected.entry, 'Disabled by user; an already dispatched write may finish.');
        }),
        vscode.workspace.onDidSaveTextDocument(doc => {
            if (doc.uri.scheme !== 'file') return;
            const entry = entries.get(keyFor(doc.uri.fsPath));
            if (entry) void entry.pump.request();
        }),
        vscode.workspace.onDidChangeWorkspaceFolders(() => stopAll('Workspace changed.')),
        vscode.debug.onDidStartDebugSession(() => stopAll('Debugging started.')),
        new vscode.Disposable(() => {
            disposed = true;
            for (const entry of entries.values()) entry.pump.stop();
            entries.clear();
            connection.removeListener('connected', disconnected);
            connection.removeListener('disconnected', disconnected);
            connection.removeListener('run-started', running);
        }));
    updateStatus();
    return { selectionChanged };
}

module.exports = { registerFileSync };
