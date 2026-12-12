'use strict';

/** REL-14A/B: classify and preserve Studio-managed environments. */
const fs = require('fs').promises;
const path = require('path');
const { randomUUID } = require('crypto');
const { execFile } = require('child_process');
const { withRecoveryLock } = require('./environmentRecovery');

const PROBE = [
    'import json, sys, pathlib, importlib.metadata as md',
    'root = pathlib.Path(sys.argv[1])',
    'sites = [root / "Lib" / "site-packages", root / "lib" / ("python%d.%d" % sys.version_info[:2]) / "site-packages", root / "lib64" / ("python%d.%d" % sys.version_info[:2]) / "site-packages"]',
    'names = {d.metadata["Name"].lower().replace("_", "-") for d in md.distributions(path=[str(p) for p in sites]) if d.metadata["Name"]}',
    'print(json.dumps({"supported": sys.implementation.name == "cpython" and sys.version_info >= (3, 10), "retired": bool(names.intersection({"mpflash", "diskcache"})), "pip": "pip" in names}))'
].join('\n');

function capture(command, args, execute = execFile) {
    return new Promise((resolve, reject) => {
        execute(command, args, { shell: false, windowsHide: true, timeout: 10000,
            maxBuffer: 64 * 1024 }, (error, stdout) => {
            if (error) { reject(new Error('Python compatibility probe failed.')); return; }
            try { resolve(JSON.parse(String(stdout).trim())); }
            catch (_) { reject(new Error('Python compatibility probe returned invalid data.')); }
        });
    });
}

