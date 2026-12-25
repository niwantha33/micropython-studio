'use strict';

// Real QEMU process / raw REPL acceptance. Only the VS Code UI and Python
// discovery are replaced; downloads, checksum verification, spawn, and Stop
// are the production implementation. Never substitutes a CPython simulator.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');

const ROOT = path.resolve(__dirname, '../..');
const HOST = '127.0.0.1';
const PORT = 4444;

function loadSimulator(python) {
    const source = path.join(ROOT, 'src', 'simulator.js');
    const realRequire = createRequire(source);
    const module = { exports: {} };
    const vscode = {
        ProgressLocation: { Notification: 1 },
        window: {
            showInformationMessage() {},
            withProgress: (_options, fn) => fn({ report() {} })
        }
    };
    vm.runInNewContext(fs.readFileSync(source, 'utf8'), {
        module, __dirname: path.dirname(source), process, URL, AbortController, Buffer,
        setTimeout, clearTimeout, setInterval, clearInterval,
        require(name) {
            if (name === 'vscode') return vscode;
            if (name === './commonFxn') return {
                getVenvPythonPath: () => python,
                getVenvPythonPathFolder: () => path.dirname(python)
            };
            return realRequire(name);
        }
    }, { filename: source });
    return module.exports;
}

function loadConnectionManager(python) {
    const source = path.join(ROOT, 'src', 'connectionManager.js');
    const realRequire = createRequire(source);
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(source, 'utf8'), {
        module, __dirname: path.dirname(source), process, Buffer, console,
        setTimeout, clearTimeout, setInterval, clearInterval,
        require(name) {
            if (name === 'vscode') return { workspace: { getConfiguration: () => ({ get: () => false }) } };
            if (name === './commonFxn') return {
                getVenvPythonPath: () => python,
                getVenvPythonPathFolder: () => path.dirname(python)
            };
            if (name === './environmentUse') return { spawn, assertAvailable() {} };
            if (name === './studioOutput') return { getStudioOutputChannel: () => ({ appendLine() {} }) };
            return realRequire(name);
        }
    }, { filename: source });
    return module.exports;
}

async function qualifyManagerReconnect(simulator, start, python, persistent) {
    const manager = loadConnectionManager(python);
    const virtualFiles = require('../../src/simulatorFileSession');
    const port = 'tcp:127.0.0.1:4444';
    const verify = async () => {
        assert.ok(manager.isConnected);
        assert.match((await manager.runCodeSilently('print("MPS_MANAGER_OK")')).stdout, /MPS_MANAGER_OK/);
        if (persistent) {
            await virtualFiles.probe(manager, port);
            assert.ok(virtualFiles.transferPort(port));
            assert.equal(typeof await manager.listDir('/'), 'string');
            await manager.writeFile('/mps_reconnect_probe.py', Buffer.from('value = 29019\n'));
            assert.match(await manager.listDir('/'), /mps_reconnect_probe.py/);
            const result = await manager.runCodeSilently('import os; print(open("/mps_reconnect_probe.py").read()); os.remove("/mps_reconnect_probe.py"); os.sync()');
            assert.match(result.stdout, /value = 29019/);
        }
    };
    try {
        await manager.connect(port);
        await verify();
        // A user may click reconnect while the previous daemon is closing.
        const closing = manager.disconnect();
        assert.equal(manager.isConnected, false);
        if (persistent) assert.equal(virtualFiles.transferPort(port), false);
        await Promise.all([closing, manager.disconnect(), manager.connect(port)]);
        await verify();
        // events.once also rejects on 'error'; a transport-loss notification
        // is expected here, and the disconnect event is the actual gate.
        const disconnected = new Promise(resolve => manager.once('disconnected', resolve));
        assert.equal(await simulator.stopSimulator(), true);
        await Promise.race([disconnected, delay(12000, null, { ref:false }).then(() => {
            throw Error('Daemon did not notice simulator disconnect');
        })]);
        assert.equal(manager.isConnected, false);
        await assert.rejects(manager.connect(port), /./, 'Connection falsely succeeded with simulator stopped');
        assert.equal(await start(), true);
        await manager.connect(port);
        await verify();
        console.log('PASS: production ConnectionManager disconnect, concurrent reconnect, filesystem re-probe and simulator restart');
    } finally {
        await manager.disconnect();
    }
}

