'use strict';

const net = require('net');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { QmpClient, RspClient, connectLoopback } = require('./qemuDebugProtocol');

// QEMU MPS2-AN385 only. Never infer this map from a generic MCU name or
// apply it to physical boards. See docs/v3-qemu-debug-lab.md for provenance.
const TARGET = Object.freeze({
    machine: 'mps2-an385', cpu: 'cortex-m3',
    led: Object.freeze({ name: 'FPGAIO.LED0', address: 0x40028000, width: 32, mask: 3 }),
    ram: Object.freeze([
        Object.freeze({ start: 0x00000000, end: 0x00400000 }),
        Object.freeze({ start: 0x20000000, end: 0x20400000 }),
        Object.freeze({ start: 0x01000000, end: 0x01004000 }),
        Object.freeze({ start: 0x21000000, end: 0x22000000 })
    ])
});
const hex = n => '0x' + n.toString(16).padStart(8, '0').toUpperCase();

function parseAddress(value) {
    if (typeof value !== 'string' || !/^0x[0-9a-f]{1,8}$/i.test(value.trim()))
        throw Error('Enter a hexadecimal address such as 0x00000100');
    return Number.parseInt(value, 16);
}
function validateMemory(address, length) {
    if (!Number.isInteger(address) || !Number.isInteger(length) || length < 1 || length > 128 ||
        !TARGET.ram.some(region => address >= region.start && address + length <= region.end))
        throw Error('Read outside the supported AN385 RAM regions or 128-byte limit');
}
function validateBreakpoint(address) {
    validateMemory(address, 2);
    if (address % 2) throw Error('Thumb instruction addresses must be halfword aligned (clear bit 0)');
}
function parseRegisters(text) {
    if (typeof text !== 'string' || text.length > 16384) throw Error('Invalid CPU register response');
    const entries = {};
    for (const match of text.matchAll(/\b(R(?:0?[0-9]|1[0-5])|XPSR)\s*=\s*([0-9a-f]{8})\b/gi)) {
        const name = match[1].toUpperCase();
        const key = name === 'XPSR' ? 'xPSR' : 'R' + Number(name.slice(1));
        if (Object.prototype.hasOwnProperty.call(entries, key)) throw Error('Duplicate CPU register');
        entries[key] = Number.parseInt(match[2], 16);
    }
    if (Object.keys(entries).length !== 17) throw Error('Incomplete Cortex-M CPU register response');
    const ordered = Array.from({ length: 16 }, (_, i) => ({
        name: i === 13 ? 'R13 / SP' : i === 14 ? 'R14 / LR' : i === 15 ? 'R15 / PC' : 'R' + i,
        value: hex(entries['R' + i])
    }));
    ordered.push({ name: 'xPSR', value: hex(entries.xPSR) });
    return ordered;
}
function parseMemory(text, address, length, width) {
    if (typeof text !== 'string' || text.length > 16384) throw Error('Invalid memory response');
    const values = [];
    let expected = address;
    const digits = width * 2;
    for (const line of text.trim().split(/\r?\n/)) {
        const match = line.match(/^\s*(?:0x)?([0-9a-f]{1,16}):\s+(.+)$/i);
        if (!match || Number.parseInt(match[1], 16) !== expected) throw Error('Unexpected memory response address');
        for (const token of match[2].trim().split(/\s+/)) {
            if (!new RegExp('^0x[0-9a-f]{' + digits + '}$', 'i').test(token))
                throw Error('Unexpected memory response data');
            values.push(Number.parseInt(token, 16));
            expected += width;
        }
    }
    if (values.length * width !== length) throw Error('Incomplete memory response');
    return values;
}

// Reserve ephemeral local endpoints before launch. QMP's random guest name
// verifies that the monitor actually belongs to the child we just spawned.
async function allocateDebugEndpoints(sourceDebug = false) {
    const servers = [];
    try {
        const ports = [];
        for (let i = 0; i < (sourceDebug ? 3 : 2); i++) {
            const server = net.createServer();
            servers.push(server);
            await new Promise((resolve, reject) => {
                server.once('error', reject);
                server.listen({ host: '127.0.0.1', port: 0, exclusive: true }, resolve);
            });
            ports.push(server.address().port);
        }
        return { qmpPort: ports[0], gdbPort: ports[1], ...(sourceDebug ? { sourcePort: ports[2] } : {}), name: 'mps-' + crypto.randomBytes(16).toString('hex') };
    } finally {
        await Promise.all(servers.filter(server => server.listening).map(server => new Promise(resolve => server.close(resolve))));
    }
}
function debugArguments(endpoint) {
    return [
        ...(endpoint.sourcePort ? ['-serial', 'tcp:127.0.0.1:' + endpoint.sourcePort + ',server,nowait'] : []),
        '-name', endpoint.name,
        '-qmp', 'tcp:127.0.0.1:' + endpoint.qmpPort + ',server=on,wait=off',
        '-gdb', 'tcp:127.0.0.1:' + endpoint.gdbPort,
        '-S'
    ];
}

