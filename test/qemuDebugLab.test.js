'use strict';

const assert = require('assert');
const net = require('net');
const { EventEmitter } = require('events');
const { QmpClient, RspClient, frame, connectLoopback } = require('../src/qemuDebugProtocol');
const { QemuDebugLab, parseMemory, parseRegisters, parseAddress, validateMemory, validateBreakpoint,
    allocateDebugEndpoints, debugArguments } = require('../src/qemuDebugLab');

const cpuReply = Array.from({ length: 16 }, (_, i) => 'R' + String(i).padStart(2, '0') + '=' +
    i.toString(16).padStart(8, '0')).join(' ') + '\nXPSR=41000000 T priv-thread';

async function server(handler) {
    const sockets = new Set();
    const instance = net.createServer(socket => {
        sockets.add(socket);
        socket.on('error', () => {});
        socket.on('close', () => sockets.delete(socket));
        handler(socket);
    });
    await new Promise((resolve, reject) => {
        instance.once('error', reject);
        instance.listen(0, '127.0.0.1', resolve);
    });
    return { port: instance.address().port, close: () => {
        for (const socket of sockets) socket.destroy();
        return new Promise(resolve => instance.close(resolve));
    } };
}

async function fixture(action, { wrongName = false } = {}) {
    let running = false, led = 0, rspSocket, connections = 0;
    const breakpointCommands = [];
    const qmpServer = await server(socket => {
        socket.write('{"QMP":{"version":{}}}\r\n');
        let buffer = '';
        socket.on('data', data => {
            buffer += data.toString();
            while (buffer.includes('\n')) {
                const index = buffer.indexOf('\n');
                const msg = JSON.parse(buffer.slice(0, index));
                buffer = buffer.slice(index + 1);
                let result;
                switch (msg.execute) {
                    case 'qmp_capabilities': result = {}; break;
                    case 'query-name': result = { name: wrongName ? 'foreign' : 'fixture' }; break;
                    case 'query-status': result = { running }; break;
                    case 'human-monitor-command': {
                        const cmd = msg.arguments['command-line'];
                        if (cmd === 'info registers') result = cpuReply;
                        else if (cmd === 'xp /1wx 0x40028000') result = '0000000040028000: 0x' + led.toString(16).padStart(8, '0') + '\r\n';
                        else if (cmd.startsWith('xp /32bx 0x20000000')) {
                            result = Array.from({ length: 4 }, (_, row) =>
                                (0x20000000 + row * 8).toString(16).padStart(16, '0') + ': ' +
                                Array.from({ length: 8 }, (_, col) => '0x' + (row * 8 + col).toString(16).padStart(2, '0')).join(' ')).join('\n');
                        } else result = 'invalid monitor request';
                        break;
                    }
                    default: throw Error('Unexpected QMP request');
                }
                const reply = JSON.stringify({ return: result, id: msg.id }) + '\r\n';
                // Exercise fragmented replies and unrelated QMP event frames.
                socket.write('{"event":"TEST_EVENT"}\r\n' + reply.slice(0, 5));
                socket.write(reply.slice(5));
            }
        });
    });
    const rspServer = await server(socket => {
        connections++;
        rspSocket = socket;
        let buffer = '';
        socket.on('data', data => {
            buffer += data.toString('ascii');
            while (buffer.length) {
                if (buffer[0] === '+') { buffer = buffer.slice(1); continue; }
                if (buffer[0] === '\x03') {
                    buffer = buffer.slice(1); running = false; socket.write(frame('T02')); continue;
                }
                const end = buffer.indexOf('#');
                if (end < 0 || buffer.length < end + 3) return;
                const command = buffer.slice(1, end);
                assert.strictEqual(buffer.slice(0, end + 3), frame(command));
                buffer = buffer.slice(end + 3);
                socket.write('+');
                if (command === '?') socket.write(frame('T05'));
                else if (command === 'c') running = true;
                else if (command === 's') { running = false; socket.write(frame('T05')); }
                else if (/^[Zz]1,/.test(command)) { breakpointCommands.push(command); socket.write(frame('OK')); }
                else socket.write(frame('E01'));
            }
        });
    });
    try {
        const endpoint = { name: 'fixture', qmpPort: qmpServer.port, gdbPort: rspServer.port };
        await action({ endpoint, led: value => { led = value; }, breakpointCommands, connections: () => connections,
            hit: () => { running = false; rspSocket.write(frame('T05')); }, drop: () => rspSocket.destroy() });
    } finally { await Promise.all([qmpServer.close(), rspServer.close()]); }
}