async function connect() {
    const socket = net.createConnection({ host: HOST, port: PORT });
    socket.on('error', () => {}); // Errors are observed by the awaiting operation.
    try {
        await Promise.race([
            once(socket, 'connect'),
            delay(5000, null, { ref: false }).then(() => { throw Error('TCP connect timeout'); })
        ]);
        return socket;
    } catch (error) {
        socket.destroy();
        throw error;
    }
}

class RawRepl {
    constructor(socket) {
        this.socket = socket;
        this.buffer = Buffer.alloc(0);
        this.closed = false;
        this.received = Buffer.alloc(0);
        socket.on('data', data => {
            this.buffer = Buffer.concat([this.buffer, data]);
            this.received = Buffer.concat([this.received, data]);
            if (this.received.length > 1024 * 1024) socket.destroy();
        });
        socket.on('close', () => { this.closed = true; });
    }
    async readUntil(marker, timeout = 10000) {
        const deadline = Date.now() + timeout;
        marker = Buffer.from(marker);
        while (Date.now() < deadline) {
            const index = this.buffer.indexOf(marker);
            if (index >= 0) {
                const end = index + marker.length;
                const result = this.buffer.subarray(0, end);
                this.buffer = this.buffer.subarray(end);
                return result.toString('utf8');
            }
            if (this.closed) throw Error('REPL closed before expected response');
            await delay(20);
        }
        throw Error('MicroPython raw REPL response timed out waiting for ' + JSON.stringify(marker.toString()) + '; received ' + JSON.stringify(this.buffer.toString('utf8').slice(-500)));
    }
    async enter() {
        this.socket.write('\r\x03\x03');
        await delay(150);
        this.socket.write('\r\x01');
        await this.readUntil('raw REPL; CTRL-B to exit\r\n>');
        this.buffer = Buffer.alloc(0);
    }
    async execute(source) {
        this.socket.write(source + '\x04');
        await this.readUntil('OK');
    }
}

async function assertPortFree() {
    const server = net.createServer();
    try {
        await new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen({ host: HOST, port: PORT, exclusive: true }, resolve);
        });
    } finally {
        if (server.listening) await new Promise((resolve, reject) =>
            server.close(error => error ? reject(error) : resolve()));
    }
}

