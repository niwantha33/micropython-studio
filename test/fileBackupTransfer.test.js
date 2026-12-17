'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { BackupStore, createGuardedWriter } = require('../src/fileBackupStore');
const { destination, assertUnique, parseUriList, localSnapshot } = require('../src/fileTransferCore');

suite('FM07/FM08 backup and transfer safety', () => {
    test('guarded transfer identifies disconnected Shell, active debugger and other blocked conditions', () => {
        const { assertTransferReady } = require('../src/fileRecovery');
        const scope = { firmware: 'MicroPython', configPath: 'device.cfg', port: 'COM29' };
        const connection = { isConnected: true, daemonProcess: {}, portName: 'COM29' };
        const state = { trusted: true, disposed: false, debugActive: false };
        assert.doesNotThrow(() => assertTransferReady(scope, connection, state));
        assert.throws(() => assertTransferReady(scope, { ...connection, isConnected: false }, state), /Open Device Shell/);
        assert.throws(() => assertTransferReady(scope, { ...connection, portName: 'COM31' }, state), /Open Device Shell/);
        assert.throws(() => assertTransferReady(scope, connection, { ...state, debugActive: true }), /Stop the active debugger/);
        assert.throws(() => assertTransferReady(scope, connection, { ...state, trusted: false }), /Trust this workspace/);
        assert.throws(() => assertTransferReady(scope, { ...connection, isScriptRunning: true }, state), /Stop MCU execution/);
        assert.throws(() => assertTransferReady(scope, { ...connection, isSuspended: true }, state), /busy or reconnecting/);
        assert.throws(() => assertTransferReady({ ...scope, port: 'ws:device' }, connection, state), /Select the USB device/);
    });
    test('device-only package install permits absent project but retains USB safety gates', () => {
        const { assertTransferReady } = require('../src/fileRecovery');
        const { assertProtectedTarget } = require('../src/protectedFileMutation');
        const scope = { firmware: 'MicroPython', configPath: null, codeDir: null, port: 'COM29', deviceRoot: '/' };
        const connection = { isConnected: true, daemonProcess: {}, portName: 'COM29' };
        const state = { trusted: true, disposed: false, debugActive: false };
        const packageMode = { deviceOnlyPackage: true };
        assert.throws(() => assertTransferReady(scope, connection, state), /configured MicroPython project/);
        assert.doesNotThrow(() => assertTransferReady(scope, connection, state, packageMode));
        assert.doesNotThrow(() => assertProtectedTarget(scope, 'COM29'));
        assert.throws(() => assertProtectedTarget(scope, 'COM3'), /selected supported/);
        assert.throws(() => assertProtectedTarget({ ...scope, deviceRoot: '/flash' }, 'COM29'), /selected supported/);
        assert.throws(() => assertTransferReady({ ...scope, firmware: 'CircuitPython' }, connection, state, packageMode), /configured MicroPython project/);
        assert.throws(() => assertTransferReady(scope, connection, { ...state, trusted: false }, packageMode), /Trust this workspace/);
        assert.throws(() => assertTransferReady(scope, connection, { ...state, disposed: true }, packageMode), /recovery is closed/);
        assert.throws(() => assertTransferReady(scope, connection, { ...state, debugActive: true }, packageMode), /Stop the active debugger/);
        for (const change of [{ isConnected: false }, { daemonProcess: null }, { portName: 'COM3' }]) {
            assert.throws(() => assertTransferReady(scope, { ...connection, ...change }, state, packageMode), /Open Device Shell/);
        }
        for (const change of [{ isScriptRunning: true }, { _foregroundPending: true }]) {
            assert.throws(() => assertTransferReady(scope, { ...connection, ...change }, state, packageMode), /Stop MCU execution/);
        }
        for (const change of [{ isSuspended: true }, { isReconnecting: true }]) {
            assert.throws(() => assertTransferReady(scope, { ...connection, ...change }, state, packageMode), /busy or reconnecting/);
        }
        for (const port of ['ws:device', 'wss:device', 'tcp:localhost', null]) {
            assert.throws(() => assertTransferReady({ ...scope, port }, connection, state, packageMode), /Select the USB device/);
        }
    });
    function temp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'mps-backup-')); }
    test('backup records preserve and validate both byte versions including missing previous file', () => {
        const dir = temp();
        try {
            const store = new BackupStore(dir, 2);
            const id = store.record('/main.py', 'aabb', Buffer.from('old'), Buffer.from('new'));
            const record = store.read(id);
            assert.strictEqual(record.before.toString(), 'old');
            assert.strictEqual(record.intended.toString(), 'new');
            const created = store.record('/new.py', 'aabb', null, Buffer.alloc(0));
            assert.strictEqual(store.read(created).before, null);
            assert.strictEqual(store.read(created).intended.length, 0);
            assert.throws(() => store.record('/full.py', 'aabb', null, Buffer.from('x')), /full/);
            assert.throws(() => store.read('../escape'), /identifier/);
            const file = path.join(dir, id + '.json');
            const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
            raw.before.data = Buffer.from('bad').toString('base64');
            fs.writeFileSync(file, JSON.stringify(raw));
            assert.throws(() => store.read(id), /checksum/);
            assert.strictEqual(store.list().invalid, 1);
            store.remove(created);
            assert.strictEqual(store.list().records.length, 0);
        } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    });
    test('host backup is committed before any device write and failure blocks write', async () => {
        let calls = 0;
        const connection = { runCodeSilently: async script => {
            calls++;
            return { stdout: script.match(/MPS_[0-9a-f]+:/)[0] + 'OK' };
        } };
        const writer = createGuardedWriter(connection, { record() { throw Error('disk full'); } });
        await assert.rejects(writer.write('/a.py', 'aa', Buffer.from('a'), Buffer.from('b')), /disk full/);
        assert.strictEqual(calls, 0);
        const dir = temp();
        try {
            const store = new BackupStore(dir);
            const guarded = createGuardedWriter(connection, store);
            await guarded.write('/a.py', 'aa', null, Buffer.from('b'));
            assert.strictEqual(store.list().records.length, 1);
            assert.strictEqual(calls, 1);
            await guarded.write('/a.py', 'aa', Buffer.from('b'), Buffer.from('b'));
            assert.strictEqual(calls, 1);
        } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    });
    test('ambiguous write does not auto retry and retains recovery snapshot', async () => {
        const dir = temp();
        try {
            const store = new BackupStore(dir);
            let calls = 0;
            const writer = createGuardedWriter({ runCodeSilently: async () => { calls++; throw Error('lost'); } }, store);
            const args = ['/a.py', 'aa', Buffer.from('old'), Buffer.from('new')];
            await assert.rejects(writer.write(...args), /uncertain.*Host backup/);
            await assert.rejects(writer.write(...args), /Prior write outcome/);
            assert.strictEqual(calls, 1);
            assert.strictEqual(store.list().records.length, 1);
        } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    });
    test('unexpected creation status retains backup and blocks automatic retries', async () => {
        const dir = temp();
        try {
            const store = new BackupStore(dir);
            let calls = 0;
            const writer = createGuardedWriter({ runCodeSilently: async script => {
                calls++;
                return { stdout: script.match(/MPS_[0-9a-f]+:/)[0] + 'UNKNOWN' };
            } }, store);
            const args = ['/new.py', 'aa', null, Buffer.from('new')];
            await assert.rejects(writer.write(...args), /uncertain.*Host backup/);
            await assert.rejects(writer.write(...args), /Prior write outcome/);
            assert.strictEqual(calls, 1);
            assert.strictEqual(store.list().records.length, 1);
        } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    });
    test('transfer destinations reject escapes, unsupported files and duplicate names', () => {
        assert.strictEqual(destination('/lib', 'main.py'), '/lib/main.py');
        assert.strictEqual(destination('/', 'main.py'), '/main.py');
        for (const args of [['/../lib','a.py'],['/lib','../a.py'],['/','a.mpy'],['/','CON.py']]) {
            assert.throws(() => destination(...args));
        }
        assert.throws(() => assertUnique(['a.py','A.py']), /Duplicate/);
        assert.throws(() => assertUnique(Array(17).fill('a')), /1–16/);
        const parser = value => ({ scheme: value.startsWith('file:') ? 'file' : 'https', authority: '', query: '', fragment: '' });
        assert.strictEqual(parseUriList('# comment\r\nfile:///a.py\r\nfile:///b.py', parser).length, 2);
        assert.throws(() => parseUriList('https://example.org/a.py', parser));
        assert.throws(() => parseUriList('file://server/a.py', () => ({ scheme: 'file', authority: 'server' })));
    });
    test('local transfer source is a bounded regular text file', () => {
        const dir = fs.realpathSync(temp());
        try {
            const file = path.join(dir, 'a.py');
            fs.writeFileSync(file, 'pass');
            assert.strictEqual(localSnapshot(file).bytes.toString(), 'pass');
            fs.writeFileSync(file, Buffer.alloc(8193, 65));
            assert.throws(() => localSnapshot(file), /8 KiB/);
            assert.throws(() => localSnapshot(dir));
        } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    });
});