suite('QEMU Virtual Hardware Lab qualification', () => {
    test('QLAB-01 rejects arbitrary memory, overflow and unaligned breakpoints', () => {
        assert.strictEqual(parseAddress('0x20000000'), 0x20000000);
        for (const value of ['-1', '1234', '0x100000000', '0x1;quit', {}, '0x']) assert.throws(() => parseAddress(value));
        for (const [address, length] of [[0x40028000, 4], [0x203fffff, 2], [0xffffffff, 100], [0, 0], [0, 129], [-1, 2]])
            assert.throws(() => validateMemory(address, length));
        assert.throws(() => validateBreakpoint(3), /aligned/);
        validateBreakpoint(0x100);
        validateMemory(0x203fff80, 128);
    });
    test('QLAB-01 strict CPU and memory parsing rejects invented or truncated state', () => {
        const regs = parseRegisters(cpuReply);
        assert.strictEqual(regs.length, 17);
        assert.deepStrictEqual(regs[15], { name: 'R15 / PC', value: '0x0000000F' });
        assert.throws(() => parseRegisters('R00=00000000'), /Incomplete/);
        assert.throws(() => parseRegisters(cpuReply + ' R00=00000000'), /Duplicate/);
        assert.deepStrictEqual(parseMemory('0000000040028000: 0x00000003', 0x40028000, 4, 4), [3]);
        assert.throws(() => parseMemory('0000000040028004: 0x00000003', 0x40028000, 4, 4));
        assert.throws(() => parseMemory('0000000040028000: 0x00', 0x40028000, 4, 4));
        assert.throws(() => parseMemory('0000000020000000: 0x01 0x02', 0x20000000, 3, 1));
    });
    test('QLAB-01 debug endpoints are distinct, ephemeral and loopback-only', async () => {
        const endpoint = await allocateDebugEndpoints();
        assert.notStrictEqual(endpoint.qmpPort, endpoint.gdbPort);
        assert.ok(/^mps-[a-f0-9]{32}$/.test(endpoint.name));
        assert.ok(debugArguments(endpoint).includes('tcp:127.0.0.1:' + endpoint.gdbPort));
        assert.ok(debugArguments(endpoint).includes('-S'));
    });
    test('QLAB-02 real loopback protocol integration: LEDs, registers, breakpoints and execution', async () => {
        await fixture(async f => {
            const lab = await QemuDebugLab.connect(f.endpoint, new AbortController().signal);
            try {
                let state = await lab.snapshot();
                assert.strictEqual(state.running, false);
                assert.deepStrictEqual(state.sample.leds, [false, false]);
                assert.strictEqual(state.registers.length, 17);
                await lab.control('addBreakpoint', '0x100');
                await lab.control('addBreakpoint', '0x100');
                assert.deepStrictEqual(f.breakpointCommands, ['Z1,100,2']);
                const memory = await lab.readMemory(0x20000000, 32);
                assert.strictEqual(memory[31], 31);
                await lab.control('step');
                await lab.control('resume');
                f.led(3);
                state = await lab.snapshot();
                assert.strictEqual(state.running, true);
                assert.deepStrictEqual(state.sample.leds, [true, true]);
                assert.deepStrictEqual(state.registers, []);
                await assert.rejects(lab.control('memory', '0x20000000'), /Pause/);
                const breakpointHit = new Promise(resolve => lab.once('changed', resolve));
                f.hit();
                await breakpointHit;
                assert.strictEqual((await lab.snapshot()).running, false);
                await lab.control('removeBreakpoint', '0x100');
                assert.deepStrictEqual(f.breakpointCommands, ['Z1,100,2','z1,100,2']);
                await lab.control('resume');
                await lab.control('pause');
                assert.strictEqual((await lab.snapshot()).running, false);
                const lost = new Promise(resolve => lab.once('lost', resolve));
                f.drop();
                await lost;
                assert.strictEqual(lab.closed, true);
                await assert.rejects(lab.snapshot(), /disconnected/);
            } finally { lab.close(); }
        });
    });
    test('QLAB-02 foreign QMP ownership fails before opening a GDB connection', async () => {
        await fixture(async f => {
            await assert.rejects(QemuDebugLab.connect(f.endpoint, new AbortController().signal), /identity mismatch/);
            assert.strictEqual(f.connections(), 0);
        }, { wrongName: true });
    });
    test('QLAB-01 aborted TCP connect does not open a socket', async () => {
        const c = new AbortController();
        c.abort();
        await assert.rejects(connectLoopback(12345, c.signal), /cancelled/);
    });
    test('QLAB-01 RSP malformed checksum closes debugger and rejects the pending request', async () => {
        const peer = await server(socket => socket.on('data', () => socket.write('+$T05#00')));
        const rsp = new RspClient(await connectLoopback(peer.port));
        try {
            await assert.rejects(rsp.initialize(), /checksum mismatch/);
            assert.strictEqual(rsp.closed, true);
        } finally { rsp.close(); await peer.close(); }
    });
    test('QLAB-01 QMP reply identity mismatch and malformed data close transport', async () => {
        for (const bad of ['{"return":{},"id":999}\n', 'not json\n']) {
            const peer = await server(socket => {
                socket.write('{"QMP":{}}\n');
                socket.on('data', () => socket.write(bad));
            });
            const qmp = new QmpClient(await connectLoopback(peer.port));
            try {
                await assert.rejects(qmp.initialize('fixture'), /Unexpected|Malformed/);
                assert.strictEqual(qmp.closed, true);
            } finally { qmp.close(); await peer.close(); }
        }
    });
    test('QLAB-01 default manifest keeps both QEMU and lab disabled', () => {
        const manifest = require('../resource/simulator-manifest.json');
        assert.strictEqual(manifest.enabled, false);
        assert.strictEqual(manifest.debugLab.enabled, false);
        assert.strictEqual(manifest.debugLab.machine, 'mps2-an385');
    });
    test('QLAB-02 concurrent lab operations fail closed rather than overlap transport', async () => {
        const qmp = new EventEmitter(), rsp = new EventEmitter();
        qmp.close = rsp.close = () => {};
        const lab = new QemuDebugLab(qmp, rsp);
        let finish;
        const work = lab.exclusive(() => new Promise(resolve => { finish = resolve; }));
        await assert.rejects(lab.snapshot(), /busy/);
        finish();
        await work;
        lab.close();
    });
});

