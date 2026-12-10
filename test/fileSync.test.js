'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { inspectLocal, isBootFile, sameScope, SavePump } = require('../src/fileSyncCore');
const { readRemote, buildCreate, createRemote } = require('../src/liveDeviceProtocol');

suite('FM03/FM04 guarded file save and synchronization', () => {
    test('maps only regular supported files inside the configured code directory', () => {
        const project = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-sync-'));
        try {
            const root = path.join(project, 'main');
            fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
            const file = path.join(root, 'lib', 'a.py');
            fs.writeFileSync(file, 'print(1)');
            const scope = { configPath: path.join(project, 'device.cfg'), codeDir: root, deviceRoot: '/' };
            assert.strictEqual(inspectLocal(scope, file).remote, '/lib/a.py');
            assert.strictEqual(inspectLocal({ ...scope, deviceRoot: '/flash' }, file).remote, '/flash/lib/a.py');
            const outside = path.join(project, 'other.py');
            fs.writeFileSync(outside, 'print(2)');
            assert.throws(() => inspectLocal(scope, outside));
            fs.writeFileSync(path.join(root, '.hidden.py'), 'x');
            assert.throws(() => inspectLocal(scope, path.join(root, '.hidden.py')));
            fs.writeFileSync(file, Buffer.alloc(8193, 65));
            assert.throws(() => inspectLocal(scope, file), /8 KiB/);
            if (process.platform !== 'win32') {
                fs.symlinkSync(outside, path.join(root, 'linked.py'));
                assert.throws(() => inspectLocal(scope, path.join(root, 'linked.py')), /Linked/);
            }
        } finally { fs.rmSync(project, { recursive: true, force: true }); }
    });
    test('boot files are manual only and scope compares project, transport and root', () => {
        assert.ok(isBootFile('/boot.py'));
        assert.ok(isBootFile('/flash/BOOT.PY'));
        assert.ok(!isBootFile('/lib/reboot.py'));
        const scope = { port: 'COM3', configPath: 'a', codeDir: 'b', firmware: 'MicroPython', deviceRoot: '/' };
        assert.ok(sameScope(scope, { ...scope, port: 'com3' }));
        for (const changed of [{ port: 'COM4' }, { configPath: 'c' }, { codeDir: 'c' }, { deviceRoot: '/flash' }]) {
            assert.ok(!sameScope(scope, { ...scope, ...changed }));
        }
    });
    test('missing is explicit; creation checks identity and absence before rename', async () => {
        const fake = value => ({ runCodeSilently: async script => ({ stdout: script.match(/MPS_[0-9a-f]+:/)[0] + value }) });
        assert.deepStrictEqual(await readRemote(fake('aabb:MISSING'), '/a.py', { allowMissing: true }), { identity: 'aabb', bytes: null });
        await assert.rejects(readRemote(fake('aabb:MISSING'), '/a.py'), /does not exist/);
        const op = buildCreate('/lib/a.py', 'aabb', Buffer.from('abc'), 'a'.repeat(24));
        assert.ok(op.script.indexOf('return "IDENTITY"') < op.script.indexOf('with open(_stage, "wb")'));
        assert.ok(op.script.lastIndexOf('if not _absent(_p)') < op.script.indexOf('_os.rename(_stage, _p)'));
        assert.ok(op.script.indexOf('if not _new_matches(_stage)') < op.script.indexOf('_os.rename(_stage, _p)'));
        assert.ok(op.script.indexOf('if not _new_matches(_p)') > op.script.indexOf('_os.rename(_stage, _p)'));
        await createRemote(fake('OK'), '/a.py', 'aabb', Buffer.from('abc'));
        await assert.rejects(createRemote(fake('CONFLICT'), '/a.py', 'aabb', Buffer.from('abc')), /appeared/);
        await assert.rejects(createRemote(fake('IDENTITY'), '/a.py', 'aabb', Buffer.from('abc')), /physical device/);
        await assert.rejects(createRemote(fake('no acknowledgement'), '/a.py', 'aabb', Buffer.from('abc')), /uncertain.*\.mps-.*\.tmp/);
        await assert.rejects(createRemote({ runCodeSilently: async () => ({ stdout: '' }) }, '/a.py', 'aabb', Buffer.from('abc')), /uncertain.*\.tmp/);
    });
    test('coalesces rapid saves and never overlaps workers', async () => {
        let release, calls = 0, active = 0, max = 0;
        const pump = new SavePump(async () => {
            calls++;
            max = Math.max(max, ++active);
            if (calls === 1) await new Promise(resolve => { release = resolve; });
            active--;
        }, error => { throw error; });
        const done = pump.request();
        await Promise.resolve();
        pump.request(); pump.request(); pump.request();
        release();
        await done;
        assert.strictEqual(calls, 2);
        assert.strictEqual(max, 1);
    });
    test('a failed or stopped pump never retries queued saves', async () => {
        let calls = 0, errors = 0;
        const pump = new SavePump(async () => { calls++; throw Error('conflict'); }, () => { errors++; });
        await pump.request();
        await pump.request();
        assert.strictEqual(calls, 1);
        assert.strictEqual(errors, 1);
        const stopped = new SavePump(async () => { calls++; }, () => {});
        const done = stopped.request();
        stopped.stop();
        await done;
        assert.strictEqual(calls, 1);
    });
});
