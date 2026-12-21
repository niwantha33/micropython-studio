'use strict';

// Isolated emulator process. The extension owns its lifetime and the loopback
// port. USB CDC carries the actual guest REPL.
const net = require('net');
const { RP2040, RP2350, USBCDC } = require('./vendor/rp2350js.cjs');
const [target, firmware] = process.argv.slice(2);
if (!['rp2040', 'rp2350'].includes(target) || !firmware) process.exit(2);
const chip = target === 'rp2040' ? new RP2040() : new RP2350({ coreArch: 'arm' });
chip.logger = { log() {}, error() {}, warn() {}, info() {}, debug() {}, trace() {}, write() {} };
chip.loadFirmware(firmware, { initChip: false });
chip.reset();
// RP2040's UF2 starts with boot2. The emulator's direct flash entry is used
// by its MicroPython example. RP2350 needs its boot ROM IMAGE_DEF handoff.
if (target === 'rp2040') chip.core0.PC = 0x10000000;
const cdc = new USBCDC(chip.usbCtrl);
let client = null;
let ready = false;
let blocked = false;
let pending = [];
cdc.onDeviceConnected = () => {
    ready = true;
    cdc.sendSerialByte(13);
    cdc.sendSerialByte(10);
};
cdc.onSerialData = (bytes, length) => {
    if (client && !client.destroyed && !blocked) {
        if (!client.write(Buffer.from(bytes.subarray(0, length)))) {
            blocked = true;
            client.once('drain', () => { blocked = false; });
        }
    }
};
const server = net.createServer(socket => {
    if (client) { socket.destroy(); return; }
    client = socket;
    socket.on('data', bytes => {
        if (!ready) {
            if (pending.length + bytes.length > 4096) { socket.destroy(); return; }
            pending.push(...bytes);
        } else {
            for (const byte of bytes) cdc.sendSerialByte(byte);
        }
    });
    socket.on('error', () => {});
    socket.on('close', () => { if (client === socket) { client = null; blocked = false; } pending = []; });
});
server.on('error', error => { console.error(error.message); process.exit(1); });
server.listen(4444, '127.0.0.1');
function step() {
    if (blocked) { setTimeout(step, 10); return; }
    if (ready && pending.length) {
        for (const byte of pending) cdc.sendSerialByte(byte);
        pending = [];
    }
    for (let i = 0; i < 50000 && !blocked; i++) chip.step();
    setImmediate(step);
}
step();
