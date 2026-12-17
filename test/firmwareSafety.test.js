'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { validVersion, selectDetectedBoard, sameDetectedBoard } = require('../src/firmwareSafety');
suite('Firmware selection safety', () => {
    const pico = { serialport: 'COM22', board: 'RPI_PICO', serial_number: '123' };
    const pico2w = { serialport: 'COM22', board: 'RPI_PICO2_W', serial_number: '123' };
    test('standard firmware refuses preview, invalid and shell-like versions', () => {
        for (const invalid of [null, '', 'preview', '1.2.3; echo bad', '--force', '1.2.3-preview']) {
            assert.strictEqual(validVersion(invalid, false), false);
        }
        assert.strictEqual(validVersion('stable', false), true);
        assert.strictEqual(validVersion('1.28.0', false), true);
        assert.strictEqual(validVersion('preview', true), true);
    });
    test('reject unknown, missing and duplicate targets', () => {
        assert.strictEqual(selectDetectedBoard(pico, [pico, pico2w]), null);
        for (const row of [{ serialport: 'COM22' }, { board: 'RPI_PICO' },
            { serialport: 'COM22', board: 'Unknown' }, { serialport: 'COM22', board: '--force' },
            { serialport: 'tcp:host', board: 'RPI_PICO' }]) {
            assert.strictEqual(selectDetectedBoard(row, [row]), null);
        }
    });
    test('recheck refuses board, variant, port or known serial change', () => {
        const selected = selectDetectedBoard(pico, [pico]);
        assert.ok(selected);
        assert.ok(sameDetectedBoard(selected, selectDetectedBoard(pico, [pico])));
        for (const changed of [pico2w, { ...pico, variant: 'RISCV' },
            { ...pico, serialport: 'COM23' }, { ...pico, serial_number: '456' },
            { ...pico, serial_number: '' }]) {
            assert.strictEqual(sameDetectedBoard(selected, selectDetectedBoard(changed, [changed])), false);
        }
    });
    test('standard flasher does not claim runtime verification or record requested version', () => {
        const src = name => fs.readFileSync(path.join(__dirname, '../src', name), 'utf8');
        assert.ok(!src('flashFirmware.js').includes('terminal.sendText'));
        assert.ok(src('flashFirmware.js').includes('runtime identity is UNVERIFIED'));
        assert.ok(!src('extension.js').includes("'last_flashed_version', result.version"));
        assert.ok(src('espFlashTool.js').includes('Flash without backup'));
        assert.ok(src('espFlashTool.js').includes('Back up and flash'));
    });
});