async function statIfPresent(file, io = fs) {
    try { return await io.lstat(file); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function inspectEnvironment(root, python, { io = fs, execute = execFile } = {}) {
    const entry = await statIfPresent(root, io);
    if (!entry) return { state: 'MISSING', reason: 'No existing environment.' };
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
        return { state: 'UNSAFE', reason: 'Studio environment path is not an ordinary directory.' };
    }
    const config = path.join(root, 'pyvenv.cfg');
    const cfg = await statIfPresent(config, io);
    const interpreter = await statIfPresent(python, io);
    if (!cfg || !interpreter) return { state: 'INCOMPLETE', reason: 'Environment files are missing.' };
    if (cfg.isSymbolicLink() || !cfg.isFile() ||
        (!interpreter.isFile() && !interpreter.isSymbolicLink())) {
        return { state: 'UNSAFE', reason: 'Unexpected environment file type.' };
    }
    const configText = await io.readFile(config, 'utf8');
    if (!/^\s*include-system-site-packages\s*=\s*false\s*$/mi.test(configText) ||
        /^\s*include-system-site-packages\s*=\s*true\s*$/mi.test(configText)) {
        return { state: 'INCOMPATIBLE', reason: 'Environment is not isolated from system packages.' };
    }
    let result;
    try {
        // Avoid executing legacy site startup hooks and importing retired packages.
        result = await capture(python, ['-I', '-S', '-c', PROBE, root], execute);
    } catch (_) {
        return { state: 'INCOMPLETE', reason: 'Existing Python cannot be verified.' };
    }
    if (!result || typeof result.supported !== 'boolean' ||
        typeof result.retired !== 'boolean' || typeof result.pip !== 'boolean') {
        return { state: 'INCOMPLETE', reason: 'Invalid Python compatibility result.' };
    }
    if (!result.supported) return { state: 'INCOMPATIBLE', reason: 'Unsupported Python version.' };
    if (result.retired) return { state: 'INCOMPATIBLE', reason: 'Retired MPFlash/DiskCache dependency detected.' };
    if (!result.pip) return { state: 'INCOMPLETE', reason: 'Package installer is missing.' };
    return { state: 'COMPATIBLE', reason: 'Existing isolated Python can be updated.' };
}

async function verifyBasePython(candidate, { execute = execFile, platform = process.platform,
    localAppData = process.env.LOCALAPPDATA } = {}) {
    const paths = platform === 'win32' ? path.win32 : path.posix;
    const identity = value => platform === 'win32' ? paths.normalize(value).toLowerCase() : paths.normalize(value);
    const script = 'import json, sys; print(json.dumps({"base": sys.prefix == sys.base_prefix, "executable": sys.executable}))';
    const probe = (command, args) => capture(command, [...args, '-I', '-c', script], execute);
    const valid = value => value && value.base === true && typeof value.executable === 'string' &&
        paths.isAbsolute(value.executable);
    const result = await probe(candidate.command, candidate.args);
    if (!valid(result)) {
        throw new Error('Select a base CPython installation, not a virtual environment, in Studio settings.');
    }
    // Pin a directly launchable absolute path before backing up anything.
    // Store Python may report a protected package executable even when its
    // app execution alias is the only path the extension host can launch.
    const same = value => valid(value) && identity(value.executable) === identity(result.executable);
    if (paths.isAbsolute(candidate.command) && candidate.args.length === 0 &&
        identity(candidate.command) === identity(result.executable)) {
        return { command: candidate.command, args: [] };
    }
    const commands = [result.executable];
    const store = platform === 'win32' &&
        /\\WindowsApps\\PythonSoftwareFoundation\.Python\.[^\\]+\\/i.test(result.executable);
    if (store) {
        if (paths.isAbsolute(candidate.command) && candidate.args.length === 0) {
            commands.push(candidate.command);
        }
        if (localAppData && paths.isAbsolute(localAppData)) {
            const aliases = paths.join(localAppData, 'Microsoft', 'WindowsApps');
            commands.push(paths.join(aliases, paths.basename(result.executable)),
                paths.join(aliases, 'python.exe'));
        }
    }
    const attempted = new Set();
    for (const command of commands) {
        if (attempted.has(identity(command))) continue;
        attempted.add(identity(command));
        try {
            if (same(await probe(command, []))) return { command, args: [] };
        } catch (_) {
            // Another absolute launcher may be usable; never fall back to PATH.
        }
    }
    throw new Error('Base CPython cannot be launched through a verified absolute path. ' +
        'Enable its Windows app execution alias or select a working python.org installation in Studio settings.');
}

async function withSetupLock(studio, operation, io = fs, options = {}) {
    return withRecoveryLock(studio, operation, { ...options, io });
}

async function preserveEnvironment(root, io = fs) {
    const entry = await statIfPresent(root, io);
    if (!entry || entry.isSymbolicLink() || !entry.isDirectory()) {
        throw new Error('Existing environment changed; setup stopped without migration.');
    }
    const backup = root + '-backup-' + randomUUID();
    if (await statIfPresent(backup, io)) throw new Error('Backup path already exists; setup stopped.');
    // Rename only the Studio-owned directory. Never delete or copy user files.
    await io.rename(root, backup);
    return backup;
}

/**
 * Consent and preflight must complete before renaming. Replacement is created
 * at its final path; a venv constructed elsewhere cannot safely be relocated.
 * On failure retain the backup and any incomplete replacement for later repair.
 */
async function prepareEnvironment({ root, python, inspect, consent, basePython, create, ensureIdle,
    onBackup = () => {}, beforeMutation = () => {}, verifyCreated = inspect, io = fs }) {
    const initialEntry = await statIfPresent(root, io);
    const initial = await inspect();
    if (initial.state === 'UNSAFE') throw new Error(initial.reason);
    if (initial.state === 'COMPATIBLE') return { state: initial.state, backup: null };
    const migrate = initial.state === 'INCOMPATIBLE' || initial.state === 'INCOMPLETE';
    if (!migrate && initial.state !== 'MISSING') throw new Error('Unexpected environment state.');
    if (migrate && !await consent(initial)) return { state: 'CANCELLED', backup: null };
    await ensureIdle();
    const host = await basePython();
    const relative = path.relative(root, path.resolve(host.command));
    if (!relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))) {
        throw new Error('Base Python must not be inside the environment being replaced.');
    }
    // Recheck after the dialog/probe. Do not overwrite a newly appeared directory.
    const latest = await inspect();
    const latestEntry = await statIfPresent(root, io);
    const sameEntry = !initialEntry && !latestEntry || initialEntry && latestEntry &&
        initialEntry.dev === latestEntry.dev && initialEntry.ino === latestEntry.ino;
    if (!sameEntry || latest.state !== initial.state || latest.reason !== initial.reason) {
        throw new Error('Environment changed during setup. Run setup again.');
    }
    await ensureIdle();
    await beforeMutation(initial);
    let backup = null;
    if (migrate) {
        backup = await preserveEnvironment(root, io);
        await onBackup(backup);
    }
    await io.mkdir(root); // exclusive creation at the canonical path
    await create(host, root);
    const result = await verifyCreated();
    if (result.state !== 'COMPATIBLE') {
        throw new Error('New environment did not pass compatibility checks. Preserved files have not been deleted.');
    }
    return { state: initial.state, backup, python };
}

module.exports = { inspectEnvironment, verifyBasePython, withSetupLock, preserveEnvironment, prepareEnvironment };
