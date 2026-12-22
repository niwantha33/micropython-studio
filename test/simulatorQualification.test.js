'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createHash } = require('crypto');
const { startSimulator, stopSimulator, verifySha256, loadVerifiedManifest } = require('../src/simulator');

suite('Simulator qualification safety boundary', () => {
    async function fixture(action) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-sim-'));
        try {
            fs.mkdirSync(path.join(dir, 'resource'));
            const manifest = value => fs.writeFileSync(path.join(dir, 'resource', 'simulator-manifest.json'), JSON.stringify(value));
            await action(dir, manifest);
        } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    }
    test('shipped manifest either fails closed or requires approved executable and firmware hashes', async () => {
        const context = { extensionPath: path.resolve(__dirname, '..') };
        const manifest = require('../resource/simulator-manifest.json');
        if (manifest.enabled === true) {
            const assets = loadVerifiedManifest(context);
            assert.match(assets.qemu.sha256, /^[a-f0-9]{64}$/i);
            assert.match(assets.qemu.executableSha256, /^[a-f0-9]{64}$/i);
            assert.match(assets.firmware.sha256, /^[a-f0-9]{64}$/i);
        } else {
            await assert.rejects(startSimulator(context, {
                appendLine() { throw Error('Launch must not be attempted'); }
            }, () => { throw Error('Must not connect'); }), /disabled/);
        }
    });
    test('disabled or missing manifest prevents launch before any binary access', async () => {
        await fixture(async (dir, manifest) => {
            const context = { extensionPath: dir };
            const output = { appendLine() { throw Error('Launch must not be attempted'); } };
            await assert.rejects(startSimulator(context, output, () => { throw Error('Must not connect'); }), /no approved asset manifest/);
            manifest({ enabled: false, reason: 'unqualified' });
            await assert.rejects(startSimulator(context, output), /disabled/);
            assert.ok(!fs.existsSync(path.join(dir, 'bin')));
            stopSimulator();
        });
    });
    test('unapproved URL and missing executable digest are rejected', async () => {
        await fixture(async (dir, manifest) => {
            const good = { url: 'https://github.com/example/assets/releases/download/v1/qemu.zip', sha256: 'a'.repeat(64), executableSha256: 'b'.repeat(64) };
            const firmware = { url: 'https://github.com/example/assets/releases/download/v1/firmware.elf', sha256: 'c'.repeat(64) };
            const value = qemu => ({ enabled: true, platforms: { [process.platform]: qemu }, firmware });
            manifest(value({ ...good, url: 'https://example.org/qemu.zip' }));
            assert.throws(() => loadVerifiedManifest({ extensionPath: dir }), /approved HTTPS/);
            manifest(value({ ...good, executableSha256: '' }));
            assert.throws(() => loadVerifiedManifest({ extensionPath: dir }), /executable checksum/);
            manifest(value(good));
            assert.deepStrictEqual(loadVerifiedManifest({ extensionPath: dir }), { qemu: good, firmware });
        });
    });
    test('native C6 requires its isolated pinned runtime and exact source patch', async () => {
        await fixture(async (dir, manifest) => {
            const context = { extensionPath:dir };
            const c6 = require('../resource/simulator-manifest.json').targets.esp32c6;
            const qemu = {
                url:'https://github.com/example/assets/releases/download/v1/c6.zip',
                sha256:'a'.repeat(64), executableSha256:'b'.repeat(64),
                archiveType:'zip', arch:process.arch, qualification:'qualified',
                packagePath:'qemu-c6/bin/qemu-system-riscv32' + (process.platform === 'win32' ? '.exe' : ''),
                sourceCommit:'093b0c343e5457f16ead57d89cf2a75361cf3acf',
                patchSha256:'bc152fd021b1db101eab982e8260810261954ade4c7c1e9c1f311708badbadaf'
            };
            const value = asset => ({
                enabled:true, targets:{esp32c6:{...c6, qualification:'qualified'}},
                backends:{'qemu-riscv32-c6':{[process.platform]:asset}}
            });
            manifest(value(qemu));
            assert.deepStrictEqual(loadVerifiedManifest(context,'esp32c6').qemu,qemu);
            for (const asset of [
                {...qemu,patchSha256:'c'.repeat(64)},
                {...qemu,sourceCommit:'old'},
                {...qemu,packagePath:qemu.packagePath.replace('qemu-c6','qemu')}
            ]) {
                manifest(value(asset));
                assert.throws(() => loadVerifiedManifest(context,'esp32c6'), /runtime package or source revision/);
            }
        });
    });
    test('complete artifact hash accepts exact bytes and rejects changes', async () => {
        await fixture(async dir => {
            const file = path.join(dir, 'artifact');
            const data = Buffer.from('verified test fixture');
            fs.writeFileSync(file, data);
            const hash = createHash('sha256').update(data).digest('hex');
            await verifySha256(file, hash);
            fs.appendFileSync(file, 'tampered');
            await assert.rejects(verifySha256(file, hash), /mismatch/);
            await assert.rejects(verifySha256(file, ''), /Missing pinned checksum/);
        });
    });
});

