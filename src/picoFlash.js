'use strict';

const fs = require('fs');
const { initializeFlash } = require('./simulatorStorage');
const FLASH_BASE = 0x10000000;
const RAM_BASE = 0x20000000;
const REQUIRED = ['IF', 'EX', 'RE', 'RP', 'FC', 'CX'];

function romFlashFunctions(chip, target) {
    const rom = Buffer.from(chip.bootrom.buffer, chip.bootrom.byteOffset, chip.bootrom.byteLength);
    let pos = rom.readUInt16LE(0x14);
    const result = new Map();
    while (pos + 4 <= rom.length) {
        const code = rom.toString('ascii', pos, pos + 2);
        if (rom.readUInt16LE(pos) === 0) break;
        pos += 2;
        let address;
        if (target === 'rp2040') {
            address = rom.readUInt16LE(pos); pos += 2;
        } else {
            const flags = rom.readUInt16LE(pos); pos += 2;
            for (let flag = 1; flag <= 0x8000; flag *= 2) {
                if (!(flags & flag)) continue;
                if (pos + 2 > rom.length) throw new Error('Malformed Pico ROM table');
                if (flag === 4) address = rom.readUInt16LE(pos);
                pos += 2;
            }
        }
        if (![...REQUIRED, 'XM'].includes(code) || address === undefined) continue;
        if (!(address & 1) || address >= rom.length || result.has(address & ~1))
            throw new Error('Invalid Pico ROM flash entry');
        result.set(address & ~1, code);
    }
    if (!REQUIRED.every(code => [...result.values()].includes(code)))
        throw new Error('Missing Pico ROM flash functions');
    return result;
}

// Pico 2's official UF2 starts with an RP2350 absolute-family erratum
// padding block. It is intended for the UF2 bootloader, not the board's
// 4 MiB application flash. The emulator's generic loader copies it into
// its 16 MiB backing array. Discard only this exact marker; all other
// out-of-capacity data still fails the persistent-flash size guard.
function discardPico2Uf2Padding(chip, target, image) {
    const address = 0x10ffff00;
    const offset = address - FLASH_BASE;
    if (target !== 'rp2350' || image.length < 512 ||
        image.readUInt32LE(0) !== 0x0a324655 ||
        image.readUInt32LE(4) !== 0x9e5d5157 ||
        image.readUInt32LE(8) !== 0xa000 ||
        image.readUInt32LE(12) !== address ||
        image.readUInt32LE(16) !== 256 ||
        image.readUInt32LE(20) !== 0 ||
        image.readUInt32LE(24) !== 2 ||
        image.readUInt32LE(28) !== 0xe48bff57 ||
        image.readUInt32LE(508) !== 0x0ab16f30 ||
        !image.subarray(32, 288).every(byte => byte === 0xef) ||
        !chip.flash.subarray(offset, offset + 256).every(byte => byte === 0xef) ||
        chip.flash.length < offset + 256) return;
    chip.flash.fill(0xff, offset, offset + 256);
}


// A persistent disk includes the bootloader and application. Only repair exact
// non-filesystem UF2 payload blocks when they differ from the pinned seed.
// Save a complete byte-for-byte disk copy first; the filesystem remains intact.
function repairPico2Firmware(file, image) {
    const original = fs.readFileSync(file);
    const fixed = Buffer.from(original);
    const blocks = [];
    for (let offset = 0; offset + 512 <= image.length; offset += 512) {
        if (image.readUInt32LE(offset) !== 0x0a324655 ||
            image.readUInt32LE(offset + 4) !== 0x9e5d5157 ||
            image.readUInt32LE(offset + 508) !== 0x0ab16f30) throw new Error('Invalid Pico UF2 record');
        const flags = image.readUInt32LE(offset + 8);
        const address = image.readUInt32LE(offset + 12) - FLASH_BASE;
        const length = image.readUInt32LE(offset + 16);
        if (flags !== 0x2000 || image.readUInt32LE(offset + 28) !== 0xe48bff59) continue;
        if (!length || length > 476 || address < 0 || address + length > original.length)
            throw new Error('Invalid Pico 2 firmware block');
        const payload = image.subarray(offset + 32, offset + 32 + length);
        if (!original.subarray(address, address + length).equals(payload)) {
            payload.copy(fixed, address);
            blocks.push(address);
        }
    }
    if (!blocks.length) return null;
    const suffix = require('crypto').randomBytes(8).toString('hex');
    const backup = file + '.boot-recovery-' + suffix;
    const temporary = file + '.repair-' + suffix;
    const write = (path, data) => {
        const fd = fs.openSync(path, 'wx', 0o600);
        try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    };
    write(backup, original);
    try {
        write(temporary, fixed);
        fs.renameSync(temporary, file);
    } finally { fs.rmSync(temporary, { force: true }); }
    return { backup, blocks: blocks.length };
}

