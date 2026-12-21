'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ports = require('../src/devicePortSelection');
const { RunLifecycle } = require('../src/runLifecycle');

function load(name, dependencies, extra = {}) {
    const filename = path.join(__dirname, '..', 'src', name);
    const context = {
        module: { exports: {} }, __dirname: path.dirname(filename), Buffer,
        console: { log() {}, error() {} }, process, setTimeout,
        require(id) { return Object.hasOwn(dependencies, id) ? dependencies[id] : require(id); },
        ...extra
    };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context, { filename });
    return context.module.exports;
}

function fixture() {
    let lock = null, clock = 0;
    const reservation = '123:suspended_lock:' + require('crypto').randomUUID();
    const calls = [];
    const lifecycle = new RunLifecycle();
    const manager = {
        portName: 'COM7', isConnected: true, isSuspended: false,
        daemonProcess: { pid: 234 }, daemonOwnerPid: 234,
        suspendedReservation: null,
        async suspend() { calls.push('suspend'); this.isSuspended = true; this.suspendedReservation = reservation; lock = reservation; },
        async resume() { calls.push('resume'); this.isSuspended = false; this.suspendedReservation = null; lock = null; },
        async catFile(file) { calls.push('cat:' + file); return Buffer.from('print(7)'); }
    };
    const queue = load('wsQueue.js', {
        './connectionManager': manager, './devicePortSelection': ports,
        './runLifecycle': lifecycle,
        './firmwareOperation': require('../src/firmwareOperation'),
        './environmentUse': { beginUse: () => () => {} },
        fs: { existsSync() { return lock !== null; }, readFileSync() { return lock; } }
    }, {
        process: { pid: 123, kill() {} }, Date: { now() { return clock; } },
        setTimeout(resolve, ms) { clock += ms; resolve(); }
    });
    const shown = [], errors = [];
    let backendCalls = 0;
    const execFile = () => { throw new Error('Unexpected callback backend'); };
    execFile[require('util').promisify.custom] = async (exe, args) => {
        backendCalls++;
        assert.strictEqual(args[args.indexOf('--port') + 1], 'COM8');
        return { stdout: 'backend file' };
    };
    const explorer = load('deviceFileExplorer.js', {
        vscode: {
            TreeItem: class {}, ProgressLocation: { Notification: 1 },
            window: {
                withProgress(options, fn) { return fn(); },
                async showTextDocument(doc) { shown.push(doc.content); },
                showErrorMessage(message) { errors.push(message); }
            },
            workspace: { async openTextDocument(doc) { return doc; } }
        },
        './environmentUse': { execFile },
        './commonFxn': { getVenvPythonPathFolder() {}, getVenvPythonPath() { return 'python'; } },
        './wsQueue': queue, './connectionManager': manager,
        './pathSafety': {}, './devicePortSelection': ports,
        './deviceUploadPaths': {}, './deviceOperationLog': {},
        './simulatorFileSession': require('../src/simulatorFileSession')
    });
    return { queue, manager, calls, explorer, shown, errors, lifecycle,
        setLock(value) { lock = value; }, reservation, backendCalls() { return backendCalls; } };
}

