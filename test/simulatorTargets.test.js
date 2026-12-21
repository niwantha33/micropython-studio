'use strict';
const assert = require('assert');
const { TARGETS, DEFAULT_TARGET, getTarget, isTargetEnabled } = require('../src/simulatorTargets');
const manifest = require('../resource/simulator-manifest.json');

suite('Simulator target selection', () => {
    test('defaults to the original target and pins each enabled ARM target', () => {
        assert.equal(getTarget().id, DEFAULT_TARGET);
        for (const id of ['mps2-an385', 'mps2-an386', 'mps2-an500']) {
            assert.ok(isTargetEnabled(getTarget(id), manifest));
            const firmware = id === DEFAULT_TARGET ? manifest.firmware : manifest.targets[id].firmware;
            assert.match(firmware.sha256, /^[a-f0-9]{64}$/);
        }
    });
    test('unqualified backends and unknown targets cannot launch', () => {
        for (const target of TARGETS.filter(t => t.backend !== 'qemu-arm'))
            assert.equal(isTargetEnabled(target, manifest), false);
        assert.throws(() => getTarget('unknown'), /Unknown simulator target/);
        assert.equal(isTargetEnabled(getTarget('mps2-an386'), { enabled: false }), false);
    });
});
