'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { spawnPicoWorker, waitForPicoListener } = require('../../src/picoWorker');
const { waitForBoardRepl } = require('../../src/simulatorRepl');

async function main() {
    const [target, file] = process.argv.slice(2);
    assert.ok(['rp2040', 'rp2350'].includes(target) && file);
    const firmware = path.resolve(file);
    const hash = crypto.createHash('sha256').update(fs.readFileSync(firmware)).digest('hex');
    assert.equal(hash, require('../../resource/simulator-manifest.json').targets[target].firmware.sha256);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-pico-worker-'));
    let child, socket, closed, beforeRepair;
    const disk = require('../../src/simulatorStorage').persistentFlashPath({ storageUri: { fsPath: root } }, target, hash);
    try {
        for (let run = 0; run < 2; run++) {
            if (run === 1 && target === 'rp2350') {
                const corrupted = fs.readFileSync(disk);
                corrupted.fill(0, 0, 256);
                fs.writeFileSync(disk, corrupted);
                beforeRepair = corrupted;
            }
            const controller = new AbortController();
            child = spawnPicoWorker([target, firmware, root, hash]);
            let error;
            child.on('error', e => { error = e; });
            closed = new Promise(resolve => child.once('close', resolve));
            child.stdout.resume();
            child.stderr.resume();
            await waitForPicoListener(child, controller.signal);
            await waitForBoardRepl({ controller }, { target, timeoutMs: 30000, bootGraceMs: 1000 });
            await delay(350);
            socket = net.createConnection({ host: '127.0.0.1', port: 4444 });
            let output = '';
            socket.on('data', data => { output = (output + data.toString()).slice(-65536); });
            socket.on('error', e => { error = e; });
            await once(socket, 'connect');
            async function until(marker) {
                const deadline = Date.now() + 10000;
                while (!output.includes(marker)) {
                    if (error) throw error;
                    if (Date.now() > deadline) throw Error('Missing ' + JSON.stringify(marker) + ': ' + output);
                    await delay(20);
                }
            }
            socket.write('\r\x01');
            await until('raw REPL; CTRL-B to exit');
            output = '';
            socket.write('print("MPS_WORKER_OK")\x04');
            await until('\x04\x04>');
            assert.match(output, /MPS_WORKER_OK/);
            output = '';
            socket.write((run === 0 ? 'import os; f=open("/mps_worker.txt","w"); f.write("persistent"); f.close(); os.sync(); print("SAVED")' : 'print(open("/mps_worker.txt").read())') + '\x04');
            await until('\x04\x04>');
            assert.match(output, run === 0 ? /SAVED/ : /persistent/);
            if (run === 0) {
                // Guest sleep must fast-forward idle time: cycle-stepping a
                // waiting core made sleep(2) take tens of seconds, so a
                // NeoPixel loop looked stopped and disconnected mid-run.
                output = '';
                const sleepStarted = Date.now();
                socket.write('import time; t=time.ticks_ms(); time.sleep(2); print("SLEPT", time.ticks_diff(time.ticks_ms(), t))\x04');
                await until('\x04\x04>');
                assert.match(output, /SLEPT 2000/);
                assert.ok(Date.now() - sleepStarted < 8000,
                    'guest sleep(2) took ' + (Date.now() - sleepStarted) + 'ms wall time');
            }
            socket.destroy();
            socket = null;
            child.kill();
            assert.equal(await closed, 0);
            child = null;
        }
        if (target === 'rp2350') {
            const backups = fs.readdirSync(path.dirname(disk)).filter(name => name.startsWith('flash.bin.boot-recovery-'));
            assert.equal(backups.length, 1);
            assert.deepEqual(fs.readFileSync(path.join(path.dirname(disk), backups[0])), beforeRepair);
            console.log('PASS: corrupted Pico 2 boot blocks repaired, original disk backup retained, guest file persisted');
        }
        console.log('PASS: ' + target + ' worker startup, raw REPL, shutdown and restart');
    } finally {
        socket?.destroy();
        if (child) { child.kill('SIGKILL'); await closed; }
        fs.rmSync(root, { recursive: true, force: true });
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
