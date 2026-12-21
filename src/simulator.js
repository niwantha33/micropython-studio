'use strict';

const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const https = require('https');
const crypto = require('crypto');
const net = require('net');
const { DEFAULT_TARGET, getTarget, isTargetEnabled } = require('./simulatorTargets');
const { spawn, execFile } = require('./environmentUse');
const { getVenvPythonPath, getVenvPythonPathFolder } = require('./commonFxn');

const SIMULATOR_PORT = 4444;
const SIMULATOR_HOST = '127.0.0.1';
let activeSession = null;

function checkSession(session) {
    if (activeSession !== session || session.cancelled || session.closed)
        throw new Error('Simulator startup cancelled.');
}

function portAvailable() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once('error', error => {
            if (error.code === 'EADDRINUSE') resolve(false);
            else reject(error);
        });
        server.listen({ host: SIMULATOR_HOST, port: SIMULATOR_PORT, exclusive: true }, () => {
            server.close(error => error ? reject(error) : resolve(true));
        });
    });
}

// A timeout never releases ownership: only the child's close event does.
async function waitForClose(session, milliseconds) {
    if (session.closed) return true;
    let timer;
    try {
        return await Promise.race([
            session.closeTask.then(() => true),
            new Promise(resolve => { timer = setTimeout(() => resolve(false), milliseconds); })
        ]);
    } finally { clearTimeout(timer); }
}

async function terminate(session) {
    if (!session.child || session.closed) return;
    try { session.child.kill(); } catch (_) { /* still wait for confirmed close */ }
    if (await waitForClose(session, 2000)) return;
    try { session.child.kill('SIGKILL'); } catch (_) { /* report if still alive */ }
    if (!await waitForClose(session, 3000))
        throw new Error('Simulator did not terminate. Stop again before restarting.');
}

function finishSession(session) {
    if (activeSession !== session || !session.startupDone ||
        (session.child && !session.closed)) return;
    activeSession = null;
    if (session.runtimeDir) {
        try { fs.rmSync(session.runtimeDir, { recursive: true, force: true, maxRetries: 3 }); }
        catch (_) { /* A stale extracted directory is never reused. */ }
    }
    session.onExit?.();
}

function waitForStartupDelay(session, milliseconds) {
    return new Promise(resolve => {
        const done = () => {
            clearTimeout(timer);
            session.controller.signal.removeEventListener('abort', done);
            resolve();
        };
        const timer = setTimeout(done, milliseconds);
        if (session.controller.signal.aborted) done();
        else session.controller.signal.addEventListener('abort', done, { once: true });
    });
}
const MAX_DOWNLOAD_BYTES = 400 * 1024 * 1024;
const ALLOWED_HOSTS = new Set([
    'github.com', 'objects.githubusercontent.com',
    'release-assets.githubusercontent.com', 'github-releases.githubusercontent.com'
]);
const SHA256 = /^[0-9a-f]{64}$/i;

function validateAsset(asset, kind) {
    if (!asset || typeof asset.url !== 'string' ||
        typeof asset.sha256 !== 'string' || !SHA256.test(asset.sha256)) {
        throw new Error('Unverified simulator ' + kind + ': missing a pinned SHA-256 checksum.');
    }
    let parsed;
    try { parsed = new URL(asset.url); }
    catch (_) { throw new Error('Invalid simulator download URL.'); }
    if (parsed.protocol !== 'https:' || !ALLOWED_HOSTS.has(parsed.hostname)) {
        throw new Error('Simulator assets must come from an approved HTTPS release host.');
    }
    // Checksum verification is mandatory even for release-tag URLs.
    return asset;
}

