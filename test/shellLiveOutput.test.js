'use strict';

const assert = require('assert');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

suite('Interactive Shell output through the real terminal controller', () => {
    test('wireless Shell routes to WebREPL without a serial daemon or PTY', async () => {
        const module = { exports: {} };
        const calls = [];
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/deviceTerminal.js'), 'utf8'), {
            module, exports: module.exports, Buffer,
            require(name) {
                if (name === 'vscode') return { window: { createTerminal() { throw Error('serial PTY'); } } };
                if (name === './connectionManager') return { connect() { throw Error('serial daemon'); } };
                if (name === './webreplBridge') return { async openWebReplTerminal(_ctx, port) { calls.push(port); } };
                if (name === './debugExecutionState' || name === './stopExecution') return {};
                return require(name.startsWith('./') ? '../src/' + name.slice(2) : name);
            }
        });
        await module.exports.openDeviceTerminal({}, 'ws:192.0.2.10,fixture');
        assert.deepStrictEqual(calls, ['ws:192.0.2.10,fixture']);
    });
    test('saved com7 reuses COM7 and forwards main.fxn output and Ctrl+C', async () => {
        const manager = new EventEmitter();
        Object.assign(manager, {
            isConnected: true, portName: 'COM7', isSuspended: false,
            isLocked: false, isScriptRunning: false
        });
        let connects = 0, pty, terminal;
        const writes = [], output = [];
        manager.connect = async () => { connects++; };
        manager.write = async data => { writes.push(data); };
        const module = { exports: {} };
        class OutputEmitter {
            constructor() { this.event = listener => { this.listener = listener; }; }
            fire(value) { this.listener?.(value); }
            dispose() {}
        }
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/deviceTerminal.js'), 'utf8'), {
            module, exports: module.exports, Buffer,
            require(name) {
                if (name === './connectionManager') return manager;
                if (name === './stopExecution') return {
                    ensureStopped: async port => {
                        assert.strictEqual(port, 'com7');
                        writes.push(Buffer.from([3]));
                    }
                };
                if (name === './runLifecycle') return new (require('../src/runLifecycle').RunLifecycle)();
                if (name === './debugExecutionState') return {
                    onDebugExecutionState: () => ({ dispose() {} }),
                    getDebugExecutionState: () => ({ status: 'detached' })
                };
                if (name === 'vscode') return {
                    EventEmitter: OutputEmitter,
                    window: { createTerminal(options) {
                        pty = options.pty;
                        pty.onDidWrite(value => output.push(value));
                        terminal = { show() {}, dispose() { pty.close(); } };
                        return terminal;
                    } }
                };
                return require(name.startsWith('./') ? '../src/' + name.slice(2) : name);
            }
        });
        await module.exports.openDeviceTerminal({}, 'com7');
        await pty.open();
        assert.strictEqual(connects, 0, 'case differences must not reconnect/reset the shared CDC');
        output.length = 0;
        await pty.handleInput('main.fxn()\r');
        for (const part of [Buffer.from('first\r\n'), Buffer.from([0xc3]), Buffer.from([0xa9]), Buffer.from('\r\nsecond\r\n')]) {
            manager.emit('data', part);
        }
        assert.strictEqual(output.join(''), 'first\r\né\r\nsecond\r\n');
        assert.strictEqual(manager.isScriptRunning, false, 'direct REPL execution requires no Run-button bookkeeping');
        await pty.handleInput('\x03');
        assert.strictEqual(writes[0].toString(), 'main.fxn()\r');
        assert.strictEqual(writes[1][0], 3);
        // Raw operations may mark the REPL busy. Ctrl+C must still reach
        // the emergency Stop path while ordinary input stays blocked.
        manager.isLocked = true;
        output.length = 0;
        for (let i = 0; i < 30; i++) await pty.handleInput('print("blocked")\r');
        assert.strictEqual(writes.length, 2, 'busy REPL must not accept ordinary input');
        assert.strictEqual((output.join('').match(/Device busy/g) || []).length, 1, 'busy status must not flood Shell');
        await pty.handleInput('\x03');
        assert.strictEqual(writes.length, 3, 'Ctrl+C must bypass the busy-input gate');
        assert.strictEqual(writes[2][0], 3);
        // A terminal may survive the explicit disconnect or failed shared
        // session. Opening that same tab must reconnect the selected port.
        manager.isConnected = false;
        manager.isLocked = false;
        output.length = 0;
        manager.emit('disconnected');
        for (let i = 0; i < 30; i++) await pty.handleInput('x');
        assert.strictEqual((output.join('').match(/Shell disconnected/g) || []).length, 1);
        assert.strictEqual(writes.length, 3, 'disconnected input must never replay after reconnect');
        manager.connect = async port => {
            assert.strictEqual(port, 'com7');
            connects++;
            manager.isConnected = true;
        };
        let finishConnect;
        manager.isConnected = false;
        manager.connect = port => {
            assert.strictEqual(port, 'com7');
            connects++;
            return new Promise(resolve => { finishConnect = () => { manager.isConnected = true; resolve(); }; });
        };
        let ready = false;
        const opening = module.exports.openDeviceTerminal({}, 'com7').then(() => { ready = true; });
        await Promise.resolve();
        assert.strictEqual(ready,false);
        finishConnect();
        await opening;
        assert.strictEqual(ready,true);
        assert.strictEqual(connects, 1);
        await module.exports.openDeviceTerminal({}, 'com7');
        assert.strictEqual(connects, 1, 'already connected shell must not reconnect');
        output.length = 0;
        manager.emit('connected', 'COM7');
        manager.isSuspended = true;
        manager.emit('suspended', 'COM7');
        for (let i = 0; i < 10; i++) await pty.handleInput('x');
        assert.strictEqual((output.join('').match(/Device busy/g) || []).length, 1);
        manager.isSuspended = false;
        manager.emit('resumed', 'COM7');
        await pty.handleInput('a');
        assert.strictEqual(writes.length, 4, 'input must recover without reopening Shell');
        manager.isScriptRunning = true;
        manager.emit('run-started');
        await pty.handleInput('input value\r');
        assert.strictEqual(writes[4].toString(), 'input value\r', 'running script input must remain interactive');
        manager.isScriptRunning = false;
        output.length = 0;
        manager.emit('run-finished', { success: true, promptConfirmed: false });
        assert.ok(!output.join('').includes('>>>'), 'must not invent an unconfirmed prompt');
        manager.emit('run-finished', { success: false, error: 'interrupted', promptConfirmed: true });
        assert.ok(output.join('').includes('>>>'), 'verified prompt is valid even after failed execution');
        output.length = 0;
        manager.portName = 'COM29';
        manager.emit('run-started');
        manager.emit('run-finished', { success: true, promptConfirmed: true });
        manager.emit('data', Buffer.from('foreign output'));
        assert.strictEqual(output.length, 0, 'another board must not affect this Shell');
        manager.portName = 'COM7';
        terminal.dispose();
        assert.strictEqual(manager.listenerCount('data'), 0);

        // A newly created terminal may receive output before VS Code invokes
        // its PTY open callback. Shell must still await connection and retain it.
        manager.isConnected = false;
        manager.connect = async port => {
            assert.strictEqual(port,'COM7');
            manager.isConnected = true;
            manager.portName = port;
            manager.emit('connected',port);
            manager.emit('data',Buffer.from('first output from MCU\\r\\n'));
        };
        output.length = 0;
        await module.exports.openDeviceTerminal({},'COM7');
        assert.ok(manager.isConnected);
        assert.strictEqual(output.length,0);
        pty.open();
        assert.ok(output.join('').includes('first output from MCU'));
        terminal.dispose();
        manager.isConnected = false;
        manager.connect = async () => { throw Error('COM unavailable'); };
        await assert.rejects(module.exports.openDeviceTerminal({},'COM7'),/COM unavailable/);
        terminal.dispose();
        await assert.rejects(module.exports.openDeviceTerminal({},'tcp:localhost:1234'),/USB, WebREPL or simulator/);
        assert.strictEqual(manager.listenerCount('data'),0);
    });
});