async function main() {
    const targetId = process.env.MPS_QEMU_TARGET || 'mps2-an385';
    const manifestPath = path.resolve(process.argv[2] || path.join(ROOT, 'resource', 'simulator-manifest.json'));
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.enabled, true, 'No enabled, approved simulator asset manifest; live qualification blocked');
    // Keep the verified launch command. On Windows Store Python, sys.executable
    // can point into a protected package directory while the launch alias works.
    const python = process.env.MPS_QUALIFY_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
    try {
        execFileSync(python, ['-I', '-c', 'import serial, mpremote'], { timeout: 10000, stdio: 'pipe' });
    } catch (error) {
        throw new Error('Live QEMU qualification needs Python with pyserial and mpremote. ' +
            'Run MicroPython Studio Setup Environment or set MPS_QUALIFY_PYTHON to its Python executable. ' +
            String(error.stderr || error.message).trim());
    }
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-qemu-live-'));
    const previousHome = [process.env.HOME, process.env.USERPROFILE];
    process.env.HOME = process.env.USERPROFILE = root;
    let simulator, socket, backend;
    try {
        fs.mkdirSync(path.join(root, 'resource'));
        fs.copyFileSync(manifestPath, path.join(root, 'resource', 'simulator-manifest.json'));
        const firmware = targetId === 'mps2-an385' ? manifest.firmware : manifest.targets?.[targetId]?.firmware;
        assert.ok(firmware, 'Target firmware is missing: ' + targetId);
        if (firmware.bundled) {
            assert.match(firmware.bundled, /^qemu\/[a-zA-Z0-9_-]+\.(?:elf|bin)$/);
            fs.mkdirSync(path.join(root, 'resource', 'qemu'), { recursive: true });
            fs.copyFileSync(path.join(ROOT, 'resource', firmware.bundled),
                path.join(root, 'resource', firmware.bundled));
        }
        simulator = loadSimulator(python);
        const assets = simulator.loadVerifiedManifest({ extensionPath: root }, targetId);
        if (assets.qemu?.library) {
            const rel = assets.qemu.library.path;
            fs.mkdirSync(path.dirname(path.join(root, 'resource', rel)), { recursive: true });
            fs.copyFileSync(path.join(ROOT, 'resource', rel), path.join(root, 'resource', rel));
        }
        const seed = process.env.MPS_SIMULATOR_ASSETS;
        if (seed && firmware.url) {
            const name = new URL(firmware.url).pathname.split('/').pop().split('-20260824')[0];
            const ext = targetId.startsWith('rp') ? '.uf2' : '.bin';
            fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
            fs.copyFileSync(path.join(seed, name + ext), path.join(root, 'bin', 'firmware-' + firmware.sha256 + ext));
        }
        // Optional local archive seed for network-restricted build hosts. The
        // production launcher still verifies its complete SHA-256 before use.
        const localArchive = targetId.startsWith('mps2-') ? process.env.MPS_QEMU_QUALIFY_ARCHIVE :
            targetId === 'esp32c6' ? process.env.MPS_ESP_C6_QUALIFY_ARCHIVE :
            targetId === 'esp32c3' ? process.env.MPS_ESP_RISCV_QUALIFY_ARCHIVE :
            targetId.startsWith('esp32') ? process.env.MPS_ESP_XTENSA_QUALIFY_ARCHIVE : undefined;
        if (localArchive && assets.qemu) {
            assert.ok(assets.qemu.archiveType, 'Seed requires a pinned package layout');
            fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
            fs.copyFileSync(localArchive, path.join(root, 'bin',
                'qemu-' + assets.qemu.sha256 + '.' + assets.qemu.archiveType));
        }
        await assertPortFree();
        const output = { append(msg) { if (process.env.MPS_SIMULATOR_TRACE === '1') process.stderr.write(String(msg)); }, appendLine(msg) { if (process.env.MPS_SIMULATOR_TRACE === '1') console.error(msg); } };
        const start = () => simulator.startSimulator({ extensionPath: root, storageUri: { fsPath: path.join(root, 'workspace-storage') } }, output, undefined, undefined, targetId);
        const first = start();
        assert.equal(await start(), false, 'Duplicate Start was accepted');
        assert.equal(await first, true, 'Cold simulator startup failed');
        socket = await connect();
        let repl = new RawRepl(socket);
        await repl.enter();
        await repl.execute('import sys; print(sys.implementation.name); print(sys.implementation._machine); print(42)');
        const result = await repl.readUntil('\x04\x04>');
        const identities = {
            esp32: 'ESP32', esp32s3: 'ESP32S3', esp32c3: 'ESP32-C3', esp32c6: 'ESP32-C6',
            rp2040: 'RP2040', rp2350: 'RP2350'
        };
        assert.ok(result.includes(identities[targetId] || targetId), 'Firmware machine identity mismatch: ' + result);
        assert.match(result, /micropython\r?\n[^\r\n]+\r?\n42\r?\n/);
        console.log('PASS: ' + (localArchive || seed ? 'preseeded assets' : 'cold download') + ', verified QEMU, real MicroPython raw REPL');
        // Mandatory qualification for enabled writable flash. This must not pass
        // when the guest has no filesystem or the host recreates the image.
        const { PERSISTENT_TARGETS } = require('../../src/simulatorStorage');
        const fullVfs = process.env.MPS_QUALIFY_VFS === '1' || firmware.storage === 'uart-nor-v1' || targetId === 'esp32c6';
        const qualifyVfs = fullVfs || PERSISTENT_TARGETS.includes(targetId);
        if (qualifyVfs) {
            assert.ok(PERSISTENT_TARGETS.includes(targetId) || firmware.storage === 'uart-nor-v1', 'Native persistent VFS is not qualified for ' + targetId);
            await repl.execute([
                'import os',
                'with open("/mps_vfs_probe.py", "w") as f:',
                ' f.write("value = 29017\\n")',
                'os.sync()',
                'print("MPS_VFS_WRITTEN", os.stat("/mps_vfs_probe.py")[6])',
                'print("MPS_VFS_CAPACITY", os.statvfs("/")[2])'
            ].join('\n'));
            const written = await repl.readUntil('\x04\x04>', 45000);
            assert.match(written, /MPS_VFS_WRITTEN 14/);
            assert.match(written, /MPS_VFS_CAPACITY [1-9][0-9]*/);
            // Exercise the production Python daemon, including its pacing,
            // raw-paste flow control and friendly-prompt recovery. A single
            // unpaced raw REPL send can overrun the Pico USB CDC input buffer.
            socket.destroy();
            socket = null;
            await delay(400);
            await require('./simulator-shell.cjs').withDaemonSession(ROOT, python, async ({send, wait, events}) => {
                const virtualFiles = require('../../src/simulatorFileSession');
                const disk = virtualFiles.diskFor('tcp:127.0.0.1:4444');
                assert.ok(disk, 'Launcher did not publish owned virtual storage');
                let requestId = 0;
                const connection = {
                    portName: 'tcp:127.0.0.1:4444', isConnected: true,
                    // Cortex/S3 NOR file ops are byte-polled UART + fsync; 5s daemon
                    // budget timed out in qualify (op 21). Match production 45s cap.
                    async runCodeSilently(code, executionTimeout = 45) {
                        const id = ++requestId;
                        send({action:'run_code',id,code,execution_timeout:executionTimeout});
                        const resultFor = () => events.find(event => event.type === 'run_result' && event.id === id);
                        await wait(() => Boolean(resultFor()), 65000);
                        const result = resultFor();
                        if (!result.success) {
                            console.error('Simulator daemon raw operation failed:', result.error || 'Unknown error');
                            throw new Error(result.error || 'Simulator raw execution failed');
                        }
                        if (result.stderr) console.error('Simulator guest raw error:', result.stderr);
                        return {stdout:result.stdout,stderr:result.stderr};
                    }
                };
                await virtualFiles.probe(connection, connection.portName);
                const guard = () => assert.strictEqual(virtualFiles.diskFor(connection.portName), disk);
                const { collectUploads, protectMutation } = require('../../src/protectedFileMutation');
                const { backupConnectedMcu } = require('../../src/fullMcuBackup');
                const { restoreConnectedMcu } = require('../../src/fullMcuRestore');
                const { readRemote } = require('../../src/liveDeviceProtocol');
                const backupRoot = path.join(root, 'vfs-acceptance-backups');
                const local = path.join(root, 'virtual-library.py');
                fs.writeFileSync(local, 'value = 29018\n');
                const upload = await protectMutation({ connection, root: backupRoot, guard,
                    action: {kind:'upload',entries:collectUploads([{local,remote:'/mps_vfs_upload.py'},{local,remote:'/lib/mps_vfs_library.py'}])} });
                assert.equal(upload.status, 'verified');
                assert.equal((await readRemote(connection,'/mps_vfs_upload.py')).bytes.toString(), 'value = 29018\n');
                assert.equal((await readRemote(connection,'/lib/mps_vfs_library.py')).bytes.toString(), 'value = 29018\n');
                const snapshot = await backupConnectedMcu({ connection,root:backupRoot,guard });
                assert.ok(snapshot.record.entries.some(entry => entry.path === '/mps_vfs_upload.py'));
                assert.ok(snapshot.record.entries.some(entry => entry.path === '/lib/mps_vfs_library.py'));
                // Keep the default qualification practical on the slower Pico
                // emulators. The full candidate gate still exercises all
                // destructive/recovery workflows; the normal gate always tests
                // verified backup, uploads to root and lib, and persistence.
                if (fullVfs) {
                    const renamed = await protectMutation({ connection,root:backupRoot,guard,
                        action:{kind:'rename',from:'/lib/mps_vfs_library.py',to:'/lib/mps_vfs_renamed.py'} });
                    assert.equal(renamed.status,'verified');
                    const restored = await restoreConnectedMcu({ connection,root:backupRoot,guard,
                        source:snapshot.record,selected:['/lib/mps_vfs_library.py'],confirm:async()=>true });
                    assert.equal(restored.status,'verified');
                    for (const remote of ['/mps_vfs_upload.py','/lib/mps_vfs_library.py','/lib/mps_vfs_renamed.py']) {
                        assert.equal((await protectMutation({connection,root:backupRoot,guard,
                            action:{kind:'delete',path:remote,recursive:false}})).status,'verified');
                    }
                }
                if (targetId === 'esp32c6' || process.env.MPS_QUALIFY_PACKAGES === '1') {
                    const { installSimulatorPackage } = require('../../src/simulatorPackage');
                    const installed = await installSimulatorPackage({
                        python, extensionPath:ROOT, packageName:'logging', port:connection.portName, disk,
                        protect:async (port, action) => {
                            assert.equal(port, connection.portName);
                            assert.equal(action.virtualSession, disk.sessionId);
                            return protectMutation({connection, root:backupRoot, guard, action});
                        }
                    });
                    assert.equal(installed.status,'verified');
                    const imported = await connection.runCodeSilently(
                        'import logging; print("MPS_PACKAGE", logging.__file__); print(logging.getLogger("mps").name)');
                    assert.match(imported.stdout, /MPS_PACKAGE \/lib\/logging(?:\.py|\/__init__\.py)/);
                    assert.match(imported.stdout, /(?:^|\n)mps(?:\r?\n|$)/);
                    assert.ok((await readRemote(connection,'/lib/logging.py')).bytes.length > 0);
                    console.log('PASS: official logging package downloaded, protected upload, readback and import');
                }
            });
            await delay(400);
            socket = await connect();
            repl = new RawRepl(socket);
            await repl.enter();
            console.log('PASS: actual guest protected upload, readback and backup' +
                (fullVfs ? ', rename, restore and delete' : ''));
        }
        await repl.execute('import time\nwhile True:\n print("MPS_RUN_A")\n time.sleep_ms(100)\n');
        await repl.readUntil('MPS_RUN_A');
        const stop = simulator.stopSimulator();
        assert.equal(await simulator.startSimulator({ extensionPath: root }, output), false);
        assert.equal(await stop, true);
        await assertPortFree();
        socket.destroy();
        socket = null;
        assert.equal(simulator.simulatorState(), 'idle');
        console.log('PASS: running loop stopped and TCP port released');

        assert.equal(await start(), true, 'Warm simulator restart failed');
        socket = await connect();
        repl = new RawRepl(socket);
        await repl.enter();
        await repl.execute('print("MPS_RUN_B")');
        const next = await repl.readUntil('\x04\x04>');
        assert.match(next, /MPS_RUN_B/);
        assert.doesNotMatch(repl.received.toString('utf8'), /MPS_RUN_A/);
        if (qualifyVfs) {
            await repl.execute('import mps_vfs_probe; print("MPS_VFS_PERSISTED", mps_vfs_probe.value)');
            assert.match(await repl.readUntil('\x04\x04>', 45000), /MPS_VFS_PERSISTED 29017/);
            if (!fullVfs) {
                await repl.execute('import mps_vfs_upload, mps_vfs_library; print("MPS_VFS_PROTECTED_PERSISTED", mps_vfs_upload.value, mps_vfs_library.value)');
                assert.match(await repl.readUntil('\x04\x04>', 45000), /MPS_VFS_PROTECTED_PERSISTED 29018 29018/);
            }
            if (targetId === 'esp32c6' || process.env.MPS_QUALIFY_PACKAGES === '1') {
                await repl.execute('import logging; print("MPS_PACKAGE_PERSISTED", logging.getLogger("mps").name)');
                assert.match(await repl.readUntil('\x04\x04>', 45000), /MPS_PACKAGE_PERSISTED mps/);
            }
            await repl.execute('import os; os.remove("/mps_vfs_probe.py"); os.sync(); print("MPS_VFS_REMOVED")');
            assert.match(await repl.readUntil('\x04\x04>', 45000), /MPS_VFS_REMOVED/);
            console.log('PASS: guest filesystem write, capacity, restart/import and removal');
        }
        socket.destroy();
        socket = null;
        console.log('PASS: verified warm restart, B output without stale A');

        await require('./simulator-shell.cjs').qualifyShell(ROOT, python);
        await qualifyManagerReconnect(simulator, start, python, qualifyVfs);

        // Exercise the same Python command used by Studio's Run action.
        const script = path.join(root, 'main.py');
        const backendArgs = [path.join(ROOT, 'src', 'mps_backend.py'), '--python', python,
            'run_mcu', '--port', 'tcp:127.0.0.1:4444', '--file', script];
        await delay(250);
        fs.writeFileSync(script, 'import sys\nprint(sys.implementation.name)\nprint("MPS_BACKEND", 42)\n');
        const backendResult = execFileSync(python, backendArgs, { encoding: 'utf8', timeout: 20000 });
        assert.match(backendResult, /micropython\r?\nMPS_BACKEND 42/);
        fs.writeFileSync(script, 'import time\nwhile True:\n print("MPS_BACKEND_LOOP")\n time.sleep_ms(100)\n');
        backend = spawn(python, backendArgs, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        backend.stderr.resume();
        let backendOutput = '';
        backend.stdout.on('data', chunk => { backendOutput += chunk.toString(); });
        const backendClosed = once(backend, 'close');
        const loopDeadline = Date.now() + 15000;
        while (!backendOutput.includes('MPS_BACKEND_LOOP') && Date.now() < loopDeadline) await delay(20);
        assert.match(backendOutput, /MPS_BACKEND_LOOP/);
        assert.equal(await simulator.stopSimulator(), true);
        const [code] = await Promise.race([backendClosed, delay(5000, null, { ref: false }).then(() => {
            throw Error('Backend did not exit after simulator TCP disconnect');
        })]);
        assert.notEqual(code, 0, 'Disconnected loop incorrectly returned success');
        backend = null;
        await assertPortFree();
        console.log('PASS: production Python backend Run, active-loop disconnect and prompt exit');

        const cancelled = start();
        const stopped = simulator.stopSimulator();
        assert.equal(await cancelled, false);
        assert.equal(await stopped, true);
        await assertPortFree();
        console.log('PASS: immediate Stop during startup');
    } finally {
        socket?.destroy();
        if (backend && backend.exitCode === null) backend.kill();
        try {
            if (simulator) await simulator.stopSimulator();
        } finally {
            for (const [i, name] of ['HOME', 'USERPROFILE'].entries()) {
                if (previousHome[i] === undefined) delete process.env[name];
                else process.env[name] = previousHome[i];
            }
            // Do not erase an active process's executable on failed termination.
            if (!simulator || simulator.simulatorState() === 'idle')
                fs.rmSync(root, { recursive: true, force: true });
        }
    }
}

main().catch(error => { console.error('QEMU live qualification: FAIL — ' + error.message); process.exitCode = 1; });
