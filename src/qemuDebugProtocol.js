'use strict';

const net = require('net');
const { EventEmitter } = require('events');
const MAX_FRAME = 65536;
const TIMEOUT = 3000;

// All sockets are owned, loopback-only and bounded. No user-provided hosts.
async function connectLoopback(port, signal, timeout = 5000) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid QEMU port');
    const deadline = Date.now() + timeout;
    while (!signal?.aborted && Date.now() < deadline) {
        try {
            return await new Promise((resolve, reject) => {
                const socket = net.createConnection({ host: '127.0.0.1', port });
                const timer = setTimeout(() => fail(Error('QEMU connection timeout')), Math.min(500, timeout));
                const abort = () => fail(Error('QEMU connection cancelled'));
                function cleanup() {
                    clearTimeout(timer);
                    signal?.removeEventListener('abort', abort);
                    socket.removeListener('error', fail);
                }
                function fail(error) {
                    cleanup();
                    socket.destroy();
                    reject(error);
                }
                socket.once('error', fail);
                signal?.addEventListener('abort', abort, { once: true });
                socket.once('connect', () => {
                    cleanup();
                    socket.setNoDelay(true);
                    // Protect the tiny handoff before the protocol installs listeners.
                    socket.on('error', () => {});
                    resolve(socket);
                });
                if (signal?.aborted) abort();
            });
        } catch (error) {
            if (signal?.aborted || error.code !== 'ECONNREFUSED') throw error;
            await new Promise(resolve => setTimeout(resolve, 50));
        }
    }
    throw Error('QEMU connection cancelled or timed out');
}

class QmpClient extends EventEmitter {
    constructor(socket) {
        super();
        this.socket = socket;
        this.buffer = '';
        this.serial = 0;
        this.pending = null;
        this.closed = false;
        this.greeting = this.wait('greeting');
        // If the transport dies before the caller awaits the greeting, avoid
        // an unhandled rejection while still propagating it to initialize().
        this.greeting.catch(() => {});
        socket.on('data', chunk => this.receive(chunk));
        socket.on('error', error => this.close(error));
        socket.on('close', () => this.close(Error('QMP disconnected')));
    }
    wait(id) {
        if (this.closed || this.pending) return Promise.reject(Error('QMP unavailable or busy'));
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => this.close(Error('QMP response timeout')), TIMEOUT);
            this.pending = { id, resolve, reject, timer };
        });
    }
    receive(chunk) {
        if (this.closed) return;
        this.buffer += chunk.toString('utf8');
        while (this.buffer.includes('\n')) {
            const index = this.buffer.indexOf('\n');
            if (index > MAX_FRAME) return this.close(Error('Oversized QMP message'));
            const line = this.buffer.slice(0, index).trim();
            this.buffer = this.buffer.slice(index + 1);
            if (!line) continue;
            let msg;
            try { msg = JSON.parse(line); } catch (_) { return this.close(Error('Malformed QMP message')); }
            if (!msg || typeof msg !== 'object') return this.close(Error('Invalid QMP response'));
            if (msg.event) { this.emit('event', msg.event); continue; }
            const pending = this.pending;
            if (!pending || (pending.id === 'greeting' ? !msg.QMP : msg.id !== pending.id))
                return this.close(Error('Unexpected QMP response identity'));
            clearTimeout(pending.timer);
            this.pending = null;
            if (msg.error) pending.reject(Error('QMP request rejected'));
            else if (pending.id === 'greeting') pending.resolve(msg.QMP);
            else if (Object.prototype.hasOwnProperty.call(msg, 'return')) pending.resolve(msg.return);
            else pending.reject(Error('Missing QMP result'));
        }
        if (this.buffer.length > MAX_FRAME) this.close(Error('Oversized QMP message'));
    }
    request(execute, args) {
        if (this.closed || this.pending) return Promise.reject(Error('QMP unavailable or busy'));
        const id = ++this.serial;
        const task = this.wait(id);
        this.socket.write(JSON.stringify({ execute, ...(args ? { arguments: args } : {}), id }) + '\n');
        return task;
    }
    async initialize(name) {
        await this.greeting;
        await this.request('qmp_capabilities');
        const result = await this.request('query-name');
        if (result?.name !== name) {
            this.close(Error('QEMU session identity mismatch'));
            throw Error('QEMU session identity mismatch');
        }
    }
    close(error = Error('QMP closed')) {
        if (this.closed) return;
        this.closed = true;
        if (this.pending) {
            clearTimeout(this.pending.timer);
            this.pending.reject(error);
            this.pending = null;
        }
        this.socket.destroy();
        this.emit('lost', error);
    }
}

