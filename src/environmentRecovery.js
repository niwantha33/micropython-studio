'use strict';

/** REL-14C: persistent local setup state and conservative stale-lock recovery. */
const fs = require('fs').promises;
const path = require('path');
const { randomUUID } = require('crypto');

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const LEASE = new RegExp('^([1-9][0-9]*)-(' + UUID + ')$');
const BACKUP = new RegExp('^\\.venv-backup-' + UUID + '$');
const STATES = new Set(['RUNNING', 'FAILED', 'UNCERTAIN', 'READY']);
const PHASES = new Set(['PREPARE', 'CREATE', 'INSTALL', 'VALIDATE', 'COMPLETE']);
const JOURNAL = '.environment-setup-state.json';

async function statIfPresent(file, io = fs) {
    try { return await io.lstat(file); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function processIsAlive(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff) return true;
    try { process.kill(pid, 0); return true; }
    catch (error) { return error.code !== 'ESRCH'; }
}

async function ordinaryDirectory(file, io) {
    const stat = await statIfPresent(file, io);
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) {
        throw new Error('Unexpected Studio recovery path type. Setup stopped without changes.');
    }
    return stat;
}

/**
 * Each contender publishes its own uniquely named directory before listing
 * contenders. If two setup requests overlap, at most one can see no other
 * live owner. Stale entries are never mistaken for live-owner permission.
 * The legacy lock remains held during setup to block older Studio versions.
 */
async function withRecoveryLock(studio, operation, {
    io = fs, alive = processIsAlive, pid = process.pid,
    confirmRecovery = async () => false
} = {}) {
    await ordinaryDirectory(studio, io);
    await io.mkdir(studio, { recursive: true });
    const leases = path.join(studio, '.environment-setup-v2');
    await ordinaryDirectory(leases, io);
    await io.mkdir(leases, { recursive: true });
    const own = pid + '-' + randomUUID();
    const ownPath = path.join(leases, own);
    const legacy = path.join(studio, '.environment-setup.lock');
    await io.mkdir(ownPath);
    let legacyHeld = false;
    async function listStale() {
        const stale = [];
        for (const name of await io.readdir(leases)) {
            if (name === own) continue;
            const match = LEASE.exec(name);
            if (!match || !await ordinaryDirectory(path.join(leases, name), io)) {
                throw new Error('Unexpected setup lease. Setup stopped; contact Studio support.');
            }
            if (alive(Number(match[1]))) {
                throw new Error('Another Studio environment setup is active. Close the other Studio window or wait until setup finishes.');
            }
            stale.push(name);
        }
        return stale;
    }
    try {
        let stale = await listStale();
        let oldLock = await ordinaryDirectory(legacy, io);
        if (stale.length || oldLock) {
            if (!await confirmRecovery()) {
                return null;
            }
            stale = await listStale();
            oldLock = await ordinaryDirectory(legacy, io);
            // Never remove or recursively clean a foreign directory.
            if (oldLock) {
                if ((await io.readdir(legacy)).length) {
                    throw new Error('Unexpected legacy setup lock contents. Contact Studio support.');
                }
                await io.rename(legacy, path.join(studio, '.environment-setup-lock-preserved-' + randomUUID()));
            }
            for (const name of stale) {
                const match = LEASE.exec(name);
                if (alive(Number(match[1]))) throw new Error('A previous setup process is still active.');
                await io.rmdir(path.join(leases, name));
            }
        }
        // If an older Studio process acquired its lock meanwhile, mkdir fails.
        await io.mkdir(legacy);
        legacyHeld = true;
        return await operation();
    } finally {
        try {
            if (legacyHeld) await io.rmdir(legacy);
        } finally {
            await io.rmdir(ownPath);
        }
    }
}

function validJournal(value) {
    return value && value.schema === 1 && typeof value.attempt === 'string' &&
        new RegExp('^' + UUID + '$').test(value.attempt) &&
        STATES.has(value.state) && PHASES.has(value.phase) &&
        (value.backup === null || (typeof value.backup === 'string' && BACKUP.test(value.backup))) &&
        ((value.state === 'READY') === (value.phase === 'COMPLETE'));
}

async function readJournal(studio, io = fs) {
    const file = path.join(studio, JOURNAL);
    const info = await statIfPresent(file, io);
    if (!info) return null;
    if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) {
        throw new Error('Unsafe environment recovery journal. Contact Studio support; no environment changed.');
    }
    let value;
    try { value = JSON.parse(await io.readFile(file, 'utf8')); }
    catch (_) { throw new Error('Invalid environment recovery journal. Contact Studio support; no environment changed.'); }
    if (!validJournal(value)) throw new Error('Invalid environment recovery state. Contact Studio support.');
    return value;
}

async function writeJournal(studio, value, io = fs) {
    if (!validJournal(value)) throw new Error('Invalid setup journal transition.');
    const target = path.join(studio, JOURNAL);
    const temp = target + '-' + randomUUID() + '.tmp';
    const handle = await io.open(temp, 'wx', 0o600);
    try {
        await handle.writeFile(JSON.stringify(value) + '\n', 'utf8');
        await handle.sync();
    } finally { await handle.close(); }
    // Publish atomically; never truncate the previous recovery state.
    await io.rename(temp, target);
}

function newAttempt() {
    return { schema: 1, attempt: randomUUID(), state: 'RUNNING', phase: 'PREPARE', backup: null };
}

function requiresRestart(journal) {
    return !!journal && ['RUNNING', 'UNCERTAIN'].includes(journal.state);
}

function requiresRepair(journal) {
    return !!journal && journal.state !== 'READY';
}

function failureState(error) {
    return error && error.code === 'MPS_PROCESS_UNCERTAIN' ? 'UNCERTAIN' : 'FAILED';
}

module.exports = { withRecoveryLock, readJournal, writeJournal, newAttempt,
    requiresRestart, requiresRepair, failureState, processIsAlive };
