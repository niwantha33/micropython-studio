'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { NativeMicroPythonAdapter } = require('../src/nativeDebugger');
const { defaultAttachConfiguration, resolveReplPort } = require('../src/debugProjectConfig');
const { sanitizeTargetGlobals, parseDebuggerReply } = require('../src/nativeDebugParser');

suite('Native DAP workflow and real target scopes', () => {
    const root = path.resolve(__dirname, '..');
    const source = name => fs.readFileSync(path.join(root, 'src', name), 'utf8');

    test('a missing firmware handshake preserves the native session and diagnosis', () => {
        const adapter = new NativeMicroPythonAdapter({}, { replPort: 'COM7', debugPort: 'COM5' }, 'python');
        const messages = [];
        const listener = adapter.onDidSendMessage(msg => messages.push(msg));
        try {
            adapter._onBridgeEvent({ evt: 'handshake_timeout', msg: 'Firmware did not answer' });
            assert.strictEqual(adapter.terminated, false);
            assert.strictEqual(adapter.ready, false);
            assert.ok(messages.some(msg => msg.event === 'output' && msg.body.output.includes('MicroPython Debugger')));
            assert.ok(!messages.some(msg => msg.event === 'terminated'));
        } finally {
            listener.dispose();
            adapter.dispose();
        }
    });

    test('DAP setBreakpoints never changes editor gutter breakpoints and reports target verification', async () => {
        const vscode = require('vscode');
        const adapter = new NativeMicroPythonAdapter({}, {
            replPort: 'COM7', debugPort: 'COM5'
        }, 'python');
        const messages = [];
        const listener = adapter.onDidSendMessage(msg => messages.push(msg));
        const file = path.join(os.tmpdir(), 'mps-native-breakpoint-gutter-regression.py');
        const before = [...vscode.debug.breakpoints];
        const request = (seq, breakpoints) => ({
            type: 'request', seq, command: 'setBreakpoints',
            arguments: { source: { path: file }, breakpoints }
        });
        try {
            await adapter.handleMessage(request(101, [{ line: 9 }]));
            assert.deepStrictEqual([...vscode.debug.breakpoints], before,
                'DAP must not create a second breakpoint or alter the VS Code gutter');
            const initial = messages.find(msg => msg.request_seq === 101);
            assert.ok(initial?.success);
            assert.strictEqual(initial.body.breakpoints.length, 1);
            assert.strictEqual(initial.body.breakpoints[0].verified, false,
                'Do not claim an MCU breakpoint before firmware confirms it');
            const id = initial.body.breakpoints[0].id;

            adapter._onBridgeEvent({
                evt: 'breakpoints',
                items: [{ fsPath: file, line1: 9, state: 'VERIFIED' }]
            });
            const verified = messages.find(msg => msg.event === 'breakpoint' &&
                msg.body?.breakpoint?.verified === true);
            assert.ok(verified, 'MCU confirmation must update VS Code breakpoint status');
            assert.strictEqual(verified.body.breakpoint.id, id);

            await adapter.handleMessage(request(102, [{ line: 9 }]));
            assert.strictEqual(messages.find(msg => msg.request_seq === 102)
                .body.breakpoints[0].id, id, 'Repeated DAP requests must keep IDs stable');
            await adapter.handleMessage(request(103, []));
            assert.deepStrictEqual([...vscode.debug.breakpoints], before,
                'Clearing target requests must not remove editor gutter breakpoints');
            assert.strictEqual(adapter.breakpoints.size, 0);
        } finally {
            listener.dispose();
            adapter.dispose();
        }
    });

    test('Run and Debug defaults to MicroPython ATTACH, not generic Python host runner', () => {
        const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
        const debuggerEntry = manifest.contributes.debuggers.find(d => d.type === 'micropython-studio');
        assert.strictEqual(debuggerEntry.initialConfigurations[0].request, 'attach');
        assert.ok(debuggerEntry.configurationAttributes.attach);
        assert.ok(manifest.activationEvents.includes('onDebugDynamicConfigurations:micropython-studio'));
        assert.ok(manifest.activationEvents.includes('onDebugResolve:micropython-studio'));
        assert.strictEqual(defaultAttachConfiguration().request, 'attach');
        assert.ok(source('nativeDebugger.js').includes('DebugConfigurationProviderTriggerKind.Dynamic'));
        assert.ok(source('createNewProject.js').includes("path.join(config.settingsDir, 'launch.json')"));
        assert.ok(source('extension.js').includes('micropython-ide.configureNativeDebug'));
        assert.ok(source('nativeDebugger.js').includes('getBuildInfo(this.context.extensionPath'));
        assert.ok(source('nativeDebugger.js').includes("' (commit '"));
    });

    test('saved project COM7 takes priority over stale in-memory COM3', async () => {
        const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-debug-project-'));
        try {
            fs.writeFileSync(path.join(temp, 'device.cfg'), '[device]\nport = "com7"\n');
            const folder = { uri: { fsPath: temp } };
            assert.strictEqual(await resolveReplPort('', 'COM3', folder), 'COM7');
            assert.strictEqual(await resolveReplPort('COM9', 'COM3', folder), 'COM9');
        } finally {
            fs.rmSync(temp, { recursive: true, force: true });
        }
    });

    test('C3 native USB Start Debug uses saved COM29, never stale dedicated COM3', async () => {
        const { resolveStartDebugTransport } = require('../src/debugProjectConfig');
        const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-c3-debug-route-'));
        try {
            const cfg = path.join(temp, 'device.cfg');
            const folder = { uri: { fsPath: temp } };
            fs.writeFileSync(cfg, '[device]\nport = "COM29"\nmcu = esp32c3\ndeviceId = "303a:1001"\n[debug]\nadapter_port = COM3\n');
            assert.deepStrictEqual(await resolveStartDebugTransport(folder, 'COM3'),
                { replPort: 'COM29', shared: true });
            fs.writeFileSync(cfg, '[device]\nport = COM29\nmcu = esp32c3\ndeviceId = 10c4:ea60\n');
            assert.deepStrictEqual(await resolveStartDebugTransport(folder, 'COM3'),
                { replPort: 'COM29', shared: false });
            fs.writeFileSync(cfg, '[device]\nport = COM7\nmcu = rp2350\ndeviceId = 2e8a:000a\n');
            assert.deepStrictEqual(await resolveStartDebugTransport(folder, 'COM3'),
                { replPort: 'COM7', shared: false });
            fs.writeFileSync(cfg, '[device]\nport = COM8\nmcu = esp32s3\ndeviceId = 303a:1001\n');
            assert.deepStrictEqual(await resolveStartDebugTransport(folder, 'COM3'),
                { replPort: 'COM8', shared: false });
            const extension = source('extension.js');
            const start = extension.indexOf("registerCommand('micropython-ide.startDebug'");
            const end = extension.indexOf("registerCommand('micropython-ide.configureNativeDebug'", start);
            const handler = extension.slice(start, end);
            assert.ok(handler.includes("executeCommand('micropython-ide.connectSharedSerial')"));
            assert.ok(handler.includes('debugPort: target.replPort, sharedSerial: true'));
        } finally {
            fs.rmSync(temp, { recursive: true, force: true });
        }
    });

    test('Start Debug hands COM29 from Shell to shared debugger without a second click', async () => {
        const extension = source('extension.js');
        const vm = require('vm');
        function extract(name, next) {
            const prefix = "vscode.commands.registerCommand('micropython-ide." + name + "', ";
            const start = extension.indexOf(prefix);
            const end = extension.indexOf("vscode.commands.registerCommand('micropython-ide." + next + "'", start);
            assert.ok(start >= 0 && end > start);
            return extension.slice(start + prefix.length, end).trim().replace(/\}\),\s*$/, '}');
        }
        for (const scenario of ['idle', 'cancel', 'wrong-board', 'busy', 'attach-fail', 'dedicated']) {
            const actions = [], errors = [];
            const connectionManager = {
                portName: scenario === 'wrong-board' ? 'COM7' : 'COM29',
                isConnected: true, daemonProcess: {}, sharedSerial: false,
                isScriptRunning: scenario === 'busy',
                async disconnect() {
                    actions.push('disconnect');
                    this.isConnected = false; this.daemonProcess = null; this.sharedSerial = false;
                },
                async connect(port, baud, options) {
                    assert.strictEqual(options.sharedSerial, true);
                    actions.push('connect:' + port);
                    this.portName = port; this.isConnected = true; this.daemonProcess = {};
                    this.sharedSerial = true;
                },
                async runCodeSilently() { actions.push('pump'); return { stdout: 'trace_pump: started', stderr: '' }; }
            };
            let shared;
            const sandbox = {
                connectionManager, wsQueue: { pending: 0 }, gRemoteDevicePort: 'COM29',
                gDeviceFirmware: 'MicroPython', resolveReplPort: async () => 'COM29',
                samePort: (a, b) => String(a).toLowerCase() === String(b).toLowerCase(),
                redactDevicePort: p => p, context: {}, openDeviceTerminal: async () => actions.push('shell'),
                require: name => name === './disconnectDeviceShell' ? require('../src/disconnectDeviceShell') :
                    { resolveStartDebugTransport: async () => ({ replPort: 'COM29', shared: scenario !== 'dedicated' }) },
                vscode: {
                    workspace: { workspaceFolders: [{}] },
                    window: {
                        showWarningMessage: async () => { actions.push('consent'); return scenario === 'cancel' ? undefined : 'Start Debug'; },
                        showErrorMessage: msg => errors.push(msg)
                    },
                    debug: { startDebugging: async (_, config) => {
                        actions.push('attach:' + config.replPort + ':' + (config.debugPort || 'dedicated'));
                        return scenario !== 'attach-fail';
                    } },
                    commands: { executeCommand: async id => {
                        assert.strictEqual(id, 'micropython-ide.connectSharedSerial');
                        return shared();
                    } }
                }
            };
            shared = vm.runInNewContext('(' + extract('connectSharedSerial', 'confirmSharedSerialReset') + ')', sandbox);
            const start = vm.runInNewContext('(' + extract('startDebug', 'configureNativeDebug') + ')', sandbox);
            await start();
            const expected = {
                idle: ['consent', 'disconnect', 'connect:COM29', 'pump', 'shell', 'attach:COM29:COM29'],
                cancel: ['consent'], 'wrong-board': [], busy: ['consent'],
                'attach-fail': ['consent', 'disconnect', 'connect:COM29', 'pump', 'shell', 'attach:COM29:COM29', 'disconnect'],
                dedicated: ['attach:COM29:dedicated']
            };
            assert.deepStrictEqual(actions, expected[scenario], scenario);
            assert.strictEqual(errors.length, ['wrong-board', 'busy', 'attach-fail'].includes(scenario) ? 1 : 0, scenario);
        }
    });

    test('Shell recovers COM29 after shared debugger reset without bypassing reset confirmation', async () => {
        const extension = source('extension.js');
        const vm = require('vm');
        function extract(name) {
            const prefix = "vscode.commands.registerCommand('micropython-ide." + name + "', ";
            const start = extension.indexOf(prefix);
            const end = extension.indexOf('\n        })', start);
            assert.ok(start >= 0 && end > start);
            return extension.slice(start + prefix.length, end) + '\n        }';
        }
        for (const mode of ['normal', 'recover', 'cancel', 'changed', 'busy', 'reset-error']) {
            const actions = [], errors = [];
            let reset = mode !== 'normal';
            let confirm;
            const sandbox = {
                gRemoteDevicePort: 'COM29', currentRunPolicy: () => ({ shell: true }),
                virtualFiles: require('../src/simulatorFileSession'),
                deviceFileTreeView: undefined,
                samePort: (a, b) => a === b, context: {},
                wsQueue: { pending: mode === 'busy' ? 1 : 0 },
                connectionManager: {
                    isConnected: false, daemonProcess: null,
                    requiresSharedReset: port => reset && port === 'COM29',
                    confirmSharedReset(port) {
                        if (mode === 'reset-error') throw new Error('Not closed');
                        assert.strictEqual(port, 'COM29');
                        reset = false; actions.push('confirm');
                    }
                },
                openDeviceTerminal: async (_, port) => {
                    assert.strictEqual(reset, false);
                    actions.push('open:' + port);
                },
                deviceFileExplorer: { refresh: () => actions.push('refresh') },
                vscode: {
                    window: {
                        showWarningMessage: async () => {
                            actions.push('prompt');
                            if (mode === 'changed') sandbox.gRemoteDevicePort = 'COM7';
                            return mode === 'cancel' ? undefined : 'Board Reset Completed';
                        },
                        showErrorMessage: message => errors.push(message)
                    },
                    commands: { executeCommand: async (_, port) => confirm(port) }
                }
            };
            confirm = vm.runInNewContext('(' + extract('confirmSharedSerialReset') + ')', sandbox);
            const open = vm.runInNewContext('(' + extract('openShell') + ')', sandbox);
            const result = await open();
            const expected = {
                normal: ['open:COM29'], recover: ['prompt', 'confirm', 'open:COM29', 'refresh'],
                cancel: ['prompt'], changed: ['prompt'], busy: [], 'reset-error': ['prompt']
            };
            assert.deepStrictEqual(actions, expected[mode], mode);
            assert.strictEqual(result, ['normal', 'recover'].includes(mode), mode);
        }
    });

    test('native debug preserves original detailed panel beside VS Code with one COM owner', () => {
        const bridge = source('mpyDebugger.js');
        assert.ok(bridge.includes('openDebuggerPanel(context, debugPort, venvPython, true)'));
        assert.ok(bridge.includes('function createNativeDetailPanel(context, port)'));
        assert.ok(bridge.includes('panel = createNativeDetailPanel(context, port)'));
        assert.ok(bridge.includes('vscode.ViewColumn.Beside'));
        assert.ok(bridge.includes('function showDebuggerDetails()'));
        assert.ok(bridge.includes('onDidDispose: session.onDidDispose'));
        assert.ok(bridge.includes('if (nativeOnly) return; // DAP'));
        assert.ok(bridge.includes("nativeEventSink = onEvent"));
        assert.strictEqual((bridge.match(/\bspawn\(pyCmd/g) || []).length, 1);
        assert.ok(bridge.includes("shared ? require('./sharedDebugBridge').createSharedDebugBridge(connection, port) :"));
    });

    test('bridge globals from trace pump are not presented as application globals', () => {
        const globals = parseDebuggerReply(
            "depth=0 globals={'PUMP_PROTOCOL': 5, '_running': True, '_thread': <module '_thread'>}");
        assert.strictEqual(globals.kind, 'globals');
        const result = sanitizeTargetGlobals(globals.values);
        assert.ok(result.diagnostic.includes('trace_pump'));
        assert.deepStrictEqual(result.values.map(x => x.name), ['[unavailable]']);
        const actual = sanitizeTargetGlobals(
            parseDebuggerReply("depth=0 globals={'counter': 9, 'message': 'hi'}").values
        );
        assert.strictEqual(actual.diagnostic, null);
        assert.deepStrictEqual(actual.values.map(x => x.name), ['counter', 'message']);
    });

    test('second location event for same breakpoint does not wipe already received locals', async () => {
        const adapter = new NativeMicroPythonAdapter({}, {
            replPort: 'COM7', debugPort: 'COM5'
        }, 'python');
        const events = [];
        const subscriber = adapter.onDidSendMessage(msg => events.push(msg));
        try {
            adapter._onBridgeEvent({
                evt: 'bp_hit', location: { path: '/project/main.py', line: 7, name: 'main:fxn' },
                localNames: ['count']
            });
            adapter._onBridgeEvent({
                evt: 'reply', text: 'frame=(1,0,0,0) state=[17]'
            });
            assert.deepStrictEqual(adapter.locals.map(v => [v.name, v.value]), [['count', '17']]);
            adapter._onBridgeEvent({
                evt: 'step_line', file: '/project/main.py', line: 7,
                func: 'fxn', localNames: ['count']
            });
            assert.strictEqual(adapter.paused, true);
            assert.deepStrictEqual(adapter.locals.map(v => [v.name, v.value]), [['count', '17']]);
            assert.strictEqual(events.filter(e => e.event === 'stopped').length, 1);

            adapter._onBridgeEvent({
                evt: 'reply',
                text: "depth=0 globals={'PUMP_PROTOCOL': 5, '_running': True, '_thread': 1}"
            });
            assert.strictEqual(adapter.globals[0].name, '[unavailable]');
            assert.ok(events.some(e => e.event === 'output' &&
                String(e.body.output).includes('trace_pump')));
            const request = {
                type: 'request', seq: 9, command: 'scopes', arguments: { frameId: 2 }
            };
            await adapter.handleMessage(request);
            const response = events.find(e => e.request_seq === 9);
            assert.deepStrictEqual(response.body.scopes, []);
        } finally {
            subscriber.dispose();
            adapter.dispose();
        }
    });

    test('native debugger attach must not run user code or alter boot.py', () => {
        const bridge = source('mpyDebugger.js');
        const native = source('nativeDebugger.js');
        assert.ok(!bridge.includes('uploadDebuggerFiles('));
        assert.ok(!bridge.includes('verifyUploadedPumpFile('));
        assert.ok(!native.includes('connectionManager.runInTerminal('));
        assert.ok(native.includes('Attach does not automatically execute main.py'));
        const start = native.indexOf("case 'attach':");
        const idle = native.indexOf("await require('./stopExecution').ensureStopped",start);
        const attach = native.indexOf('connectNativeDebugger(this.context',start);
        assert.ok(start >= 0 && idle > start && attach > idle);
        const legacy = bridge.indexOf('async function startDebugger');
        assert.ok(bridge.indexOf("await require('./stopExecution').ensureStopped(replPort)",legacy) <
            bridge.indexOf('openDebuggerPanel(context, portInput.trim()',legacy));
    });
});
