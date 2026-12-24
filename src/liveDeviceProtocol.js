'use strict';

const { randomBytes } = require('crypto');
const { TextDecoder } = require('util');
const { isSafeDeviceEntryName } = require('./pathSafety');

// Limit raw REPL memory, transport time and staging space. Large and binary
// files remain available through the existing upload/download workflow.
const MAX_BYTES = 8192;
const textExtensions = /\.(py|txt|json|csv|ini|cfg|md|log|toml|yaml|yml)$/i;

function validatePath(path) {
    if (typeof path !== 'string' || !path.startsWith('/') ||
        !path.slice(1).split('/').every(isSafeDeviceEntryName) ||
        !textExtensions.test(path)) {
        throw new Error('Select an existing supported text file on the device.');
    }
    return path;
}

function validateText(value) {
    const bytes = Buffer.from(value);
    if (bytes.length > MAX_BYTES || bytes.includes(0)) throw new Error('Only text files up to 8 KiB can be edited.');
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return bytes;
}

function marker() { return 'MPS_' + randomBytes(12).toString('hex'); }

function responseLine(response, prefix) {
    if (response.stderr && response.stderr.trim()) throw new Error('Device reported an error.');
    const matches = String(response.stdout || '').split(/\r?\n/).filter(line => line.startsWith(prefix));
    if (matches.length !== 1) throw new Error('Missing or ambiguous device acknowledgement.');
    return matches[0].slice(prefix.length);
}

async function readRemote(connection, path, { allowMissing = false } = {}) {
    validatePath(path);
    const tag = marker() + ':';
    const script = [
        'import os as _os, machine as _m, binascii as _b',
        '_p = ' + JSON.stringify(path),
        '_identity = _b.hexlify(_m.unique_id()).decode()',
        'def _read():',
        '    try: _size = _os.stat(_p)[6]',
        '    except OSError as _e:',
        '        if _e.args and _e.args[0] == 2: return "MISSING"',
        '        raise',
        '    if _size > ' + MAX_BYTES + ': raise ValueError("File too large")',
        '    with open(_p, "rb") as _f:',
        '        _d = _f.read(' + (MAX_BYTES + 1) + ')',
        '    if len(_d) > ' + MAX_BYTES + ': raise ValueError("File too large")',
        '    return _b.hexlify(_d).decode()',
        'print(' + JSON.stringify(tag) + ' + _identity + ":" + _read())'
    ].join('\n');
    const payload = responseLine(await connection.runCodeSilently(script, 45), tag);
    const missing = /^((?:[0-9a-f]{2})+):MISSING$/.exec(payload);
    if (missing) {
        if (!allowMissing) throw new Error('Device file does not exist.');
        return { identity: missing[1], bytes: null };
    }
    const match = /^([0-9a-f]+):((?:[0-9a-f]{2})*)$/.exec(payload);
    if (!match || match[1].length % 2 || match[2].length > MAX_BYTES * 2) throw new Error('Invalid device read response.');
    return { identity: match[1], bytes: validateText(Buffer.from(match[2], 'hex')) };
}

function chunkLines(bytes, indent, expression) {
    const result = [];
    for (let i = 0; i < bytes.length; i += 256) {
        result.push(indent + expression(JSON.stringify(bytes.subarray(i, i + 256).toString('hex'))));
    }
    return result;
}

function compareFunction(name, bytes) {
    return [
        'def ' + name + '(_name):',
        '    with open(_name, "rb") as _f:',
        ...chunkLines(bytes, '        ', hex => 'if _f.read(' + (JSON.parse(hex).length / 2) + ') != _b.unhexlify(' + hex + '): return False'),
        '        return not _f.read(1)'
    ];
}

// A single device-side operation checks identity and the original bytes before
// modifying anything. It stages and verifies a sibling file, keeps the old
// file until replacement is verified, and never blindly retries a write.
function buildSave(path, identity, baseline, next, token) {
    validatePath(path);
    const oldBytes = validateText(baseline);
    const newBytes = validateText(next);
    if (!/^(?:[0-9a-f]{2})+$/.test(identity) || !/^[0-9a-f]{24}$/.test(token)) throw new Error('Invalid editing session.');
    const parent = path.slice(0, path.lastIndexOf('/') + 1);
    const stage = parent + '.mps-' + token + '.tmp';
    const backup = parent + '.mps-' + token + '.bak';
    const tag = 'MPS_' + token + ':';
    const script = [
        'import os as _os, machine as _m, binascii as _b',
        '_p = ' + JSON.stringify(path),
        '_stage = ' + JSON.stringify(stage),
        '_backup = ' + JSON.stringify(backup),
        'def _absent(_name):',
        '    try: _os.stat(_name)',
        '    except OSError as _e:',
        '        if _e.args and _e.args[0] == 2: return True',
        '        raise',
        '    return False',
        ...compareFunction('_old_matches', oldBytes),
        ...compareFunction('_new_matches', newBytes),
        'def _save():',
        '    if _b.hexlify(_m.unique_id()).decode() != ' + JSON.stringify(identity) + ': return "IDENTITY"',
        '    if _absent(_p) or not _old_matches(_p): return "CONFLICT"',
        '    if not _absent(_stage) or not _absent(_backup): return "COLLISION"',
        '    with open(_stage, "wb") as _f:',
        ...chunkLines(newBytes, '        ', hex => '_f.write(_b.unhexlify(' + hex + '))'),
        '        pass',
        '    if not _new_matches(_stage): raise OSError("Stage verification failed")',
        '    if not _old_matches(_p):',
        '        _os.remove(_stage)',
        '        return "CONFLICT"',
        '    _os.rename(_p, _backup)',
        '    try:',
        '        _os.rename(_stage, _p)',
        '        if not _new_matches(_p): raise OSError("Replacement verification failed")',
        '    except Exception:',
        '        if _absent(_p): _os.rename(_backup, _p)',
        '        raise',
        '    _os.remove(_backup)',
        '    return "OK"',
        'print(' + JSON.stringify(tag) + ' + _save())'
    ].join('\n');
    return { script, tag, stage, backup };
}

