'use strict';

const crypto = require('crypto');
const virtualFiles = require('./simulatorFileSession');
const { createVerifiedBackup, validPath, uidDigest, MAX_BYTES, MAX_ENTRIES } = require('./firmwareBackup');
const { parseRuntime, runtimeMatchesBoard, PROBE } = require('./firmwareRuntime');

const PAGE = 16;
const CHUNK = 4096;
const MAX_DEPTH = 12;
const BOARDS = ['RPI_PICO','RPI_PICO_W','RPI_PICO2','RPI_PICO2_W','esp32c3','esp32s3'];
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function buildRequest(op, remote, offset, tag) {
    if (!['list','read'].includes(op) || (remote !== '/' && !validPath(remote)) ||
        (op === 'read' && remote === '/') ||
        !Number.isSafeInteger(offset) || offset < 0 ||
        offset > (op === 'list' ? MAX_ENTRIES : MAX_BYTES)) throw new Error('Invalid snapshot request');
    const code = [
        'def _mps_full_backup():',
        ' import os, machine, binascii, json',
        ' p=' + JSON.stringify(remote),
        ' offset=' + offset,
        ' uid=binascii.hexlify(machine.unique_id()).decode()',
    ];
    if (op === 'list') code.push(
        ' names=[]',
        ' for row in os.ilistdir(p):',
        '  if len(names)>=' + MAX_ENTRIES + ': raise ValueError("entry limit")',
        '  name=row[0]',
        '  if not isinstance(name,str) or len(name)>80: raise ValueError("unsupported path")',
        '  names.append(name)',
        ' names.sort()',
        ' items=[]',
        ' for name in names[offset:offset+' + PAGE + ']:',
        '  st=os.stat((p if p!="/" else "")+"/"+name)',
        '  mode=st[0]&0xf000',
        '  if mode==0x4000: items.append([name,"D",0])',
        '  elif mode==0x8000: items.append([name,"F",st[6]])',
        '  else: raise ValueError("unsupported file type")',
        ' result=[len(names),items]');
    else code.push(
        ' size=os.stat(p)[6]',
        ' with open(p,"rb") as f:',
        '  f.seek(offset)',
        '  data=f.read(' + CHUNK + ')',
        ' if os.stat(p)[6]!=size: raise ValueError("file changed")',
        ' result=[size,binascii.hexlify(data).decode()]');
    code.push(' print(' + JSON.stringify(tag) + '+json.dumps([uid,result]))',
        '_mps_full_backup()', 'del _mps_full_backup');
    return code.join('\n');
}

async function request(connection, op, remote, offset, deviceId, guard) {
    guard();
    const tag = 'MPS_SNAPSHOT_' + crypto.randomBytes(12).toString('hex') + '=';
    let result;
    try { result = await connection.runCodeSilently(buildRequest(op,remote,offset,tag), 45); }
    catch (_) { throw new Error('MCU snapshot read failed; check USB connection and idle REPL'); }
    guard();
    if (!result || (result.stderr && result.stderr.trim())) throw new Error('MCU snapshot read failed');
    const rows = String(result.stdout || '').split(/\r?\n/).filter(line => line.startsWith(tag));
    if (rows.length !== 1 || rows[0].length > 20000) throw new Error('Invalid snapshot acknowledgement');
    let response;
    try { response = JSON.parse(rows[0].slice(tag.length)); }
    catch (_) { throw new Error('Invalid snapshot acknowledgement'); }
    if (!Array.isArray(response) || response.length !== 2 ||
        uidDigest(response[0], Boolean(virtualFiles.diskFor(connection.portName))) !== deviceId) throw new Error('Different physical MCU detected');
    return response[1];
}