function loadVerifiedManifest(context, targetId = DEFAULT_TARGET) {
    const file = path.join(context.extensionPath, 'resource', 'simulator-manifest.json');
    let manifest;
    try { manifest = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (_) { throw new Error('Simulator is unavailable: no approved asset manifest is installed.'); }
    if (manifest.enabled !== true) {
        throw new Error('Simulator is disabled until verified QEMU and firmware releases are qualified. ' +
            String(manifest.reason || '').slice(0, 250));
    }
    const target = getTarget(targetId);
    if (!isTargetEnabled(target, manifest)) throw new Error('Simulator target is not qualified: ' + target.label);
    const platform = manifest.platforms && manifest.platforms[process.platform];
    const qemu = validateAsset(platform, 'QEMU');
    const selectedFirmware = targetId === DEFAULT_TARGET ? manifest.firmware : manifest.targets[targetId].firmware;
    const bundled = selectedFirmware?.bundled;
    if (bundled && !/^qemu\/[a-zA-Z0-9_-]+\.elf$/.test(bundled)) throw new Error('Invalid bundled firmware path.');
    const firmware = bundled ? selectedFirmware : validateAsset(selectedFirmware, 'firmware');
    if (!SHA256.test(firmware.sha256 || '')) throw new Error('Missing pinned firmware checksum.');
    if (qemu.packagePath && (['.', '..'].includes(qemu.packagePath.split('/')[0]) || !/^[a-zA-Z0-9._-]+\/bin\/qemu-system-arm(?:\.exe)?$/.test(qemu.packagePath)
        || !['zip', 'tar.gz'].includes(qemu.archiveType))) throw new Error('Invalid QEMU package layout.');
    if (qemu.arch && qemu.arch !== process.arch) throw new Error('QEMU is not qualified for this CPU architecture.');
    if (!SHA256.test(qemu.executableSha256 || '')) {
        throw new Error('Unverified simulator: QEMU executable checksum is missing.');
    }
    return { qemu, firmware };
}

/** Stream and verify the *entire* artifact, including files cached from older runs. */
function verifySha256(filePath, expected, signal) {
    return new Promise((resolve, reject) => {
        if (!SHA256.test(expected || '')) {
            reject(new Error('Missing pinned checksum'));
            return;
        }
        const stream = fs.createReadStream(filePath, { signal });
        const digest = crypto.createHash('sha256');
        let size = 0;
        stream.on('data', chunk => {
            size += chunk.length;
            if (size > MAX_DOWNLOAD_BYTES) {
                stream.destroy(new Error('Simulator artifact exceeds limit'));
            } else {
                digest.update(chunk);
            }
        });
        stream.on('error', reject);
        stream.on('end', () => {
            if (digest.digest('hex').toLowerCase() === expected.toLowerCase()) resolve();
            else reject(new Error('Simulator artifact SHA-256 mismatch: refusing to execute'));
        });
    });
}

function downloadFile(url, dest, sha256, redirects = 5, signal) {
    return new Promise((resolve, reject) => {
        if (!SHA256.test(sha256 || '')) {
            reject(new Error('No pinned checksum for simulator download'));
            return;
        }
        let target;
        try { target = new URL(url); }
        catch (err) { reject(err); return; }
        if (target.protocol !== 'https:' || !ALLOWED_HOSTS.has(target.hostname)) {
            reject(new Error('Simulator download URL is not an approved HTTPS host'));
            return;
        }
        let responseStarted = false;
        const request = https.get(target, { signal }, response => {
            responseStarted = true;
            if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
                response.resume();
                if (!response.headers.location || redirects <= 0) {
                    reject(new Error('Simulator download exceeded redirect limit'));
                    return;
                }
                resolve(downloadFile(new URL(response.headers.location, target).toString(),
                    dest, sha256, redirects - 1, signal));
                return;
            }
            if (response.statusCode !== 200) {
                response.resume();
                reject(new Error('Simulator download HTTP ' + response.statusCode));
                return;
            }
            const length = Number(response.headers['content-length'] || 0);
            if (length > MAX_DOWNLOAD_BYTES) {
                response.destroy();
                reject(new Error('Simulator download exceeds limit'));
                return;
            }
            const temporary = dest + '.' + crypto.randomBytes(8).toString('hex') + '.partial';
            const output = fs.createWriteStream(temporary, { flags: 'wx', mode: 0o600 });
            const hash = crypto.createHash('sha256');
            let size = 0;
            let settled = false;
            const fail = err => {
                if (settled) return;
                settled = true;
                const cleanup = () => fs.rm(temporary, { force: true }, () => reject(err));
                if (output.closed) cleanup();
                else output.once('close', cleanup);
                output.destroy();
                response.destroy();
            };
            response.on('data', chunk => {
                if (settled) return;
                size += chunk.length;
                if (size > MAX_DOWNLOAD_BYTES) {
                    fail(new Error('Simulator download exceeds limit'));
                } else {
                    hash.update(chunk);
                }
            });
            output.on('error', fail);
            response.on('error', fail);
            response.on('aborted', () => fail(new Error('Simulator download interrupted')));
            output.on('finish', () => {
                if (settled) return;
                if (hash.digest('hex').toLowerCase() !== sha256.toLowerCase()) {
                    fail(new Error('Simulator artifact checksum mismatch'));
                    return;
                }
                settled = true;
                output.close(err => {
                    if (err) { fs.rm(temporary, { force: true }, () => reject(err)); return; }
                    fs.rename(temporary, dest, renameErr => {
                        if (renameErr) fs.rm(temporary, { force: true }, () => reject(renameErr));
                        else resolve(dest);
                    });
                });
            });
            response.pipe(output);
        });
        request.setTimeout(30000, () => request.destroy(new Error('Simulator download timed out')));
        request.on('error', error => { if (!responseStarted) reject(error); });
    });
}

