'use strict';
// A dedicated emulated NOR peripheral, not a host-directory filesystem.
// UART1 carries bounded block operations; UART0 remains the guest console.
const fs = require('fs');
const net = require('net');
const crypto = require('crypto');
const { initializeFlash, FLASH_BYTES, NOR_TARGETS } = require('./simulatorStorage');
const BLOCK_BYTES = 4096;
const HEADER_BYTES = 20;
const MAGIC = 'MPS1';
const TARGETS = NOR_TARGETS;
function openNor(context, target, firmwareHash) {
    if (!TARGETS.includes(target)) throw new Error('Unsupported virtual NOR target');
    const file = initializeFlash(context, target, firmwareHash, Buffer.alloc(FLASH_BYTES, 255), true);
    const fd = fs.openSync(file, 'r+');
    let closed = false;
    const uid = crypto.createHash('sha256').update(file).digest().subarray(0, 16);
    function read(position, length) {
        const result = Buffer.alloc(length);
        let n = 0;
        while (n < length) {
            const count = fs.readSync(fd, result, n, length - n, position + n);
            if (!count) throw Error('Truncated NOR flash');
            n += count;
        }
        return result;
    }
    function write(position, data) {
        let n = 0;
        while (n < data.length) {
            const count = fs.writeSync(fd, data, n, data.length - n, position + n);
            if (!count) throw Error('NOR write failed');
            n += count;
        }
        fs.fsyncSync(fd);
    }
    function execute(op, block, offset, length, payload) {
        if (closed) throw Error('NOR closed');
        if (op === 4 || op === 5 || op === 6) {
            if (block || offset || length) throw Error('Invalid NOR control request');
            if (op === 4) { fs.fsyncSync(fd); return Buffer.alloc(0); }
            if (op === 5) return Buffer.from([read(0, FLASH_BYTES).every(b => b === 255) ? 1 : 0]);
            return uid;
        }
        if (block >= FLASH_BYTES / BLOCK_BYTES || offset >= BLOCK_BYTES ||
            length > BLOCK_BYTES - offset || length === 0)
            throw Error('NOR address out of range');
        const position = block * BLOCK_BYTES + offset;
        if (op === 1) return read(position, length);
        if (op === 2 && payload.length === length) {
            const previous = read(position, length);
            for (let i = 0; i < length; i++) {
                if ((previous[i] & payload[i]) !== payload[i]) throw Error('NOR requires erase before programming');
            }
            write(position, payload);
        } else if (op === 3 && offset === 0 && length === BLOCK_BYTES) {
            write(position, Buffer.alloc(BLOCK_BYTES, 255));
        } else throw Error('Invalid NOR operation');
        return Buffer.alloc(0);
    }
    return { file, execute, close() { if (!closed) { closed = true; fs.closeSync(fd); } } };
}

async function startNor(context, target, hash) {
    const disk = openNor(context, target, hash);
    let client, closed = false;
    const server = net.createServer(socket => {
        // No second client or reconnection can acquire this session's disk.
        if (client || closed) { socket.destroy(); return; }
        client = socket;
        socket.setNoDelay(true);
        let buffer = Buffer.alloc(0);
        socket.on('error', () => {});
        socket.on('data', chunk => {
            if (closed) return;
            buffer = Buffer.concat([buffer, chunk]);
            while (buffer.length >= HEADER_BYTES) {
                if (buffer.toString('ascii', 0, 4) !== MAGIC) {
                    // Resync after a dropped/garbled byte instead of
                    // permanently killing the disk session at boot.
                    const at = buffer.indexOf(MAGIC, 1);
                    if (at < 0) { buffer = buffer.subarray(buffer.length - 3); return; }
                    buffer = buffer.subarray(at);
                    continue;
                }
                if (buffer[5] || buffer[6] || buffer[7]) { socket.destroy(); return; }
                const op = buffer[4], block = buffer.readUInt32LE(8),
                    offset = buffer.readUInt32LE(12), length = buffer.readUInt32LE(16);
                if (length > BLOCK_BYTES || op < 1 || op > 6) { socket.destroy(); return; }
                const size = HEADER_BYTES + (op === 2 ? length : 0);
                if (buffer.length < size) return;
                const payload = buffer.subarray(HEADER_BYTES, size);
                buffer = buffer.subarray(size);
                try {
                    const result = disk.execute(op, block, offset, length, payload);
                    socket.write(Buffer.concat([Buffer.from([0]), result]));
                } catch (_) { socket.write(Buffer.from([1])); }
            }
        });
    });
    try {
        await new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen({host: '127.0.0.1', port: 0, exclusive: true}, resolve);
        });
    } catch (error) { disk.close(); throw error; }
    return { file: disk.file, port: server.address().port, close() {
        if (closed) return;
        closed = true;
        client?.destroy();
        server.close();
        disk.close();
    } };
}
module.exports = { TARGETS, BLOCK_BYTES, openNor, startNor };
