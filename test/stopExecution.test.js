'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function controller(state, interrupt, connection = {}) {
    const actions = [];
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/stopExecution.js'), 'utf8'), {
        module, exports: module.exports,
        require(name) {
            if (name === './connectionManager') return { portName: 'COM7', isConnected: true,
                connect: async port => { actions.push('connect:' + port); },
                verifyStopped: async () => {}, ...connection,
                observeStop: () => ({ wait: Promise.resolve(), cancel() {} }), interrupt: async () => {
                actions.push('interrupt');
                await interrupt?.();
            } };
            if (name === './debugExecutionState') return { getDebugExecutionState: () => state };
            if (name === './mpyDebugger') return { sendNativeCommand(op) { actions.push(op); return true; } };
            return require('../src/devicePortSelection');
        }
    });
    return { stop: module.exports.stopExecution, ensureStopped: module.exports.ensureStopped, actions };
}

suite('Explicit Stop ordering', () => {
    test('debug panel Stop remains routed when debug bridge is disconnected', () => {
        const source = fs.readFileSync(path.join(__dirname, '../src/mpyDebugger.js'), 'utf8');
        const start = source.indexOf('panel.webview.onDidReceiveMessage((msg) => {');
        assert.ok(start !== -1);
        const handler = source.slice(start, start + 900);
        const stop = handler.indexOf("if (msg.op === 'stop')");
        const disconnected = handler.indexOf('if (!bridge) return;');
        assert.ok(stop !== -1 && disconnected > stop,
            'Stop must run independently of the debug CDC bridge');
        assert.ok(handler.includes("executeCommand('micropython-ide.stopRun')"));
    });
    test('Stop without an open shell connects once, existing owner is interrupted, other port is rejected', async () => {
        const initial = controller({status:'detached'}, null, {isConnected:false});
        await initial.ensureStopped('COM7');
        assert.deepStrictEqual(initial.actions,['connect:COM7']);
        const existing = controller({status:'detached'});
        await existing.ensureStopped('COM7');
        assert.deepStrictEqual(existing.actions,['interrupt']);
        await assert.rejects(existing.ensureStopped('COM8'), /Another REPL/);
        await assert.rejects(existing.ensureStopped('COM7',{sharedSerial:true}), /shared serial/);
    });
    test('invalid selections never open a serial port', async () => {
        const c = controller({status:'detached'}, null, {isConnected:false});
        for (const port of ['  ', 'NOT_SET', ' ws://board', 'tcp:127.0.0.1:4445', null]) {
            await assert.rejects(c.ensureStopped(port), /board or simulator/);
        }
        assert.deepStrictEqual(c.actions, []);
    });
    test('simulator REPL can be stopped without opening a USB port', async () => {
        const c = controller({status:'detached'}, null, {isConnected:false});
        await c.ensureStopped('tcp:127.0.0.1:4444');
        assert.deepStrictEqual(c.actions, ['connect:tcp:127.0.0.1:4444']);
    });
    test('double Stop sends one interrupt and one Continue, then allows another Stop', async () => {
        const c = controller({status:'paused', replPort:'COM7'});
        await Promise.all([c.ensureStopped('COM7'), c.ensureStopped('com7')]);
        assert.deepStrictEqual(c.actions, ['interrupt', 'continue']);
        await c.ensureStopped('COM7');
        assert.strictEqual(c.actions.length, 4);
    });
    test('candidate prompt alone cannot make Stop succeed', async () => {
        let proofs = 0;
        const c = controller({status:'detached'}, null, {
            verifyStopped: async () => { proofs++; throw new Error('Live REPL proof failed'); }
        });
        await assert.rejects(c.ensureStopped('COM7'), /Live REPL proof failed/);
        assert.strictEqual(proofs, 1);
        assert.deepStrictEqual(c.actions, ['interrupt']);
    });
    test('failed Stop can be retried', async () => {
        let attempts = 0;
        const c = controller({status:'detached'}, () => {
            if (++attempts === 1) throw new Error('Disconnected');
        });
        await assert.rejects(c.ensureStopped('COM7'), /Disconnected/);
        await c.ensureStopped('COM7');
        assert.strictEqual(attempts, 2);
    });
    test('only releases a known debug pause after the REPL interrupt is delivered', async () => {
        let release;
        const c = controller({ status: 'paused', replPort: 'COM7' }, () => new Promise(r => { release = r; }));
        const stop = c.stop('com7');
        assert.deepStrictEqual(c.actions, ['interrupt']);
        release();
        await stop;
        assert.deepStrictEqual(c.actions, ['interrupt', 'continue']);
    });
    test('a running or unconfirmed debugger never receives an automatic Continue', async () => {
        for (const status of ['running', 'attached', 'detached']) {
            const c = controller({ status, replPort: 'COM7' });
            await c.stop('COM7');
            assert.deepStrictEqual(c.actions, ['interrupt']);
        }
    });
    test('a failed interrupt or different REPL cannot resume the target', async () => {
        const c = controller({ status: 'paused', replPort: 'COM7' }, async () => { throw new Error('No COM'); });
        await assert.rejects(c.stop('COM7'), /No COM/);
        assert.deepStrictEqual(c.actions, ['interrupt']);
        await assert.rejects(c.stop('COM8'), /selected REPL/);
        assert.deepStrictEqual(c.actions, ['interrupt']);
    });
});
