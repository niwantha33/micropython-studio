'use strict';
const assert = require('assert');
const { verifyUf2, verifyEspBin } = require('../src/firmwareBinary');

function block(family, index = 0, count = 1, address = 0x10000000) {
    const bytes = Buffer.alloc(512);
    for (const [pos, value] of [[0,0x0a324655],[4,0x9e5d5157],[8,0x2000],
        [12,address],[16,256],[20,index],[24,count],[28,family],[508,0x0ab16f30]]) {
        bytes.writeUInt32LE(value, pos);
    }
    return bytes;
}
function esp(chipId) {
    const bytes = Buffer.alloc(1024);
    bytes[0] = 0xe9;
    bytes[1] = 1;
    bytes.writeUInt16LE(chipId, 12);
    return bytes;
}
suite('Firmware binary preflight', () => {
    test('RP2040 and RP2350 secure ARM cannot be interchanged', () => {
        const rp2040 = block(0xe48bff56);
        const rp2350 = block(0xe48bff59);
        assert.strictEqual(verifyUf2(rp2040, 'RPI_PICO_W').blocks, 1);
        assert.strictEqual(verifyUf2(rp2350, 'RPI_PICO2_W').blocks, 1);
        assert.throws(() => verifyUf2(rp2040, 'RPI_PICO2_W'));
        assert.throws(() => verifyUf2(rp2350, 'RPI_PICO_W'));
        assert.throws(() => verifyUf2(block(0xe48bff5a), 'RPI_PICO2'));
        // Same MCU family cannot prove wireless model identity.
        assert.doesNotThrow(() => verifyUf2(rp2040, 'RPI_PICO'));
    });
    test('UF2 rejects invalid magic, missing family, duplicate blocks and out-of-range writes', () => {
        const family = 0xe48bff56;
        const badMagic = block(family); badMagic.writeUInt32LE(0, 508);
        const badFlags = block(family); badFlags.writeUInt32LE(0, 8);
        const badLength = block(family); badLength.writeUInt32LE(512, 16);
        for (const bytes of [badMagic, badFlags, badLength,
            block(family, 0, 2), block(family, 0, 1, 0x10200000),
            Buffer.concat([block(family, 0, 2), block(family, 0, 2, 0x10000100)]),
            Buffer.concat([block(family, 0, 2), block(family, 1, 2)]),
            Buffer.alloc(511)]) assert.throws(() => verifyUf2(bytes, 'RPI_PICO_W'));
        const good = Buffer.concat([block(family, 1, 2, 0x10000100), block(family, 0, 2)]);
        assert.strictEqual(verifyUf2(good, 'RPI_PICO_W').blocks, 2);
    });
    test('distribution audit accepts only canonical RP2350-E10 preamble, not managed flash', () => {
        const { validateBinary } = require('./qualification/firmware-distribution.cjs');
        const preamble = block(0xe48bff57, 0, 2, 0x10ffff00);
        preamble.writeUInt32LE(0xa000, 8);
        preamble.fill(0xef, 32, 288);
        preamble.writeUInt32LE(0x9957e304, 288);
        const arm = block(0xe48bff59);
        const image = Buffer.concat([preamble, arm]);
        for (const board of ['RPI_PICO2', 'RPI_PICO2_W']) {
            assert.strictEqual(validateBinary(image, board).blocks, 1);
            assert.throws(() => verifyUf2(image, board));
            assert.throws(() => validateBinary(preamble, board));
            assert.throws(() => validateBinary(Buffer.concat([preamble, preamble, arm]), board));
            assert.throws(() => validateBinary(Buffer.concat([preamble, block(0xe48bff56)]), board));
            for (const offset of [0,8,12,16,20,24,32,287,288,292,508]) {
                const changed = Buffer.from(image); changed[offset] ^= 1;
                assert.throws(() => validateBinary(changed, board));
            }
        }
        assert.throws(() => validateBinary(image, 'RPI_PICO_W'));
    });
    test('ESP simple profile rejects wrong chip and boot offset', () => {
        for (const [name, id, offset] of [['esp32',0,'0x1000'],['esp32s2',2,'0x1000'],
            ['esp32s3',9,'0x0'],['esp32c3',5,'0x0']]) {
            assert.strictEqual(verifyEspBin(esp(id), name, offset).chip, name);
        }
        assert.throws(() => verifyEspBin(esp(9), 'esp32c3', '0x0'));
        assert.throws(() => verifyEspBin(esp(9), 'esp32s3', '0x1000'));
        assert.throws(() => verifyEspBin(esp(9), 'esp32s3', '--force'));
        assert.throws(() => verifyEspBin(esp(9), 'esp32p4', '0x2000'));
        assert.throws(() => verifyEspBin(Buffer.alloc(1024), 'esp32s3', '0x0'));
    });
});