function extractZip(zipPath, destDir) {
    return new Promise((resolve, reject) => {
        const python = getVenvPythonPath(getVenvPythonPathFolder());
        if (!fs.existsSync(python)) {
            reject(new Error('Run MicroPython Studio Setup Environment before starting the simulator.'));
            return;
        }
        const extractor = path.join(__dirname, 'safe_extract.py');
        execFile(python, [extractor, zipPath, destDir], {
            timeout: 120000, maxBuffer: 1024 * 1024, windowsHide: true
        }, (error, _stdout, stderr) => {
            if (error) reject(new Error('Simulator archive rejected: ' +
                String(stderr || error.message).trim().slice(0, 500)));
            else resolve();
        });
    });
}

async function startSimulator(context, outputChannel, onConnect, onExit, targetId = DEFAULT_TARGET) {
    if (activeSession) {
        vscode.window.showInformationMessage('Simulator is already starting, running or stopping.');
        return false;
    }
    const session = {
        controller: new AbortController(), cancelled: false, closed: false,
        child: null, startupDone: false, stopTask: null, onExit
    };
    activeSession = session;
    // Reserve synchronously, before asset verification or any other await.
    session.startup = Promise.resolve().then(() => launch(session, context, outputChannel, onConnect, targetId));
    try {
        return await session.startup;
    } catch (error) {
        if (session.cancelled) return false;
        session.cancelled = true;
        session.controller.abort();
        await terminate(session);
        throw error;
    } finally {
        session.startupDone = true;
        if (!session.stopTask) finishSession(session);
    }
}

