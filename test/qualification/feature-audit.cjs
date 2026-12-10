'use strict';
// Developer-only deterministic inventory audit; no extension activation or MCU I/O.
const fs = require('fs');
const path = require('path');
const { buildCatalog, quickCatalog, prefix } = require('../../src/featureMenuModel');
const ROOT = path.resolve(__dirname, '../..');

function audit(manifest, registry, inventory, sourceFiles) {
    const errors = [];
    const commands = manifest.contributes.commands;
    const ids = commands.map(c => c.command);
    const known = new Set(ids);
    if (known.size !== ids.length) errors.push('Duplicate manifest command');
    let entries = [], quick = [];
    try { entries = buildCatalog(commands); quick = quickCatalog(entries); }
    catch (error) { errors.push(error.message); }
    const views = new Set(Object.values(manifest.contributes.views).flat().map(view => view.id));
    const routes = new Map(entries.map(entry => [prefix + entry.id, entry]));
    const references = new Map(ids.map(id => [id, []]));
    function reference(id, origin) {
        if (!known.has(id)) { errors.push('Unknown command ' + id + ' in ' + origin); return; }
        references.get(id).push(origin);
    }
    for (const [menu, items] of Object.entries(manifest.contributes.menus || {})) {
        for (const item of items) {
            if (item.command) reference(item.command, menu);
            for (const match of (item.when || '').matchAll(/\bview\s*==\s*([\w.-]+)/g)) {
                if (!views.has(match[1])) errors.push('Unknown view ' + match[1] + ' in ' + menu);
            }
        }
    }
    for (const item of manifest.contributes.viewsWelcome || []) {
        if (!views.has(item.view)) errors.push('Unknown welcome view ' + item.view);
        for (const match of item.contents.matchAll(/\(command:([\w.-]+)(?:\?[^)]*)?\)/g)) reference(match[1], 'welcome:' + item.view);
    }
    for (const entry of entries) {
        if (entry.target.startsWith(prefix) && !known.has(entry.target)) errors.push('Unknown catalog route ' + entry.target);
    }
    if (new Set(quick.map(item => item.id)).size !== quick.length) errors.push('Duplicate quick action');
    for (const item of quick) if (item.scope) errors.push('Context-only action in quick toolbar: ' + item.id);
    const featureIds = registry.features.map(feature => feature.id);
    if (new Set(featureIds).size !== featureIds.length) errors.push('Duplicate feature registry ID');
    for (const [field, pattern] of [['js', /\.test\.js$/], ['python', /^test_.*\.py$/]]) {
        const expected = new Set(inventory.filter(name => pattern.test(name)));
        const mapped = new Set(registry.features.flatMap(feature => feature[field]));
        for (const name of expected) if (!mapped.has(name)) errors.push('Unmapped test ' + name);
        for (const name of mapped) if (!expected.has(name)) errors.push('Missing test ' + name);
    }
    for (const feature of registry.features) {
        for (const name of feature.paths) if (!sourceFiles.has(name)) errors.push('Missing feature source ' + name);
    }
    return {
        schema: 1, status: errors.length ? 'FAIL' : 'PASS', errors,
        command_count: ids.length, quick_action_count: quick.length,
        feature_count: registry.features.length,
        test_suite_count: inventory.filter(name => /\.test\.js$|^test_.*\.py$/.test(name)).length,
        uncovered_features: registry.features.filter(feature => !feature.js.length && !feature.python.length).map(feature => feature.id),
        commands: ids.map(command => ({ command, heading: routes.get(command)?.group || null,
            route: routes.get(command)?.target || null, menu_references: references.get(command),
            registration: 'NOT RUN', host_execution: 'NOT RUN', desktop: 'NOT RUN', hardware: 'NOT RUN' }))
    };
}
function run(root = ROOT) {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const registry = JSON.parse(fs.readFileSync(path.join(root, 'test/qualification/features.json'), 'utf8'));
    const sourceFiles = new Set(registry.features.flatMap(f => f.paths).filter(name => fs.existsSync(path.join(root, name))));
    return audit(manifest, registry, fs.readdirSync(path.join(root, 'test')), sourceFiles);
}
if (require.main === module) {
    try {
        const result = run();
        process.stdout.write(JSON.stringify(result, null, 2) + '\n');
        process.exitCode = result.status === 'PASS' ? 0 : 1;
    } catch (error) {
        process.stderr.write(error.message + '\n');
        process.exitCode = 1;
    }
}
module.exports = { audit, run };
