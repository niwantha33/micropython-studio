'use strict';
const { EventEmitter } = require('events');
const { StringDecoder } = require('string_decoder');
const crypto = require('crypto');
const { connectLoopback } = require('./qemuDebugProtocol');

const MAX = 65536;
class PythonDebugTransport extends EventEmitter {
    constructor(wire, repl) {
        super();
        this.wire = wire; this.repl = repl;
        this.session = crypto.randomBytes(16).toString('hex');
        this.id = 0; this.pending = new Map(); this.buffer = Buffer.alloc(0);
        this.raw = ''; this.rawState = 'handshake'; this.decoder = new StringDecoder('utf8');
        this.closed = false;
        for (const socket of [wire, repl]) {
            socket.on('error', error => this.close(error));
            socket.on('close', () => this.close(Error('QEMU Python UART disconnected')));
        }
        wire.on('data', data => this.receive(data));
        repl.on('data', data => this.receiveRaw(data));
    }
    static async connect(sourcePort, signal) {
        let wire, repl, transport;
        try {
            wire = await connectLoopback(sourcePort, signal);
            repl = await connectLoopback(4444, signal);
            transport = new PythonDebugTransport(wire, repl);
            await transport.bootstrap(signal);
            return transport;
        } catch (error) {
            transport?.close(error); wire?.destroy(); repl?.destroy(); throw error;
        }
    }
    async bootstrap(signal) {
        const abort = () => this.close(Error('Python debugging cancelled'));
        signal?.addEventListener('abort', abort, { once: true });
        try {
            this.repl.write('\r\x03\x03');
            await new Promise(resolve => setTimeout(resolve, 100));
            if (this.closed || signal?.aborted) throw Error('Python debugging cancelled');
            const prompt = this.expectRaw('raw REPL; CTRL-B to exit\r\n>');
            this.repl.write('\x01'); await prompt;
            const accept = this.expectRaw('OK');
            this.repl.write('import mps_qemu_debug; mps_qemu_debug.serve()\x04');
            await accept; this.rawState = 'output'; this.flushOutput();
            const hello = await this.request('hello', { protocol: 1 });
            if (hello.protocol !== 1 || hello.target !== 'mps2-an385' || hello.source !== 'mps_user.py' || hello.locals !== true)
                throw Error('Incompatible QEMU Python firmware');
            this.heartbeat = setInterval(() => {
                if (!this.ended && !this.closed && !this.pinging) {
                    this.pinging = true;
                    this.request('ping').catch(error => { if (!this.ended) this.close(error); }).finally(() => { this.pinging = false; });
                }
            }, 3000);
            this.heartbeat.unref?.();
        } finally { signal?.removeEventListener('abort', abort); }
    }
    expectRaw(marker) {
        if (this.closed || this.rawWait) return Promise.reject(Error('Raw REPL unavailable'));
        return new Promise((resolve, reject) => {
            this.rawWait = { marker, resolve, reject, timer: setTimeout(() => this.close(Error('QEMU raw REPL handshake timed out')), 5000) };
            this.receiveRaw(Buffer.alloc(0));
        });
    }
    receiveRaw(data) {
        if (this.closed) return;
        this.raw += this.decoder.write(data);
        if (this.rawState === 'output') return this.flushOutput();
        const waiter = this.rawWait;
        if (waiter && this.raw.includes(waiter.marker)) {
            this.raw = this.raw.slice(this.raw.indexOf(waiter.marker) + waiter.marker.length);
            clearTimeout(waiter.timer); this.rawWait = null; waiter.resolve();
        }
        if (this.raw.length > MAX) this.close(Error('Oversized raw REPL handshake'));
    }
    flushOutput() {
        // The raw REPL emits two EOT delimiters and a prompt after serve().
        // Only the separate matching protocol event proves guest termination.
        if (this.rawDone) return;
        const end = this.raw.indexOf('\x04\x04>');
        if (end >= 0) {
            if (end) this.emit('output', this.raw.slice(0, end));
            this.raw = ''; this.rawDone = true; this.emit('rawDone'); return;
        }
        if (this.raw.length > 2) {
            this.emit('output', this.raw.slice(0, -2)); this.raw = this.raw.slice(-2);
        }
    }
    request(command, fields = {}) {
        if (this.closed || this.ended || this.pending.size >= 16) return Promise.reject(Error('Python debugger unavailable or busy'));
        const id = ++this.id;
        const data = JSON.stringify({ ...fields, session: this.session, id, command }) + '\n';
        if (Buffer.byteLength(data) > MAX) return Promise.reject(Error('Python debug message exceeds 64 KiB'));
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => this.close(Error('Python debugger response timeout: ' + command)), 10000);
            this.pending.set(id, { resolve, reject, timer });
            this.wire.write(data, error => { if (error) this.close(error); });
        });
    }
    receive(data) {
        if (this.closed) return;
        this.buffer = Buffer.concat([this.buffer, data]);
        let index;
        while ((index = this.buffer.indexOf(10)) >= 0) {
            if (index > MAX) return this.close(Error('Oversized Python debug frame'));
            let msg;
            try { msg = JSON.parse(this.buffer.subarray(0, index).toString('utf8')); }
            catch (_) { return this.close(Error('Malformed Python debug frame')); }
            this.buffer = this.buffer.subarray(index + 1);
            if (!msg || msg.session !== this.session) return this.close(Error('Unexpected Python debug session'));
            if (msg.event) {
                if (!['running', 'stopped', 'terminated'].includes(msg.event) || this.ended)
                    return this.close(Error('Unexpected Python debug event'));
                if (msg.event === 'terminated') {
                    this.ended = true; clearInterval(this.heartbeat);
                    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(Error('Guest terminated')); }
                    this.pending.clear();
                }
                this.emit(msg.event, msg); continue;
            }
            const p = this.pending.get(msg.id);
            if (!p || typeof msg.ok !== 'boolean') return this.close(Error('Unexpected Python debug reply'));
            this.pending.delete(msg.id); clearTimeout(p.timer);
            if (msg.ok) p.resolve(msg); else p.reject(Error(String(msg.error || 'Guest rejected request').slice(0, 200)));
        }
        if (this.buffer.length > MAX) this.close(Error('Oversized Python debug frame'));
    }
    close(error = Error('Python debugger closed')) {
        if (this.closed) return;
        this.closed = true; clearInterval(this.heartbeat);
        if (this.rawWait) { clearTimeout(this.rawWait.timer); this.rawWait.reject(error); this.rawWait = null; }
        for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(error); }
        this.pending.clear(); this.wire.destroy(); this.repl.destroy(); this.emit('lost', error);
    }
}
module.exports = { PythonDebugTransport };
