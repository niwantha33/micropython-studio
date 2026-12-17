'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chooseDebugAdapter, findDebugConfigPath, findPotentialDebugPorts, validateDebugPort, adapterFingerprint, classifyAdapter } = require('../src/debugAdapterConfig');
const { getConfigValue } = require('../src/commonFxn');

suite('MicroPython debugger adapter selection and persistence', () => {
    let root, cfg, code;
    const dualCdc = [
        { port: 'COM5', vidpid: '2E8A:0005', serial: 'board-1' }, // REPL
        { port: 'COM13', vidpid: '2E8A:0005', serial: 'board-1' } // debugger
    ];

    setup(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-debug-adapter-'));
        code = path.join(root, 'main', 'src');
        cfg = path.join(root, 'device.cfg');
        fs.mkdirSync(code, { recursive: true });
        fs.writeFileSync(cfg, '[device]\nport = "COM5"\ndeviceId = "2E8A:0005"\n', 'utf8');
    });

    teardown(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    test('possible dual CDC detection requires matching board serial AND VID:PID', () => {
        assert.deepStrictEqual(findPotentialDebugPorts('COM5', dualCdc), [dualCdc[1]]);
        assert.deepStrictEqual(findPotentialDebugPorts('COM5', [
            dualCdc[0], { port: 'COM13', serial: 'different-board', vidpid: '2E8A:0005' }
        ]), []);
        assert.deepStrictEqual(findPotentialDebugPorts('COM5', [
            { port: 'COM5', serial: 'None', vidpid: '2E8A:0005' },
            { port: 'COM13', serial: 'None', vidpid: '2E8A:0005' }
        ]), []);
        assert.deepStrictEqual(findPotentialDebugPorts('COM5', [
            dualCdc[0], { port: 'COM13', serial: 'board-1', vidpid: '0000:0000' }
        ]), []);
    });

    test('selects dedicated CDC, shows icons, and only updates [debug] in exact project file', async () => {
        const chosen = await chooseDebugAdapter(cfg, 'COM5', {
            devices: dualCdc,
            showWarningMessage: async (_m,_o,button)=>button,
            showQuickPick: async (items, config) => {
                assert.ok(config.placeHolder.includes('COM5'));
                assert.ok(items.every(item => item.manual || item.port !== 'COM5'));
                const debug = items.find(item => item.port === 'COM13');
                assert.ok(debug.label.includes('$(debug-alt)'));
                return debug;
            }
        });
        assert.strictEqual(chosen, 'COM13');
        assert.strictEqual(await getConfigValue(cfg, 'debug', 'adapter_port'), 'COM13');
        assert.strictEqual(await getConfigValue(cfg, 'device', 'port'), 'COM5');
        assert.strictEqual(await findDebugConfigPath({ uri: { fsPath: code } }), cfg);
    });

    test('reuses saved debugger on subsequent runs, with no prompt or REPL change', async () => {
        fs.appendFileSync(cfg, '[debug]\nadapter_port = "com13"\nadapter_fingerprint = "'+adapterFingerprint(dualCdc[1])+'"\n');
        const picked = await chooseDebugAdapter(cfg, 'COM5', {
            devices: dualCdc,
            showWarningMessage: async (_m,_o,button)=>button,
            showQuickPick: () => { throw new Error('should not prompt'); }
        });
        assert.strictEqual(picked, 'COM13');
        assert.strictEqual(await getConfigValue(cfg, 'debug', 'adapter_port'), 'COM13');
        assert.strictEqual(await getConfigValue(cfg, 'device', 'port'), 'COM5');
    });

    test('missing saved CDC prompts rather than silently substituting another port', async () => {
        fs.appendFileSync(cfg, '[debug]\nadapter_port = "COM13"\n');
        const picked = await chooseDebugAdapter(cfg, 'COM5', {
            devices: [{ port: 'COM7', vidpid: '2E8A:0005' }, dualCdc[0]],
            showQuickPick: async items => {
                assert.ok(items.some(i => i.port === 'COM7'));
                assert.ok(items.some(i => i.port === 'COM13' && i.label.includes('$(warning)')));
                return undefined; // cancelled
            }
        });
        assert.strictEqual(picked, null);
        assert.strictEqual(await getConfigValue(cfg, 'debug', 'adapter_port'), 'COM13');
    });

    test('saved debugger missing while only REPL remains still asks the user', async () => {
        fs.appendFileSync(cfg, '[debug]\nadapter_port = "COM13"\n');
        let asked = false;
        const result = await chooseDebugAdapter(cfg, 'COM5', {
            devices: [dualCdc[0]],
            showQuickPick: async items => {
                asked = true;
                assert.ok(items.some(i => i.port === 'COM13'));
                return undefined;
            }
        });
        assert.strictEqual(asked, true);
        assert.strictEqual(result, null);
        assert.strictEqual(await getConfigValue(cfg, 'debug', 'adapter_port'), 'COM13');
    });

    test('manual adapter entry validates against REPL and persists selection', async () => {
        const selected = await chooseDebugAdapter(cfg, 'COM5', {
            devices: [...dualCdc,{port:'COM8',vidpid:'0000:0000'}],
            showWarningMessage: async (_m,_o,button)=>button,
            showQuickPick: async items => items.find(i => i.manual),
            showInputBox: async opts => {
                assert.ok(opts.validateInput('com5'));
                assert.strictEqual(opts.validateInput('COM8'), null);
                return 'COM8';
            }
        });
        assert.strictEqual(selected, 'COM8');
        assert.strictEqual(await getConfigValue(cfg, 'debug', 'adapter_port'), 'COM8');
        assert.strictEqual(await getConfigValue(cfg, 'device', 'port'), 'COM5');
    });

    test('launch.json port is saved, but never allowed to alias REPL', async () => {
        assert.ok(validateDebugPort('COM5', 'com5'));
        assert.ok(validateDebugPort('ws:10.0.0.1,password', 'COM5'));
        assert.ok(validateDebugPort('COM3\nINJECT', 'COM5'));
        await assert.rejects(
            chooseDebugAdapter(cfg, 'COM5', { requestedPort: 'COM5', devices: dualCdc }),
            error => error.message === validateDebugPort('COM5', 'com5') && /Shell port.*other USB port/.test(error.message)
        );
        assert.strictEqual(await getConfigValue(cfg, 'debug', 'adapter_port'), null);
        const selected = await chooseDebugAdapter(cfg, 'COM5', {
            requestedPort: 'COM14', devices: [...dualCdc,{port:'COM14',vidpid:'10C4:EA60',serial:'adapter-14'}],
            showWarningMessage: async (_m,_o,button)=>button,
            showQuickPick: () => { throw new Error('explicit port should not prompt'); }
        });
        assert.strictEqual(selected, 'COM14');
        assert.strictEqual(await getConfigValue(cfg, 'debug', 'adapter_port'), 'COM14');
    });

    test('no detected ports can be configured manually without guessing', async () => {
        const selected = await chooseDebugAdapter(cfg, 'COM5', {
            devices: [], inventoryAvailable:false,
            showWarningMessage: async (_m,_o,button)=>button,
            showQuickPick: async items => {
                assert.strictEqual(items.length, 1);
                return items[0];
            },
            showInputBox: async () => '/dev/ttyACM1'
        });
        assert.strictEqual(selected, '/dev/ttyACM1');
        assert.strictEqual(await getConfigValue(cfg, 'debug', 'adapter_port'), '/dev/ttyACM1');
    });

    test('migrates a previously saved native adapter only after valid reuse', async () => {
        fs.appendFileSync(cfg, '[debug]\nport = "COM13"\n');
        const result = await chooseDebugAdapter(cfg, 'COM5', {
            devices: dualCdc,
            showWarningMessage: async (_m,_o,button)=>button,
            showQuickPick: async items => items.find(i=>i.port==='COM13')
        });
        assert.strictEqual(result, 'COM13');
        assert.strictEqual(await getConfigValue(cfg, 'debug', 'adapter_port'), 'COM13');
        assert.strictEqual(await getConfigValue(cfg, 'debug', 'port'), 'COM13');
    });

    test('C3 saved and explicit dedicated COM are never reused without confirmation', async () => {
        const { isEsp32C3Board } = require('../src/debugAdapterConfig');
        for (const board of ['ESP32-C3', 'ESP32C3 module', 'ESP32_GENERIC_C3']) assert.ok(isEsp32C3Board(board));
        for (const board of ['ESP32-S3', 'Pico 2 W', 'ESP32']) assert.ok(!isEsp32C3Board(board));
        fs.writeFileSync(cfg, '[device]\nport = "COM29"\nmcu = ESP32-C3\n[debug]\nadapter_port = "COM31"\n');
        let warnings = 0;
        for (const requestedPort of ['', 'COM31']) {
            const selected = await chooseDebugAdapter(cfg, 'COM29', {
                requestedPort, devices: [{port: 'COM29'}, {port: 'COM31'}],
                showWarningMessage: async (message, options) => {
                    warnings++;
                    assert.strictEqual(message, 'ESP32-C3: use one USB port.');
                    assert.strictEqual(options.modal, true);
                    assert.ok(options.detail.includes('[2] Disconnect Device Shell'));
                    assert.ok(options.detail.includes('[3] Click Connect Shared Serial Debugger'));
                    assert.ok(options.detail.includes('[4] Use the same port: COM29.'));
                    assert.ok(options.detail.includes('Diagnostic-only firmware'));
                    return undefined;
                },
                showQuickPick: () => { throw new Error('must not pick before consent'); }
            });
            assert.strictEqual(selected, null);
        }
        assert.strictEqual(warnings, 2);
        assert.strictEqual(await getConfigValue(cfg, 'debug', 'adapter_port'), 'COM31');
        assert.strictEqual(await getConfigValue(cfg, 'device', 'port'), 'COM29');
        const selected = await chooseDebugAdapter(cfg, 'COM29', {
            requestedPort: 'COM31', devices:[{port:'COM29'},{port:'COM31'}],
            showWarningMessage: async (_m, _o, button) => button
        });
        assert.strictEqual(selected, 'COM31');
    });

    test('Bluetooth and virtual ports are excluded, absent explicit COM is rejected',async()=>{
        const devices=[...dualCdc,{port:'COM3',vidpid:'0000:0000',desc:'com0com virtual serial'},
            {port:'COM10',vidpid:'0000:0000',hwid:'BTHENUM'}];
        assert.strictEqual(classifyAdapter(devices[2]),'excluded');
        assert.strictEqual(classifyAdapter(devices[3]),'excluded');
        await assert.rejects(chooseDebugAdapter(cfg,'COM5',{devices,requestedPort:'COM3'}),/Bluetooth\/virtual/);
        await assert.rejects(chooseDebugAdapter(cfg,'COM5',{devices,requestedPort:'COM99'}),/not currently detected/);
        await chooseDebugAdapter(cfg,'COM5',{devices,showQuickPick:async items=>{
            assert.ok(!items.some(i=>['COM3','COM10'].includes(i.port)));return null;
        }});
    });
    test('reused COM with changed USB identity requires new consent; cancellation preserves prior pin',async()=>{
        const pinned=adapterFingerprint(dualCdc[1]);
        fs.appendFileSync(cfg,'[debug]\nadapter_port = "COM13"\nadapter_fingerprint = "'+pinned+'"\n');
        const devices=[dualCdc[0],{...dualCdc[1],serial:'other-board'}];
        let asked=false;
        const result=await chooseDebugAdapter(cfg,'COM5',{devices,
            showQuickPick:async items=>items.find(i=>i.port==='COM13'),
            showWarningMessage:async message=>{asked=true;assert.match(message,/identity has changed/i);return undefined;}});
        assert.ok(asked);assert.strictEqual(result,null);
        assert.strictEqual(await getConfigValue(cfg,'debug','adapter_fingerprint'),pinned);
    });
    test('empty successful scan does not silently reuse saved port',async()=>{
        fs.appendFileSync(cfg,'[debug]\nadapter_port = "COM13"\n');
        await assert.rejects(chooseDebugAdapter(cfg,'COM5',{devices:[],requestedPort:'COM13'}),/not currently detected/);
    });
    test('native debugger and legacy path use the shared saved adapter', async () => {
        const { resolveDebugPort } = require('../src/debugProjectConfig');
        fs.appendFileSync(cfg, '[debug]\nadapter_port = "COM13"\nadapter_fingerprint = "'+adapterFingerprint(dualCdc[1])+'"\n');
        const selected = await resolveDebugPort({ uri: { fsPath: code } }, 'COM5', '', false, {
            devices: dualCdc,
            showWarningMessage: async (_m,_o,button)=>button,
            showQuickPick: () => { throw new Error('confirmed adapter must not prompt'); }
        });
        assert.strictEqual(selected, 'COM13');
    });
});


