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
