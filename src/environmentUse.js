'use strict';

/** REL-14D: coordinate covered host-tool users with the setup lease. */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { randomUUID } = require('crypto');
const child = require('child_process');
const { processIsAlive } = require('./environmentRecovery');

const BUSY = 'Studio environment maintenance is active. Finish Setup or Repair Development Environment before using device tools.';
const USE = '.environment-use-v1';
const OWNER = /^([1-9][0-9]*)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const defaultStudio = () => path.join(os.homedir(), '.micropython-studio');

function stat(file) {
    try { return fs.lstatSync(file); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
function directory(file) {
    const entry = stat(file);
    if (entry && (!entry.isDirectory() || entry.isSymbolicLink())) throw new Error('Unexpected Studio operation coordination path.');
    return entry;
}
function entries(file) {
    return directory(file) ? fs.readdirSync(file) : [];
}
function assertAvailable(studio = defaultStudio()) {
    directory(studio);
    if (directory(path.join(studio, '.environment-setup.lock')) ||
        entries(path.join(studio, '.environment-setup-v2')).length) {
        throw new Error(BUSY);
    }
    const journal = path.join(studio, '.environment-setup-state.json');
    const entry = stat(journal);
    if (entry) {
        if (!entry.isFile() || entry.isSymbolicLink() || entry.size > 4096) throw new Error(BUSY);
        let value;
        try { value = JSON.parse(fs.readFileSync(journal, 'utf8')); }
        catch (_) { throw new Error(BUSY); }
        if (!value || value.schema !== 1 || value.state !== 'READY' || value.phase !== 'COMPLETE') {
            throw new Error('Studio environment requires recovery. Run Repair Development Environment.');
        }
    }
}

/** Publish before checking maintenance, so a racing setup sees the user or
 * the user sees the setup. Keep the lease until the operation actually ends. */
function beginUse(studio = defaultStudio()) {
    assertAvailable(studio);
    fs.mkdirSync(studio, { recursive: true });
    const dir = path.join(studio, USE);
    directory(dir);
    fs.mkdirSync(dir, { recursive: true });
    const own = path.join(dir, process.pid + '-' + randomUUID());
    fs.mkdirSync(own);
    let released = false;
    function release() {
        if (!released) { fs.rmdirSync(own); released = true; }
    }
    try { assertAvailable(studio); }
    catch (error) { release(); throw error; }
    return release;
}

function listUsers(studio = defaultStudio(), alive = processIsAlive) {
    const dir = path.join(studio, USE);
    return entries(dir).map(name => {
        const match = OWNER.exec(name);
        const full = path.join(dir, name);
        if (!match || !directory(full) || fs.readdirSync(full).length) {
            throw new Error('Unexpected environment-use lease. Contact Studio support.');
        }
        return { name, live: alive(Number(match[1])) };
    });
}

function assertNoUsers(studio = defaultStudio()) {
    if (listUsers(studio).length) throw new Error('Studio host tools are active or were interrupted. Close other Studio windows and device terminals, then retry.');
}

/** Call only while holding setup lease and after explicit reboot confirmation. */
function clearInterruptedUsers(studio, alive = processIsAlive) {
    const users = listUsers(studio, alive);
    if (users.some(user => user.live)) throw new Error('Another Studio host tool is still active. Close it before repair.');
    for (const user of users) {
        if (alive(Number(OWNER.exec(user.name)[1]))) throw new Error('A previous Studio process is still active.');
        fs.rmdirSync(path.join(studio, USE, user.name));
    }
}

/** These wrappers never terminate a running customer tool to acquire repair. */
function track(start) {
    const release = beginUse();
    try {
        const proc = start();
        proc.once('close', () => {
            try { release(); }
            catch (_) { console.warn('Studio environment-use lease could not be released; repair may require recovery.'); }
        });
        return proc;
    } catch (error) {
        release();
        throw error;
    }
}
function withBackendReservation(args) {
    const { isBackend, backendLaunchOptions } = require('./serialHandoff');
    if (!isBackend(args[1])) return args;
    const result = [...args];
    const options = result[2];
    const configured = require('./wirelessCredentials').backendCredentialOptions(result[1],backendLaunchOptions(result[1],
        typeof options === 'object' && options !== null ? options : {},
        require('./connectionManager')));
    if (typeof options === 'function') result.splice(2, 0, configured);
    else result[2] = configured;
    return result;
}
function spawn(...args) { return track(() => child.spawn(...withBackendReservation(args))); }
function execFile(...args) { return track(() => child.execFile(...withBackendReservation(args))); }
 // Preserve Node's promisified execFile contract, including stdout/stderr
 // and the child handle; the wrapper must not bypass the use lease.
execFile[require('util').promisify.custom] = function (file, args, options) {
    let proc;
    const promise = new Promise((resolve, reject) => {
        proc = execFile(file, args, options, (error, stdout, stderr) => {
            if (error) {
                error.stdout = stdout;
                error.stderr = stderr;
                reject(error);
            } else resolve({ stdout, stderr });
        });
    });
    promise.child = proc;
    return promise;
};

module.exports = { beginUse, assertAvailable, listUsers, assertNoUsers, clearInterruptedUsers, spawn, execFile };
