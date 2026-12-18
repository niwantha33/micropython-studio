'use strict';

const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const { randomBytes } = require('crypto');
const { readRemote, validatePath } = require('./liveDeviceProtocol');
const { destination, validateFolder, assertUnique, localSnapshot, parseUriList } = require('./fileTransferCore');
const { writeNewLocal } = require('./fileRecovery');

const URI_LIST = 'text/uri-list';
const DEVICE_MIME = 'application/vnd.mps-guarded-transfer';
const LEGACY_MIME = 'application/vnd.mps-device-file';
const DRAG_TTL_MS = 5 * 60 * 1000;
const MAX_DRAG_TICKETS = 32;

function registerFileTransfers(context, { recovery, legacy, refresh }) {
    const tickets = new Map();
    let busy = false;
    function pruneTickets() {
        const now = Date.now();
        for (const [id, entry] of tickets) {
            if (entry.expires <= now) tickets.delete(id);
        }
    }
    function issueTicket(source, dataTransfer) {
        pruneTickets();
        while (tickets.size >= MAX_DRAG_TICKETS) tickets.delete(tickets.keys().next().value);
        const id = randomBytes(16).toString('hex');
        const entry = { expires: Date.now() + DRAG_TTL_MS };
        try {
            if (!source.length) throw new Error('Select at least one MCU file.');
            entry.paths = source.map(item => {
                if (item.isDirectory) throw new Error('Select MCU files, not folders, for download.');
                return validatePath(item.devicePath);
            });
            assertUnique(entry.paths);
            entry.session = recovery.capture();
        } catch (error) {
            // Preserve the precise readiness/selection error for the matching
            // local drop without weakening the guarded transfer requirements.
            entry.error = error.message;
        }
        tickets.set(id, entry);
        dataTransfer.set(DEVICE_MIME, new vscode.DataTransferItem(id));
    }
    function invalidDrag() {
        return new Error('Invalid or expired device drag. Drag again from Device Files.');
    }
    async function readTicketId(dataTransfer) {
        // VS Code advertises drag MIME types with empty DOM placeholders, then
        // appends the extension's real items on drop. get() may return only
        // the first (empty) item. Iterate all items without trusting paths or
        // falling back to another outstanding drag.
        let id;
        for (const [mime, item] of dataTransfer) {
            if (mime.toLowerCase() !== DEVICE_MIME) continue;
            const value = await item.asString();
            if (value === '') continue;
            if (typeof value !== 'string' || (id !== undefined && id !== value)) throw invalidDrag();
            id = value;
        }
        return id;
    }
    async function takeTicket(dataTransfer) {
        if (!dataTransfer.get(DEVICE_MIME)) throw new Error('Drag files from Device Files to the MCU download area.');
        const id = await readTicketId(dataTransfer);
        pruneTickets();
        const entry = tickets.get(id);
        if (!entry) throw invalidDrag();
        tickets.delete(id);
        return entry;
    }
    function notifyError(error) { void vscode.window.showErrorMessage('MCU transfer: ' + error.message); }
    async function exclusive(operation) {
        if (busy) { notifyError(new Error('Another transfer is active.')); return; }
        busy = true;
        try { await operation(); } catch (error) { notifyError(error); } finally { busy = false; }
    }
    function checkDirty(uri) {
        const doc = vscode.workspace.textDocuments.find(item => item.uri.toString() === uri.toString());
        if (doc?.isDirty) throw new Error('Save local editor changes before transferring.');
    }
    function assertLocalFolder(folder) {
        const stat = fs.lstatSync(folder);
        const real = fs.realpathSync(folder);
        const norm = value => process.platform === 'win32' ? value.toLowerCase() : value;
        if (!stat.isDirectory() || stat.isSymbolicLink() || norm(real) !== norm(path.resolve(folder))) {
            throw new Error('Select a regular local directory, not a linked directory.');
        }
    }
    function targetFolder(target) {
        if (!target) return '/';
        if (target.isDirectory) return validateFolder(target.devicePath);
        const remote = validatePath(target.devicePath);
        return validateFolder(path.posix.dirname(remote));
    }
    async function upload(uris, folder, session, token) {
        if (!uris?.length || token?.isCancellationRequested) return;
        recovery.assertSession(session);
        const files = uris.map(uri => {
            if (uri.scheme !== 'file' || uri.authority) throw new Error('Only local files may be uploaded.');
            checkDirty(uri);
            const file = localSnapshot(uri.fsPath);
            return { ...file, uri, remote: destination(folder, file.name) };
        });
        assertUnique(files.map(file => file.remote));
        const consent = await vscode.window.showWarningMessage(
            'Check ' + files.length + ' file(s) in ' + folder + ' before uploading?',
            { modal: true, detail: '[1] Stop your program. Checking files can interrupt it.\n[2] Review the changes before you transfer.' }, 'Inspect Destinations');
        if (consent !== 'Inspect Destinations' || token?.isCancellationRequested) return;
        const plan = await recovery.run(session, 'Inspect dropped files', async () => {
            const result = [];
            let identity;
            for (const file of files) {
                recovery.assertSession(session);
                if (token?.isCancellationRequested) throw new Error('Transfer cancelled before writing.');
                const remote = await readRemote(recovery.connection, file.remote, { allowMissing: true });
                if (identity && identity !== remote.identity) throw new Error('Physical device changed during inspection.');
                identity = remote.identity;
                result.push({ file, ...remote });
            }
            return result;
        });
        recovery.assertSession(session);
        const changes = plan.filter(item => !item.bytes || !item.bytes.equals(item.file.bytes));
        if (!changes.length) {
            void vscode.window.showInformationMessage('All dropped files already match the MCU.');
            return;
        }
        const replacing = changes.filter(item => item.bytes !== null).length;
        const approved = await vscode.window.showWarningMessage(
            'Write ' + changes.length + ' file(s) to MCU ' + folder + ' (' + replacing + ' replacements)? Host backups will be retained. Includes any selected boot.py. No automatic reset.',
            { modal: true }, 'Transfer Files');
        if (approved !== 'Transfer Files' || token?.isCancellationRequested) return;
        let completed = 0;
        try {
            for (const item of changes) {
                if (token?.isCancellationRequested) throw new Error('Transfer cancelled.');
                await recovery.run(session, 'Upload dropped file', async () => {
                    if (token?.isCancellationRequested) throw new Error('Transfer cancelled.');
                    checkDirty(item.file.uri);
                    if (!localSnapshot(item.file.file).bytes.equals(item.file.bytes)) throw new Error('Local file changed since confirmation.');
                    await recovery.writer.write(item.file.remote, item.identity, item.bytes, item.file.bytes);
                });
                completed++;
            }
        } catch (error) {
            throw new Error(completed + '/' + changes.length + ' changed files verified; ' + error.message);
        } finally { if (completed) refresh(); }
        void vscode.window.showInformationMessage(completed + ' MCU file(s) transferred and verified.');
    }
    async function download(paths, session, token) {
        const remotes = paths.map(validatePath);
        const names = remotes.map(remote => path.posix.basename(remote));
        // Apply the same cross-platform filename policy to exports.
        names.forEach(name => destination('/', name));
        assertUnique(names);
        recovery.assertSession(session);
        const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false,
            canSelectMany: false, openLabel: 'Choose local download folder' });
        if (!picked?.length || token?.isCancellationRequested) return;
        if (picked[0].scheme !== 'file' || picked[0].authority) throw new Error('Choose a local filesystem folder.');
        const folder = picked[0].fsPath;
        assertLocalFolder(folder);
        const confirm = await vscode.window.showWarningMessage(
            'Copy ' + remotes.length + ' MCU file(s) to the chosen local folder? Existing local files will not be overwritten. Confirm the MCU is idle.',
            { modal: true }, 'Download Copies');
        if (confirm !== 'Download Copies' || token?.isCancellationRequested) return;
        const copies = await recovery.run(session, 'Read MCU download copies', async () => {
            const result = [];
            let identity;
            for (const remote of remotes) {
                recovery.assertSession(session);
                if (token?.isCancellationRequested) throw new Error('Download cancelled.');
                const item = await readRemote(recovery.connection, remote);
                if (identity && identity !== item.identity) throw new Error('Physical device changed during read.');
                identity = item.identity;
                result.push(item.bytes);
            }
            return result;
        });
        recovery.assertSession(session);
        // Preflight all destinations before any local copy is created. The
        // exclusive open below still protects against a concurrent creator.
        for (const name of names) {
            const target = path.join(folder, name);
            try {
                fs.lstatSync(target);
                throw new Error('Local destination already exists: ' + name);
            } catch (error) { if (error.code !== 'ENOENT') throw error; }
        }
        let completed = 0;
        try {
            for (let i = 0; i < copies.length; i++) {
                if (token?.isCancellationRequested) throw new Error('Download cancelled.');
                assertLocalFolder(folder);
                writeNewLocal(path.join(folder, names[i]), copies[i]);
                completed++;
            }
        } catch (error) {
            throw new Error(completed + '/' + copies.length + ' local copies completed; ' + error.message);
        }
        void vscode.window.showInformationMessage(completed + ' MCU file(s) copied locally.');
    }

    const deviceController = {
        dragMimeTypes: [...legacy.dragMimeTypes, DEVICE_MIME],
        dropMimeTypes: [...legacy.dropMimeTypes, URI_LIST],
        handleDrag(source, dataTransfer, token) {
            if (token?.isCancellationRequested) return;
            // Keep legacy moves independent from guarded download tickets.
            legacy.handleDrag(source, dataTransfer);
            issueTicket(source, dataTransfer);
        },
        async handleDrop(target, dataTransfer, token) {
            // Do not interpret a drag from the device tree as a host upload.
            if (token?.isCancellationRequested) return;
            const guarded = dataTransfer.get(DEVICE_MIME);
            if (dataTransfer.get(LEGACY_MIME) || guarded) {
                if (guarded) {
                    try {
                        const id = await readTicketId(dataTransfer);
                        if (id !== undefined) tickets.delete(id);
                    } catch (error) {
                        notifyError(error);
                        return;
                    }
                }
                if (token?.isCancellationRequested) return;
                return legacy.handleDrop(target, dataTransfer, token);
            }
            const item = dataTransfer.get(URI_LIST);
            if (!item) return;
            await exclusive(async () => {
                const session = recovery.capture();
                const folder = targetFolder(target);
                const uris = parseUriList(await item.asString(), value => vscode.Uri.parse(value, true));
                await upload(uris, folder, session, token);
            });
        }
    };
    const localController = {
        dragMimeTypes: [],
        dropMimeTypes: [DEVICE_MIME],
        async handleDrop(_target, dataTransfer, token) {
            await exclusive(async () => {
                if (token?.isCancellationRequested) return;
                const captured = await takeTicket(dataTransfer);
                if (token?.isCancellationRequested) return;
                if (captured.error) throw new Error(captured.error);
                recovery.assertSession(captured.session);
                await download(captured.paths, captured.session, token);
            });
        }
    };
    const localView = vscode.window.createTreeView('micropython-ide-local-transfers', {
        treeDataProvider: {
            getTreeItem(item) { return item; },
            getChildren() {
                const item = new vscode.TreeItem('Drop MCU files here to download copies');
                item.iconPath = new vscode.ThemeIcon('desktop-download');
                item.tooltip = 'Drag text files from Device Files, then choose a local directory. Existing files are never overwritten.';
                item.command = { command: 'micropython-ide.downloadDeviceFileCopy', title: 'Download MCU File Copy' };
                return [item];
            }
        },
        dragAndDropController: localController
    });
    context.subscriptions.push(localView, { dispose() { tickets.clear(); } },
        vscode.commands.registerCommand('micropython-ide.uploadFileCopies', item => exclusive(async () => {
            const session = recovery.capture();
            const folder = item?.devicePath ? targetFolder(item) :
                await vscode.window.showInputBox({ prompt: 'MCU destination folder (must exist)', value: '/' });
            if (!folder) return;
            validateFolder(folder);
            const files = await vscode.window.showOpenDialog({ canSelectMany: true, canSelectFiles: true,
                canSelectFolders: false, openLabel: 'Select local text files' });
            await upload(files, folder, session);
        })),
        vscode.commands.registerCommand('micropython-ide.downloadDeviceFileCopy', item => exclusive(async () => {
            const session = recovery.capture();
            const remote = typeof item === 'string' ? item : item?.devicePath ||
                await vscode.window.showInputBox({ prompt: 'Existing MCU text file', value: '/main.py' });
            if (remote) await download([remote], session);
        })));
    return deviceController;
}

module.exports = { registerFileTransfers };
