'use strict';
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { TARGETS, isTargetEnabled } = require('../../src/simulatorTargets');
const manifest = require('../../resource/simulator-manifest.json');
const norIds = ['mps2-an385', 'mps2-an386', 'mps2-an500', 'esp32s3'];
const fullVfs = process.env.MPS_QUALIFY_VFS === '1' || norIds.every(id =>
    (id === 'mps2-an385' ? manifest.firmware : manifest.targets?.[id]?.firmware)?.storage === 'uart-nor-v1');
if (fullVfs && !TARGETS.every(target => isTargetEnabled(target, manifest))) {
    console.error('Full VFS qualification requires all eight enabled targets.');
    process.exit(1);
}
for (const target of TARGETS.filter(t => isTargetEnabled(t, manifest))) {
    console.log('=== ' + target.label + ' (' + target.id + ') ===');
    const result = spawnSync(process.execPath, [path.join(__dirname, 'simulator-live.cjs')], {
        stdio: 'inherit', env: { ...process.env, MPS_QEMU_TARGET: target.id, MPS_QUALIFY_VFS: fullVfs ? "1" : "0" }, timeout: fullVfs ? 480000 : 240000
    });
    if (result.error) console.error(result.error.message);
    if (result.status !== 0) process.exit(result.status || 1);
}
if (!TARGETS.some(t => isTargetEnabled(t, manifest))) {
    console.error('No qualified simulator targets.');
    process.exit(1);
}
