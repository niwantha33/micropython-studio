'use strict';
const assert = require('assert');
const { DEFAULT_TARGET, getTarget, isTargetEnabled } = require('../src/simulatorTargets');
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
    test('ESP32-S3 adaptation refuses unknown firmware', () => {
        const { adaptEsp32S3 } = require('../src/simulatorFirmware');
        assert.throws(() => adaptEsp32S3(Buffer.from('untrusted')), /Unexpected ESP32-S3 firmware/);
    });
    test('qualified boards are enabled and unqualified targets remain disabled', () => {
        for (const id of ['esp32', 'esp32s3', 'esp32c3', 'rp2040', 'rp2350'])
            assert.equal(isTargetEnabled(getTarget(id), manifest), true);
        assert.equal(isTargetEnabled(getTarget('esp32s3'), { enabled: true, targets: {} }), false);
        assert.throws(() => getTarget('unknown'), /Unknown simulator target/);
        assert.equal(isTargetEnabled(getTarget('mps2-an386'), { enabled: false }), false);
    });
    test('C6 stays disabled unless its independent native host asset is qualified', () => {
        const target = getTarget('esp32c6');
        assert.equal(target.backend, 'qemu-riscv32-c6');
        const candidate = JSON.parse(JSON.stringify(manifest));
        candidate.targets.esp32c6.qualification = "candidate";
        delete candidate.backends[target.backend];
        assert.equal(isTargetEnabled(target, candidate), false);
        candidate.targets.esp32c6.qualification = 'qualified';
        assert.equal(isTargetEnabled(target, candidate), false);
        candidate.backends[target.backend] = { [process.platform]: { arch:process.arch, qualification:'candidate' } };
        assert.equal(isTargetEnabled(target, candidate), false);
        candidate.backends[target.backend][process.platform].qualification = 'qualified';
        assert.equal(isTargetEnabled(target, candidate), true);
        candidate.backends[target.backend][process.platform].arch = 'wrong-architecture';
        assert.equal(isTargetEnabled(target, candidate), false);
    });
});
