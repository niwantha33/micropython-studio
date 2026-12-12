'use strict';
const { randomBytes } = require('crypto');
const { isSafeDeviceEntryName } = require('./pathSafety');
const LIMIT = 8192;
function validate(remote) {
    if (typeof remote !== 'string' || !remote.startsWith('/') ||
        !remote.slice(1).split('/').every(isSafeDeviceEntryName)) throw new Error('Unsafe MCU file path.');
}
async function run(connection, code, tag) {
    const result = await connection.runCodeSilently(code, 45);
    if (result.stderr && result.stderr.trim()) throw new Error(result.stderr);
    const lines = String(result.stdout || '').split(/\r?\n/).filter(l => l.startsWith(tag));
    if (lines.length !== 1) throw new Error('Missing or ambiguous file acknowledgement.');
    return lines[0].slice(tag.length);
}
async function read(connection, remote) {
    validate(remote);
    const tag = 'MPS_' + randomBytes(12).toString('hex') + ':';
    const code = [
        'import binascii as _b',
        'with open(' + JSON.stringify(remote) + ', "rb") as _f:',
        '    _d = _f.read(' + (LIMIT + 1) + ')',
        'if len(_d) > ' + LIMIT + ': raise ValueError("Shared serial file exceeds 8 KiB")',
        'print(' + JSON.stringify(tag) + ' + _b.hexlify(_d).decode())'
    ].join('\n');
    const hex = await run(connection, code, tag);
    if (!/^(?:[0-9a-f]{2})*$/.test(hex) || hex.length > LIMIT * 2) throw new Error('Invalid file response.');
    return Buffer.from(hex, 'hex');
}
async function write(connection, remote, buffer) {
    validate(remote);
    const bytes = Buffer.from(buffer);
    if (bytes.length > LIMIT) throw new Error('Experimental shared serial file limit is 8 KiB.');
    const token = randomBytes(12).toString('hex');
    const prefix = remote.slice(0, remote.lastIndexOf('/') + 1);
    const stage = prefix + '.mps-' + token + '.tmp';
    const backup = prefix + '.mps-' + token + '.bak';
    const tag = 'MPS_' + token + ':';
    const chunks = [];
    for (let i = 0; i < bytes.length; i += 256) chunks.push(bytes.subarray(i, i + 256).toString('hex'));
    const code = [
        'import os as _o, binascii as _b',
        '_p = ' + JSON.stringify(remote),
        '_s = ' + JSON.stringify(stage),
        '_bak = ' + JSON.stringify(backup),
        'def _exists(p):',
        '    try: _o.stat(p); return True',
        '    except OSError as e:',
        '        if e.args and e.args[0] == 2: return False',
        '        raise',
        'def _matches(p):',
        '    with open(p, "rb") as f:',
        ...chunks.map(h => '        if f.read(' + h.length / 2 + ') != _b.unhexlify(' + JSON.stringify(h) + '): return False'),
        '        return not f.read(1)',
        '_parent = ""',
        'for _part in _p.split("/")[1:-1]:',
        '    _parent += "/" + _part',
        '    if not _exists(_parent): _o.mkdir(_parent)',
        '    if not (_o.stat(_parent)[0] & 0x4000): raise OSError("Parent is not a directory")',
        'if _exists(_s) or _exists(_bak): raise OSError("Stage collision")',
        'with open(_s, "wb") as f:',
        ...chunks.map(h => '    f.write(_b.unhexlify(' + JSON.stringify(h) + '))'),
        '    pass',
        'if not _matches(_s): raise OSError("Stage verification failed")',
        'if _exists(_p):',
        '    if _o.stat(_p)[0] & 0x4000: raise OSError("Destination is a directory")',
        '    _o.rename(_p, _bak)',
        'try:',
        '    _o.rename(_s, _p)',
        '    if not _matches(_p): raise OSError("Replacement verification failed")',
        'except Exception:',
        '    if not _exists(_p) and _exists(_bak): _o.rename(_bak, _p)',
        '    raise',
        // Keep backup on successful replacement: no irreversible delete here.
        'print(' + JSON.stringify(tag + 'OK') + ')'
    ].join('\n');
    try {
        if (await run(connection, code, tag) !== 'OK') throw new Error('Upload not confirmed.');
    } catch (error) {
        throw new Error('Upload outcome uncertain; inspect before retrying. Recovery: ' + stage + ', ' + backup + '. ' + error.message);
    }
}
module.exports = { read, write, LIMIT };
