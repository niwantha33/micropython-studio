'use strict';

const path = require('path');
const crypto = require('crypto');
const { isSimulatorPort } = require('./devicePortSelection');
const { PERSISTENT_TARGETS, NOR_TARGETS } = require('./simulatorStorage');
let active = null;
let verified = null;
let probeGeneration = 0;

// This registry is populated by the simulator launcher only after it owns a
// verified emulator process and a live console, never from a saved port.
function publish(target, flash, owner) {
    if (!(PERSISTENT_TARGETS.includes(target) || (NOR_TARGETS.includes(target) && owner?.nor?.file === flash)) || !path.isAbsolute(flash) || !owner || active)
        throw new Error('Invalid simulator filesystem session');
    const directory = path.dirname(flash);
    active = Object.freeze({
        target, directory,
        diskId: crypto.createHash('sha256').update(directory).digest('hex'),
        sessionId: crypto.randomBytes(16).toString('hex'),
        owner
    });
    return active;
}
function clear(owner) {
    if (active?.owner === owner) { active = null; verified = null; probeGeneration++; }
}
function diskFor(port) {
    return isSimulatorPort(port) ? active : null;
}
function invalidate(port) {
    if (isSimulatorPort(port)) { verified = null; probeGeneration++; }
}
function transferPort(port) {
    if (!port || /^(ws:|wss:)/i.test(port)) return false;
    return !/^tcp:/i.test(port) || Boolean(diskFor(port) && verified?.sessionId === active.sessionId);
}
async function probe(connection, port) {
    const disk = diskFor(port);
    if (!disk || connection.portName !== port || !connection.isConnected) throw new Error('No owned simulator shell');
    verified = null;
    const generation = ++probeGeneration;
    const tag = 'MPS_VFS_' + crypto.randomBytes(12).toString('hex') + '=';
    const code = [
        'import os, json, hashlib, binascii, machine',
        '_mps_vfs = os.statvfs("/")',
        'os.listdir("/")',
        'print(' + JSON.stringify(tag) + '+json.dumps([_mps_vfs[0],_mps_vfs[2],_mps_vfs[3],binascii.hexlify(hashlib.sha256(machine.unique_id()).digest()).decode()]))'
    ].join('\n');
    const result = await connection.runCodeSilently(code, 45);
    if (generation !== probeGeneration || diskFor(port) !== disk || !connection.isConnected || connection.portName !== port)
        throw new Error('Simulator session changed during filesystem probe');
    const lines = String(result?.stdout || '').split(/\r?\n/).filter(line => line.startsWith(tag));
    if (result?.stderr?.trim() || lines.length !== 1) throw new Error('Guest filesystem is not available');
    const data = JSON.parse(lines[0].slice(tag.length));
    if (!Array.isArray(data) || data.length !== 4 || !data.slice(0,3).every(Number.isSafeInteger) ||
        data[0] <= 0 || data[1] <= 0 || data[2] < 0 || data[2] > data[1] ||
        !Number.isSafeInteger(data[0] * data[1]) || !/^[a-f0-9]{64}$/.test(data[3]))
        throw new Error('Invalid guest filesystem capacity');
    verified = { sessionId: disk.sessionId, bytes: data[0] * data[1], free: data[0] * data[2] };
    return { ...verified };
}
function selection(scope) {
    const disk = diskFor(scope.port);
    return { ...scope, virtualSession: disk?.sessionId, virtualDisk: disk?.diskId };
}
function backupRoot(context, port, name) {
    if (/^tcp:/i.test(port || '')) {
        const disk = diskFor(port);
        if (!disk) throw new Error('This simulator has no supported persistent filesystem session.');
        return path.join(disk.directory, name);
    }
    return path.join(context.globalStorageUri.fsPath, name);
}
module.exports = { publish, clear, diskFor, transferPort, selection, backupRoot, probe, invalidate };
