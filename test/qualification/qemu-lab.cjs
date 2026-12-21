'use strict';

// Owner-run candidate qualification. Does not change the shipped manifest,
// install firmware, download executables, or publish a release.
const fs = require('fs');
const crypto = require('crypto');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { QemuDebugLab, allocateDebugEndpoints, debugArguments } = require('../../src/qemuDebugLab');
const { connectLoopback } = require('../../src/qemuDebugProtocol');

async function hash(file, expected) {
    if (!/^[0-9a-f]{64}$/i.test(expected || '')) throw Error('Missing candidate SHA-256');
    const digest = crypto.createHash('sha256');
    let size = 0;
    for await (const chunk of fs.createReadStream(file)) {
        size += chunk.length;
        if (size > 400 * 1024 * 1024) throw Error('Candidate artifact exceeds 400 MiB');
        digest.update(chunk);
    }
    if (digest.digest('hex') !== expected.toLowerCase()) throw Error('Candidate SHA-256 mismatch');
}
async function port() {
    const server = net.createServer();
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const value = server.address().port;
    await new Promise(resolve => server.close(resolve));
    return value;
}
async function exchange(socket, bytes, match, timeout = 5000) {
    return new Promise((resolve, reject) => {
        let buffer = '';
        const timer = setTimeout(() => finish(Error('Guest REPL response timeout')), timeout);
        function finish(error) {
            clearTimeout(timer);
            socket.removeListener('data', data);
            socket.removeListener('close', closed);
            socket.removeListener('error', finish);
            if (error) reject(error); else resolve(buffer);
        }
        function closed() { finish(Error('Guest REPL disconnected')); }
        function data(chunk) {
            buffer += chunk.toString('utf8');
            if (buffer.length > 65536) return finish(Error('Oversized guest REPL response'));
            if (match(buffer)) finish();
        }
        socket.on('data', data);
        socket.once('close', closed);
        socket.once('error', finish);
        socket.write(bytes);
    });
}
async function writeLed(socket, mask) {
    const command = 'import machine\nmachine.mem32[0x40028000] = ' + mask + '\nprint("QLAB_LED_OK")\n\x04';
    const reply = await exchange(socket, command, text => text.includes('\x04\x04>'));
    if (!reply.includes('QLAB_LED_OK') || /Traceback|Error:/.test(reply)) throw Error('Guest did not acknowledge the LED register write');
}
async function shutdown(child, closed) {
    if (!child) return;
    const wait = async ms => {
        let timer;
        try { return await Promise.race([closed.then(() => true), new Promise(resolve => { timer = setTimeout(() => resolve(false), ms); })]); }
        finally { clearTimeout(timer); }
    };
    try { child.kill(); } catch (_) {}
    if (await wait(2000)) return;
    try { child.kill('SIGKILL'); } catch (_) {}
    if (!await wait(3000)) throw Error('QEMU candidate did not terminate');
}
async function main() {
    const [, , qemuArg, elfArg, manifestArg, confirm] = process.argv;
    if (!qemuArg || !elfArg || !manifestArg || confirm !== '--confirm-isolated-candidate')
        throw Error('Usage: node test/qualification/qemu-lab.cjs <qemu executable> <AN385 MicroPython ELF> <candidate manifest.json> --confirm-isolated-candidate');
    const qemu = path.resolve(qemuArg), elf = path.resolve(elfArg);
    const manifest = JSON.parse(fs.readFileSync(manifestArg, 'utf8'));
    const platform = manifest.platforms?.[process.platform];
    await hash(qemu, platform?.executableSha256);
    await hash(elf, manifest.firmware?.sha256);
    if (manifest.debugLab?.machine !== 'mps2-an385' || manifest.debugLab?.protocol !== 1)
        throw Error('Candidate does not declare the AN385 debug protocol');
    console.log('QLAB-03 SHA-256 verification: PASS');
    const endpoint = await allocateDebugEndpoints();
    const serialPort = await port();
    if ([endpoint.qmpPort, endpoint.gdbPort].includes(serialPort)) throw Error('Ephemeral endpoint collision; rerun');
    const controller = new AbortController();
    let lab, socket, child, closed;
    try {
        child = spawn(qemu, ['-machine','mps2-an385','-cpu','cortex-m3','-kernel',elf,
            '-serial','tcp:127.0.0.1:' + serialPort + ',server,nowait',
            '-nographic','-monitor','null','-semihosting-config','enable=off',...debugArguments(endpoint)],
        { shell: false, windowsHide: true, stdio: ['ignore','ignore','ignore'] });
        closed = new Promise(resolve => child.once('close', resolve));
        child.once('error', () => controller.abort());
        child.once('close', () => controller.abort());
        lab = await QemuDebugLab.connect(endpoint, controller.signal);
        const initial = await lab.snapshot();
        if (initial.running || initial.registers.length !== 17) throw Error('CPU not halted at reset');
        await lab.control('step');
        const stepped = await lab.snapshot();
        if (stepped.running || stepped.registers.length !== 17) throw Error('Instruction step did not halt');
        const pc = stepped.registers.find(item => item.name === 'R15 / PC').value;
        await lab.control('addBreakpoint', pc);
        await lab.control('removeBreakpoint', pc);
        await lab.control('resume');
        console.log('QLAB-04 halted CPU registers / single step / breakpoint registration: PASS');
        socket = await connectLoopback(serialPort, controller.signal);
        // Interrupt only the isolated emulated candidate. Wait for the actual
        // MicroPython raw REPL handshake, not a fixed sleep or fake LED state.
        await exchange(socket, '\x03\x03\x01', text => /raw REPL; CTRL-B to exit[\s\S]*>/.test(text), 10000);
        await writeLed(socket, 3);
        const on = await lab.snapshot();
        if (!on.sample.leds.every(Boolean)) throw Error('Both LED bits did not turn on');
        await writeLed(socket, 0);
        const off = await lab.snapshot();
        if (off.sample.leds.some(Boolean)) throw Error('Both LED bits did not turn off');
        console.log('QLAB-04 guest writes / real FPGAIO LED state: PASS');
        await lab.control('pause');
        const halted = await lab.snapshot();
        if (halted.running || halted.registers.length !== 17) throw Error('CPU pause verification failed');
        const ram = await lab.readMemory(0x20000000, 32);
        if (ram.length !== 32) throw Error('RAM inspection failed');
        console.log('QLAB-04 pause / bounded RAM read: PASS');
    } finally {
        socket?.destroy();
        lab?.close();
        controller.abort();
        await shutdown(child, closed);
    }
    console.log('QLAB-03 candidate QEMU process termination: PASS');
    console.log('Candidate protocol/LED checks passed. Desktop, breakpoint-hit, platform matrix and VM source debugger qualification remain separate.');
}
main().catch(error => { console.error('QEMU laboratory qualification: FAIL — ' + error.message); process.exitCode = 1; });