suite('DBG-01–07 passive debug port configuration', () => {
    const { configureDebugPort, readDebugPortSelection, configurationItems } = require('../src/debugPortConfiguration');
    const { resolveStartDebugTransport } = require('../src/debugProjectConfig');
    let root, cfg, folder;
    const devices = [
        { port: 'COM29', vidpid: '303A:1001', serial: 'c3-board' },
        { port: 'COM31', vidpid: '10C4:EA60', serial: 'debug-adapter' },
        { port: 'COM3', desc: 'Bluetooth', vidpid: '0000:0000' }
    ];
    const scan = async () => ({ available: true, devices });
    setup(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-dbg-config-'));
        cfg = path.join(root, 'device.cfg');
        folder = { uri: { fsPath: root } };
        fs.writeFileSync(cfg, '[device]\nport = COM29\nmcu = ESP32-C3\ndeviceId = 303a:1001\n[debug]\nadapter_port = COM7\n', 'utf8');
    });
    teardown(() => fs.rmSync(root, { recursive: true, force: true }));

    test('DBG-01/03/04 native C3 picker directly lists the same COM and saves shared selection', async () => {
        assert.deepStrictEqual(await resolveStartDebugTransport(folder, 'COM7'), { replPort: 'COM29', shared: true });
        const selected = await configureDebugPort(cfg, 'COM29', {
            scan, showQuickPick: async items => {
                assert.ok(!items.some(i => i.port === 'COM3'));
                assert.ok(items.some(i => i.port === 'COM31'));
                return items.find(i => i.port === 'COM29');
            }
        });
        assert.strictEqual(selected, 'COM29');
        assert.strictEqual(await getConfigValue(cfg, 'debug', 'adapter_port'), 'COM29');
        assert.strictEqual(await getConfigValue(cfg, 'debug', 'adapter_mode'), 'shared');
        assert.strictEqual(await getConfigValue(cfg, 'device', 'port'), 'COM29');
    });

    test('DBG-02 manual offline COM is stored, never silently substituted or certified', async () => {
        const result = await configureDebugPort(cfg, 'COM29', {
            scan, showQuickPick: async items => items.find(i => i.manual),
            showInputBox: async options => {
                assert.strictEqual(options.validateInput(' com99 '), null);
                assert.ok(options.validateInput('COM99\nINJECT'));
                return ' com99 ';
            }
        });
        assert.strictEqual(result, 'COM99');
        assert.strictEqual(await getConfigValue(cfg, 'debug', 'adapter_port'), 'COM99');
        assert.strictEqual(await getConfigValue(cfg, 'debug', 'adapter_mode'), 'dedicated');
        assert.deepStrictEqual(await resolveStartDebugTransport(folder, 'COM7'), { replPort: 'COM29', shared: false });
        await assert.rejects(chooseDebugAdapter(cfg, 'COM29', { devices }), /not currently detected/);
    });

    test('DBG-03/05 explicit dedicated C3 selection is honored but still requires identity confirmation', async () => {
        await configureDebugPort(cfg, 'COM29', {
            scan, showQuickPick: async items => items.find(i => i.port === 'COM31')
        });
        assert.deepStrictEqual(await resolveStartDebugTransport(folder, 'COM7'), { replPort: 'COM29', shared: false });
        let confirmations = 0;
        const cancelled = await chooseDebugAdapter(cfg, 'COM29', { devices,
            showWarningMessage: async () => { confirmations++; return undefined; },
            showQuickPick: () => { throw Error('Configured port must be used'); }
        });
        assert.strictEqual(cancelled, null);
        assert.strictEqual(confirmations, 1);
        const selected = await chooseDebugAdapter(cfg, 'COM29', { devices,
            showWarningMessage: async (_m, _o, button) => button
        });
        assert.strictEqual(selected, 'COM31');
        assert.strictEqual(await getConfigValue(cfg, 'debug', 'adapter_fingerprint'), adapterFingerprint(devices[1]));
    });

    test('DBG-04/07 cancellation, invalid manual entries and changed context preserve configuration', async () => {
        const before = fs.readFileSync(cfg, 'utf8');
        assert.strictEqual(await configureDebugPort(cfg, 'COM29', { scan, showQuickPick: async () => undefined }), null);
        assert.strictEqual(await configureDebugPort(cfg, 'COM29', {
            scan, showQuickPick: async items => items.find(i => i.manual), showInputBox: async () => undefined
        }), null);
        await assert.rejects(configureDebugPort(cfg, 'COM29', {
            scan, showQuickPick: async items => items.find(i => i.manual), showInputBox: async () => 'COM3'
        }), /Bluetooth\/virtual/);
        await assert.rejects(configureDebugPort(cfg, 'COM29', {
            scan, showQuickPick: async items => items.find(i => i.port === 'COM31'), canSave: () => false
        }), /Project or debug session changed/);
        assert.strictEqual(fs.readFileSync(cfg, 'utf8'), before);
    });

    test('DBG-06 refreshed inventory adds/removes ports without replacing saved selection', async () => {
        await configureDebugPort(cfg, 'COM29', { scan, showQuickPick: async items => items.find(i => i.port === 'COM31') });
        const selection = await readDebugPortSelection(cfg, 'COM29');
        const unplugged = configurationItems({ available: true, devices: [devices[0]] }, 'COM29', selection);
        assert.ok(unplugged.some(i => i.port === 'COM31' && /not detected/.test(i.description)));
        const plugged = configurationItems({ available: true, devices: [...devices, { port: 'COM41' }] }, 'COM29', selection);
        assert.ok(plugged.some(i => i.port === 'COM41'));
        assert.ok(plugged.some(i => i.port === 'COM31' && i.description === 'Currently selected'));
        assert.strictEqual(await getConfigValue(cfg, 'debug', 'adapter_port'), 'COM31');
    });

    test('DBG-07 Pico dedicated mode cannot alias the Shell port', async () => {
        fs.writeFileSync(cfg, '[device]\nport = COM7\nmcu = Pico 2 W\n');
        const result = await configureDebugPort(cfg, 'COM7', {
            scan, showQuickPick: async items => {
                assert.ok(!items.some(i => i.port === 'COM7'));
                return items.find(i => i.manual);
            },
            showInputBox: async options => {
                assert.ok(options.validateInput('COM7'));
                return 'COM5';
            }
        });
        assert.strictEqual(result, 'COM5');
        assert.deepStrictEqual(await resolveStartDebugTransport(folder, 'COM29'), { replPort: 'COM7', shared: false });
        assert.strictEqual(await getConfigValue(cfg, 'device', 'port'), 'COM7');
    });
});