function attachPersistentFlash(chip, target, context, firmwareHash, image) {
    if (!['rp2040', 'rp2350'].includes(target)) throw new Error('Invalid Pico flash target');
    const size = (target === 'rp2040' ? 2 : 4) * 1024 * 1024;
    const entries = romFlashFunctions(chip, target);
    if (chip.flash.subarray(size).some(byte => byte !== 0xff))
        throw new Error('Pico firmware exceeds board flash capacity');
    const file = initializeFlash(context, target, firmwareHash, Buffer.from(chip.flash.subarray(0, size)));
    const repair = target === 'rp2350' && image ? repairPico2Firmware(file, image) : null;
    if (repair) console.error('Pico 2 boot firmware recovered (' + repair.blocks + ' blocks); original disk preserved at ' + repair.backup);
    const fd = fs.openSync(file, 'r+');
    try {
        const data = Buffer.alloc(size);
        let offset = 0;
        while (offset < size) {
            const n = fs.readSync(fd, data, offset, size - offset, offset);
            if (!n) throw new Error('Truncated Pico flash');
            offset += n;
        }
        chip.flash.set(data);
    } catch (error) { fs.closeSync(fd); throw error; }
    let closed = false;
    function commit(offset, data) {
        if (closed) throw new Error('Pico flash session closed');
        let written = 0;
        while (written < data.length) {
            const n = fs.writeSync(fd, data, written, data.length - written, offset + written);
            if (!n) throw new Error('Pico flash write failed');
            written += n;
        }
        fs.fsyncSync(fd);
        chip.flash.set(data, offset);
    }
    const originals = chip.core.map(core => {
        const original = core.executeInstruction;
        core.executeInstruction = function () {
            const op = entries.get(core.PC);
            const lr = ((target === 'rp2040' ? core.LR : core.regs.lr) & ~1) >>> 0;
            const external = (lr >= FLASH_BASE && lr < FLASH_BASE + size) ||
                (lr >= RAM_BASE && lr < RAM_BASE + chip.sram.length);
            if (!op || !external || core.waiting || (target === 'rp2350' && !core.secure))
                return original.call(core);
            const registers = target === 'rp2040' ? core.registers : core.regs.r;
            if (op === 'RE' || op === 'RP') {
                const offset = registers[0] >>> 0;
                const count = registers[op === 'RE' ? 1 : 2] >>> 0;
                const alignment = op === 'RE' ? 4096 : 256;
                if (offset % alignment || count % alignment || offset + count > size)
                    throw new Error('Invalid Pico flash range');
                if (count) {
                    const bytes = Buffer.alloc(count, 0xff);
                    if (op === 'RP') {
                        const source = (registers[1] >>> 0) - RAM_BASE;
                        if (source < 0 || source + count > chip.sram.length)
                            throw new Error('Invalid Pico flash program source');
                        for (let i = 0; i < count; i++) bytes[i] = chip.flash[offset + i] & chip.sram[source + i];
                    }
                    commit(offset, bytes);
                }
            }
            // XIP reads directly from the emulator array; there is no cache or
            // separate command mode to synchronize. ROM calls return void.
            core.PC = lr;
            core.cycles++;
            return 1;
        };
        return original;
    });
    return { file, close() {
        if (closed) return;
        closed = true;
        chip.core.forEach((core, i) => { core.executeInstruction = originals[i]; });
        fs.closeSync(fd);
    } };
}
module.exports = { attachPersistentFlash, romFlashFunctions, discardPico2Uf2Padding, repairPico2Firmware };
