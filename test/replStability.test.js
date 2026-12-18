const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// Test the real connection manager in isolation: never open a COM port or
// signal a host process, and never alter the active extension singleton.
function managerFixture(lock) {
    const filename = path.join(__dirname, '../src/connectionManager.js');
    const module = { exports: {} };
    const signals = [], removed = [], spawns = [];
    const dependencies = {
        fs: {
            existsSync: () => lock !== undefined,
            readFileSync: () => lock,
            unlinkSync: file => removed.push(file)
        },
        './environmentUse': {
            assertAvailable() {},
            spawn(...args) { spawns.push(args); throw new Error('Unexpected daemon spawn'); }
        },
        './commonFxn': {},
        './firmwareOperation': require('../src/firmwareOperation'),
        './devicePortSelection': require('../src/devicePortSelection'),
        './studioOutput': { getStudioOutputChannel: () => ({ appendLine() {} }) }
    };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        module, __dirname: path.dirname(filename), Buffer, setTimeout, clearTimeout,
        console: { log() {}, error() {} },
        process: { pid: 123, kill(pid, signal) { signals.push([pid, signal]); } },
        require(name) {
            return Object.hasOwn(dependencies, name) ? dependencies[name] : require(name);
        }
    }, { filename });
    return { manager: module.exports, signals, removed, spawns };
}

suite('Passive and reliable MicroPython REPL', () => {
    const root = path.join(__dirname, '..');
    const terminal = fs.readFileSync(path.join(root, 'src', 'deviceTerminal.js'), 'utf8');
    const manager = fs.readFileSync(path.join(root, 'src', 'connectionManager.js'), 'utf8');
    const daemon = fs.readFileSync(path.join(root, 'src', 'mpy_daemon.py'), 'utf8');
    const extension = fs.readFileSync(path.join(root, 'src', 'extension.js'), 'utf8');

    test('only a first physical connection interrupts startup code; terminal does not run probes', () => {
        assert.ok(terminal.includes('first connection stops startup code; no reset'));
        assert.ok(daemon.includes('self._initial_idle_repl()'));
        assert.ok(!terminal.includes('os.uname()'));
        assert.ok(!terminal.includes('connectionManager.write(\'\\r\\x03'));
        assert.ok(!terminal.includes('setTimeout('));
    });
    test('terminal removes only its own listeners and preserves shared port', () => {
        assert.ok(!terminal.includes('removeAllListeners'));
        assert.ok(terminal.includes("connectionManager.removeListener(name, listener)"));
        assert.ok(!terminal.includes('connectionManager.disconnect()'));
        assert.ok(terminal.includes('!samePort(connectionManager.portName, devicePort)'));
    });
    test('connect does not kill another process based only on a live lock', async () => {
        const f = managerFixture('456:daemon');
        await assert.rejects(f.manager.connect('COM29'), /already owned by PID 456/);
        assert.deepStrictEqual(f.signals, [[456, 0]]);
        assert.deepStrictEqual(f.removed, []);
        assert.deepStrictEqual(f.spawns, []);
        assert.strictEqual(f.manager._connectPromise, null);
        assert.ok(manager.includes('Timed out connecting to'));
    });
    test('concurrent connect calls for the same COM port ignore letter case', async () => {
        const f = managerFixture();
        const requests = [];
        let finish;
        const pending = new Promise(resolve => { finish = resolve; });
        f.manager._connectInternal = port => {
            requests.push(port);
            return pending;
        };
        const first = f.manager.connect('COM29');
        const second = f.manager.connect('com29');
        finish();
        await Promise.all([first, second]);
        assert.deepStrictEqual(requests, ['COM29']);
        assert.strictEqual(f.manager._connectPromise, null);
        assert.strictEqual(f.manager._connectingPort, null);
    });
    test('suspend and resume cannot run indefinitely or pretend successful ack', () => {
        assert.ok(manager.includes('REPL ${action} timed out'));
        assert.ok(manager.includes('this._rejectPendingTransitions(error)'));
        assert.ok(manager.includes('startAutoResumeCheck() {}'));
        assert.ok(daemon.includes('Do not falsely acknowledge a failed resume'));
    });
    test('daemon only releases its own file lock and does not Ctrl-C after USB reconnect', () => {
        assert.ok(daemon.includes('if owner != f"{pid}:daemon":'));
        assert.ok(daemon.includes('if not _acquire_lock(self.port):'));
        assert.ok(daemon.includes('Reconnection is transport recovery, NOT permission'));
        assert.ok(daemon.includes('self.send_event("connected", {"port": self.port, "daemon_pid": os.getpid()})'));
        assert.ok(!daemon.includes("self.send_event('reconnecting'"));

    });
    test('backend waits for release and confirms exit status', () => {
        assert.ok(extension.includes("await connectionManager.suspend()"));
        assert.ok(extension.includes("await connectionManager.resume()"));
        assert.ok(extension.includes("Task failed"));
        assert.ok(extension.includes('[SUCCESS] Task complete.'));
    });
    test('acknowledged transitions resolve and duplicate requests share same pending operation', async () => {
        const { manager: connectionManager } = managerFixture();
        const sent = [];
        connectionManager.isConnected = true;
        connectionManager.daemonProcess = {
            stdin: { write(data, callback) { sent.push(JSON.parse(data)); if (callback) callback(null); } }
        };
        const first = connectionManager._requestTransition('suspend');
        const second = connectionManager._requestTransition('suspend');
        try {
            assert.strictEqual(first, second);
            assert.strictEqual(sent.length, 1);
            assert.strictEqual(sent[0].action, 'suspend');
        } finally {
            connectionManager._resolveTransition('suspend');
            await first;
        }
    });
});