// Run the production module in an isolated VM with controlled process and
// socket events. No board, QEMU download, external port or firmware required.
suite('Simulator lifecycle regression SIM-01–SIM-07', () => {
    const vm = require('vm');
    const { EventEmitter } = require('events');
    const { createRequire } = require('module');
    const sourcePath = path.resolve(__dirname, '../src/simulator.js');

    async function harness(action) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-sim-life-'));
        const children = [], messages = [], output = [], exits = [];
        let occupied = false;
        const manifest = { enabled: true, platforms: {}, firmware: {} };
        const hash = data => createHash('sha256').update(data).digest('hex');
        const bin = path.join(dir, 'bin');
        fs.mkdirSync(path.join(bin, 'qemu'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'resource'));
        fs.writeFileSync(path.join(bin, 'qemu', process.platform === 'win32' ? 'qemu-system-arm.exe' : 'qemu-system-arm'), 'qemu');
        fs.writeFileSync(path.join(bin, 'firmware-' + hash('firmware') + '.elf'), 'firmware');
        const url = 'https://github.com/example/assets/releases/download/v1/asset';
        manifest.platforms[process.platform] = { url, sha256: hash('archive'), executableSha256: hash('qemu') };
        manifest.firmware = { url, sha256: hash('firmware') };
        fs.writeFileSync(path.join(dir, 'resource', 'simulator-manifest.json'), JSON.stringify(manifest));
        const requireReal = createRequire(sourcePath);
        const mockRequire = name => {
            if (name === 'vscode') return { window: { showInformationMessage: m => messages.push(m) } };
            if (name === './commonFxn') return {};
            if (name === 'net') return { createServer() {
                const server = new EventEmitter();
                server.listen = (_options, ready) => queueMicrotask(() => {
                    if (occupied) server.emit('error', Object.assign(new Error('occupied'), { code: 'EADDRINUSE' }));
                    else ready();
                });
                server.close = callback => queueMicrotask(() => callback());
                return server;
            } };
            if (name === './environmentUse') return { spawn(_command, args) {
                const child = new EventEmitter();
                child.stdout = new EventEmitter();
                child.stderr = new EventEmitter();
                child.kills = [];
                child.args = args;
                child.kill = signal => { child.kills.push(signal || 'SIGTERM'); return true; };
                child.close = () => { occupied = false; child.emit('close', 0); };
                children.push(child);
                occupied = true;
                return child;
            } };
            return requireReal(name);
        };
        const module = { exports: {} };
        vm.runInNewContext(fs.readFileSync(sourcePath, 'utf8'), {
            require: mockRequire, module, process, URL, AbortController,
            setTimeout: (fn, ms) => setTimeout(fn, ms === 1500 ? 15 : ms === 2000 || ms === 3000 ? 60 : ms),
            clearTimeout
        }, { filename: sourcePath });
        const api = module.exports;
        const channel = { append: m => output.push(m), appendLine: m => output.push(m) };
        const start = (connect = () => {}) => api.startSimulator({ extensionPath: dir }, channel, connect, () => exits.push('exit'));
        try {
            await action({ ...api, start, children, messages, output, exits, occupy: value => { occupied = value; } });
        } finally {
            const stopped = api.stopSimulator();
            for (const child of children) if (!child.kills.length || api.simulatorState() !== 'idle') child.close();
            await stopped.catch(() => {});
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }

    async function until(predicate) {
        const deadline = Date.now() + 1000;
        while (!predicate()) {
            if (Date.now() > deadline) throw new Error('Expected lifecycle event did not occur');
            await new Promise(resolve => setTimeout(resolve, 2));
        }
    }

    test('SIM-01/02/05/06 Stop waits for close, duplicate commands share ownership and late output is ignored', async () => {
        await harness(async h => {
            const first = h.start();
            assert.strictEqual(await h.start(), false);
            assert.strictEqual(await first, true);
            const child = h.children[0];
            assert.equal(child.args[child.args.indexOf('-semihosting-config') + 1], 'enable=off');
            assert.ok(!child.args.includes('-semihosting'));
            child.stdout.emit('data', 'A');
            const stop = h.stopSimulator();
            assert.strictEqual(h.stopSimulator(), stop);
            await until(() => child.kills.length);
            assert.strictEqual(h.simulatorState(), 'stopping');
            assert.ok(!h.messages.includes('Simulator stopped.'));
            assert.strictEqual(await h.start(), false);
            child.stdout.emit('data', 'OLD');
            child.stderr.emit('data', 'OLD');
            child.close();
            assert.strictEqual(await stop, true);
            assert.ok(!h.output.some(m => m.includes('OLD')));
            assert.strictEqual(h.exits.length, 1);
            assert.strictEqual(await h.start(), true);
            assert.strictEqual(h.children.length, 2);
            child.stdout.emit('data', 'STALE');
            child.emit('error', new Error('stale error'));
            assert.strictEqual(h.simulatorState(), 'running');
            assert.strictEqual(h.exits.length, 1);
            assert.ok(!h.output.some(m => /STALE|stale error/.test(m)));
        });
    });

    test('SIM-04 immediate Stop cancels asynchronous startup before spawning', async () => {
        await harness(async h => {
            const start = h.start();
            const stop = h.stopSimulator();
            assert.strictEqual(await start, false);
            assert.strictEqual(await stop, true);
            assert.strictEqual(h.children.length, 0);
            assert.strictEqual(h.simulatorState(), 'idle');
            assert.strictEqual(h.exits.length, 1);
        });
    });

    test('SIM-03/04 Stop during readiness delay prevents connection; error and close notify once', async () => {
        await harness(async h => {
            let connected = 0;
            const start = h.start(() => connected++);
            await until(() => h.children.length === 1);
            const child = h.children[0];
            const stop = h.stopSimulator();
            child.emit('error', new Error('late error'));
            child.close();
            assert.strictEqual(await start, false);
            assert.strictEqual(await stop, true);
            assert.strictEqual(connected, 0);
            assert.strictEqual(h.exits.length, 1);
        });
    });

    test('SIM-06 rejects a foreign TCP listener without spawning or killing it', async () => {
        await harness(async h => {
            h.occupy(true);
            await assert.rejects(h.start(), /port 4444 is already in use/);
            assert.strictEqual(h.children.length, 0);
            assert.strictEqual(h.simulatorState(), 'idle');
        });
    });

    test('SIM-07 late connection completion cannot resurrect a stopped session', async () => {
        await harness(async h => {
            let complete, connectedSignal;
            const start = h.start((_port, signal) => {
                connectedSignal = signal;
                return new Promise(resolve => { complete = resolve; });
            });
            await until(() => complete);
            const stop = h.stopSimulator();
            assert.strictEqual(connectedSignal.aborted, true);
            h.children[0].close();
            assert.strictEqual(await h.start(), false);
            assert.strictEqual(h.simulatorState(), 'stopping');
            complete();
            assert.strictEqual(await start, false);
            assert.strictEqual(await stop, true);
            assert.ok(!h.messages.includes('Simulator connected.'));
            assert.strictEqual(h.exits.length, 1);
        });
    });

    test('SIM-01/06 failed termination retains ownership and allows a later Stop retry', async () => {
        await harness(async h => {
            assert.strictEqual(await h.start(), true);
            const child = h.children[0];
            await assert.rejects(h.stopSimulator(), /did not terminate/);
            assert.deepStrictEqual(child.kills, ['SIGTERM', 'SIGKILL']);
            assert.strictEqual(h.simulatorState(), 'stopping');
            assert.strictEqual(await h.start(), false);
            assert.ok(!h.messages.includes('Simulator stopped.'));
            const retry = h.stopSimulator();
            child.close();
            assert.strictEqual(await retry, true);
            assert.strictEqual(h.simulatorState(), 'idle');
        });
    });

    test('failed child startup releases reservation once, with no connection', async () => {
        await harness(async h => {
            const start = h.start(() => { throw Error('unexpected connect'); });
            await until(() => h.children.length === 1);
            h.children[0].emit('error', new Error('spawn failed'));
            h.children[0].close();
            await assert.rejects(start, /spawn failed/);
            assert.strictEqual(h.exits.length, 1);
            assert.strictEqual(h.simulatorState(), 'idle');
        });
    });
});
