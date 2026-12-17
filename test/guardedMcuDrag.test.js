'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const MIME = 'application/vnd.mps-guarded-transfer';

function fixture() {
    const errors = [], sessions = [], subscriptions = [];
    let local, opened = 0, moved = 0, generation = 0, captureError, now = 1000000;
    let sequence = 0;
    class Item {
        constructor(value) { this.value = value; }
        async asString() { return this.value; }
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
        run() { throw new Error('Cancelled picker must not access MCU'); }
    };
    const vscode = {
        DataTransferItem: Item,
        window: {
            createTreeView(_id, options) { local = options.dragAndDropController; return { dispose() {} }; },
            async showOpenDialog() { opened++; return undefined; },
            async showErrorMessage(message) { errors.push(message); }
        },
        commands: { registerCommand() { return { dispose() {} }; } }
    };
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/fileTransfers.js'), 'utf8'), {
        module, exports: module.exports, Date: { now: () => now },
        require(name) {
            if (name === 'vscode') return vscode;
            if (name === 'crypto') return { randomBytes() { return { toString() { return String(++sequence).padStart(32, '0'); } }; } };
            if (name === './liveDeviceProtocol') return { validatePath(value) { if (!value.startsWith('/')) throw new Error('Invalid path'); return value; } };
            if (name === './fileTransferCore') return {
                destination(_folder, name) { return '/' + name; },
                assertUnique(values) { if (new Set(values).size !== values.length) throw new Error('Duplicate file'); }
            };
            if (name === './fileRecovery') return {};
            return require(name);
        }
    });
    const device = module.exports.registerFileTransfers({ subscriptions }, {
        recovery,
        legacy: { dragMimeTypes: [], dropMimeTypes: [], handleDrag() {}, handleDrop() { moved++; } },
        refresh() {}
    });
    const drag = (source = [{ devicePath: '/main.py' }]) => {
        const transfer = new Map();
        device.handleDrag(source, transfer);
        return transfer;
    };
    return {
        errors, sessions, subscriptions, drag, local, device, Item,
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
    test('disconnected, running and busy readiness failures retain the original reason', async () => {
        for (const reason of ['Open Device Shell for the selected USB port', 'Stop MCU execution before transferring files', 'Serial connection is busy or reconnecting']) {
            const f = fixture();
            f.failCapture(reason);
            const transfer = f.drag();
            assert.ok(transfer.has(MIME));
            await f.local.handleDrop(undefined, transfer);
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
        await f.local.handleDrop(undefined, first);
        assert.match(f.errors[0], /Selected device or project changed/);
        const second = f.drag();
        f.advance(300001);
        await f.local.handleDrop(undefined, second);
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
