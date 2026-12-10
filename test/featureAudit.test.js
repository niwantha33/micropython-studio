'use strict';
const assert = require('assert');
const fs = require('fs');
const pkg = require('../package.json');
const registry = require('./qualification/features.json');
const { audit, run } = require('./qualification/feature-audit.cjs');
suite('QA01 QA02 feature audit', () => {
    const inventory = fs.readdirSync(__dirname);
    const sources = new Set(registry.features.flatMap(f => f.paths));
    test('actual manifest, menu routes, feature sources and test inventory match', () => {
        const result = run();
        assert.deepStrictEqual(result.errors, []);
        assert.strictEqual(result.status, 'PASS');
        assert.strictEqual(result.command_count, pkg.contributes.commands.length);
        assert.ok(result.uncovered_features.includes('HW'));
        assert.ok(result.commands.every(c => c.registration === 'NOT RUN' && c.hardware === 'NOT RUN'));
    });
    test('unknown routes and unmapped suites fail closed', () => {
        const manifest = JSON.parse(JSON.stringify(pkg));
        manifest.contributes.menus['view/title'].push({ command: 'micropython-ide.unknown', when: 'view == nonexistent' });
        const result = audit(manifest, registry, [...inventory, 'unmapped.test.js'], sources);
        assert.strictEqual(result.status, 'FAIL');
        assert.ok(result.errors.some(e => e.includes('Unknown command')));
        assert.ok(result.errors.some(e => e.includes('Unknown view')));
        assert.ok(result.errors.some(e => e.includes('Unmapped test')));
    });
    test('source disappearance is detected', () => {
        const missing = new Set(sources);
        missing.delete('src/deviceStatusModel.js');
        assert.ok(audit(pkg, registry, inventory, missing).errors.some(e => e.includes('src/deviceStatusModel.js')));
    });
});
