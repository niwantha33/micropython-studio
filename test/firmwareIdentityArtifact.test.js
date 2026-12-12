'use strict';
const assert = require('assert');
const crypto = require('crypto');
const { usbIdentity, sameUsbIdentity, picoProfile } = require('../src/firmwareIdentity');
const { approvedArtifact, verifyBytes } = require('../src/firmwareArtifact');
const catalog = require('../src/debug_firmware.json');

suite('USB identity and pinned firmware integrity', () => {
    const repl = { port: 'COM22', vidpid: '2E8A:0005', serial_number: ['SYNTHETIC', 'FIXTURE', String(1)].join('-'), location: '1-4:x.0' };
    const dbg = { ...repl, port: 'COM23', location: '1-4:x.2' };
    test('two interfaces can share one device but are not interchangeable', () => {
        const rows = [repl, dbg];
        const a = usbIdentity('COM22', rows);
        const b = usbIdentity('COM23', rows);
        assert.ok(a && b);
        assert.strictEqual(sameUsbIdentity(a, b), false);
        assert.strictEqual(sameUsbIdentity(a, usbIdentity('COM22', rows)), true);
    });
    test('reject missing, duplicate and changed USB identity', () => {
        assert.strictEqual(usbIdentity('COM22', [repl, repl]), null);
        assert.strictEqual(usbIdentity('COM22', [{ ...repl, serial_number: '' }]), null);
        assert.strictEqual(usbIdentity('COM22', [repl, { ...dbg, location: '1-5:x.0' }]), null);
        assert.strictEqual(sameUsbIdentity(usbIdentity('COM22', [repl]),
            usbIdentity('COM22', [{ ...repl, serial_number: 'OTHER' }])), false);
    });
    test('exact Pico IDs distinguish all four board profiles despite identical VID/PID', () => {
        const usb = usbIdentity('COM22', [repl]);
        for (const [board, profile] of Object.entries({
            RPI_PICO: 'pico', RPI_PICO_W: 'picow', RPI_PICO2: 'pico2', RPI_PICO2_W: 'pico2w'
        })) assert.strictEqual(picoProfile(board, usb), profile);
        assert.strictEqual(picoProfile('RP2040', usb), null);
        assert.strictEqual(picoProfile('RPI_PICO_W', { ...usb, vidpid: '303A:1001' }), null);
    });
    test('only the approved exact Pico W release has a usable download record', () => {
        const picoW = catalog.boards.find(b => b.id === 'picow');
        assert.strictEqual(approvedArtifact(picoW).sha256,
            'f60599ccbb1e5ede74a87349b21e10a013d80e7b869aa1ee3072b7cdfa072630');
        for (const b of catalog.boards.filter(b => b.id !== 'picow')) assert.throws(() => approvedArtifact(b));
        for (const changed of [{ ...picoW, sha256: '' }, { ...picoW, board_id: 'RPI_PICO2_W' },
            { ...picoW, channel: 'preview' }, { ...picoW, download_url: 'https://evil.example/file.uf2' }]) {
            assert.throws(() => approvedArtifact(changed));
        }
    });
    test('digest mismatch, missing digest, empty and oversized buffers fail closed', () => {
        const good = Buffer.from('fixture');
        const digest = crypto.createHash('sha256').update(good).digest('hex');
        assert.strictEqual(verifyBytes(good, digest), good);
        assert.throws(() => verifyBytes(Buffer.from('different'), digest));
        assert.throws(() => verifyBytes(good, ''));
        assert.throws(() => verifyBytes(Buffer.alloc(0), digest));
        assert.throws(() => verifyBytes(Buffer.alloc(16 * 1024 * 1024 + 1), digest));
    });
});