// The caller owns the existing USB queue for the entire snapshot. No direct
// serial handoff, file creation, reset, package installation or device writes.
async function readSnapshot(read, guard) {
    const entries = [];
    const seen = new Set();
    let totalBytes = 0;
    async function walk(root, depth) {
        if (depth > MAX_DEPTH) throw new Error('MCU snapshot depth limit');
        let expected;
        for (let offset = 0; ; offset += PAGE) {
            guard();
            const response = await read('list',root,offset);
            guard();
            if (!Array.isArray(response) || response.length !== 2 ||
                !Number.isInteger(response[0]) || response[0] < 0 || response[0] > MAX_ENTRIES ||
                !Array.isArray(response[1])) throw new Error('Invalid MCU directory response');
            if (expected === undefined) expected = response[0];
            if (expected !== response[0] || response[1].length !== Math.min(PAGE,expected-offset)) {
                throw new Error('Directory changed during snapshot');
            }
            for (const item of response[1]) {
                if (!Array.isArray(item) || item.length !== 3 || typeof item[0] !== 'string' ||
                    item[0].includes('/') || !['D','F'].includes(item[1]) ||
                    !Number.isSafeInteger(item[2]) || item[2] < 0 ||
                    (item[1] === 'D' && item[2] !== 0)) throw new Error('Invalid MCU entry');
                const remote = (root === '/' ? '' : root) + '/' + item[0];
                const key = remote.toLowerCase();
                if (!validPath(remote) || seen.has(key)) throw new Error('Unsupported or colliding MCU filename; snapshot aborted');
                seen.add(key);
                if (seen.size > MAX_ENTRIES) throw new Error('MCU snapshot entry limit');
                if (item[1] === 'D') {
                    entries.push({type:'directory',path:remote});
                    await walk(remote,depth+1);
                    continue;
                }
                const size = item[2];
                if (size > MAX_BYTES-totalBytes) throw new Error('MCU snapshot exceeds 4 MiB');
                const chunks = [];
                // Even empty files are checked against the MCU.
                for (let pos = 0; pos < size || pos === 0; pos += CHUNK) {
                    guard();
                    const value = await read('read',remote,pos);
                    guard();
                    const length = Math.min(CHUNK,size-pos);
                    if (!Array.isArray(value) || value.length !== 2 || value[0] !== size ||
                        typeof value[1] !== 'string' || value[1].length !== length*2 ||
                        !/^(?:[0-9a-f]{2})*$/.test(value[1])) throw new Error('MCU file changed or read was incomplete');
                    chunks.push(Buffer.from(value[1],'hex'));
                }
                const bytes = Buffer.concat(chunks);
                totalBytes += bytes.length;
                entries.push({type:'file',path:remote,size,sha256:hash(bytes),data:bytes.toString('base64')});
            }
            if (offset+PAGE >= expected) break;
        }
    }
    await walk('/',0);
    return entries;
}

async function backupConnectedMcu({connection,root,guard,intentKind='manual-filesystem-backup'}) {
    guard();
    const disk = virtualFiles.diskFor(connection.portName);
    let identity;
    try {
        const result = await connection.runCodeSilently(PROBE,45);
        if (!result || (result.stderr && result.stderr.trim())) throw new Error('runtime probe failed');
        identity = parseRuntime(result.stdout, { allowVirtualUid: Boolean(disk) });
    } catch (_) { throw new Error('Could not verify MicroPython runtime identity'); }
    guard();
    const diskBoard = disk && ({rp2040: 'RPI_PICO', rp2350: 'RPI_PICO2'}[disk.target] || disk.target);
    const board = disk ? (runtimeMatchesBoard(identity, diskBoard) ? diskBoard : null) : BOARDS.find(id => runtimeMatchesBoard(identity,id));
    if (!board) throw new Error('Full snapshot currently supports Pico family, ESP32-C3 and ESP32-S3 MicroPython runtimes');
    return createVerifiedBackup({root,before:identity,board,
        intent:{kind:intentKind,scope:'visible-root-filesystem',transport:disk?'owned-simulator-daemon':'existing-usb-daemon',
            ...(disk ? {virtualDisk:disk.diskId} : {})},
        guard,readSnapshot:()=>readSnapshot((op,remote,offset)=>
            request(connection,op,remote,offset,identity.deviceId,guard),guard)});
}

module.exports = { backupConnectedMcu, readSnapshot, buildRequest, request, PAGE, CHUNK };
