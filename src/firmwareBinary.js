'use strict';

// Strict profile for ordinary, full flash-address UF2 images.
// Family identifiers from raspberrypi/pico-sdk boot/uf2.h.
// Exact wireless board and firmware channel must come from a pinned digest;
// the UF2 family alone cannot distinguish Pico from Pico W.
const PICO = Object.freeze({
    RPI_PICO: [0xe48bff56, 2 * 1024 * 1024],
    RPI_PICO_W: [0xe48bff56, 2 * 1024 * 1024],
    RPI_PICO2: [0xe48bff59, 4 * 1024 * 1024],
    RPI_PICO2_W: [0xe48bff59, 4 * 1024 * 1024]
});
function verifyUf2(bytes, board) {
    const profile = Object.prototype.hasOwnProperty.call(PICO, board) && PICO[board];
    if (!profile || !Buffer.isBuffer(bytes) || !bytes.length ||
        bytes.length % 512 || bytes.length > 16 * 1024 * 1024) throw new Error('Invalid or unsupported UF2 profile');
    const [family, flashSize] = profile;
    const count = bytes.length / 512;
    const seen = new Set();
    const ranges = [];
    for (let offset = 0; offset < bytes.length; offset += 512) {
        const u32 = pos => bytes.readUInt32LE(offset + pos);
        if (u32(0) !== 0x0a324655 || u32(4) !== 0x9e5d5157 ||
            u32(508) !== 0x0ab16f30) throw new Error('Invalid UF2 block magic');
        // Conservative subset: plain family-tagged main-flash blocks only.
        // RP2350 partitioned/extension/data/RISC-V formats require their own profile.
        if (u32(8) !== 0x2000 || u32(28) !== family) throw new Error('Unsupported UF2 flags or MCU family mismatch');
        const address = u32(12), size = u32(16), index = u32(20);
        if (size !== 256 || address % 256 || address < 0x10000000 ||
            address + size > 0x10000000 + flashSize) throw new Error('UF2 address outside supported flash profile');
        if (u32(24) !== count || index >= count || seen.has(index)) throw new Error('UF2 block count or index mismatch');
        seen.add(index);
        ranges.push(address);
    }
    ranges.sort((a, b) => a - b);
    if (ranges[0] !== 0x10000000 || ranges.some((a, i) => i && a === ranges[i-1])) {
        throw new Error('UF2 missing flash origin or overlapping payload');
    }
    return { family, blocks: count, flashBytes: flashSize };
}

// ESP-IDF image header: magic, segment count and LE chip ID at byte 12.
// This only checks the first bootloader header and placement; it is not
// a complete partition, application, signature or device geometry verifier.
const ESP = Object.freeze({
    esp32: [0, 0x1000], esp32s2: [2, 0x1000],
    esp32s3: [9, 0], esp32c3: [5, 0]
});
function verifyEspBin(bytes, chip, offset) {
    const profile = Object.prototype.hasOwnProperty.call(ESP, chip) && ESP[chip];
    if (!profile || !Buffer.isBuffer(bytes) || bytes.length < 24 ||
        bytes.length > 16 * 1024 * 1024) throw new Error('Unsupported ESP binary profile or size');
    if (typeof offset !== 'string' || !/^0x[0-9a-f]+$/i.test(offset) ||
        Number(offset) !== profile[1]) throw new Error('ESP bootloader offset mismatch');
    if (bytes[0] !== 0xe9 || bytes[1] < 1 || bytes[1] > 16 ||
        bytes.readUInt16LE(12) !== profile[0]) throw new Error('ESP image header or chip ID mismatch');
    if (Number(offset) + bytes.length > 16 * 1024 * 1024) throw new Error('ESP image exceeds supported address range');
    return { chip, offset: profile[1], bytes: bytes.length };
}
module.exports = { verifyUf2, verifyEspBin };
