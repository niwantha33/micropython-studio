'use strict';

const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const https = require('https');
const crypto = require('crypto');
const net = require('net');
const { adaptEsp32S3 } = require('./simulatorFirmware');
const { waitForBoardRepl } = require('./simulatorRepl');
const { spawnPicoWorker, waitForPicoListener } = require('./picoWorker');
const { PERSISTENT_TARGETS, preparePersistentFlash, persistentFlashPath } = require('./simulatorStorage');
const { startNor, TARGETS: NOR_TARGETS } = require('./simulatorNor');
const fileSession = require('./simulatorFileSession');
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
    fileSession.clear(session);
    activeSession = null;
    session.nor?.close();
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
    'release-assets.githubusercontent.com', 'github-releases.githubusercontent.com', 'micropython.org'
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
    const pico = target.backend.startsWith('rp');
    const platforms = target.backend === 'qemu-arm' ? manifest.platforms : manifest.backends?.[target.backend];
    const qemu = pico ? null : validateAsset(platforms?.[process.platform], 'QEMU');
    const selectedFirmware = targetId === DEFAULT_TARGET ? manifest.firmware : manifest.targets[targetId].firmware;
    const bundled = selectedFirmware?.bundled;
    if (selectedFirmware?.storage !== undefined && (selectedFirmware.storage !== 'uart-nor-v1' || !NOR_TARGETS.includes(targetId))) throw new Error('Invalid virtual NOR firmware capability.');
    if (bundled && (!/^qemu\/[a-zA-Z0-9_-]+\.(?:elf|bin)$/.test(bundled) ||
        !(target.backend === 'qemu-arm' ? bundled.endsWith('.elf') : targetId === 'esp32s3' && selectedFirmware.storage === 'uart-nor-v1' && bundled.endsWith('.bin')))) throw new Error('Invalid bundled firmware path.');
    const firmware = bundled ? selectedFirmware : validateAsset(selectedFirmware, 'firmware');
    if (!SHA256.test(firmware.sha256 || '')) throw new Error('Missing pinned firmware checksum.');
    if (qemu) {
        const executable = target.backend === 'qemu-arm' ? 'qemu-system-arm' :
            target.backend === 'qemu-xtensa' ? 'qemu-system-xtensa' : 'qemu-system-riscv32';
        if (qemu.packagePath && (['.', '..'].includes(qemu.packagePath.split('/')[0]) || !new RegExp('^[a-zA-Z0-9._-]+/bin/' + executable + '(?:\\.exe)?$').test(qemu.packagePath) ||
            !['zip', 'tar.gz', 'tar.xz'].includes(qemu.archiveType))) throw new Error('Invalid QEMU package layout.');
        if (targetId === 'esp32c6' && (qemu.archiveType !== 'zip' ||
            qemu.packagePath !== 'qemu-c6/bin/qemu-system-riscv32' + (process.platform === 'win32' ? '.exe' : '') ||
            qemu.sourceCommit !== '093b0c343e5457f16ead57d89cf2a75361cf3acf' ||
            qemu.patchSha256 !== 'bc152fd021b1db101eab982e8260810261954ade4c7c1e9c1f311708badbadaf'))
            throw new Error('Invalid ESP32-C6 runtime package or source revision.');
        if (qemu.arch && qemu.arch !== process.arch) throw new Error('QEMU is not qualified for this CPU architecture.');
        if (!SHA256.test(qemu.executableSha256 || ''))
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
        const extractor = path.join(__dirname, 'safe_extract.py');
        execFile(python, [extractor, zipPath, destDir], {
            timeout: 120000, maxBuffer: 1024 * 1024, windowsHide: true
        }, (error, _stdout, stderr) => {
            if (error?.code === 'ENOENT') reject(new Error('Run MicroPython Studio Setup Environment before starting the simulator.'));
            else if (error) reject(new Error('Simulator archive rejected: ' +
                String(stderr || error.message).trim().slice(0, 500)));
            else resolve();
        });
    });
}

