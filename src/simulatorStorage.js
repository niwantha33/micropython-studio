'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FLASH_BYTES = 4 * 1024 * 1024;
const PERSISTENT_TARGETS = Object.freeze(['esp32', 'esp32c3']);

// VS Code's workspace storage is isolated between workspaces, and its global
// storage is reserved for the no-workspace simulator. Never keep mutable state
// alongside the extension's verified firmware or disposable runtime assets.
function persistentFlashPath(context, target, firmwareHash) {
    if (!PERSISTENT_TARGETS.includes(target) || !/^[a-f0-9]{64}$/.test(firmwareHash))
        throw new Error('Invalid persistent simulator flash identity.');
    const root = context.storageUri?.fsPath || context.globalStorageUri?.fsPath;
    if (!root || !path.isAbsolute(root)) throw new Error('Simulator storage is unavailable.');
    return path.join(root, 'simulator-flash-v1', target, firmwareHash, 'flash.bin');
}

function validateFlash(file) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== FLASH_BYTES)
        throw new Error('Existing simulator flash is invalid. Preserve it for recovery; Studio will not overwrite it.');
    return file;
}

function preparePersistentFlash(context, target, firmwareHash, image) {
    const file = persistentFlashPath(context, target, firmwareHash);
    const offset = target === 'esp32' ? 0x1000 : 0;
    if (!Buffer.isBuffer(image) || !image.length || image.length > FLASH_BYTES - offset)
        throw new Error('Firmware exceeds flash size or is empty.');
    // Validate the seed independently of the executable asset cache before
    // creating anything. Existing flash is intentionally mutable.
    if (crypto.createHash('sha256').update(image).digest('hex') !== firmwareHash)
        throw new Error('Simulator flash seed checksum mismatch.');
    const root = context.storageUri?.fsPath || context.globalStorageUri?.fsPath;
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    let directory = root;
    for (const part of ['simulator-flash-v1', target, firmwareHash]) {
        directory = path.join(directory, part);
        try { fs.mkdirSync(directory, { mode: 0o700 }); }
        catch (error) { if (error.code !== 'EEXIST') throw error; }
        const entry = fs.lstatSync(directory);
        if (!entry.isDirectory() || entry.isSymbolicLink())
            throw new Error('Unsafe simulator storage directory.');
    }
    try { return validateFlash(file); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }

    const contents = Buffer.alloc(FLASH_BYTES, 0xff);
    image.copy(contents, offset);
    const temp = file + '.' + crypto.randomBytes(12).toString('hex') + '.tmp';
    try {
        const fd = fs.openSync(temp, 'wx', 0o600);
        try {
            fs.writeFileSync(fd, contents);
            fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
        // Publish atomically without replacing another session's flash.
        // The temporary file is on the same volume as the final file.
        try { fs.linkSync(temp, file); }
        catch (error) { if (error.code !== 'EEXIST') throw error; }
    } finally {
        try { fs.unlinkSync(temp); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    return validateFlash(file);
}

module.exports = { FLASH_BYTES, PERSISTENT_TARGETS, persistentFlashPath, preparePersistentFlash };
