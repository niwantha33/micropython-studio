'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const singleton = require('../src/connectionManager');
const Manager = Object.getPrototypeOf(singleton).constructor;
const { getDebugExecutionState, setDebugExecutionState, onDebugExecutionState } =
    require('../src/debugExecutionState');

suite('Serial foreground output and native-debug pause safety', () => {
    let manager, sent;

    setup(() => {
        manager = new Manager();
        manager.isConnected = true;
        manager.portName = 'COM7';
        sent = [];
        manager.daemonProcess = {
            stdin: {
                write(value, callback) {
                    sent.push(JSON.parse(value));
                    if (callback) callback(null);
                }
            }
        };
    });

    teardown(() => {
        manager._rejectForegroundStart(new Error('Test cleanup'));
        setDebugExecutionState({ status: 'detached' });
    });

    test('Run MCU returns a start acknowledgement while script is still executing', async () => {
        const promise = manager.runInTerminal('while True: print(1)');
        assert.strictEqual(sent.length, 1);
        assert.strictEqual(sent[0].action, 'run_in_terminal');
        assert.strictEqual(manager.isScriptRunning, false);
        assert.ok(manager._foregroundPending);
        manager._handleDaemonMessage({ type: 'terminal_run_started' }, () => {}, () => {}, true);
        await promise;
        assert.strictEqual(manager.isScriptRunning, true);
        await assert.rejects(manager.runCodeSilently('gc.collect()'), /MCU program is running/);
        await assert.rejects(manager.runInTerminal('print(2)'), /already running/);
        await manager.write(Buffer.from([3]));
        assert.strictEqual(sent[1].action, 'terminal_input');
        assert.strictEqual(Buffer.from(sent[1].data, 'base64')[0], 3);
        manager._handleDaemonMessage({
            type: 'terminal_run_finished', success: true
        }, () => {}, () => {}, true);
        assert.strictEqual(manager.isScriptRunning, false);
    });

    test('serial writes reject disconnected, suspended and transitioning ownership', async () => {
        manager.isConnected = false;
        await assert.rejects(manager.write(Buffer.from('x')), /disconnected/);
        manager.isConnected = true;
        manager.isSuspended = true;
        await assert.rejects(manager.write(Buffer.from('x')), /in progress/);
        await assert.rejects(manager.runCodeSilently('print(1)'), /handoff/);
        manager.isSuspended = false;
        manager._suspendPending = {};
        await assert.rejects(manager.write(Buffer.from('x')), /in progress/);
        await assert.rejects(manager.runInTerminal('print(1)'), /busy/);
        manager._suspendPending = null;
        assert.strictEqual(sent.length, 0);
        await manager.write(Buffer.from('x'));
        assert.strictEqual(sent.length, 1);
        manager.daemonProcess.stdin.write = (_value, callback) => callback(new Error('broken pipe'));
        await assert.rejects(manager.write(Buffer.from('x')), /broken pipe/);
    });

    test('failed start is reported, never silently shown as running', async () => {
        const request = manager.runInTerminal('print(1)');
        manager._handleDaemonMessage({
            type: 'terminal_run_finished', success: false,
            error: 'Cannot enter raw REPL'
        }, () => {}, () => {}, true);
        await assert.rejects(request, /Cannot enter raw REPL/);
        assert.strictEqual(manager.isScriptRunning, false);
        assert.strictEqual(manager._foregroundPending, null);
    });

    test('Stop uses a priority command and waits for daemon acknowledgement', async () => {
        const stop = manager.interrupt();
        assert.strictEqual(sent[0].action, 'interrupt');
        assert.strictEqual(manager._runCodeRequests.size, 1);
        manager._handleDaemonMessage({
            type: 'run_result', id: sent[0].id, success: true, stdout: '', stderr: ''
        }, () => {}, () => {}, true);
        await stop;
        assert.strictEqual(manager._runCodeRequests.size, 0);
        manager.isSuspended = true;
        await assert.rejects(manager.interrupt(), /not available/);
    });

    test('disconnect waits for an already signalled daemon to actually close COM', async () => {
        const { EventEmitter } = require('events');
        const daemon = new EventEmitter();
        daemon.exitCode = null;
        daemon.killed = true;
        daemon.kill = () => { throw new Error('Should already be signalled'); };
        manager.daemonProcess = daemon;
        let finished = false;
        const shutdown = manager.disconnect().then(() => { finished = true; });
        await Promise.resolve();
        assert.strictEqual(finished, false);
        daemon.emit('close', 0);
        await shutdown;
        assert.strictEqual(finished, true);
    });

    test('disconnect ends healthy stdin once and also waits when the pipe is already closed', async () => {
        const {EventEmitter} = require('events');
        for (const pipeGone of [false,true]) {
            const daemon = new EventEmitter();
            daemon.exitCode = null; daemon.signalCode = null; daemon.killed = false;
            let ended = 0, signalled = 0;
            if (!pipeGone) daemon.stdin = {destroyed:false,writableEnded:false,end() { ended++; this.writableEnded = true; }};
            daemon.kill = () => { signalled++; daemon.killed = true; };
            manager.daemonProcess = daemon;
            daemon.on('close', () => { manager.daemonProcess = null; });
            let closed = false;
            const first = manager.disconnect().then(() => { closed = true; });
            const second = manager.disconnect();
            await Promise.resolve();
            assert.strictEqual(closed,false);
            assert.strictEqual(ended,pipeGone ? 0 : 1);
            assert.strictEqual(signalled,pipeGone ? 1 : 0);
            daemon.emit('close',0);
            await Promise.all([first,second]);
            assert.strictEqual(closed,true);
            assert.strictEqual(manager.daemonProcess,null);
        }
    });

    test('disconnect awaits close cleanup even after the daemon exit event', async () => {
        const { EventEmitter } = require('events');
        for (const [exitCode, signalCode] of [[0,null],[null,'SIGTERM']]) {
            const daemon = new EventEmitter();
            daemon.exitCode = exitCode;
            daemon.signalCode = signalCode;
            let killCalls = 0;
            daemon.kill = () => { killCalls++; };
            manager.daemonProcess = daemon;
            daemon.on('close', () => { manager.daemonProcess = null; manager.isConnected = false; });
            let finished = false;
            const shutdown = manager.disconnect().then(() => { finished = true; });
            await Promise.resolve();
            assert.strictEqual(finished, false);
            assert.strictEqual(killCalls, 0);
            daemon.emit('close', exitCode);
            await shutdown;
            assert.strictEqual(manager.daemonProcess, null);
            assert.strictEqual(manager.isConnected, false);
            assert.strictEqual(finished, true);
        }
    });

    test('exclusive ESP firmware reservation rejects Shell and queued operations until released', async () => {
        const {acquireFirmwareOperation,isSerialReservedForFirmware} = require('../src/firmwareOperation');
        const queue = require('../src/wsQueue');
        const release = acquireFirmwareOperation({exclusiveSerial:true});
        assert.ok(release);
        try {
            assert.strictEqual(isSerialReservedForFirmware(), true);
            assert.strictEqual(acquireFirmwareOperation(), null);
            await assert.rejects(manager.connect('COM7'), /ESP firmware operation/);
            await assert.rejects(queue.run(() => { throw Error('must not run'); }), /ESP firmware operation/);
        } finally { release(); }
        assert.strictEqual(isSerialReservedForFirmware(), false);
        const normal = acquireFirmwareOperation();
        assert.ok(normal);
        assert.strictEqual(isSerialReservedForFirmware(), false);
        normal();
    });

    test('Stop confirmation waits for the raw execution to finish, not write acknowledgement', async () => {
        manager.isScriptRunning = true;
        const confirmation = manager.observeStop();
        let complete = false;
        confirmation.wait.then(() => { complete = true; });
        manager.emit('data', Buffer.from('still printing\r\n>>> '));
        await Promise.resolve();
        assert.strictEqual(complete, false);
        manager._handleDaemonMessage({ type: 'terminal_run_finished', success: true, prompt_confirmed: true }, () => {}, () => {}, true);
        await confirmation.wait;
        assert.strictEqual(complete, true);
        assert.strictEqual(manager.listenerCount('run-finished'), 0);
        assert.strictEqual(manager.listenerCount('data'), 0);
    });

    test('Stop recognises a fragmented friendly REPL prompt', async () => {
        const confirmation = manager.observeStop();
        manager.emit('data', Buffer.from('KeyboardInterrupt\r\n>'));
        manager.emit('data', Buffer.from('>> '));
        await confirmation.wait;
        assert.strictEqual(manager.listenerCount('data'), 0);
    });

    test('Stop reports missing prompt and disconnect, and removes observers', async () => {
        const timeout = manager.observeStop(5);
        await assert.rejects(timeout.wait, /has not returned/);
        assert.strictEqual(manager.listenerCount('data'), 0);
        const lost = manager.observeStop();
        manager.emit('disconnected');
        await assert.rejects(lost.wait, /disconnected/);
        assert.strictEqual(manager.listenerCount('run-finished'), 0);
    });

    test('busy suspend request fails immediately without a false suspended state', async () => {
        const request = manager.suspend();
        assert.strictEqual(sent[0].action, 'suspend');
        manager._handleDaemonMessage({
            type: 'transition_error', action: 'suspend',
            message: 'Foreground MCU script running'
        }, () => {}, () => {}, true);
        await assert.rejects(request, /Foreground MCU script running/);
        assert.strictEqual(manager.isSuspended, false);
    });

    test('debug pause state informs shell and clears on detach', () => {
        const changes = [];
        const listener = onDebugExecutionState(value => changes.push(value));
        try {
            setDebugExecutionState({
                status: 'paused', debugPort: 'COM5', replPort: 'COM7',
                location: { path: 'main.py', line: 7 }
            });
            assert.strictEqual(getDebugExecutionState().status, 'paused');
            assert.strictEqual(getDebugExecutionState().location.line, 7);
            setDebugExecutionState({ status: 'running', debugPort: 'COM5', replPort: 'COM7' });
            assert.strictEqual(getDebugExecutionState().status, 'running');
            setDebugExecutionState({ status: 'detached' });
            assert.strictEqual(changes.at(-1).status, 'detached');
        } finally {
            listener.dispose();
        }
        const shell = fs.readFileSync(path.join(__dirname, '..', 'src', 'deviceTerminal.js'), 'utf8');
        assert.ok(shell.includes('No new print() output appears until Continue or Step'));
    });

    test('debug bridge and side webview cannot exhaust extension memory on event storms', () => {
        const bridge = fs.readFileSync(path.join(__dirname, '..', 'src', 'dbg_bridge.py'), 'utf8');
        const details = fs.readFileSync(path.join(__dirname, '..', 'src', 'mpyDebugger.js'), 'utf8');
        assert.ok(bridge.includes('_event_output_lock = threading.Lock()'));
        assert.ok(bridge.includes('with _event_output_lock:'));
        assert.ok(details.includes('MAX_BRIDGE_LINE = 128 * 1024'));
        assert.ok(details.includes('const MAX_RTA_EVENTS = 50000'));
        assert.ok(details.includes('const MAX_RTA_EVENTS_PER_SECOND = 5000'));
        assert.ok(details.includes("op: 'rta_off'"));
        assert.ok(details.includes('Promise.resolve(view.webview.postMessage(message)).catch(() => false)'));
        assert.ok(details.includes('rtaLimitTriggered &&'));
        assert.ok(details.includes('bridgeExpectedShutdown = true'));
        assert.ok(details.includes('bridgeTransportFailureReported = true'));
        assert.ok(details.includes('MicroPython debugger bridge exited unexpectedly'));
    });

    test('daemon must not use blocking raw-paste result for foreground MCU scripts', () => {
        const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'mpy_daemon.py'), 'utf8');
        const start = src.indexOf('elif action == "run_in_terminal"');
        const end = src.indexOf('elif action == "suspend"', start);
        const block = src.slice(start, end);
        assert.ok(block.includes('threading.Thread('));
        assert.ok(!block.includes('stdout, stderr = self.exec_raw_paste(code)'));
        assert.ok(src.includes('def _stream_raw_execution(self)'));
        assert.ok(src.includes('if foreground and b"\\x03" in data'));
    });
});
