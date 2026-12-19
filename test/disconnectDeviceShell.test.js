'use strict';
const assert = require('assert');
const { disconnectIdleShell, prepareEnvironmentSetup, environmentSetupBlocker } = require('../src/disconnectDeviceShell');

suite('FW-C3-09 explicit idle device disconnect', () => {
    function fixture() {
        const connection = {
            daemonProcess: {}, isConnected: true, portName: 'COM29',
            async disconnect() { this.daemonProcess = null; this.isConnected = false; }
        };
        return { connection, queue: { pending: 0 }, active: () => false };
    }
    test('confirmed idle disconnect awaits release', async () => {
        const f = fixture();
        assert.strictEqual(await disconnectIdleShell(f.connection, f.queue, f.active, async port => {
            assert.strictEqual(port, 'COM29'); return true;
        }), 'disconnected');
        assert.strictEqual(f.connection.daemonProcess, null);
    });
    test('declining preserves connection', async () => {
        const f = fixture();
        assert.strictEqual(await disconnectIdleShell(f.connection, f.queue, f.active, async () => false), 'cancelled');
        assert.ok(f.connection.isConnected);
    });
    test('refuses active script, shared session, debug and pending transfers', async () => {
        for (const kind of ['script', 'shared', 'debug', 'queue', 'raw', 'connecting', 'suspended']) {
            const f = fixture();
            if (kind === 'script') f.connection.isScriptRunning = true;
            if (kind === 'shared') f.connection.sharedSerial = true;
            if (kind === 'debug') f.active = () => true;
            if (kind === 'queue') f.queue.pending = 1;
            if (kind === 'raw') f.connection._runCodeRequests = new Map([[1, {}]]);
            if (kind === 'connecting') f.connection._connectPromise = Promise.resolve();
            if (kind === 'suspended') f.connection.isSuspended = true;
            await assert.rejects(disconnectIdleShell(f.connection, f.queue, f.active,
                async () => assert.fail('must not request consent')));
            assert.ok(f.connection.isConnected);
        }
    });
    test('rechecks idle and owner after confirmation', async () => {
        const f = fixture();
        await assert.rejects(disconnectIdleShell(f.connection, f.queue, f.active, async () => {
            f.queue.pending = 1; return true;
        }), /wait for device operations/);
        f.queue.pending = 0;
        await assert.rejects(disconnectIdleShell(f.connection, f.queue, f.active, async () => {
            f.connection.daemonProcess = {}; return true;
        }), /connection changed/);
    });
    test('environment setup offers a direct disconnect before progress and waits for release', async () => {
        const f = fixture();
        const notices = [];
        const ready = await prepareEnvironmentSetup(f.connection, f.queue, f.active, () => false,
            async (message, action) => { notices.push([message, action]); return action; });
        assert.strictEqual(ready, true);
        assert.strictEqual(f.connection.daemonProcess, null);
        assert.strictEqual(notices.length, 1);
        assert.strictEqual(notices[0][1], 'Disconnect Device');
    });
    test('declined setup disconnect never releases the connection', async () => {
        const f = fixture();
        assert.strictEqual(await prepareEnvironmentSetup(f.connection, f.queue, f.active, () => false,
            async () => undefined), false);
        assert.ok(f.connection.isConnected);
    });
    test('busy environment setup explains the blocker without offering disconnect', async () => {
        for (const [key, message] of [['isScriptRunning', /Press Stop/], ['isReconnecting', /settle/],
            ['sharedSerial', /Disconnect Shared Serial/], ['isSuspended', /device operations/]]) {
            const f = fixture();
            f.connection[key] = true;
            const notices = [];
            assert.strictEqual(await prepareEnvironmentSetup(f.connection, f.queue, f.active, () => false,
                async (text, action) => { notices.push(text); assert.strictEqual(action, undefined); }), false);
            assert.match(notices[0], message);
            assert.ok(f.connection.isConnected);
        }
        const f = fixture();
        assert.match(environmentSetupBlocker(f.connection, f.queue, true).message, /Stop debugging/);
        assert.match(environmentSetupBlocker(f.connection, f.queue, false, true).message, /Close the MicroPython Studio terminal/);
    });
    test('environment setup refuses a disconnect if a transfer starts during consent', async () => {
        const f = fixture();
        await assert.rejects(prepareEnvironmentSetup(f.connection, f.queue, f.active, () => false,
            async (_message, action) => { f.queue.pending = 1; return action; }), /wait for device operations/);
        assert.ok(f.connection.isConnected);
    });
    test('does not report success if daemon remains connected', async () => {
        const f = fixture();
        f.connection.disconnect = async () => {};
        await assert.rejects(disconnectIdleShell(f.connection, f.queue, f.active, async () => true), /did not close/);
    });
});
