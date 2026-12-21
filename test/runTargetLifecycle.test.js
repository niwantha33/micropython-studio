'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '../src/extension.js'), 'utf8');

suite('Run target selection and extension shutdown', () => {
    test('opening, highlighting and cancelling the picker retain MCU until accepted', () => {
        let command, accepted, hidden;
        const picker = {
            selectedItems: [],
            onDidAccept(fn) { accepted = fn; },
            onDidHide(fn) { hidden = fn; },
            hide() { hidden(); }, dispose() {}, show() {}
        };
        const state = {
            currentTarget: 'MCU', context: { subscriptions: [] }, console: { log() {} },
            updateRunTargetButton() {},
            currentRunPolicy: () => ({run:true, host:true}),
            vscode: {
                commands: { registerCommand(id, fn) { command = fn; } },
                window: { createQuickPick() { return picker; } }
            }
        };
        const start = source.indexOf('    // Choose Run Target (Host / MCU)');
        const end = source.indexOf('\n    );', start) + '\n    );'.length;
        assert.ok(start > 0 && end > start);
        vm.runInNewContext(source.slice(start, end), state);
        command();
        assert.strictEqual(picker.activeItems[0].target, 'MCU');
        picker.selectedItems = [picker.items[0]];
        assert.strictEqual(state.currentTarget, 'MCU');
        hidden();
        assert.strictEqual(state.currentTarget, 'MCU');
        command();
        accepted();
        assert.strictEqual(state.currentTarget, 'Host');
    });

    test('run mode follows device capabilities and never mounts a shared serial port', () => {
        const {runTargetPolicy, effectiveTarget} = require('../src/runTargetPolicy');
        const usb = runTargetPolicy({port:'COM29',firmware:'MicroPython',codeDir:'/project/main'});
        assert.ok(usb.run && usb.shell && usb.host && usb.direct);
        const shared = runTargetPolicy({port:'COM29',firmware:'MicroPython',codeDir:'/project/main',shared:true});
        assert.ok(shared.run && shared.shell && shared.direct);
        assert.strictEqual(shared.host,false);
        assert.strictEqual(effectiveTarget('Host',shared),'MCU');
        const wifi=runTargetPolicy({port:'ws:192.0.2.1,fixture',firmware:'MicroPython'});
        assert.ok(wifi.run && wifi.shell);
        assert.ok(!wifi.host && !wifi.direct);
        const sim=runTargetPolicy({port:'tcp:localhost:1234',firmware:'MicroPython'});
        assert.ok(sim.run && !sim.shell && !sim.direct);
        const studioSim=runTargetPolicy({port:'tcp:127.0.0.1:4444',firmware:'MicroPython',codeDir:'C:\\'});
        assert.ok(studioSim.run && studioSim.shell && studioSim.direct && !studioSim.host);
        const cp=runTargetPolicy({port:'COM7',firmware:'CircuitPython'});
        assert.ok(cp.run && !cp.shell && !cp.host && !cp.direct);
        assert.ok(!runTargetPolicy({port:'NOT_SET'}).run);
        assert.ok(source.includes("let currentTarget = 'MCU'"));
        assert.ok(source.includes("await openDeviceTerminal(context, runPort);"));
        assert.ok(source.includes("'Run MCU Script', true, runPort"));
    });

    test('deactivation waits for the serial daemon to exit before disposing output', async () => {
        const calls = [];
        let release;
        const state = {
            console: { log() {} }, gMpremoteTerminal: null,
            connectionManager: { disconnect() {
                calls.push('disconnect');
                return new Promise(resolve => { release = resolve; });
            } },
            require(name) {
                if (name === './simulator') return { stopSimulator() {} };
                if (name === './wirelessCredentials') return { clearBindings() { calls.push('revoke credentials'); } };
                return { disposeStudioOutputChannel() { calls.push('dispose output'); } };
            }
        };
        const start = source.indexOf('async function deactivate()');
        assert.ok(start > 0);
        vm.runInNewContext(source.slice(start, source.indexOf('\nmodule.exports', start)), state);
        const shutdown = state.deactivate();
        assert.deepStrictEqual(calls, ['revoke credentials', 'disconnect']);
        release();
        await shutdown;
        assert.deepStrictEqual(calls, ['revoke credentials', 'disconnect', 'dispose output']);
    });

    test('Python breakpoint gutters are declared independently of Python extensions', () => {
        const manifest = require('../package.json');
        assert.ok(manifest.contributes.breakpoints.some(item => item.language === 'python'));
    });
});
