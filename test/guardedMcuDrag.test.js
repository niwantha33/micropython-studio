'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const os = require('os');

const MIME = 'application/vnd.mps-guarded-transfer';
const VIEW_ID = 'micropython-ide-device-files';
const NATIVE = 'application/vnd.code.tree.' + VIEW_ID;

function actualProvider() {
    const module = { exports: {} };
    let listCalls = 0;
    class TreeItem {
        constructor(label, state) { this.label = label; this.collapsibleState = state; }
    }
    class EventEmitter {
        constructor() {
            this.listeners = new Set();
            this.event = fn => { this.listeners.add(fn); return { dispose: () => this.listeners.delete(fn) }; };
        }
        fire() { for (const fn of this.listeners) fn(); }
    }
    const mockVscode = {
        TreeItem, EventEmitter, ThemeIcon: class {},
        TreeItemCollapsibleState: { None: 0, Collapsed: 1 },
        DataTransferItem: class { constructor(value) { this.value = value; } }
    };
    const filename = path.join(__dirname, '../src/deviceFileExplorer.js');
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        module, exports: module.exports, __dirname: path.dirname(filename), Buffer,
        require(name) {
            if (name === 'vscode') return mockVscode;
            if (name === './environmentUse') return { execFile() { throw new Error('Unexpected backend'); } };
            if (name === './commonFxn') return { getVenvPythonPathFolder() {}, getVenvPythonPath() { return 'python'; } };
            if (name === './wsQueue') return { async run(fn) { return fn(); } };
            if (name === './connectionManager') return {
                portName: 'COM29', isConnected: true,
                async listDir() { listCalls++; return 'main.py|False|10\nhelper.py|False|10\nlib|True|0'; }
            };
            if (name === './devicePortSelection') return { samePort: (a, b) => a === b, isSimulatorPort: () => false };
            if (name === './simulatorFileSession') return require('../src/simulatorFileSession');
            if (['./pathSafety', './deviceUploadPaths', './deviceOperationLog'].includes(name)) return {};
            return require(name);
        }
    });
    const provider = new module.exports.DeviceFileExplorerProvider();
    provider.setPort('COM29');
    provider.listCalls = () => listCalls;
    return provider;
}