async function saveRemote(connection, path, identity, baseline, next) {
    const op = buildSave(path, identity, baseline, next, randomBytes(12).toString('hex'));
    let status;
    try {
        status = responseLine(await connection.runCodeSilently(op.script, 45), op.tag);
    } catch (_) {
        throw new Error('Save outcome is uncertain. Keep the editor open; inspect the device before retrying. Recovery files, if present: ' + op.backup + ' and ' + op.stage);
    }
    if (status === 'OK') return;
    if (status === 'CONFLICT') throw new Error('Device file changed or disappeared. Save blocked; keep your edits and reopen the device copy for comparison.');
    if (status === 'IDENTITY') throw new Error('Different physical device detected. Save blocked.');
    if (status === 'COLLISION') throw new Error('Recovery filename already exists. Save blocked.');
    throw new Error('Unknown save result; outcome is uncertain. Inspect device and recovery files before retrying: ' + op.backup + ' and ' + op.stage);
}


// Missing files are created only by an explicit manual action. No parent
// directories are created, and a file that appeared since the read is a conflict.
function buildCreate(path, identity, next, token) {
    validatePath(path);
    const bytes = validateText(next);
    if (!/^(?:[0-9a-f]{2})+$/.test(identity) || !/^[0-9a-f]{24}$/.test(token)) throw new Error('Invalid editing session.');
    const stage = path.slice(0, path.lastIndexOf('/') + 1) + '.mps-' + token + '.tmp';
    const tag = 'MPS_' + token + ':';
    const script = [
        'import os as _os, machine as _m, binascii as _b',
        '_p = ' + JSON.stringify(path),
        '_stage = ' + JSON.stringify(stage),
        'def _absent(_name):',
        '    try: _os.stat(_name)',
        '    except OSError as _e:',
        '        if _e.args and _e.args[0] == 2: return True',
        '        raise',
        '    return False',
        ...compareFunction('_new_matches', bytes),
        'def _create():',
        '    if _b.hexlify(_m.unique_id()).decode() != ' + JSON.stringify(identity) + ': return "IDENTITY"',
        '    if not _absent(_p): return "CONFLICT"',
        '    if not _absent(_stage): return "COLLISION"',
        '    with open(_stage, "wb") as _f:',
        ...chunkLines(bytes, '        ', hex => '_f.write(_b.unhexlify(' + hex + '))'),
        '        pass',
        '    if not _new_matches(_stage): raise OSError("Stage verification failed")',
        '    if not _absent(_p):',
        '        _os.remove(_stage)',
        '        return "CONFLICT"',
        '    _os.rename(_stage, _p)',
        '    if not _new_matches(_p): raise OSError("Creation verification failed")',
        '    return "OK"',
        'print(' + JSON.stringify(tag) + ' + _create())'
    ].join('\n');
    return { script, tag, stage };
}

async function createRemote(connection, path, identity, next) {
    const op = buildCreate(path, identity, next, randomBytes(12).toString('hex'));
    let status;
    try {
        status = responseLine(await connection.runCodeSilently(op.script, 45), op.tag);
    } catch (_) {
        throw new Error('Creation outcome is uncertain. Inspect target and staging file before retrying: ' + op.stage);
    }
    if (status === 'OK') return;
    if (status === 'IDENTITY') throw new Error('Different physical device detected. Creation blocked.');
    if (status === 'CONFLICT') throw new Error('Device file appeared since inspection. Creation blocked.');
    if (status === 'COLLISION') throw new Error('Staging filename already exists. Creation blocked.');
    throw new Error('Unknown creation result; outcome is uncertain. Inspect device and staging file before retrying: ' + op.stage);
}

module.exports = { MAX_BYTES, validatePath, validateText, responseLine, buildSave, readRemote, saveRemote, buildCreate, createRemote };