suite('Serial file access and queued port handoff', () => {
    test('only a matching suspended port receives current backend reservation', () => {
        const { backendLaunchOptions } = require('../src/serialHandoff');
        const reservation = '123:suspended_lock:' + require('crypto').randomUUID();
        const manager = { isConnected: true, isSuspended: true, portName: 'COM29', suspendedReservation: reservation };
        const io = { readFileSync: () => reservation };
        const args = ['mps_backend.py', '--python', 'python', 'mip', '--port', 'com29', '--package', 'base64'];
        const opts = backendLaunchOptions(args, { env: { KEEP: 'yes' } }, manager, io, 123);
        assert.strictEqual(opts.env.MPS_SERIAL_HANDOFF, reservation);
        assert.strictEqual(opts.env.MPS_SERIAL_HANDOFF_PORT, 'com29');
        assert.strictEqual(opts.env.KEEP, 'yes');
        const other = args.map(x => x === 'com29' ? 'COM31' : x);
        assert.strictEqual(backendLaunchOptions(other, opts, manager, io, 123).env.MPS_SERIAL_HANDOFF, undefined);
        assert.throws(() => backendLaunchOptions(args, {}, manager, { readFileSync: () => '456:daemon' }, 123), /reservation changed/);
        assert.throws(() => backendLaunchOptions(args, {}, { ...manager, suspendedReservation: null }, io, 123), /No acknowledged/);
        assert.throws(() => backendLaunchOptions(args, {}, { ...manager, sharedSerial: true }, io, 123), /No acknowledged/);
        assert.strictEqual(backendLaunchOptions(args, opts, { ...manager, isSuspended: false }, io, 123).env.MPS_SERIAL_HANDOFF, undefined);
    });

    test('ESP firmware reservation blocks queued serial work and releases it after completion', async () => {
        const f = fixture();
        const { acquireFirmwareOperation, isSerialReservedForFirmware } = require('../src/firmwareOperation');
        const release = acquireFirmwareOperation({exclusiveSerial:true});
        assert.ok(release);
        try {
            assert.strictEqual(isSerialReservedForFirmware(), true);
            await assert.rejects(f.queue.run(async () => f.calls.push('unsafe'), 'Read File', false, 'COM7'), /ESP firmware operation/);
            assert.deepStrictEqual(f.calls, []);
            assert.strictEqual(f.queue.pending, 0);
        } finally { release(); }
        assert.strictEqual(isSerialReservedForFirmware(), false);
        assert.strictEqual(await f.queue.run(async () => 'recovered', 'Read File', false, 'COM7'), 'recovered');
        assert.deepStrictEqual(f.calls, ['suspend', 'resume']);
        assert.strictEqual(f.queue.pending, 0);
    });

    test('Run ownership blocks unrelated serial work and allows only the current owner', async () => {
        const f = fixture();
        const owner = f.lifecycle.begin('COM7', { stoppable: true });
        try {
            await assert.rejects(f.queue.run(async () => f.calls.push('unsafe'), 'Read File'), /Run or Stop is in progress/);
            assert.deepStrictEqual(f.calls, []);
            assert.strictEqual(f.queue.pending, 0);
            await f.queue.run(async () => f.calls.push('owned'), 'Run', false, 'COM7', owner);
            assert.deepStrictEqual(f.calls, ['suspend', 'owned', 'resume']);
        } finally { f.lifecycle.finish(owner); }
        assert.strictEqual(await f.queue.run(async () => 'recovered', 'Read File'), 'recovered');
        assert.strictEqual(f.queue.pending, 0);
    });

    test('cancelled Run never reaches the serial callback', async () => {
        const f = fixture();
        const owner = f.lifecycle.begin('COM7', { stoppable: true });
        try {
            owner.cancelled = true;
            await assert.rejects(f.queue.run(async () => f.calls.push('unsafe'), 'Run', false, 'COM7', owner), /Run cancelled/);
            assert.deepStrictEqual(f.calls, []);
            assert.strictEqual(f.queue.pending, 0);
        } finally { f.lifecycle.finish(owner); }
    });

    test('same host PID cannot authorize a different suspension reservation', async () => {
        const f = fixture();
        f.manager.isSuspended = true;
        f.manager.suspendedReservation = f.reservation;
        f.setLock('123:suspended_lock:' + require('crypto').randomUUID());
        await assert.rejects(f.queue.run(async () => 'unsafe', 'Install Package'), /still owned/);
    });

    test('package action waits for Shell startup before selecting the COM owner', async () => {
        const f = fixture();
        let connected;
        f.manager.isConnected = false;
        f.manager.daemonProcess = null;
        f.setLock('234:daemon');
        f.manager._connectPromise = new Promise(resolve => { connected = resolve; });
        const operation = f.queue.run(async () => f.calls.push('package'), 'Install Package', false, 'COM7');
        await Promise.resolve();
        assert.deepStrictEqual(f.calls, []);
        f.manager.daemonProcess = { pid: 234 };
        f.manager.isConnected = true;
        connected();
        await operation;
        assert.deepStrictEqual(f.calls, ['suspend', 'package', 'resume']);
    });
    test('Windows venv launcher PID differs from actual daemon PID; reset still hands off', async () => {
        const f = fixture();
        f.manager.daemonOwnerPid = 567;
        f.setLock('567:daemon');
        await f.queue.run(async () => f.calls.push('reset'), 'Hard Reset', false, 'com7');
        assert.deepStrictEqual(f.calls, ['suspend', 'reset', 'resume']);
        assert.strictEqual(f.queue.pending, 0);
    });

    test('launcher PID does not authorize a foreign daemon lock', async () => {
        const f = fixture();
        f.manager.daemonOwnerPid = 567;
        f.setLock('234:daemon');
        await assert.rejects(f.queue.run(async () => f.calls.push('unsafe'), 'Hard Reset', false, 'COM7'), /still owned/);
        assert.deepStrictEqual(f.calls, []);
    });

    test('malformed lock is not permission to open the port', async () => {
        const f = fixture();
        f.setLock('not-yet-published');
        await assert.rejects(f.queue.run(async () => f.calls.push('unsafe'), 'Hard Reset', false, 'COM7'), /still owned/);
        assert.deepStrictEqual(f.calls, []);
    });

    test('actual daemon PID does not authorize a different lock role', async () => {
        const f = fixture();
        f.setLock('234:cli_run');
        await assert.rejects(f.queue.run(async () => f.calls.push('unsafe'), 'Hard Reset', false, 'COM7'), /still owned/);
        assert.deepStrictEqual(f.calls, []);
    });

    test('foreign owner acquired after suspension prevents reset', async () => {
        const f = fixture();
        f.manager.suspend = async () => {
            f.calls.push('suspend');
            f.manager.isSuspended = true;
            f.setLock('456:cli_run');
        };
        await assert.rejects(f.queue.run(async () => f.calls.push('unsafe'), 'Hard Reset', false, 'COM7'), /still owned after handoff/);
        assert.deepStrictEqual(f.calls, ['suspend', 'resume']);
    });

    test('reset targeting a different port does not suspend the connected REPL', async () => {
        const f = fixture();
        await f.queue.run(async () => f.calls.push('reset'), 'Hard Reset', false, 'COM8');
        assert.deepStrictEqual(f.calls, ['reset']);
    });

    test('shared-serial debugger cannot hand off an active mux for reset', async () => {
        const f = fixture();
        f.manager.sharedSerial = true;
        await assert.rejects(f.queue.run(async () => f.calls.push('unsafe'), 'Hard Reset', false, 'COM7'), /Disconnect the shared-serial debugger/);
        assert.deepStrictEqual(f.calls, []);
    });

    test('our acknowledged suspension reservation does not impose a 12 second wait', async () => {
        const f = fixture();
        f.manager.isSuspended = true;
        f.manager.suspendedReservation = f.reservation;
        f.setLock(f.reservation);
        assert.strictEqual(await f.queue.run(async () => 'read', 'Read File'), 'read');
        assert.strictEqual(f.queue.pending, 0);
    });

    for (const lock of ['456:suspended_lock', '456:cli_run', '123:cli_run', '123:suspended_lock']) {
        test('live owner is preserved: ' + lock, async () => {
            const f = fixture();
            f.manager.isSuspended = true;
            f.setLock(lock);
            await assert.rejects(f.queue.run(async () => f.calls.push('unsafe')), /still owned/);
            assert.deepStrictEqual(f.calls, []);
            assert.strictEqual(f.queue.pending, 0);
            f.setLock(null);
            assert.strictEqual(await f.queue.run(async () => 'recovered'), 'recovered');
        });
    }

    test('our reservation cannot be bypassed without acknowledged suspension', async () => {
        const f = fixture();
        f.setLock('123:suspended_lock');
        await assert.rejects(f.queue.run(async () => 'unsafe'), /still owned/);
    });

    for (const fails of [false, true]) {
        test('read clicked during upload uses restored REPL after ' + (fails ? 'failure' : 'success'), async () => {
            const f = fixture();
            let finish, signalStarted, deadline;
            const started = new Promise(resolve => { signalStarted = resolve; });
            const transfer = f.queue.run(() => new Promise((resolve, reject) => {
                finish = () => fails ? reject(new Error('upload failed')) : resolve();
                signalStarted();
            }), 'Upload');
            // Observe an early queue rejection immediately. An unbounded
            // microtask poll would starve Mocha's timeout and every later suite.
            const settled = transfer.then(value => ({ ok: true, value }), error => ({ ok: false, error }));
            try {
                await Promise.race([
                    started,
                    settled.then(result => { throw result.ok ? new Error('Upload ended before handoff') : result.error; }),
                    new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error('Upload did not reach handoff')), 1000); })
                ]);
                assert.strictEqual(f.manager.isSuspended, true);
                const read = f.explorer.readDeviceFile('COM7', '/main.py');
                assert.deepStrictEqual(f.shown, []);
                finish();
                const result = await settled;
                assert.strictEqual(result.ok, !fails);
                if (fails) assert.match(result.error.message, /upload failed/);
                await read;
            } finally {
                clearTimeout(deadline);
                finish?.();
            }
            assert.deepStrictEqual(f.calls, ['suspend', 'resume', 'cat:/main.py']);
            assert.deepStrictEqual(f.shown, ['print(7)']);
            assert.deepStrictEqual(f.errors, []);
            assert.strictEqual(f.backendCalls(), 0);
            assert.strictEqual(f.queue.pending, 0);
        });
    }

    test('reading a second device uses its port without suspending the first REPL', async () => {
        const f = fixture();
        await f.explorer.readDeviceFile('COM8', '/main.py');
        assert.deepStrictEqual(f.calls, []);
        assert.deepStrictEqual(f.errors, []);
        assert.deepStrictEqual(f.shown, ['backend file']);
        assert.strictEqual(f.backendCalls(), 1);
    });

    test('failed exclusive read restores REPL and does not block subsequent reads', async () => {
        const f = fixture();
        await assert.rejects(f.queue.run(async () => { throw new Error('USB read failed'); }), /USB read failed/);
        await f.explorer.readDeviceFile('COM7', '/main.py');
        assert.deepStrictEqual(f.calls, ['suspend', 'resume', 'cat:/main.py']);
        assert.strictEqual(f.manager.isSuspended, false);
        assert.strictEqual(f.queue.pending, 0);
    });
});