function fixture({ folder, remoteFiles = new Map(), provider, approve = true } = {}) {
    const errors = [], sessions = [], subscriptions = [], reads = [], infos = [], approvals = [];
    let refreshed = 0, treeChange;
    let local, opened = 0, moved = 0, generation = 0, captureError, now = 1000000;
    let sequence = 0;
    class Item {
        constructor(value) { this.value = value; }
        async asString() { return this.value; }
    }
    // VS Code may preserve several DataTransferItems of the same MIME type.
    // get() returns the FIRST, while iteration returns the full ordered list.
    class DropTransfer {
        constructor(entries) { this.entries = entries; }
        get(mime) { return this.entries.find(([type]) => type === mime)?.[1]; }
        [Symbol.iterator]() { return this.entries[Symbol.iterator](); }
    }
    const recovery = {
        capture() {
            if (captureError) throw new Error(captureError);
            return { generation };
        },
        assertSession(session) {
            assert.ok(session);
            if (session.generation !== generation) throw new Error('Selected device or project changed.');
            sessions.push(session);
        },
        async run(session, _label, operation) {
            if (!folder) throw new Error('Cancelled picker must not access MCU');
            this.assertSession(session);
            return operation();
        }
    };
    const vscode = {
        DataTransferItem: Item,
        window: {
            createTreeView(_id, options) { local = options.dragAndDropController; return { dispose() {} }; },
            async showOpenDialog() {
                opened++;
                return folder ? [{ scheme: 'file', fsPath: folder }] : undefined;
            },
            async showWarningMessage(message, options, choice) { approvals.push({ message, options }); return approve ? choice : undefined; },
            async showErrorMessage(message) { errors.push(message); },
            async showInformationMessage(message) { infos.push(message); }
        },
        commands: { registerCommand() { return { dispose() {} }; } }
    };
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/fileTransfers.js'), 'utf8'), {
        module, exports: module.exports, process, Date: { now: () => now },
        require(name) {
            if (name === 'vscode') return vscode;
            if (name === 'crypto') return { randomBytes() { return { toString() { return String(++sequence).padStart(32, '0'); } }; } };
            if (name === './liveDeviceProtocol') return {
                validatePath(value) { if (!value.startsWith('/')) throw new Error('Invalid path'); return value; },
                async readRemote(_connection, remote) {
                    reads.push(remote);
                    assert.ok(remoteFiles.has(remote), 'Unexpected remote read: ' + remote);
                    return { identity: 'board', bytes: remoteFiles.get(remote) };
                }
            };
            if (name === './fileTransferCore') return {
                destination(_folder, name) { return '/' + name; },
                assertUnique(values) { if (new Set(values).size !== values.length) throw new Error('Duplicate file'); }
            };
            if (name === './fileRecovery') return {
                writeNewLocal(file, bytes) { fs.writeFileSync(file, bytes, { flag: 'wx' }); }
            };
            return require(name);
        }
    });
    const legacy = provider || { dragMimeTypes: [], dropMimeTypes: [], handleDrag() {}, handleDrop() { moved++; },
        onDidChangeTreeData(fn) { treeChange = fn; return { dispose() {} }; } };
    const refresh = () => { refreshed++; if (provider) provider.refresh(); else treeChange?.(); };
    const renew = legacy.renewGuardedDragSources?.bind(legacy);
    legacy.renewGuardedDragSources = items => { refreshed++; if (renew) renew(items); else treeChange?.(); };
    const device = module.exports.registerFileTransfers({ subscriptions }, { recovery, legacy, refresh });
    let itemSequence = 0;
    const render = (devicePath = '/main.py') => {
        const item = { devicePath, id: 'mps-file-' + String(++itemSequence).padStart(32, '0') };
        legacy.observeGuardedDragSource(item);
        return item;
    };
    const native = (source, otherEntries = [], id = VIEW_ID) => new DropTransfer([
        ...otherEntries, [NATIVE, new Item(JSON.stringify({ id, itemHandles: source.map(item => '1/' + item.id) }))]
    ]);
    const drag = (source = [{ devicePath: '/main.py' }]) => {
        const transfer = new Map();
        device.handleDrag(source, transfer);
        return transfer;
    };
    return {
        errors, sessions, subscriptions, reads, infos, approvals, drag, local, device, Item, DropTransfer,
        render, native, refresh, refreshed: () => refreshed, legacy,
        opened: () => opened, moved: () => moved,
        failCapture: value => { captureError = value; },
        changeDevice: () => { generation++; },
        advance: ms => { now += ms; }
    };
}

