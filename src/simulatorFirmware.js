'use strict';

const crypto = require('crypto');

// The pinned upstream ESP32-S3 v1.29.0 image needs a QEMU-only adaptation.
// Skip the ADC calibration constructor and boardctrl_startup, which accesses
// the unavailable physical flash driver. This disables guest flash/NVS.
// Keep the original image intact. Only the temporary emulator image is changed.
const SOURCE_SHA256 = '1dd9dcd27ba2d6a1cb7f7b49a063f46d3d807d68b0151161233920228285e300';
const OUTPUT_SHA256 = '5917a681b664560411468351997c23c9c75d0bbc8f45da27befa8135fdc3f7b0';
const APP_OFFSET = 0x10000;
function sha256(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }

function adaptEsp32S3(source) {
    if (sha256(source) !== SOURCE_SHA256) throw new Error('Unexpected ESP32-S3 firmware for QEMU adaptation.');
    const image = Buffer.from(source);
    if (image[APP_OFFSET] !== 0xe9 || image[APP_OFFSET + 23] !== 1)
        throw new Error('Unexpected ESP32-S3 application image.');
    let offset = APP_OFFSET + 24;
    const patches = [
        { address: 0x420c46c8, before: '36410081', after: '0c021df0', skip: 3 },
        { address: 0x4202810c, before: '36610081', after: '1df0', skip: 3 }
    ];
    for (let i = 0; i < image[APP_OFFSET + 1]; i++) {
        const address = image.readUInt32LE(offset);
        const size = image.readUInt32LE(offset + 4);
        offset += 8;
        if (offset + size > image.length) throw new Error('Invalid ESP32-S3 segment.');
        for (const patch of patches) {
            if (patch.address < address || patch.address >= address + size) continue;
            const index = offset + patch.address - address;
            if (image.subarray(index, index + 4).toString('hex') !== patch.before)
                throw new Error('ESP32-S3 QEMU patch does not match.');
            Buffer.from(patch.after, 'hex').copy(image, index + patch.skip);
            patch.applied = true;
        }
        offset += size;
    }
    if (patches.some(patch => !patch.applied)) throw new Error('ESP32-S3 QEMU patch missing.');
    const checksumOffset = Math.floor((offset + 16) / 16) * 16 - 1;
    let checksum = 0xef;
    let cursor = APP_OFFSET + 24;
    for (let i = 0; i < image[APP_OFFSET + 1]; i++) {
        const size = image.readUInt32LE(cursor + 4);
        cursor += 8;
        for (const byte of image.subarray(cursor, cursor + size)) checksum ^= byte;
        cursor += size;
    }
    image[checksumOffset] = checksum;
    crypto.createHash('sha256').update(image.subarray(APP_OFFSET, checksumOffset + 1)).digest()
        .copy(image, checksumOffset + 1);
    if (sha256(image) !== OUTPUT_SHA256) throw new Error('Adapted ESP32-S3 firmware checksum mismatch.');
    return image;
}
module.exports = { adaptEsp32S3 };
