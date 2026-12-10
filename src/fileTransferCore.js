'use strict';

const fs = require('fs');
const path = require('path');
const { isSafeProjectName, isSafeDeviceEntryName } = require('./pathSafety');
const { MAX_BYTES, validatePath, validateText } = require('./liveDeviceProtocol');

const MAX_FILES = 16;
function validateFolder(folder) {
    if (folder === '/') return folder;
    if (typeof folder !== 'string' || !folder.startsWith('/') ||
        !folder.slice(1).split('/').every(isSafeDeviceEntryName)) throw new Error('Invalid MCU destination directory.');
    return folder;
}
function destination(folder, name) {
    validateFolder(folder);
    if (!isSafeProjectName(name)) throw new Error('Unsafe or unsupported file name: ' + name);
    return validatePath((folder === '/' ? '' : folder) + '/' + name);
}
function assertUnique(names) {
    if (!names.length || names.length > MAX_FILES) throw new Error('Select 1–16 files per transfer.');
    if (new Set(names.map(name => name.toLowerCase())).size !== names.length) throw new Error('Duplicate destination file names; transfer blocked.');
}
function localSnapshot(file) {
    const resolved = path.resolve(file);
    const real = fs.realpathSync(resolved);
    const normalize = value => process.platform === 'win32' ? value.toLowerCase() : value;
    const stat = fs.lstatSync(resolved);
    if (normalize(real) !== normalize(resolved) || !stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) {
        throw new Error('Choose regular, non-linked text files up to 8 KiB.');
    }
    return { file: resolved, name: path.basename(resolved), bytes: validateText(fs.readFileSync(resolved)) };
}
function parseUriList(text, parseUri) {
    if (typeof text !== 'string' || text.length > 65536) throw new Error('Invalid drag payload.');
    const lines = text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
    if (!lines.length || lines.length > MAX_FILES) throw new Error('Select 1–16 local files.');
    return lines.map(line => {
        const uri = parseUri(line);
        if (uri.scheme !== 'file' || uri.authority || uri.query || uri.fragment) throw new Error('Only local file URIs are accepted.');
        return uri;
    });
}
module.exports = { MAX_FILES, validateFolder, destination, assertUnique, localSnapshot, parseUriList };
