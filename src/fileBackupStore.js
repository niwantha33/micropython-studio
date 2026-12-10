'use strict';

const fs = require('fs');
const path = require('path');
const { createHash, randomBytes } = require('crypto');
const { validatePath, validateText, saveRemote, createRemote } = require('./liveDeviceProtocol');

const MAX_RECORDS = 512;
const MAX_RECORD_BYTES = 32 * 1024;
const idPattern = /^[0-9a-f]{32}$/;
const identityPattern = /^(?:[0-9a-f]{2}){1,64}$/;

function digest(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function encode(bytes) {
    if (bytes === null) return null;
    const data = validateText(bytes);
    return { data: data.toString('base64'), sha256: digest(data) };
}
function decode(value) {
    if (value === null) return null;
    if (!value || typeof value.data !== 'string' || typeof value.sha256 !== 'string' ||
        value.data.length > 11000) throw new Error('Invalid backup payload.');
    const bytes = validateText(Buffer.from(value.data, 'base64'));
    if (bytes.toString('base64') !== value.data || digest(bytes) !== value.sha256) throw new Error('Backup checksum mismatch.');
    return bytes;
}
function validateRecord(raw, id) {
    if (!raw || raw.version !== 1 || raw.id !== id || !idPattern.test(id) ||
        typeof raw.identity !== 'string' || !identityPattern.test(raw.identity) || !Number.isFinite(Date.parse(raw.createdAt))) {
        throw new Error('Invalid backup record.');
    }
    const before = decode(raw.before);
    const intended = decode(raw.intended);
    if (intended === null) throw new Error('Invalid intended content.');
    return { id, identity: raw.identity, remote: validatePath(raw.remote), createdAt: raw.createdAt, before, intended };
}

class BackupStore {
    constructor(directory, limit = MAX_RECORDS) {
        this.directory = directory;
        this.limit = limit;
    }
    ensure() {
        fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
        const stat = fs.lstatSync(this.directory);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Backup directory is not a regular directory.');
    }
    filename(id) {
        if (!idPattern.test(id)) throw new Error('Invalid backup identifier.');
        return path.join(this.directory, id + '.json');
    }
    names() {
        this.ensure();
        return fs.readdirSync(this.directory).filter(name => /^[0-9a-f]{32}\.json$/.test(name));
    }
    read(id) {
        this.ensure();
        const name = this.filename(id);
        const stat = fs.lstatSync(name);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_RECORD_BYTES) throw new Error('Unsafe or oversized backup record.');
        return validateRecord(JSON.parse(fs.readFileSync(name, 'utf8')), id);
    }
    list() {
        const records = [];
        let invalid = 0;
        for (const name of this.names()) {
            try { records.push(this.read(name.slice(0, -5))); }
            catch (_) { invalid++; }
        }
        records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        return { records, invalid };
    }
    record(remote, identity, before, intended) {
        validatePath(remote);
        if (typeof identity !== 'string' || !identityPattern.test(identity)) throw new Error('Invalid device identity.');
        if (this.names().length >= this.limit) throw new Error('MCU backup history is full. Export and remove old records before writing.');
        const id = randomBytes(16).toString('hex');
        const raw = { version: 1, id, identity, remote, createdAt: new Date().toISOString(),
            before: encode(before), intended: encode(intended) };
        if (raw.intended === null) throw new Error('Missing intended content.');
        const json = JSON.stringify(raw);
        if (Buffer.byteLength(json) > MAX_RECORD_BYTES) throw new Error('Backup record too large.');
        const file = this.filename(id);
        const fd = fs.openSync(file, 'wx', 0o600);
        try {
            fs.writeFileSync(fd, json, 'utf8');
            fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
        // Fail closed on any host backup error. Partial records are retained
        // for inspection and never interpreted as valid restore data.
        this.read(id);
        return id;
    }
    remove(id) {
        this.read(id);
        fs.unlinkSync(this.filename(id));
    }
}

function createGuardedWriter(connection, store) {
    const uncertain = new Map();
    const key = (identity, remote) => identity + ':' + remote.toLowerCase();
    return {
        async write(remote, identity, before, intended, { recovery = false } = {}) {
            validatePath(remote);
            const next = validateText(intended);
            const prior = before === null ? null : validateText(before);
            const target = key(identity, remote);
            if (uncertain.has(target) && !recovery) throw new Error('Prior write outcome is uncertain. Inspect MCU recovery files and use explicit recovery. ' + uncertain.get(target));
            if (prior && prior.equals(next)) return { changed: false };
            const id = store.record(remote, identity, prior, next);
            try {
                if (prior === null) await createRemote(connection, remote, identity, next);
                else await saveRemote(connection, remote, identity, prior, next);
                uncertain.delete(target);
                return { changed: true, id };
            } catch (error) {
                if (/uncertain|Unknown (save|creation) result/i.test(error.message)) uncertain.set(target, error.message);
                throw new Error(error.message + ' Host backup: ' + id + '.');
            }
        }
    };
}

module.exports = { BackupStore, createGuardedWriter, validateRecord, MAX_RECORDS };
