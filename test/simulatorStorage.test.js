'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { FLASH_BYTES, persistentFlashPath, preparePersistentFlash } = require('../src/simulatorStorage');
const hash = data => crypto.createHash('sha256').update(data).digest('hex');

suite('Persistent simulator flash', () => {
    function fixture(action) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-virtual-flash-'));
        try {
            action(root, { storageUri: { fsPath: root }, globalStorageUri: { fsPath: path.join(root, 'global') } });
        } finally { fs.rmSync(root, { recursive: true, force: true }); }
    }

    test('ESP32 firmware starts at 0x1000; C3 and C6 start at zero; unprogrammed flash erased', () => fixture((_root, context) => {
        const image = Buffer.from([0xe9, 0x01, 0x02, 0x03]);
        for (const [target, offset] of [['esp32', 0x1000], ['esp32c3', 0], ['esp32c6', 0]]) {
            const file = preparePersistentFlash(context, target, hash(image), image);
            const data = fs.readFileSync(file);
            assert.equal(data.length, FLASH_BYTES);
            assert.deepStrictEqual(data.subarray(offset, offset + image.length), image);
            assert.ok(data.subarray(0, offset).every(byte => byte === 255));
            assert.ok(data.subarray(offset + image.length).every(byte => byte === 255));
        }
    }));

    test('restart never replaces previously programmed flash or changes the seed', () => fixture((_root, context) => {
        const image = Buffer.from('seed');
        const original = Buffer.from(image);
        const file = preparePersistentFlash(context, 'esp32c3', hash(image), image);
        const fd = fs.openSync(file, 'r+');
        try { fs.writeSync(fd, Buffer.from('user-data'), 0, 9, FLASH_BYTES - 16); }
        finally { fs.closeSync(fd); }
        assert.equal(preparePersistentFlash(context, 'esp32c3', hash(image), image), file);
        assert.equal(fs.readFileSync(file).subarray(FLASH_BYTES - 16, FLASH_BYTES - 7).toString(), 'user-data');
        assert.deepStrictEqual(image, original);
        assert.deepStrictEqual(fs.readdirSync(path.dirname(file)), ['flash.bin']);
    }));

    test('workspace, board, firmware and no-workspace storage are isolated', () => fixture((root, context) => {
        const seed = hash(Buffer.from('seed'));
        const paths = [
            persistentFlashPath(context, 'esp32', seed),
            persistentFlashPath(context, 'esp32c3', seed),
            persistentFlashPath(context, 'esp32', hash(Buffer.from('next'))),
            persistentFlashPath({ storageUri: { fsPath: path.join(root, 'other') } }, 'esp32', seed),
            persistentFlashPath({ globalStorageUri: context.globalStorageUri }, 'esp32', seed)
        ];
        assert.equal(new Set(paths).size, paths.length);
        assert.throws(() => persistentFlashPath(context, '../esp32', seed), /identity/);
        assert.throws(() => persistentFlashPath(context, 'esp32s3', seed), /identity/);
        assert.throws(() => persistentFlashPath(context, 'esp32', '../seed'), /identity/);
        assert.throws(() => persistentFlashPath({}, 'esp32', seed), /unavailable/);
    }));

    test('malformed existing flash is retained, not erased or silently reseeded', () => fixture((_root, context) => {
        const image = Buffer.from('seed');
        const file = persistentFlashPath(context, 'esp32c3', hash(image));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, 'recover me');
        assert.throws(() => preparePersistentFlash(context, 'esp32c3', hash(image), image), /Preserve it/);
        assert.equal(fs.readFileSync(file, 'utf8'), 'recover me');
    }));

    test('bad seed, empty and overflowing firmware fail without creating storage', () => fixture((root, context) => {
        const image = Buffer.from('seed');
        assert.throws(() => preparePersistentFlash(context, 'esp32', '0'.repeat(64), image), /checksum/);
        assert.throws(() => preparePersistentFlash(context, 'esp32', hash(Buffer.alloc(0)), Buffer.alloc(0)), /empty/);
        const big = Buffer.alloc(FLASH_BYTES);
        assert.throws(() => preparePersistentFlash(context, 'esp32', hash(big), big), /size/);
        assert.deepStrictEqual(fs.readdirSync(root), []);
    }));

    test('storage subdirectory symlinks cannot redirect initial flash creation', () => fixture((root, context) => {
        const image = Buffer.from('seed');
        const foreign = path.join(root, 'foreign');
        fs.mkdirSync(foreign);
        try { fs.symlinkSync(foreign, path.join(root, 'simulator-flash-v1'), 'dir'); }
        catch (error) {
            if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes(error.code)) return;
            throw error;
        }
        assert.throws(() => preparePersistentFlash(context, 'esp32c3', hash(image), image), /Unsafe simulator storage/);
        assert.deepStrictEqual(fs.readdirSync(foreign), []);
    }));

    test('existing symlink cannot redirect flash writes', () => fixture((root, context) => {
        const image = Buffer.from('seed');
        const file = persistentFlashPath(context, 'esp32c3', hash(image));
        const foreign = path.join(root, 'foreign.bin');
        fs.writeFileSync(foreign, Buffer.alloc(FLASH_BYTES));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        try { fs.symlinkSync(foreign, file, 'file'); }
        catch (error) {
            if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes(error.code)) return;
            throw error;
        }
        assert.throws(() => preparePersistentFlash(context, 'esp32c3', hash(image), image), /Preserve it/);
        assert.ok(fs.readFileSync(foreign).every(byte => byte === 0));
    }));
});
