'use strict';

// Isolated emulator process. The extension owns its lifetime and the loopback
// port. USB CDC carries the actual guest REPL.
const net = require('net');
const fs = require('fs');
const crypto = require('crypto');
const { parentPort } = require('worker_threads');
const { RP2040, RP2350, USBCDC } = require('./vendor/rp2350js.cjs');
const { attachPersistentFlash, discardPico2Uf2Padding } = require('./picoFlash');
const { fastForwardIdle, coresWaiting, hostYieldMs } = require('./picoIdleFastForward');
const [target, firmware, storageRoot, firmwareHash] = process.argv.slice(2);
if (!['rp2040', 'rp2350'].includes(target) || !firmware || !storageRoot || !firmwareHash) process.exit(2);
const image = fs.readFileSync(firmware);
if (crypto.createHash('sha256').update(image).digest('hex') !== firmwareHash)
    throw new Error('Pico firmware checksum mismatch');
const chip = target === 'rp2040' ? new RP2040() : new RP2350({ coreArch: 'arm' });
chip.logger = { log() {}, error() {}, warn() {}, info() {}, debug() {}, trace() {}, write() {} };
chip.loadFirmware(firmware, { initChip: false });
discardPico2Uf2Padding(chip, target, image);
const cdc = new USBCDC(chip.usbCtrl);
let client = null;
let ready = false;
let blocked = false;
let pending = [];
let pendingOutput = [];
let stepsRun = 0;
// The guest can finish booting before the extension's first TCP connection.
// Keep a bounded copy of that output until the first client attaches.
let bootOutput = Buffer.alloc(0);
let firstClientAttached = false;
let bootPromptSeen = false;
let disk;
let running = true;
let consoleBytes = 0;
let nextBootReport = Date.now() + 10000;
let lastActivity = Date.now();
cdc.onDeviceConnected = () => {
    ready = true;
    if (target === 'rp2350') console.error('Pico 2 USB CDC enumerated');
    cdc.sendSerialByte(13);
    cdc.sendSerialByte(10);
};
cdc.onSerialData = (bytes, length) => {
    const data = Buffer.from(bytes.subarray(0, length));
    consoleBytes += data.length;
    lastActivity = Date.now();
    if (!firstClientAttached) {
        bootOutput = Buffer.concat([bootOutput, data]).subarray(-65536);
        if (!bootPromptSeen && bootOutput.includes('>>> ')) {
            bootPromptSeen = true;
            if (process.env.MPS_PICO_BOOT_TRACE === '1') console.error('PICO_REPL_BOOTED');
        }
    }
    if (client && !client.destroyed) {
        // Queue while the socket is backpressured instead of dropping
        // guest output; stepping pauses below until drain.
        if (blocked) pendingOutput.push(data);
        else if (!client.write(data)) {
            blocked = true;
            client.once('drain', flushOutput);
        }
    }
};
function flushOutput() {
    blocked = false;
    while (client && !client.destroyed && pendingOutput.length) {
        const data = pendingOutput.shift();
        if (!client.write(data)) {
            blocked = true;
            client.once('drain', flushOutput);
            return;
        }
    }
    if (!client || client.destroyed) pendingOutput = [];
}
const server = net.createServer(socket => {
    if (client) { socket.destroy(); return; }
    client = socket;
    if (!firstClientAttached) {
        firstClientAttached = true;
        if (bootOutput.length && !socket.write(bootOutput)) {
            blocked = true;
            socket.once('drain', flushOutput);
        }
        bootOutput = Buffer.alloc(0);
    }
    socket.on('data', bytes => {
        lastActivity = Date.now();
        if (!ready) {
            if (pending.length + bytes.length > 4096) { socket.destroy(); return; }
            pending.push(...bytes);
        } else {
            for (const byte of bytes) cdc.sendSerialByte(byte);
        }
    });
    socket.on('error', () => {});
    socket.on('close', () => { if (client === socket) { client = null; blocked = false; pending = []; pendingOutput = []; } });
});
server.on('error', error => { console.error(error.message); process.exit(1); });
parentPort?.on('message', message => {
    if (message !== 'stop') return;
    running = false;
    client?.destroy();
    server.close(() => {
        disk?.close();
        parentPort.close();
    });
});
server.listen(4444, '127.0.0.1', () => {
    disk = attachPersistentFlash(chip, target, { storageUri: { fsPath: storageRoot } }, firmwareHash, image);
    process.once('exit', () => disk.close());
    parentPort?.postMessage('listening');
    chip.reset();
    // RP2040 enters boot2 directly; RP2350 uses ROM IMAGE_DEF handoff.
    if (target === 'rp2040') chip.core0.PC = 0x10000000;
    step();
});
function step() {
    if (!running) return;
    if (target === 'rp2350' && consoleBytes === 0 && Date.now() >= nextBootReport) {
        nextBootReport = Date.now() + 10000;
        console.error('Pico 2 boot: USB CDC ' + (ready ? 'ready' : 'not enumerated') +
            ', PC0=0x' + chip.core[0].PC.toString(16) + ', PC1=0x' + chip.core[1].PC.toString(16) +
            ', waiting=' + Boolean(chip.core[0].waiting) + ', steps=' + stepsRun +
            ', consoleBytes=' + consoleBytes);
    }
    if (blocked) { setTimeout(step, 10); return; }
    if (ready && pending.length) {
        for (const byte of pending) cdc.sendSerialByte(byte);
        pending = [];
    }
    const sliceStart = Date.now();
    try {
        for (let i = 0; i < 50000 && !blocked; i++) {
            // Guest idle (time.sleep/WFI): jump the clock to the next alarm
            // instead of stepping 125M cycles per guest second. Without
            // this a NeoPixel loop with sleep(2) appears stopped and the
            // console disconnects before it completes.
            if (i % 1000 === 0 && fastForwardIdle(chip)) break;
            chip.step(); stepsRun++;
        }
    } catch (error) {
        // An emulator fault must be visible in simulator output, not a
        // silent console disconnect with the board view stuck on Stopped.
        console.error('Pico simulator emulator fault: ' + (error && error.stack || error));
        running = false;
        client?.destroy();
        server.close(() => { disk?.close(); process.exit(1); });
        return;
    }
    // Still waiting after a fast-forward slice: yield briefly instead of
    // spinning a host core while guest time advances in bounded slices.
    if (coresWaiting(chip)) setTimeout(step, 10);
    else setTimeout(step, hostYieldMs(Date.now() - sliceStart, Date.now() - lastActivity));
}
