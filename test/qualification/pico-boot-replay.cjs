'use strict';

// The first console connection deliberately arrives after the guest prompt.
// This catches a boot prompt lost between emulator start and client attach.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');

async function main() {
    const [target, firmware] = process.argv.slice(2);
    assert.ok(['rp2040', 'rp2350'].includes(target) && firmware, 'Pass target and pinned UF2 path');
    const asset = require('../../resource/simulator-manifest.json').targets[target].firmware;
    const hash = crypto.createHash('sha256').update(fs.readFileSync(firmware)).digest('hex');
    assert.equal(hash, asset.sha256, 'Firmware must match the release manifest');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-pico-boot-'));
    const child = spawn(process.execPath, [
        path.resolve(__dirname, '../../src/picoSimulatorBridge.js'), target, path.resolve(firmware), root, hash
    ], { env: { ...process.env, MPS_PICO_BOOT_TRACE: '1' }, stdio: ['ignore', 'ignore', 'pipe'] });
    let trace = '', output = '', socket, closed = false, failure;
    const exit = new Promise(resolve => {
        child.once('error', error => { failure = error; closed = true; resolve(); });
        child.once('close', () => { closed = true; resolve(); });
    });
    child.stderr.on('data', chunk => { trace = (trace + chunk.toString()).slice(-8192); });
    async function until(predicate, milliseconds, description) {
        const deadline = Date.now() + milliseconds;
        while (!predicate()) {
            if (closed) throw failure || new Error('Pico bridge exited: ' + trace);
            if (Date.now() >= deadline) throw new Error('Timed out waiting for ' + description + ': ' + trace);
            await delay(20);
        }
    }
    try {
        await until(() => trace.includes('PICO_REPL_BOOTED'), 120000, 'guest boot');
        socket = net.createConnection({ host: '127.0.0.1', port: 4444 });
        socket.on('error', error => { failure = error; });
        socket.on('data', chunk => { output = (output + chunk.toString()).slice(-65536); });
        await Promise.race([once(socket, 'connect'), delay(10000, undefined, { ref: false }).then(() => { throw Error('TCP connect timeout'); })]);
        await until(() => output.includes('>>> '), 10000, 'replayed friendly prompt');
        output = '';
        socket.write('\r\x01');
        await until(() => output.includes('raw REPL; CTRL-B to exit'), 10000, 'raw REPL');
        output = '';
        socket.write('print("MPS_PICO_REPLAY_OK")\x04');
        await until(() => output.includes('\x04\x04>'), 10000, 'raw execution');
        assert.match(output, /MPS_PICO_REPLAY_OK/);
        console.log('PASS: ' + target + ' delayed first connection, prompt replay and raw execution');
    } finally {
        socket?.destroy();
        if (!closed) child.kill();
        await exit;
        fs.rmSync(root, { recursive: true, force: true });
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