suite('DBG-06 live refresh lifecycle', () => {
    test('open picker refreshes actual items, preserves keyboard selection and stops after hide', async () => {
        const vm = require('vm');
        const timers = new Set();
        let accept, hide, disposed = false;
        const picker = {
            items: [], activeItems: [], selectedItems: [],
            onDidAccept(fn) { accept = fn; return { dispose() {} }; },
            onDidHide(fn) { hide = fn; return { dispose() {} }; },
            show() {}, dispose() { disposed = true; }
        };
        const module = { exports: {} };
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/debugPortConfiguration.js'), 'utf8'), {
            module, exports: module.exports,
            require: name => name === 'vscode' ? { window: { createQuickPick: () => picker } } :
                require('../src/' + name.slice(2)),
            setTimeout(fn) { timers.add(fn); return fn; },
            clearTimeout(fn) { timers.delete(fn); }
        });
        const { livePicker } = module.exports;
        const initial = { available: true, devices: [{ port: 'COM29' }, { port: 'COM31' }] };
        const changed = { available: true, devices: [{ port: 'COM29' }, { port: 'COM41' }] };
        const selection = { c3: true, shared: true, port: 'COM29' };
        let scans = 0;
        const result = livePicker(async () => { scans++; return changed; }, initial, 'COM29', selection);
        assert.strictEqual(picker.activeItems[0].port, 'COM29');
        assert.ok(picker.items.some(i => i.port === 'COM31'));
        const tick = [...timers][0];
        timers.delete(tick);
        await tick();
        assert.strictEqual(scans, 1);
        assert.ok(!picker.items.some(i => i.port === 'COM31'));
        assert.ok(picker.items.some(i => i.port === 'COM41'));
        assert.strictEqual(picker.activeItems[0].port, 'COM29');
        hide();
        assert.strictEqual(await result, undefined);
        assert.strictEqual(disposed, true);
        assert.strictEqual(timers.size, 0);
        assert.strictEqual(typeof accept, 'function');
    });

    test('a slow stale USB scan cannot overwrite a newly selected status bar port', async () => {
        const vm = require('vm');
        const source = fs.readFileSync(path.join(__dirname, '../src/extension.js'), 'utf8');
        const start = source.indexOf('async function updateDebugAdapterStatusBar()');
        const end = source.indexOf('/** Suggest a possible dual CDC', start);
        assert.ok(start >= 0 && end > start);
        const item = { text: '' };
        let port = 'COM29', resolveOld, resolveNew;
        const old = new Promise(resolve => { resolveOld = resolve; });
        const next = new Promise(resolve => { resolveNew = resolve; });
        let count = 0;
        const sandbox = {
            debugAdapterStatusBarItem: item, debugAdapterStatusGeneration: 0,
            connectionManager: { sharedSerial: false, isConnected: false },
            getActiveDeviceConfigPath: async () => 'device.cfg',
            getConfigValue: async () => port,
            gRemoteDevicePort: 'COM29',
            readDebugPortSelection: async () => ({ shared: true, port }),
            discoverDebugAdapters: () => ++count === 1 ? old : next,
            samePort: (a, b) => a === b, classifyAdapter: row => row ? 'usb' : 'missing',
            adapterFingerprint: () => ''
        };
        const update = vm.runInNewContext(source.slice(start, end) + '\nupdateDebugAdapterStatusBar;', sandbox);
        const first = update();
        while (count < 1) await Promise.resolve();
        port = 'COM41';
        const second = update();
        while (count < 2) await Promise.resolve();
        resolveNew({ available: true, devices: [{ port: 'COM41' }] });
        await second;
        resolveOld({ available: true, devices: [] });
        await first;
        assert.strictEqual(item.text, '$(debug-alt) Shared: COM41');
    });
});
