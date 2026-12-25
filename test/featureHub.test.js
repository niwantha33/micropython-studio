'use strict';

const assert = require('assert');
const pkg = require('../package.json');
const { groups, contextual, buildCatalog, quickCatalog, isFullToolbar } = require('../src/featureMenuModel');

suite('UI01/UI02 Studio feature hub', () => {
    const entries = buildCatalog(pkg.contributes.commands);
    test('covers each contributed command exactly once under meaningful headings', () => {
        assert.strictEqual(entries.length, pkg.contributes.commands.length);
        assert.strictEqual(new Set(entries.map(entry => entry.id)).size, entries.length);
        assert.ok(groups['Files & Sync'].includes('manageDeviceBackups'));
        assert.ok(groups['Tools & Analysis'].includes('checkPythonSyntax'));
        assert.ok(groups['AI & Help'].includes('openStudioHelp'));
        assert.ok(groups['Run & Simulation'].includes('openSimulatorBoard'));
        assert.ok(entries.some(entry => entry.id === 'openSimulatorBoard' && entry.target === 'micropython-ide.openSimulatorBoard'));
        for (const id of ['connectSharedSerial', 'disconnectSharedSerial', 'confirmSharedSerialReset']) {
            assert.ok(groups['Debug & Runtime'].includes(id));
            assert.ok(entries.some(entry => entry.id === id && entry.target === 'micropython-ide.' + id));
        }
        assert.throws(() => buildCatalog(pkg.contributes.commands.slice(1)), /catalog/);
        assert.throws(() => buildCatalog([...pkg.contributes.commands, { command: 'micropython-ide.unmapped' }]), /cover/);
    });
    test('context-dependent commands lead to the correct view instead of invoking without arguments', () => {
        const byId = new Map(entries.map(entry => [entry.id, entry]));
        assert.strictEqual(byId.get('deleteDeviceFile').target, 'micropython-ide.openFileManager');
        assert.strictEqual(byId.get('uploadFolderToDevice').target, 'workbench.view.explorer');
        assert.strictEqual(byId.get('openMcuRuntimeTool').target, 'workbench.view.debug');
        for (const id of Object.keys(contextual)) assert.ok(byId.get(id).scope);
        assert.strictEqual(byId.get('compareFileWithMcu').target, 'micropython-ide.compareFileWithMcu');
    });
    test('quick actions and native title toolbar reference contributed commands', () => {
        const quick = quickCatalog(entries);
        assert.strictEqual(new Set(quick.map(entry => entry.id)).size, quick.length);
        assert.ok(quick.every(entry => !entry.scope && entry.quickIcon));
        for (const id of ['openFileManager', 'quickRun', 'startDebug', 'stopRun', 'searchStudioFeatures']) {
            assert.ok(quick.some(entry => entry.id === id));
            assert.ok(pkg.contributes.menus['view/title'].some(menu =>
                menu.command === 'micropython-ide.' + id && menu.when === 'view == micropython-ide-quick-actions'));
        }
        assert.ok(pkg.contributes.views['micropython-ide-launch'].some(view => view.id === 'micropython-ide-quick-actions'));
    });
    test('compact default and full legacy toolbar selection are explicit', () => {
        const mode = pkg.contributes.configuration.properties['micropython-ide.quickToolbarMode'];
        assert.strictEqual(mode.default, 'compact');
        assert.ok(!isFullToolbar('compact'));
        assert.ok(isFullToolbar('full'));
        assert.ok(!isFullToolbar(undefined));
    });
});

suite('Guided Studio actions', () => {
    const { unavailable } = require('../src/studioActions');
    const { runTargetPolicy } = require('../src/runTargetPolicy');
    const usb = runTargetPolicy({port:'COM29'});
    test('all shortcuts have user-facing hints and direct command routes', () => {
        const actions = quickCatalog(buildCatalog(pkg.contributes.commands));
        for (const id of ['installPackage','hardResetDevice','configureDebugAdapter','openFileManager',
            'openShell','quickRun','startDebug','stopRun','flashFirmware','showDeviceConnectionStatus']) {
            const item = actions.find(entry => entry.id === id);
            assert.strictEqual(item.target, 'micropython-ide.' + id);
            assert.ok(item.hint.length > 20);
        }
    });
    test('USB-only actions explain unavailable transports', () => {
        for (const port of [null, 'NOT_SET', 'tcp:localhost:1234', 'ws:host,password']) {
            for (const id of ['startDebug','stopRun','configureDebugAdapter']) {
                assert.match(unavailable(id, runTargetPolicy({port}), {}), /USB/);
            }
        }
    });
    test('busy boards block new runs and installs but allow Stop during execution', () => {
        for (const state of ['running','busy','suspended','transition','debug']) {
            for (const id of ['quickRun','hardResetDevice','installPackage']) {
                assert.ok(unavailable(id, usb, {state}));
                assert.strictEqual(unavailable(id, usb, {state:'connected'}), '');
            }
        }
        assert.strictEqual(unavailable('stopRun', usb, {state:'running'}), '');
    });
});

suite('Quick Actions live view', () => {
    test('a disabled button explains why, then restores its command on refresh', () => {
        const fs = require('fs');
        const vm = require('vm');
        const providers = {};
        let changes = 0;
        const commands = new Map();
        const vscode = {
            EventEmitter: class { fire() { changes++; } },
            TreeItem: class {}, ThemeIcon: class {}, TreeItemCollapsibleState: {None:0},
            window: { registerTreeDataProvider(id, provider) { providers[id] = provider; } },
            commands: { registerCommand(id, handler) { commands.set(id, handler); } }
        };
        const mod = {exports:{}};
        vm.runInNewContext(fs.readFileSync(require.resolve('../src/featureMenu'), 'utf8'), {
            module:mod, require: name => name === 'vscode' ? vscode :
                name === '../package.json' ? pkg : require('../src/featureMenuModel')
        });
        let reason = 'Select a board first.';
        const refresh = mod.exports.registerFeatureMenu({subscriptions:[]}, () => ({reason}));
        assert.equal(typeof commands.get('micropython-ide.searchStudioFeatures'), 'function');
        const view = providers['micropython-ide-quick-actions'];
        const run = view.getChildren().find(item => item.id === 'quickRun');
        assert.strictEqual(view.getTreeItem(run).command, undefined);
        assert.strictEqual(view.getTreeItem(run).tooltip, reason);
        reason = '';
        refresh();
        assert.strictEqual(changes, 1);
        assert.strictEqual(view.getTreeItem(run).command.command, 'micropython-ide.quickRun');
    });
});