async function startSimulator(context, outputChannel, onConnect, onExit, targetId = DEFAULT_TARGET, recoveryAttempt = false) {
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
    let retryFreshDisk = false;
    try {
        return await session.startup;
    } catch (error) {
        if (session.cancelled) return false;
        const failure = session.closed
            ? (session.processError || new Error('Simulator process exited during startup (code ' + session.exitCode + '). Check simulator output.'))
            : error;
        session.cancelled = true;
        fileSession.clear(session);
        session.controller.abort();
        await terminate(session);
        // A Pico guest that enumerates USB but never reaches the REPL is
        // usually stuck in its persistent disk (boot.py/main.py loop or a
        // damaged filesystem); firmware-block repair cannot fix that.
        // Offer to quarantine the disk byte-for-byte and retry once on a
        // fresh disk. Never delete or overwrite the user's disk.
        if (!recoveryAttempt && error?.simulatorFlash && fs.existsSync(error.simulatorFlash)) {
            const choice = await vscode.window.showErrorMessage(
                failure.message + ' The persistent simulator disk may contain startup code or a damaged filesystem: ' +
                error.simulatorFlash,
                'Quarantine disk and retry', 'Keep disk');
            if (choice === 'Quarantine disk and retry') {
                const quarantined = error.simulatorFlash + '.quarantine-' +
                    new Date().toISOString().replace(/[:.]/g, '-');
                fs.renameSync(error.simulatorFlash, quarantined);
                outputChannel.appendLine('Quarantined unbootable simulator disk at ' + quarantined +
                    '; retrying with a fresh disk.');
                retryFreshDisk = true;
            }
        }
        if (!retryFreshDisk) throw failure;
    } finally {
        session.startupDone = true;
        if (!session.stopTask) finishSession(session);
    }
    if (retryFreshDisk) {
        if (activeSession === session && session.closed) activeSession = null;
        return startSimulator(context, outputChannel, onConnect, onExit, targetId, true);
    }
    return false;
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
    const firmwareExtension = target.backend.startsWith('rp') ? '.uf2' : target.backend === 'qemu-arm' ? '.elf' : '.bin';
    const firmwarePath = assets.firmware.bundled ? path.join(context.extensionPath, 'resource', assets.firmware.bundled) :
        path.join(binDir, 'firmware-' + assets.firmware.sha256 + firmwareExtension);
    fs.mkdirSync(binDir, { recursive: true });

    if (assets.qemu?.packagePath) {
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
    } else if (!assets.qemu) {
        // Pico runs in the bundled, isolated JavaScript emulator process.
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
    let executable = qemuBin;
    let args;
    const childEnv = { ...process.env };
    if (assets.firmware.storage === 'uart-nor-v1') {
        session.nor = await startNor(context, target.id, assets.firmware.sha256);
        session.persistentFlash = session.nor.file;
        checkSession(session);
    }
    if (target.backend === 'qemu-arm') {
        // -icount sleep=on: without it QEMU busy-spins a host core while the
        // guest REPL polls UART (fan/heat with VS Code open, 25 Dec 2026).
        args = ['-machine', target.id, '-cpu', target.cpu, '-kernel', firmwarePath,
            '-icount', 'shift=auto,sleep=on',
            '-serial', 'tcp:127.0.0.1:4444,server,nowait', '-nographic', '-monitor', 'null',
            '-semihosting-config', 'enable=off'];
    } else if (target.backend.startsWith('rp')) {
        session.persistentFlash = persistentFlashPath(context, target.id, assets.firmware.sha256);
        const storageRoot = context.storageUri?.fsPath || context.globalStorageUri?.fsPath;
        args = [target.id, firmwarePath, storageRoot, assets.firmware.sha256];
    } else {
        if (!session.runtimeDir) session.runtimeDir = fs.mkdtempSync(path.join(binDir, 'sim-run-'));
        const source = fs.readFileSync(firmwarePath);
        const persistent = PERSISTENT_TARGETS.includes(target.id);
        let flash;
        if (persistent) {
            flash = preparePersistentFlash(context, target.id, assets.firmware.sha256, source);
            session.persistentFlash = flash;
        } else {
            // The adapted S3 guest has no usable physical flash driver yet.
            // Keep its boot image disposable until native filesystem support is qualified.
            flash = path.join(session.runtimeDir, 'flash.bin');
            const image = session.nor ? source : adaptEsp32S3(source);
            if (image.length > 4 * 1024 * 1024) throw new Error('Firmware exceeds flash size.');
            const contents = Buffer.alloc(4 * 1024 * 1024, 0xff);
            image.copy(contents);
            fs.writeFileSync(flash, contents);
        }
        args = ['-display', 'none', '-monitor', 'none', '-serial', 'tcp:127.0.0.1:4444,server,nowait',
            '-machine', target.id, '-drive', 'file=' + flash.replace(/,/g, ',,') + ',if=mtd,format=raw' +
                (persistent ? ',cache=writethrough' : '')];
        if (target.id === 'esp32c3' || target.id === 'esp32c6') args.push('-icount', '3');
        if (target.id === 'esp32c6') {
            const runtimeRoot = path.join(session.runtimeDir, 'qemu-c6');
            // The new backend is isolated from C3 and includes its exact ROM
            // and companion libraries inside the verified archive.
            args.push('-nic', 'none', '-L', path.join(runtimeRoot, 'share', 'qemu'));
            if (process.platform === 'linux') childEnv.LD_LIBRARY_PATH = path.join(runtimeRoot, 'lib');
        }
        if (target.id === 'esp32s3') args.push('-m', '4M');
        if (assets.qemu.library && process.platform === 'linux') {
            const lib = assets.qemu.library;
            if (lib.path !== 'simulator-libs/linux-x64/libslirp.so.0') throw new Error('Invalid simulator library path.');
            const source = path.join(context.extensionPath, 'resource', lib.path);
            await verifySha256(source, lib.sha256, signal);
            const libDir = path.join(session.runtimeDir, 'studio-lib');
            fs.mkdirSync(libDir);
            const copy = path.join(libDir, 'libslirp.so.0');
            fs.copyFileSync(source, copy);
            await verifySha256(copy, lib.sha256, signal);
            childEnv.LD_LIBRARY_PATH = libDir + (childEnv.LD_LIBRARY_PATH ? ':' + childEnv.LD_LIBRARY_PATH : '');
        }
    }
    if (session.nor) args.push('-serial', 'tcp:127.0.0.1:' + session.nor.port);
    outputChannel.appendLine('Launching verified ' + target.label + ' simulator.');
    const pico = target.backend.startsWith('rp');
    const child = pico ? spawnPicoWorker(args) :
        spawn(executable, args, { cwd: binDir, shell: false, windowsHide: true, env: childEnv });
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
        session.exitCode = code;
        fileSession.clear(session);
        session.controller.abort();
        resolveClose();
        if (!session.stopTask) finishSession(session);
    });

    // Wait for the guest REPL on board emulators before publishing the port.
    if (pico) await waitForPicoListener(child, signal);
    if (target.backend === 'qemu-arm' && !session.nor) await waitForStartupDelay(session, 1500);
    else {
        try {
            await waitForBoardRepl(session, target.backend.startsWith('rp')
                ? { target: target.label, timeoutMs: 45000, bootGraceMs: 5000, probeIntervalMs: 3000, interruptAfterMs: 25000 }
                : session.nor
                    // First NOR boot formats/mounts LittleFS over UART1;
                    // do not Ctrl-C a silent guest mid-mount at 25s.
                    ? { target: target.label, timeoutMs: 120000, bootGraceMs: 60000, interruptAfterMs: 60000, probeIntervalMs: 8000 }
                    : { target: target.label });
        } catch (error) {
            if (pico && session.persistentFlash) error.simulatorFlash = session.persistentFlash;
            throw error;
        }
        // Let the emulator observe the probe disconnect before the REPL client connects.
        await waitForStartupDelay(session, 350);
    }
    if (session.processError) throw session.processError;
    checkSession(session);
    if (await portAvailable()) throw new Error('QEMU did not open its simulator TCP port.');
    checkSession(session);
    if (session.persistentFlash) fileSession.publish(target.id, session.persistentFlash, session);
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
    fileSession.clear(session);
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