class QemuDebugLab extends EventEmitter {
    constructor(qmp, rsp) {
        super();
        this.qmp = qmp;
        this.rsp = rsp;
        this.closed = false;
        this.busy = false;
        this.breakpoints = new Set();
        this.lastLed = null;
        this.rsp.on('stopped', () => this.emit('changed'));
        this.rsp.on('executionError', error => this.close(error));
        this.qmp.on('lost', error => this.close(error));
        this.rsp.on('lost', error => this.close(error));
    }
    static async connect(endpoint, signal) {
        let qmp, rsp;
        const abort = () => { qmp?.close(); rsp?.close(); };
        signal?.addEventListener('abort', abort, { once: true });
        try {
            qmp = new QmpClient(await connectLoopback(endpoint.qmpPort, signal));
            if (signal?.aborted) throw Error('Simulator startup cancelled');
            await qmp.initialize(endpoint.name);
            rsp = new RspClient(await connectLoopback(endpoint.gdbPort, signal));
            if (signal?.aborted) throw Error('Simulator startup cancelled');
            await rsp.initialize();
            const lab = new QemuDebugLab(qmp, rsp);
            lab.sourcePort = endpoint.sourcePort;
            return lab;
        } catch (error) {
            qmp?.close();
            rsp?.close();
            throw error;
        } finally { signal?.removeEventListener('abort', abort); }
    }
    async exclusive(action) {
        if (this.closed || this.busy) throw Error('Debugger disconnected or busy');
        this.busy = true;
        try { return await action(); }
        finally { this.busy = false; }
    }
    async status() {
        const result = await this.qmp.request('query-status');
        if (!result || typeof result.running !== 'boolean') throw Error('Invalid QEMU status');
        return result.running;
    }
    async monitor(command) {
        return this.qmp.request('human-monitor-command', { 'command-line': command });
    }
    async requirePaused() {
        if (this.rsp.running || await this.status()) throw Error('Pause the CPU before inspecting registers or memory');
    }
    async snapshot() {
        return this.exclusive(async () => {
            const running = this.rsp.running || await this.status();
            const raw = await this.monitor('xp /1wx ' + hex(TARGET.led.address));
            const [word] = parseMemory(raw, TARGET.led.address, 4, 4);
            const sample = { timestamp: Date.now(), word: hex(word), leds: [Boolean(word & 1), Boolean(word & 2)] };
            this.lastLed = sample;
            const registers = running ? [] : parseRegisters(await this.monitor('info registers'));
            // Sampling while running is intentionally not a cycle-accurate trace.
            return { running, sample, registers, breakpoints: [...this.breakpoints].map(hex) };
        });
    }
    async readMemory(address, length) {
        return this.exclusive(async () => {
            validateMemory(address, length);
            await this.requirePaused();
            return Buffer.from(parseMemory(await this.monitor('xp /' + length + 'bx ' + hex(address)), address, length, 1));
        });
    }
    async control(action, value) {
        return this.exclusive(async () => {
            switch (action) {
                case 'pause': await this.rsp.pause(); break;
                case 'resume': await this.rsp.resume(); break;
                case 'step': await this.requirePaused(); await this.rsp.step(); break;
                case 'addBreakpoint':
                case 'removeBreakpoint': {
                    const address = parseAddress(value);
                    validateBreakpoint(address);
                    await this.requirePaused();
                    const remove = action === 'removeBreakpoint';
                    if (remove ? !this.breakpoints.has(address) : this.breakpoints.has(address)) break;
                    if (!remove && this.breakpoints.size >= 32) throw Error('Maximum 32 instruction breakpoints');
                    await this.rsp.breakpoint(address, remove);
                    if (remove) this.breakpoints.delete(address);
                    else this.breakpoints.add(address);
                    break;
                }
                case 'memory': {
                    const address = parseAddress(value);
                    const length = 32;
                    validateMemory(address, length);
                    await this.requirePaused();
                    const raw = await this.monitor('xp /32bx ' + hex(address));
                    const bytes = parseMemory(raw, address, length, 1);
                    return { address: hex(address), bytes: bytes.map(n => n.toString(16).padStart(2, '0').toUpperCase()) };
                }
                default: throw Error('Unsupported debugger command');
            }
        });
    }
    close(error) {
        if (this.closed) return;
        this.closed = true;
        this.qmp.close();
        this.rsp.close();
        this.emit('lost', error || Error('Simulator stopped'));
    }
}
module.exports = {
    QemuDebugLab, TARGET, parseAddress, validateMemory, validateBreakpoint,
    parseRegisters, parseMemory, allocateDebugEndpoints, debugArguments, hex
};