suite('QEMU CPU adapter and webview boundary', () => {
    function adapterHarness(lab) {
        const vm = require('vm'), fs = require('fs'), path = require('path');
        const filename = path.resolve(__dirname, '../src/qemuDebugAdapter.js');
        class Emitter {
            constructor() { this.events = new EventEmitter(); this.event = callback => this.events.on('message', callback); }
            fire(value) { this.events.emit('message', value); }
            dispose() { this.events.removeAllListeners(); }
        }
        const module = { exports: {} };
        vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
            module, require: name => name === 'vscode' ? { EventEmitter: Emitter } :
                name === './simulator' ? { getActiveLab: () => lab } : require('../src/qemuDebugLab'),
            setTimeout, Date, Buffer
        }, { filename });
        const adapter = new module.exports.QemuCpuAdapter();
        const messages = [];
        adapter.onDidSendMessage(msg => messages.push(msg));
        let seq = 0;
        return { adapter, messages, async request(command, args = {}) {
            const id = ++seq;
            adapter.handleMessage({ type: 'request', command, arguments: args, seq: id });
            await adapter.tail;
            return messages.find(msg => msg.type === 'response' && msg.request_seq === id);
        } };
    }
    test('QLAB-02 adapter exposes only CPU debug, rejects Python source breakpoints and out-of-range memory', async () => {
        await fixture(async f => {
            const lab = await QemuDebugLab.connect(f.endpoint, new AbortController().signal);
            const h = adapterHarness(lab);
            try {
                const init = await h.request('initialize');
                assert.strictEqual(init.body.supportsInstructionBreakpoints, true);
                assert.strictEqual(init.body.supportsSetVariable, false);
                assert.strictEqual((await h.request('attach')).success, true);
                assert.strictEqual(lab.debugOwner, h.adapter);
                assert.strictEqual((await h.request('configurationDone')).success, true);
                const py = await h.request('setBreakpoints', { breakpoints: [{ line: 2 }] });
                assert.strictEqual(py.body.breakpoints[0].verified, false);
                const bp = await h.request('setInstructionBreakpoints', { breakpoints: [{ instructionReference: '0x100' }] });
                assert.strictEqual(bp.body.breakpoints[0].verified, true);
                assert.strictEqual((await h.request('stackTrace')).body.stackFrames[0].instructionPointerReference, '0x0000000F');
                assert.strictEqual((await h.request('variables', { variablesReference: 1 })).body.variables.length, 17);
                const memory = await h.request('readMemory', { memoryReference: '0x20000000', count: 32 });
                assert.strictEqual(Buffer.from(memory.body.data, 'base64').length, 32);
                assert.strictEqual((await h.request('readMemory', { memoryReference: '0x40028000', count: 4 })).success, false);
                assert.strictEqual((await h.request('continue')).success, true);
                assert.strictEqual((await h.request('pause')).success, true);
                assert.strictEqual((await h.request('next', { granularity: 'instruction' })).success, true);
                assert.strictEqual((await h.request('next', { granularity: 'line' })).success, false);
                assert.strictEqual((await h.request('disconnect')).success, true);
                assert.strictEqual(lab.debugOwner, null);
                assert.strictEqual(lab.closed, false);
            } finally { h.adapter.dispose(); lab.close(); }
        });
    });
    test('QLAB-02 CPU adapter releases ownership and notifies termination on transport loss', async () => {
        await fixture(async f => {
            const lab = await QemuDebugLab.connect(f.endpoint, new AbortController().signal);
            const first = adapterHarness(lab), second = adapterHarness(lab);
            try {
                assert.strictEqual((await first.request('attach')).success, true);
                assert.strictEqual((await second.request('attach')).success, false);
                const lost = new Promise(resolve => lab.once('lost', resolve));
                f.drop();
                await lost;
                assert.strictEqual(lab.debugOwner, null);
                assert.strictEqual(first.messages.filter(msg => msg.event === 'terminated').length, 1);
                assert.strictEqual((await first.request('continue')).success, false);
            } finally { first.adapter.dispose(); second.adapter.dispose(); lab.close(); }
        });
    });
    test('QLAB-01 virtual hardware webview has CSP, no host command input, and stale-state display', () => {
        const { panelHtml } = require('../src/qemuLabPanel');
        const html = panelHtml('testnonce');
        assert.ok(html.includes("default-src 'none'"));
        assert.ok(html.includes("script-src 'nonce-testnonce'"));
        assert.ok(html.includes('FPGAIO.LED0 @ 0x40028000'));
        assert.ok(html.includes('Memory sample unavailable'));
        assert.ok(!html.includes('eval('));
        assert.ok(!html.includes('innerHTML'));
        const script = html.match(/<script nonce="testnonce">([\s\S]*)<\/script>/)[1];
        assert.doesNotThrow(() => new (require('vm').Script)(script));
    });
});