function frame(payload) {
    const checksum = [...Buffer.from(payload, 'ascii')].reduce((sum, byte) => (sum + byte) & 255, 0);
    return '$' + payload + '#' + checksum.toString(16).padStart(2, '0');
}
function isStop(payload) { return /^(?:[TS][0-9a-f]{2}|[WX][0-9a-f]{2})/i.test(payload); }

// GDB Remote Serial Protocol, ACK mode. Only fixed ASCII commands are sent.
// Runs are acknowledged immediately; delayed stop replies are events.
class RspClient extends EventEmitter {
    constructor(socket) {
        super();
        this.socket = socket;
        this.buffer = '';
        this.pending = null;
        this.running = false;
        this.closed = false;
        socket.on('data', chunk => this.receive(chunk));
        socket.on('error', error => this.close(error));
        socket.on('close', () => this.close(Error('GDB connection lost')));
    }
    settle(error, value) {
        const pending = this.pending;
        if (!pending) return;
        this.pending = null;
        clearTimeout(pending.timer);
        if (error) pending.reject(error); else pending.resolve(value);
    }
    receive(chunk) {
        if (this.closed) return;
        this.buffer += chunk.toString('ascii');
        if (this.buffer.length > MAX_FRAME) return this.close(Error('Oversized GDB frame'));
        while (this.buffer.length) {
            const type = this.buffer[0];
            if (type === '+' || type === '-') {
                this.buffer = this.buffer.slice(1);
                if (type === '-') return this.close(Error('GDB rejected command checksum'));
                if (this.pending?.mode === 'continue') {
                    this.running = true;
                    this.settle(null, 'running');
                }
                continue;
            }
            if (type !== '$') return this.close(Error('Invalid GDB framing'));
            const end = this.buffer.indexOf('#');
            if (end < 0 || this.buffer.length < end + 3) return;
            const body = this.buffer.slice(1, end);
            const received = this.buffer.slice(end + 1, end + 3).toLowerCase();
            this.buffer = this.buffer.slice(end + 3);
            if (frame(body).slice(-2) !== received) {
                this.socket.write('-');
                return this.close(Error('GDB checksum mismatch'));
            }
            this.socket.write('+');
            if (isStop(body)) {
                const terminated = /^[WX]/i.test(body);
                this.running = false;
                if (this.pending?.mode === 'stop' || this.pending?.mode === 'continue')
                    this.settle(terminated ? Error('Guest exited') : null, body);
                this.emit('stopped', body);
                if (terminated) return this.close(Error('Guest exited'));
            } else if (this.pending?.mode === 'reply') {
                if (/^E[0-9a-f]{2}$/i.test(body) || !body) this.settle(Error('GDB command unsupported or rejected'));
                else this.settle(null, body);
            } else if (/^E[0-9a-f]{2}$/i.test(body)) {
                this.running = false;
                this.settle(Error('GDB execution request rejected'));
                this.emit('executionError', Error('GDB execution request rejected'));
            } else return this.close(Error('Unexpected GDB response'));
        }
    }
    send(payload, mode, raw = false) {
        if (this.closed || this.pending) return Promise.reject(Error('GDB unavailable or busy'));
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => this.close(Error('GDB response timeout')), TIMEOUT);
            this.pending = { mode, resolve, reject, timer };
            this.socket.write(raw ? payload : frame(payload));
        });
    }
    async initialize() {
        await this.send('?', 'stop');
    }
    async resume() {
        if (this.running) throw Error('CPU is already running');
        return this.send('c', 'continue');
    }
    async pause() {
        if (!this.running) return;
        return this.send('\x03', 'stop', true);
    }
    async step() {
        if (this.running) throw Error('Pause the CPU before stepping');
        return this.send('s', 'stop');
    }
    async breakpoint(address, remove = false) {
        if (this.running) throw Error('Pause the CPU before changing breakpoints');
        const reply = await this.send((remove ? 'z1,' : 'Z1,') + address.toString(16) + ',2', 'reply');
        if (reply !== 'OK') throw Error('QEMU did not accept the instruction breakpoint');
    }
    close(error = Error('GDB closed')) {
        if (this.closed) return;
        this.closed = true;
        this.running = false;
        this.settle(error);
        this.socket.destroy();
        this.emit('lost', error);
    }
}

module.exports = { QmpClient, RspClient, connectLoopback, frame };
