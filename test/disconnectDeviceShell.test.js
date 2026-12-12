'use strict';
const assert = require('assert');
const { disconnectIdleShell } = require('../src/disconnectDeviceShell');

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
    test('does not report success if daemon remains connected', async () => {
        const f = fixture();
        f.connection.disconnect = async () => {};
        await assert.rejects(disconnectIdleShell(f.connection, f.queue, f.active, async () => true), /did not close/);
    });
});
