'use strict';
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { TARGETS, isTargetEnabled } = require('../../src/simulatorTargets');
const manifest = require('../../resource/simulator-manifest.json');
const { PERSISTENT_TARGETS, NOR_TARGETS } = require('../../src/simulatorStorage');
const fullVfs = process.env.MPS_QUALIFY_VFS === '1' || NOR_TARGETS.every(id =>
    (id === 'mps2-an385' ? manifest.firmware : manifest.targets?.[id]?.firmware)?.storage === 'uart-nor-v1');
// The original eight must continue to qualify. Optional C6 remains fail-closed
// until the separate backend and host qualification are approved.
if (fullVfs && !TARGETS.filter(target => target.id !== 'esp32c6').every(target => isTargetEnabled(target, manifest))) {
    console.error('Full VFS qualification requires all eight baseline targets.');
    process.exit(1);
}
for (const target of TARGETS.filter(t => isTargetEnabled(t, manifest))) {
    console.log('=== ' + target.label + ' (' + target.id + ') ===');
    // Writable native flash must exercise the guarded filesystem even when
    // the remaining NOR-backed firmware candidates are not yet enabled.
    const firmware = target.id === 'mps2-an385' ? manifest.firmware : manifest.targets?.[target.id]?.firmware;
    const qualifyVfs = fullVfs || PERSISTENT_TARGETS.includes(target.id) || firmware?.storage === 'uart-nor-v1';
    const result = spawnSync(process.execPath, [path.join(__dirname, 'simulator-live.cjs')], {
        stdio: 'inherit', env: { ...process.env, MPS_QEMU_TARGET: target.id, MPS_QUALIFY_VFS: fullVfs ? "1" : "0" }, timeout: qualifyVfs ? 480000 : 240000
    });
    if (result.error) console.error(result.error.message);
    if (result.status !== 0) process.exit(result.status || 1);
}
if (!TARGETS.some(t => isTargetEnabled(t, manifest))) {
    console.error('No qualified simulator targets.');
    process.exit(1);
}
