'use strict';
const virtualFiles = require('./simulatorFileSession');

const vscode = require('vscode');
const path = require('path');
const { randomBytes } = require('crypto');
const { inspectLocal, sameScope } = require('./fileSyncCore');
const { samePort } = require('./devicePortSelection');
const { readRemote, validateText } = require('./liveDeviceProtocol');

const SCHEME = 'mps-compare';
const MAX_SNAPSHOTS = 64;

function comparisonKind(local, remote) {
    if (remote === null) return 'missing';
    return local.equals(remote) ? 'identical' : 'different';
}

function registerFileCompare(context, { connection, queue, getSelection }) {
    const snapshots = new Map();
    let busy = false;
    let disposed = false;
    let generation = 0;
    const invalidate = () => { generation++; };
    connection.on('connected', invalidate);
    connection.on('disconnected', invalidate);
    connection.on('run-started', invalidate);
    const debug = vscode.debug.onDidStartDebugSession(invalidate);

    function assertSession(session) {
        const scope = virtualFiles.selection(getSelection());
        if (disposed || !vscode.workspace.isTrusted || scope.firmware !== 'MicroPython' ||
            !virtualFiles.transferPort(scope.port) ||
            !connection.isConnected || !connection.daemonProcess ||
            connection.isSuspended || connection.isReconnecting ||
            connection.isScriptRunning || connection._foregroundPending ||
            vscode.debug.activeDebugSession || !samePort(connection.portName, scope.port)) {
            throw new Error('Connect the selected MicroPython USB Shell and stop execution/debugging first.');
        }
        if (session && (session.generation !== generation || session.daemon !== connection.daemonProcess ||
            !sameScope(session.scope, scope))) throw new Error('Device or project session changed; compare again.');
        return scope;
    }
    function snapshot(name, text) {
        const uri = vscode.Uri.from({ scheme: SCHEME, authority: randomBytes(16).toString('hex'), path: '/' + name });
        snapshots.set(uri.toString(), text);
        return uri;
    }

    context.subscriptions.push(debug,
        vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
            provideTextDocumentContent(uri) {
                if (!snapshots.has(uri.toString())) throw new Error('Comparison snapshot expired; compare again.');
                return snapshots.get(uri.toString());
            }
        }),
        vscode.workspace.onDidCloseTextDocument(doc => {
            if (doc.uri.scheme === SCHEME) snapshots.delete(doc.uri.toString());
        }),
        new vscode.Disposable(() => {
            disposed = true;
            snapshots.clear();
            connection.removeListener('connected', invalidate);
            connection.removeListener('disconnected', invalidate);
            connection.removeListener('run-started', invalidate);
        }),
        vscode.commands.registerCommand('micropython-ide.compareFileWithMcu', async uri => {
            if (busy) return;
            busy = true;
            const created = [];
            try {
                const scope = assertSession();
                const session = { scope: { ...scope }, daemon: connection.daemonProcess, generation };
                const resource = uri || vscode.window.activeTextEditor?.document.uri;
                if (!resource || resource.scheme !== 'file') throw new Error('Select a local project text file.');
                const local = inspectLocal(scope, resource.fsPath);
                const open = vscode.workspace.textDocuments.find(doc => doc.uri.toString() === resource.toString());
                const unsaved = Boolean(open?.isDirty);
                // The diff is against the editor snapshot, not a subsequently
                // changed on-disk file. Dirty text is never saved by comparison.
                const bytes = unsaved ? validateText(Buffer.from(open.getText(), 'utf8')) : local.bytes;
                const consent = await vscode.window.showWarningMessage(
                    'Read MCU ' + local.remote + ' for comparison? Raw REPL can interrupt running code. Confirm the board is idle. No files will be written.',
                    { modal: true }, 'Compare Files');
                if (consent !== 'Compare Files') return;
                const remote = await queue.run(async () => {
                    assertSession(session);
                    return readRemote(connection, local.remote, { allowMissing: true });
                }, 'Read MCU file for diff', true, scope.port);
                assertSession(session);
                const kind = comparisonKind(bytes, remote.bytes);
                if (kind === 'identical') {
                    void vscode.window.showInformationMessage('MCU and local ' + (unsaved ? 'unsaved UTF-8 editor snapshot' : 'saved file') + ' match byte-for-byte: ' + local.remote);
                    return;
                }
                if (snapshots.size + 2 > MAX_SNAPSHOTS) throw new Error('Close older comparison tabs before opening another.');
                const name = path.basename(local.local);
                const left = snapshot(name, remote.bytes === null ? '' : remote.bytes.toString('utf8'));
                const right = snapshot(name, bytes.toString('utf8'));
                created.push(left, right);
                const title = 'MCU ' + (kind === 'missing' ? '(missing) ' : '') + local.remote +
                    ' ↔ Local ' + (unsaved ? '(unsaved snapshot)' : '(saved snapshot)');
                await vscode.commands.executeCommand('vscode.diff', left, right, title, { preview: false });
                if (kind === 'missing') {
                    void vscode.window.showWarningMessage('MCU file does not exist. The left pane is an empty placeholder.');
                } else {
                    void vscode.window.showInformationMessage('Byte contents differ. Both panes are read-only snapshots; encoding/line endings may not be visually distinguishable.');
                }
            } catch (error) {
                for (const uri of created) {
                    if (!vscode.workspace.textDocuments.some(doc => doc.uri.toString() === uri.toString())) snapshots.delete(uri.toString());
                }
                if (!disposed) void vscode.window.showErrorMessage('MCU comparison: ' + error.message);
            } finally { busy = false; }
        }));
}

module.exports = { comparisonKind, registerFileCompare };
