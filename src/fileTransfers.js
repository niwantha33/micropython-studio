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
// The workbench writes this native source identity synchronously at drag
// start, independently of the extension's asynchronously supplied MIME data.
const DEVICE_VIEW_ID = 'micropython-ide-device-files';
const SOURCE_MIME = 'application/vnd.code.tree.' + DEVICE_VIEW_ID;
const NATIVE_HANDLE = /^1\/mps-file-[0-9a-f]{32}$/;
const MAX_NATIVE_SOURCES = 4096;
const LEGACY_MIME = 'application/vnd.mps-device-file';
const DRAG_TTL_MS = 5 * 60 * 1000;
const MAX_DRAG_TICKETS = 32;

function registerFileTransfers(context, { recovery, legacy, refresh }) {
    const tickets = new Map();
    const renderedSources = new Map();
    const usedSourceItems = new WeakSet();
    const nativeConsumedItems = new WeakSet();
    let busy = false, disposed = false;
    function sourceHandle(item) {
        const handle = '1/' + item?.id;
        return NATIVE_HANDLE.test(handle) ? handle : undefined;
    }
    function sourceKey(handles) {
        return JSON.stringify([...handles].sort());
    }
    function observeSource(item) {
        const handle = sourceHandle(item);
        if (disposed || !handle || item.isDirectory || renderedSources.has(handle)) return;
        const record = { item, used: usedSourceItems.has(item) };
        try {
            record.path = validatePath(item.devicePath);
            record.session = recovery.capture();
        } catch (error) { record.error = error.message; }
        while (renderedSources.size >= MAX_NATIVE_SOURCES) renderedSources.delete(renderedSources.keys().next().value);
        renderedSources.set(handle, record);
    }
    legacy.observeGuardedDragSource = observeSource;
    // A refresh / device change invalidates all rendered source capabilities.
    const sourceSubscription = legacy.onDidChangeTreeData?.(() => renderedSources.clear());
    if (sourceSubscription) context.subscriptions.push(sourceSubscription);
    function markSources(handles) {
        for (const handle of handles) {
            const record = renderedSources.get(handle);
            if (record) {
                record.used = true;
                usedSourceItems.add(record.item);
            }
        }
    }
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
        const handles = source.map(sourceHandle);
        for (const item of source) {
            if (item && typeof item === 'object') usedSourceItems.add(item);
        }
        markSources(handles);
        if (handles.length && handles.every(Boolean) && new Set(handles).size === handles.length) {
            entry.sourceKey = sourceKey(handles);
        }
        try {
            if (!source.length) throw new Error('Select at least one MCU file.');
            if (source.some(item => item && typeof item === 'object' && nativeConsumedItems.has(item))) {
                throw new Error('Source files were refreshed. Drag again from Device Files.');
            }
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
    function invalidDrag(reason) {
        const detail = reason ? ' (' + reason + ')' : '';
        return new Error('Invalid or expired device drag' + detail + '. Drag again from Device Files.');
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
    async function readSourceHandles(dataTransfer) {
        let payload;
        for (const [mime, item] of dataTransfer) {
            if (mime.toLowerCase() !== SOURCE_MIME) continue;
            const value = await item.asString();
            if (value === '') continue;
            if (typeof value !== 'string' || value.length > 65536 ||
                (payload !== undefined && payload !== value)) throw invalidDrag();
            payload = value;
        }
        if (payload === undefined) return undefined;
        let meta;
        try { meta = JSON.parse(payload); } catch (_) { throw invalidDrag(); }
        if (meta?.id !== DEVICE_VIEW_ID || !Array.isArray(meta.itemHandles) || !meta.itemHandles.length ||
            meta.itemHandles.length > MAX_NATIVE_SOURCES ||
            !meta.itemHandles.every(handle => typeof handle === 'string' && handle.length <= 512) ||
            new Set(meta.itemHandles).size !== meta.itemHandles.length) throw invalidDrag();
        return meta.itemHandles;
    }
    function matchingTickets(handles) {
        if (!handles?.length) return [];
        const key = sourceKey(handles);
        return [...tickets].filter(([, entry]) => entry.sourceKey === key);
    }
    async function takeTicket(dataTransfer) {
        if (disposed) throw invalidDrag();
        if (!dataTransfer.get(DEVICE_MIME) && !dataTransfer.get(SOURCE_MIME)) {
            throw new Error('Drag files from Device Files to the MCU download area.');
        }
        const id = await readTicketId(dataTransfer);
        const handles = await readSourceHandles(dataTransfer);
        pruneTickets();
        if (disposed) throw invalidDrag();

        // A real custom payload is authoritative. Never substitute another
        // source if a supplied ticket is malformed, stale or already consumed.
        if (id !== undefined) {
            const entry = tickets.get(id);
            if (!entry) throw invalidDrag('ticket no longer exists');
            if (handles && entry.sourceKey && entry.sourceKey !== sourceKey(handles)) throw invalidDrag('source does not match ticket');
            tickets.delete(id);
            return entry;
        }
        if (!handles) throw invalidDrag('VS Code did not provide a source identity');

        // Some workbench versions pass the native tree metadata but omit the
        // custom item (or deliver only its empty placeholder). Match the
        // exact opaque native handles to a single issued ticket.
        const matches = matchingTickets(handles);
        if (matches.length > 1) throw new Error('Multiple matching device drags. Refresh Device Files and drag once.');
        if (matches.length === 1) {
            const [ticket, entry] = matches[0];
            tickets.delete(ticket);
            return entry;
        }
        // If the extension drag callback itself was not delivered, a current
        // rendered file can still authorize a copy. The proof was captured
        // from the real source tree, never from a dragged path or selection.
        // Once a drag was issued/consumed, this route cannot replay it.
        const sources = handles.map(handle => NATIVE_HANDLE.test(handle) && renderedSources.get(handle));
        if (sources.some(record => !record || record.used)) {
            throw new Error('Device drag could not be verified. Refresh Device Files or use Download MCU File Copy.');
        }
        markSources(handles);
        const nativeItems = sources.map(record => record.item);
        for (const item of nativeItems) nativeConsumedItems.add(item);
        try {
            const error = sources.find(record => record.error)?.error;
            if (error) throw new Error(error);
            for (const record of sources) recovery.assertSession(record.session);
            const paths = sources.map(record => record.path);
            assertUnique(paths);
            return { paths, session: sources[0].session, nativeItems };
        } catch (error) {
            return { error: error.message, nativeItems };
        }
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
            { modal: true, detail: remotes.slice(0, 20).join('\n') +
                (remotes.length > 20 ? '\n… and ' + (remotes.length - 20) + ' more' : '') }, 'Download Copies');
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
            if (disposed || token?.isCancellationRequested) return;
            // Keep legacy moves independent from guarded download tickets.
            legacy.handleDrag(source, dataTransfer);
            issueTicket(source, dataTransfer);
        },
        async handleDrop(target, dataTransfer, token) {
            // Do not interpret a drag from the device tree as a host upload.
            if (token?.isCancellationRequested) return;
            const guarded = dataTransfer.get(DEVICE_MIME);
            if (dataTransfer.get(LEGACY_MIME) || guarded || dataTransfer.get(SOURCE_MIME)) {
                try {
                    const id = await readTicketId(dataTransfer);
                    const handles = await readSourceHandles(dataTransfer);
                    if (id !== undefined) {
                        const entry = tickets.get(id);
                        if (handles && entry?.sourceKey && entry.sourceKey !== sourceKey(handles)) throw invalidDrag();
                        tickets.delete(id);
                    }
                    if (handles) {
                        markSources(handles);
                        for (const [ticket] of matchingTickets(handles)) tickets.delete(ticket);
                    }
                } catch (error) {
                    notifyError(error);
                    return;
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
        // Accept the native source MIME even when VS Code omits custom data.
        dropMimeTypes: [DEVICE_MIME, SOURCE_MIME],
        async handleDrop(_target, dataTransfer, token) {
            await exclusive(async () => {
                if (token?.isCancellationRequested) return;
                const captured = await takeTicket(dataTransfer);
                try {
                    if (token?.isCancellationRequested) return;
                    if (captured.error) throw new Error(captured.error);
                    recovery.assertSession(captured.session);
                    await download(captured.paths, captured.session, token);
                } finally {
                    // Re-arm only the consumed source items using the cached
                    // list. Cancel must not cause a serial file-list request.
                    if (captured.nativeItems) legacy.renewGuardedDragSources?.(captured.nativeItems);
                }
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
    context.subscriptions.push(localView, { dispose() {
        disposed = true;
        tickets.clear();
        renderedSources.clear();
        if (legacy.observeGuardedDragSource === observeSource) legacy.observeGuardedDragSource = undefined;
    } },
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
