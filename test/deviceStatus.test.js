'use strict';
const assert = require('assert');
const { deriveDeviceStatus, transportOf } = require('../src/deviceStatusModel');
suite('UI03 device lifecycle status', () => {
    const live = { portName: 'COM3', isConnected: true, daemonProcess: { exitCode: null, killed: false } };
    const state = (connection = live, extra = {}) => deriveDeviceStatus({ port: 'COM3', firmware: 'MicroPython', connection, ...extra });
    test('selection is not connection evidence', () => {
        assert.strictEqual(state({}, { port: null }).state, 'unselected');
        assert.strictEqual(state({}).state, 'offline');
        assert.strictEqual(state({ ...live, portName: 'COM4' }).state, 'offline');
        assert.strictEqual(state({ ...live, daemonProcess: null }).state, 'offline');
        assert.strictEqual(state({ ...live, daemonProcess: { exitCode: 1 } }).state, 'offline');
        assert.strictEqual(state({ ...live, daemonProcess: { exitCode: null, killed: true } }).state, 'offline');
        assert.strictEqual(state(live, { port: 'com3' }).state, 'connected');
    });
    test('lifecycle, transitions and operation precedence', () => {
        assert.strictEqual(state({ _connectPromise: {}, _connectingPort: 'COM3' }).state, 'connecting');
        assert.strictEqual(state({ ...live, _suspendPending: {} }).state, 'transition');
        assert.strictEqual(state({ ...live, isSuspended: true }).state, 'suspended');
        assert.strictEqual(state({ ...live, isScriptRunning: true }).state, 'running');
        assert.strictEqual(state({ ...live, _foregroundPending: {} }).state, 'running');
        assert.strictEqual(state(live, { debugActive: true }).state, 'debug');
        assert.strictEqual(state(live, { queuePending: 1 }).state, 'busy');
        assert.strictEqual(state({ ...live, _runCodeRequests: new Map([[1, {}]]) }).state, 'busy');
        assert.strictEqual(state(live).state, 'connected');
    });
    test('simulator status requires a matching live daemon', () => {
        const port = 'tcp:127.0.0.1:4444';
        assert.strictEqual(state({}, { port }).state, 'offline');
        assert.strictEqual(state({ ...live, portName: port }, { port }).state, 'connected');
        assert.strictEqual(state({ ...live, portName: port, isScriptRunning: true }, { port }).state, 'running');
    });
    test('nonserial transport never invents liveness or exposes credentials', () => {
        for (const port of ['ws:192.168.1.2,secret', 'wss:host,secret', 'tcp:localhost:4444', 'custom:secret']) {
            const result = state(live, { port });
            assert.strictEqual(result.state, 'unverified');
            assert.ok(!JSON.stringify(result).includes('secret'));
        }
        assert.strictEqual(state(live, { firmware: 'CircuitPython' }).state, 'unverified');
        assert.strictEqual(transportOf('/dev/ttyACM0'), 'serial');
        assert.strictEqual(transportOf('NOT_SET'), 'none');
    });
});
