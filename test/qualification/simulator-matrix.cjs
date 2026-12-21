'use strict';
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { TARGETS, isTargetEnabled } = require('../../src/simulatorTargets');
const manifest = require('../../resource/simulator-manifest.json');
for (const target of TARGETS.filter(t => isTargetEnabled(t, manifest))) {
    console.log('=== ' + target.label + ' (' + target.id + ') ===');
    const result = spawnSync(process.execPath, [path.join(__dirname, 'simulator-live.cjs')], {
        stdio: 'inherit', env: { ...process.env, MPS_QEMU_TARGET: target.id }, timeout: 240000
    });
    if (result.error) console.error(result.error.message);
    if (result.status !== 0) process.exit(result.status || 1);
}
if (!TARGETS.some(t => isTargetEnabled(t, manifest))) {
    console.error('No qualified simulator targets.');
    process.exit(1);
}
