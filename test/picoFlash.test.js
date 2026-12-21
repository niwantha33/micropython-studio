'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { RP2040, RP2350 } = require('../src/vendor/rp2350js.cjs');
const { attachPersistentFlash, romFlashFunctions, discardPico2Uf2Padding } = require('../src/picoFlash');

suite('Pico persistent NOR flash', () => {
    test('Pico 2 absolute-family UF2 padding is not persistent application flash', () => {
        const chip = new RP2350({coreArch: 'arm'});
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pico2-uf2-'));
        const context = {storageUri: {fsPath: root}};
        const marker = Buffer.alloc(512);
        const words = [0x0a324655, 0x9e5d5157, 0xa000, 0x10ffff00,
            256, 0, 2, 0xe48bff57];
        words.forEach((word, i) => marker.writeUInt32LE(word, i * 4));
        marker.fill(0xef, 32, 288);
        marker.writeUInt32LE(0x0ab16f30, 508);
        const offset = 0xffff00;
        chip.flash.fill(0xef, offset, offset + 256);
        try {
            const invalid = Buffer.from(marker);
            invalid.writeUInt32LE(0xe48bff59, 28);
            discardPico2Uf2Padding(chip, 'rp2350', invalid);
            assert.throws(() => attachPersistentFlash(chip, 'rp2350', context, 'c'.repeat(64)), /capacity/);
            discardPico2Uf2Padding(chip, 'rp2040', marker);
            assert.strictEqual(chip.flash[offset], 0xef);
            discardPico2Uf2Padding(chip, 'rp2350', marker);
            assert.strictEqual(chip.flash[offset], 0xff);
            chip.flash[0x400000] = 0x42;
            assert.throws(() => attachPersistentFlash(chip, 'rp2350', context, 'c'.repeat(64)), /capacity/);
            chip.flash[0x400000] = 0xff;
            const disk = attachPersistentFlash(chip, 'rp2350', context, 'c'.repeat(64));
            try { assert.strictEqual(fs.statSync(disk.file).size, 4 * 1024 * 1024); }
            finally { disk.close(); }
        } finally { fs.rmSync(root, {recursive:true,force:true}); }
    });
    for (const target of ['rp2040', 'rp2350']) {
        const create = () => target === 'rp2040' ? new RP2040() : new RP2350({coreArch: 'arm'});
        const size = (target === 'rp2040' ? 2 : 4) * 1024 * 1024;
        const fixture = fn => {
            const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pico-flash-'));
            try { fn({storageUri: {fsPath: root}}); }
            finally { fs.rmSync(root, {recursive: true, force: true}); }
        };
        function invoke(chip, op, args) {
            const core = chip.core0;
            const pc = [...romFlashFunctions(chip, target)].find(([,code]) => code === op)[0];
            core.PC = pc;
            if (target === 'rp2040') core.LR = 0x20000101;
            else { core.regs.lr = 0x20000101; core.secure = true; }
            const r = target === 'rp2040' ? core.registers : core.regs.r;
            args.forEach((value,i) => {r[i] = value;});
            core.executeInstruction();
            assert.equal(core.PC, 0x20000100);
        }
        test(target + ': real boot ROM erase/program, NOR semantics and restart', () => fixture(context => {
            const chip = create();
            chip.flash[0] = 0x42;
            const disk = attachPersistentFlash(chip, target, context, 'a'.repeat(64));
            const offset = size - 4096;
            try {
                assert.equal(fs.statSync(disk.file).size, size);
                for (const op of ['IF','EX','FC','CX']) invoke(chip, op, []);
                invoke(chip,'RE',[offset,4096,4096,0x20]);
                chip.sram.fill(0x5a,0,256);
                invoke(chip,'RP',[offset,0x20000000,256]);
                chip.sram.fill(0xf0,0,256);
                invoke(chip,'RP',[offset,0x20000000,256]);
                assert.equal(chip.flash[offset],0x50);
                assert.equal(chip.flash[offset+255],0x50);
                assert.equal(chip.flash[offset+256],0xff);
                assert.equal(fs.readFileSync(disk.file)[offset],0x50);
                assert.equal(chip.flash[0],0x42);
                assert.throws(() => invoke(chip,'RE',[offset+1,4096]), /Invalid Pico flash range/);
                assert.throws(() => invoke(chip,'RP',[size,0x20000000,256]), /Invalid Pico flash range/);
                assert.throws(() => invoke(chip,'RP',[offset,0x10000000,256]), /source/);
            } finally { disk.close(); }
            const next = create();
            const resumed = attachPersistentFlash(next,target,context,'a'.repeat(64));
            try {
                assert.equal(next.flash[0],0x42);
                assert.equal(next.flash[offset],0x50);
                invoke(next,'RE',[offset,4096,4096,0x20]);
                assert.equal(next.flash[offset],0xff);
                assert.equal(fs.readFileSync(resumed.file)[offset],0xff);
            } finally { resumed.close(); }
        }));
        test(target + ': oversized firmware and corrupt persistent images are rejected', () => fixture(context => {
            const chip = create();
            chip.flash[size] = 0;
            assert.throws(() => attachPersistentFlash(chip,target,context,'b'.repeat(64)), /capacity/);
            chip.flash[size] = 0xff;
            const disk = attachPersistentFlash(chip,target,context,'b'.repeat(64));
            disk.close();
            fs.truncateSync(disk.file, 5);
            assert.throws(() => attachPersistentFlash(create(),target,context,'b'.repeat(64)), /Preserve it/);
            assert.equal(fs.statSync(disk.file).size,5);
        }));
    }
});