suite('Guarded MCU drag and drop lifecycle', () => {
    test('valid drop reaches local folder picker exactly once; replay is rejected', async () => {
        const f = fixture(), transfer = f.drag();
        await f.local.handleDrop(undefined, transfer);
        assert.strictEqual(f.opened(), 1);
        assert.strictEqual(f.errors.length, 0);
        await f.local.handleDrop(undefined, transfer);
        assert.match(f.errors[0], /Invalid or expired/);
        assert.strictEqual(f.opened(), 1);
    });
    test('VS Code cross-tree drop resolves the real ticket after the empty DOM placeholder', async () => {
        const f = fixture(), transfer = f.drag();
        const drop = new f.DropTransfer([[MIME, new f.Item('')], ...transfer]);
        assert.strictEqual(await drop.get(MIME).asString(), '');
        await f.local.handleDrop(undefined, drop);
        assert.strictEqual(f.opened(), 1);
        assert.strictEqual(f.errors.length, 0);
        await f.local.handleDrop(undefined, drop);
        assert.match(f.errors[0], /Invalid or expired/);
        assert.strictEqual(f.opened(), 1);
    });
    test('real cross-tree payload downloads selected copies without overwriting local files', async () => {
        const folder = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'mps-drag-'));
        try {
            const remoteFiles = new Map([
                ['/main.py', Buffer.from('print(123)\r\n')],
                ['/lib/helper.py', Buffer.from('VALUE = 1\n')]
            ]);
            const f = fixture({ folder, remoteFiles });
            const transfer = f.drag([{ devicePath: '/main.py' }, { devicePath: '/lib/helper.py' }]);
            await f.local.handleDrop(undefined, new f.DropTransfer([[MIME, new f.Item('')], ...transfer]));
            assert.deepStrictEqual(f.reads, ['/main.py', '/lib/helper.py']);
            assert.deepStrictEqual(fs.readFileSync(path.join(folder, 'main.py')), remoteFiles.get('/main.py'));
            assert.deepStrictEqual(fs.readFileSync(path.join(folder, 'helper.py')), remoteFiles.get('/lib/helper.py'));
            assert.strictEqual(f.infos[0], '2 MCU file(s) copied locally.');
            assert.strictEqual(f.errors.length, 0);

            remoteFiles.set('/main.py', Buffer.from('new data'));
            const replacement = f.drag();
            await f.local.handleDrop(undefined, new f.DropTransfer([[MIME, new f.Item('')], ...replacement]));
            assert.match(f.errors[0], /Local destination already exists/);
            assert.strictEqual(fs.readFileSync(path.join(folder, 'main.py'), 'utf8'), 'print(123)\r\n');
        } finally {
            fs.rmSync(folder, { recursive: true, force: true });
        }
    });
    test('native tree MIME is advertised; placeholder-only drop resolves matching guarded ticket', async () => {
        const f = fixture(), source = { devicePath: '/main.py', id: 'mps-file-' + '1'.repeat(32) };
        const ticket = f.drag([source]);
        const drop = f.native([source], [[MIME, new f.Item('')]]);
        await f.local.handleDrop(undefined, drop);
        assert.strictEqual(f.errors.length, 0, f.errors.join('; '));
        assert.strictEqual(f.opened(), 1);
        assert.ok(f.local.dropMimeTypes.includes(NATIVE));
        await f.local.handleDrop(undefined, ticket);
        await f.local.handleDrop(undefined, drop);
        assert.strictEqual(f.opened(), 1);
        assert.strictEqual(f.errors.length, 2);
    });
    test('native source fallback never selects an unrelated outstanding ticket', async () => {
        const f = fixture(), first = f.render('/main.py'), second = f.render('/helper.py');
        const a = f.drag([first]), b = f.drag([second]);
        await f.local.handleDrop(undefined, f.native([first]));
        await f.local.handleDrop(undefined, a);
        assert.strictEqual(f.errors.length, 1);
        await f.local.handleDrop(undefined, b);
        assert.strictEqual(f.opened(), 2);
    });
    test('multiple outstanding tickets for identical native source are rejected without consuming either', async () => {
        const f = fixture(), source = f.render(), a = f.drag([source]), b = f.drag([source]);
        await f.local.handleDrop(undefined, f.native([source]));
        assert.match(f.errors[0], /Multiple matching/);
        assert.strictEqual(f.opened(), 0);
        await f.local.handleDrop(undefined, a);
        await f.local.handleDrop(undefined, b);
        assert.strictEqual(f.opened(), 2);
    });
    test('nonempty invalid custom ticket never falls back to a rendered or issued native source', async () => {
        const f = fixture(), source = f.render();
        await f.local.handleDrop(undefined, f.native([source], [[MIME, new f.Item('foreign')]]));
        assert.match(f.errors[0], /Invalid or expired/);
        const other = f.render('/other.py'), ticket = f.drag([other]);
        await f.local.handleDrop(undefined, f.native([source], [...ticket]));
        assert.match(f.errors[1], /Invalid or expired/);
        assert.strictEqual(f.opened(), 0);
        await f.local.handleDrop(undefined, ticket);
        assert.strictEqual(f.opened(), 1);
    });
    test('expired ticket cannot be resurrected through native-only metadata or re-rendering', async () => {
        const f = fixture(), source = f.render(), ticket = f.drag([source]);
        f.advance(300001);
        f.legacy.observeGuardedDragSource(source);
        await f.local.handleDrop(undefined, f.native([source]));
        await f.local.handleDrop(undefined, ticket);
        assert.strictEqual(f.errors.length, 2);
        assert.strictEqual(f.opened(), 0);
    });
    test('native fallback retains drag-time device selection, readiness and same-tree consumption', async () => {
        const f = fixture(), source = f.render();
        f.drag([source]);
        f.changeDevice();
        await f.local.handleDrop(undefined, f.native([source]));
        assert.match(f.errors[0], /Selected device or project changed/);
        const busy = f.render('/busy.py');
        f.failCapture('Stop MCU execution before transferring files');
        f.drag([busy]);
        await f.local.handleDrop(undefined, f.native([busy]));
        assert.match(f.errors[1], /Stop MCU execution/);
        f.failCapture(undefined);
        const moved = f.render('/moved.py');
        f.drag([moved]);
        await f.device.handleDrop(undefined, f.native([moved]));
        await f.local.handleDrop(undefined, f.native([moved]));
        assert.match(f.errors[2], /could not be verified/);
        assert.strictEqual(f.opened(), 0);
    });
    test('foreign view, fabricated handle, duplicate source and stale rendered snapshot never download', async () => {
        const f = fixture(), source = f.render();
        await f.local.handleDrop(undefined, f.native([source], [], 'other-view'));
        await f.local.handleDrop(undefined, f.native([{ id: 'mps-file-' + 'f'.repeat(32), devicePath: '/boot.py' }]));
        await f.local.handleDrop(undefined, f.native([source, source]));
        f.changeDevice();
        await f.local.handleDrop(undefined, f.native([source]));
        assert.match(f.errors[3], /Selected device or project changed/);
        assert.strictEqual(f.opened(), 0);
        assert.strictEqual(f.errors.length, 4);
    });
    test('native render-only source with no custom drag callback is one-use and refreshes after cancellation', async () => {
        const f = fixture(), source = f.render();
        const drop = f.native([source]);
        await f.local.handleDrop(undefined, drop, { isCancellationRequested: true });
        assert.strictEqual(f.opened(), 0);
        await f.local.handleDrop(undefined, drop);
        assert.strictEqual(f.opened(), 1);
        assert.strictEqual(f.refreshed(), 1);
        await f.local.handleDrop(undefined, drop);
        assert.strictEqual(f.opened(), 1);
        assert.strictEqual(f.errors.length, 1);
    });
    test('actual provider native source IDs work without a custom callback; exact bytes and no replay', async () => {
        const folder = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'mps-native-drag-'));
        try {
            const provider = actualProvider();
            const remoteFiles = new Map([['/main.py', Buffer.from('print(12)\r\n')], ['/helper.py', Buffer.from('X=42\n')]]);
            const f = fixture({ folder, remoteFiles, provider });
            const entries = await provider.getChildren();
            const files = entries.filter(item => !item.isDirectory).map(item => provider.getTreeItem(item));
            assert.strictEqual(files.length, 2);
            assert.ok(files.every(file => /^mps-file-[0-9a-f]{32}$/.test(file.id)));
            assert.notStrictEqual(files[0].id, files[1].id);
            const drop = f.native(files, [[MIME, new f.Item('')]]);
            await f.local.handleDrop(undefined, drop);
            assert.strictEqual(f.errors.length, 0);
            assert.strictEqual(f.opened(), 1);
            assert.strictEqual(f.refreshed(), 1);
            for (const file of files) {
                assert.deepStrictEqual(fs.readFileSync(path.join(folder, path.posix.basename(file.devicePath))), remoteFiles.get(file.devicePath));
                assert.ok(f.approvals[0].options.detail.includes(file.devicePath));
            }
            await f.local.handleDrop(undefined, drop);
            assert.strictEqual(f.opened(), 1);
            assert.strictEqual(f.errors.length, 1);
            const fresh = (await provider.getChildren()).filter(item => !item.isDirectory).map(item => provider.getTreeItem(item));
            assert.ok(fresh.every(item => !files.some(old => old.id === item.id)));
            assert.strictEqual(provider.listCalls(), 1, 'Renewing source IDs must never query the MCU again');
        } finally { fs.rmSync(folder, { recursive: true, force: true }); }
    });
    test('native-only drop respects explicit confirmation and a late custom callback cannot resurrect it', async () => {
        const folder = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'mps-denied-drag-'));
        try {
            const f = fixture({ folder, approve: false, remoteFiles: new Map([['/main.py', Buffer.from('X=1')]]) });
            const source = f.render();
            await f.local.handleDrop(undefined, f.native([source]));
            assert.strictEqual(f.approvals.length, 1);
            assert.deepStrictEqual(f.reads, []);
            assert.deepStrictEqual(fs.readdirSync(folder), []);
            const late = f.drag([source]);
            await f.local.handleDrop(undefined, late);
            assert.match(f.errors[0], /Source files were refreshed/);
            assert.strictEqual(f.opened(), 1);
            assert.deepStrictEqual(f.reads, []);
        } finally { fs.rmSync(folder, { recursive: true, force: true }); }
    });
    test('same ticket repeated with placeholders is accepted exactly once', async () => {
        const f = fixture(), transfer = f.drag();
        const drop = new f.DropTransfer([...transfer, [MIME, new f.Item('')], ...transfer]);
        await f.local.handleDrop(undefined, drop);
        assert.strictEqual(f.opened(), 1);
        assert.strictEqual(f.errors.length, 0);
    });
    test('empty-only drop is not resolved using another active drag', async () => {
        const f = fixture(), transfer = f.drag();
        await f.local.handleDrop(undefined, new f.DropTransfer([[MIME, new f.Item('')]]));
        assert.match(f.errors[0], /Invalid or expired/);
        assert.strictEqual(f.opened(), 0);
        await f.local.handleDrop(undefined, transfer);
        assert.strictEqual(f.opened(), 1);
    });
    test('conflicting nonempty tickets are rejected without consuming either drag', async () => {
        const f = fixture(), first = f.drag(), second = f.drag([{ devicePath: '/other.py' }]);
        await f.local.handleDrop(undefined, new f.DropTransfer([[MIME, new f.Item('')], ...first, ...second]));
        assert.match(f.errors[0], /Invalid or expired/);
        assert.strictEqual(f.opened(), 0);
        await f.local.handleDrop(undefined, first);
        await f.local.handleDrop(undefined, second);
        assert.strictEqual(f.opened(), 2);
    });
    test('a foreign nonempty payload cannot be silently ignored beside a valid ticket', async () => {
        const f = fixture(), transfer = f.drag();
        await f.local.handleDrop(undefined, new f.DropTransfer([...transfer, [MIME, new f.Item('foreign')]]));
        assert.match(f.errors[0], /Invalid or expired/);
        assert.strictEqual(f.opened(), 0);
        await f.local.handleDrop(undefined, transfer);
        assert.strictEqual(f.opened(), 1);
    });
    test('same-tree drop discards the real ticket, not the placeholder', async () => {
        const f = fixture(), transfer = f.drag();
        await f.device.handleDrop(undefined, new f.DropTransfer([[MIME, new f.Item('')], ...transfer]));
        assert.strictEqual(f.moved(), 1);
        await f.local.handleDrop(undefined, transfer);
        assert.match(f.errors[0], /Invalid or expired/);
        assert.strictEqual(f.opened(), 0);
    });
    test('disconnected, running and busy readiness failures retain the original reason', async () => {
        for (const reason of ['Open Device Shell for the selected USB port', 'Stop MCU execution before transferring files', 'Serial connection is busy or reconnecting']) {
            const f = fixture();
            f.failCapture(reason);
            const transfer = f.drag();
            assert.ok(transfer.has(MIME));
            await f.local.handleDrop(undefined, new f.DropTransfer([[MIME, new f.Item('')], ...transfer]));
            assert.strictEqual(f.errors[0], 'MCU transfer: ' + reason);
            assert.strictEqual(f.opened(), 0);
        }
    });
    test('foreign or overlapping drag cannot invalidate another valid ticket', async () => {
        const f = fixture(), first = f.drag(), second = f.drag([{ devicePath: '/other.py' }]);
        await f.local.handleDrop(undefined, new Map([[MIME, new f.Item('foreign')]]));
        await f.device.handleDrop(undefined, second);
        assert.strictEqual(f.moved(), 1);
        await f.local.handleDrop(undefined, first);
        assert.strictEqual(f.opened(), 1);
    });
    test('selection change and real ticket expiry reject before picker', async () => {
        const f = fixture(), first = f.drag();
        f.changeDevice();
        await f.local.handleDrop(undefined, new f.DropTransfer([[MIME, new f.Item('')], ...first]));
        assert.match(f.errors[0], /Selected device or project changed/);
        const second = f.drag();
        f.advance(300001);
        await f.local.handleDrop(undefined, new f.DropTransfer([[MIME, new f.Item('')], ...second]));
        assert.match(f.errors[1], /Invalid or expired/);
        assert.strictEqual(f.opened(), 0);
    });
    test('folder and cancellation never trigger a transfer', async () => {
        const f = fixture();
        await f.local.handleDrop(undefined, f.drag([{ isDirectory: true, devicePath: '/lib' }]));
        assert.match(f.errors[0], /not folders/);
        const transfer = f.drag();
        await f.local.handleDrop(undefined, transfer, { isCancellationRequested: true });
        assert.strictEqual(f.opened(), 0);
        assert.strictEqual(f.errors.length, 1);
    });
    test('ticket storage is bounded and cleared on disposal', async () => {
        const f = fixture(), old = f.drag();
        for (let i = 0; i < 32; i++) f.drag();
        await f.local.handleDrop(undefined, old);
        assert.match(f.errors[0], /Invalid or expired/);
        const latest = f.drag();
        for (const subscription of f.subscriptions) subscription.dispose();
        await f.local.handleDrop(undefined, latest);
        assert.match(f.errors[1], /Invalid or expired/);
        assert.strictEqual(f.opened(), 0);
    });
});
