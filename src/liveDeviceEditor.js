'use strict';
const virtualFiles = require('./simulatorFileSession');

const vscode = require('vscode');
const { randomBytes } = require('crypto');
const { samePort } = require('./devicePortSelection');
const { validatePath, validateText, readRemote } = require('./liveDeviceProtocol');

const SCHEME = 'mps-device';

function registerLiveDeviceEditor(context, { connection, queue, getSelection, refresh, writer }) {
    const entries = new Map();
    const events = new vscode.EventEmitter();
    let generation = 0;
    const invalidate = () => { generation++; };
    connection.on('connected', invalidate);
    connection.on('disconnected', invalidate);

    function assertSession(entry) {
        const selected = virtualFiles.selection(getSelection());
        if (!vscode.workspace.isTrusted || selected.firmware !== 'MicroPython' ||
            !virtualFiles.transferPort(selected.port) ||
            !connection.isConnected || connection.isSuspended || connection.isReconnecting ||
            !samePort(connection.portName, selected.port) ||
            !connection.daemonProcess || connection.isScriptRunning ||
            vscode.debug.activeDebugSession) {
            throw new Error('Use a trusted MicroPython project with an idle USB Shell; stop debugging or running code first.');
        }
        if (entry && (entry.generation !== generation || entry.daemon !== connection.daemonProcess ||
            entry.port !== selected.port || entry.configPath !== selected.configPath || entry.virtualSession !== selected.virtualSession)) {
            throw new Error('Device session or project changed. Reopen the device file before saving.');
        }
    }

    function lookup(uri) {
        const entry = entries.get(uri.authority);
        if (!entry || entry.path !== uri.path) throw vscode.FileSystemError.FileNotFound(uri);
        return entry;
    }
    const denied = () => { throw vscode.FileSystemError.NoPermissions('Use Device Files for creation, deletion and renaming.'); };
    const provider = {
        onDidChangeFile: events.event,
        watch: () => new vscode.Disposable(() => {}),
        stat(uri) {
            const e = lookup(uri);
            return { type: vscode.FileType.File, ctime: e.ctime, mtime: e.mtime, size: e.bytes.length };
        },
        readFile(uri) { return Buffer.from(lookup(uri).bytes); },
        readDirectory: denied,
        createDirectory: denied,
        delete: denied,
        rename: denied,
        async writeFile(uri, content, options) {
            const e = lookup(uri);
            if (!options.overwrite || e.saving || e.uncertain) {
                throw vscode.FileSystemError.NoPermissions('Save blocked; inspect the device or reopen the file.');
            }
            e.saving = true;
            try {
                assertSession(e);
                const next = validateText(content);
                if (e.bytes.equals(next)) return;
                const approved = await vscode.window.showWarningMessage(
                    'Write edited ' + e.path + ' to the MCU? Raw REPL access can interrupt code. Confirm the board is idle.',
                    { modal: true }, 'Save to MCU');
                if (approved !== 'Save to MCU') throw new Error('Device save cancelled.');
                await queue.run(async () => {
                    assertSession(e);
                    try {
                        await writer.write(e.path, e.identity, e.bytes, next);
                    } catch (error) {
                        // A lost acknowledgement may mean the write reached the board.
                        // Never retry automatically on an ambiguous outcome.
                        if (/uncertain|Unknown save result/.test(error.message)) e.uncertain = true;
                        throw error;
                    }
                    e.bytes = Buffer.from(next);
                    e.mtime = Math.max(Date.now(), e.mtime + 1);
                }, 'Live device save', true, e.port);
                refresh();
            } finally {
                e.saving = false;
            }
        }
    };
    context.subscriptions.push(vscode.workspace.registerFileSystemProvider(SCHEME, provider, { isCaseSensitive: true }),
        events, new vscode.Disposable(() => {
            connection.removeListener('connected', invalidate);
            connection.removeListener('disconnected', invalidate);
            entries.clear();
        }),
        vscode.workspace.onDidCloseTextDocument(doc => {
            if (doc.uri.scheme === SCHEME) entries.delete(doc.uri.authority);
        }),
        vscode.commands.registerCommand('micropython-ide.editDeviceFile', async item => {
            try {
                assertSession();
                const path = typeof item === 'string' ? item : item?.devicePath ||
                    await vscode.window.showInputBox({ prompt: 'Existing device text file', value: '/main.py' });
                if (!path) return;
                validatePath(path);
                const selected = virtualFiles.selection(getSelection());
                const entry = { path, port: selected.port, configPath: selected.configPath,
                    daemon: connection.daemonProcess, generation, virtualSession: selected.virtualSession };
                assertSession(entry);
                for (const [key, existing] of entries) {
                    if (existing.path === path && existing.generation === generation &&
                        existing.daemon === entry.daemon && existing.port === entry.port &&
                        existing.configPath === entry.configPath && existing.virtualSession === entry.virtualSession) {
                        const doc = await vscode.workspace.openTextDocument(vscode.Uri.from({ scheme: SCHEME, authority: key, path }));
                        await vscode.window.showTextDocument(doc, { preview: false });
                        return;
                    }
                }
                const approved = await vscode.window.showWarningMessage(
                    'Read ' + path + ' for editing? Raw REPL access can interrupt code. Confirm the board is idle.',
                    { modal: true }, 'Open Device File');
                if (approved !== 'Open Device File') return;
                if (entries.size >= 32) throw new Error('Close unused device editors first.');
                const result = await queue.run(async () => {
                    assertSession(entry);
                    return readRemote(connection, path);
                }, 'Open live device file', true, entry.port);
                assertSession(entry);
                const key = randomBytes(16).toString('hex');
                Object.assign(entry, result, { ctime: Date.now(), mtime: Date.now(), saving: false });
                entries.set(key, entry);
                try {
                    const doc = await vscode.workspace.openTextDocument(vscode.Uri.from({ scheme: SCHEME, authority: key, path }));
                    await vscode.window.showTextDocument(doc, { preview: false });
                } catch (error) {
                    entries.delete(key);
                    throw error;
                }
            } catch (error) {
                vscode.window.showErrorMessage('Device edit: ' + error.message);
            }
        }));
}
module.exports = { registerLiveDeviceEditor };