async function launch(session, context, outputChannel, onConnect, targetId) {
    checkSession(session);
    const signal = session.controller.signal;
    // Fail *before* downloading or executing any old unverified binary.
    const target = getTarget(targetId);
    const assets = loadVerifiedManifest(context, targetId);
    const binDir = path.join(context.extensionPath, 'bin');
    const qemuDir = path.join(binDir, 'qemu');
    let qemuBin = path.join(qemuDir,
        process.platform === 'win32' ? 'qemu-system-arm.exe' : 'qemu-system-arm');
    const firmwarePath = assets.firmware.bundled ? path.join(context.extensionPath, 'resource', assets.firmware.bundled) : path.join(binDir, 'qemu_firmware.elf');
    fs.mkdirSync(binDir, { recursive: true });

    if (assets.qemu.packagePath) {
        // Cache only the signed/hash-pinned archive. Extract a fresh copy for
        // each session so stale or modified sidecar libraries cannot be reused.
        const archive = path.join(binDir, 'qemu-' + assets.qemu.sha256 + '.' + assets.qemu.archiveType);
        session.runtimeDir = fs.mkdtempSync(path.join(binDir, 'qemu-run-'));
        qemuBin = path.join(session.runtimeDir, assets.qemu.packagePath);
        await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'Preparing verified QEMU simulator',
            cancellable: false
        }, async progress => {
            if (!fs.existsSync(archive)) await downloadFile(assets.qemu.url, archive, assets.qemu.sha256, 5, signal);
            await verifySha256(archive, assets.qemu.sha256, signal);
            checkSession(session);
            progress.report({ message: 'Extracting verified runtime...' });
            await extractZip(archive, session.runtimeDir);
            checkSession(session);
            await verifySha256(qemuBin, assets.qemu.executableSha256, signal);
            if (process.platform !== 'win32') fs.chmodSync(qemuBin, 0o755);
        });
    } else if (fs.existsSync(qemuBin)) {
        await verifySha256(qemuBin, assets.qemu.executableSha256, signal);
        checkSession(session);
    } else {
        await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'Downloading verified QEMU simulator',
            cancellable: false
        }, async progress => {
            const zipPath = path.join(binDir, 'qemu.zip');
            try {
                await downloadFile(assets.qemu.url, zipPath, assets.qemu.sha256, 5, signal);
                checkSession(session);
                progress.report({ message: 'Validating and extracting...' });
                await extractZip(zipPath, qemuDir);
                checkSession(session);
                await verifySha256(qemuBin, assets.qemu.executableSha256, signal);
                checkSession(session);
                if (process.platform !== 'win32') fs.chmodSync(qemuBin, 0o755);
            } finally {
                try { fs.rmSync(zipPath, { force: true }); } catch (_) {}
            }
        });
    }

    if (assets.firmware.bundled || fs.existsSync(firmwarePath)) {
        await verifySha256(firmwarePath, assets.firmware.sha256, signal);
    } else {
        await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'Downloading verified emulation firmware',
            cancellable: false
        }, () => downloadFile(assets.firmware.url, firmwarePath, assets.firmware.sha256, 5, signal));
    }

    checkSession(session);
    if (!await portAvailable()) throw new Error('Simulator TCP port 4444 is already in use. Close its owner before starting.');
    checkSession(session);
    outputChannel.appendLine('Launching verified QEMU ' + target.label + ' with semihosting disabled.');
    const args = [
        '-machine', target.id,
        '-cpu', target.cpu,
        '-kernel', firmwarePath,
        '-serial', 'tcp:127.0.0.1:4444,server,nowait',
        '-nographic',
        '-monitor', 'null',
        '-semihosting-config', 'enable=off'
    ];
    const child = spawn(qemuBin, args, { cwd: binDir, shell: false, windowsHide: true });
    session.child = child;
    let resolveClose;
    session.closeTask = new Promise(resolve => { resolveClose = resolve; });
    const visible = () => activeSession === session && !session.cancelled && !session.closed;
    child.stdout?.on('data', data => { if (visible()) outputChannel.append('[QEMU STDOUT] ' + data); });
    child.stderr?.on('data', data => { if (visible()) outputChannel.append('[QEMU STDERR] ' + data); });
    child.on('error', error => {
        session.processError = error;
        if (visible()) outputChannel.appendLine('QEMU failed: ' + error.message);
        // A kill error is not evidence of termination. Only close releases ownership.
    });
    child.once('close', code => {
        if (visible()) outputChannel.appendLine('QEMU exited with code ' + code);
        session.closed = true;
        session.controller.abort();
        resolveClose();
        if (!session.stopTask) finishSession(session);
    });

    // Allow QEMU to bind its server; never publish a port before it is listening.
    await waitForStartupDelay(session, 1500);
    if (session.processError) throw session.processError;
    checkSession(session);
    if (await portAvailable()) throw new Error('QEMU did not open its simulator TCP port.');
    checkSession(session);
    await onConnect?.('tcp:127.0.0.1:4444', signal);
    checkSession(session);
    session.connected = true;
    vscode.window.showInformationMessage('Simulator connected.');
    return true;
}

function stopSimulator() {
    const session = activeSession;
    if (!session) return Promise.resolve(false);
    if (session.stopTask) return session.stopTask;
    session.cancelled = true;
    session.controller.abort();
    // Cancel output immediately, but hold ownership through startup, callbacks,
    // process close and port release. Concurrent Stop calls share one result.
    session.stopTask = Promise.resolve().then(async () => {
        await terminate(session);
        await session.startup.catch(() => {});
        if (session.child && !session.closed) await terminate(session);
        if (session.child && !await portAvailable())
            throw new Error('Simulator exited but TCP port 4444 is still in use.');
        finishSession(session);
        vscode.window.showInformationMessage('Simulator stopped.');
        return true;
    }).finally(() => {
        session.stopTask = null;
        finishSession(session);
    });
    return session.stopTask;
}

function simulatorState() {
    if (!activeSession) return 'idle';
    if (activeSession.cancelled) return 'stopping';
    return activeSession.connected ? 'running' : 'starting';
}

module.exports = { startSimulator, stopSimulator, simulatorState, verifySha256, loadVerifiedManifest };
