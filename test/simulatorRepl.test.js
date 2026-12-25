'use strict';

const assert = require('assert');
const net = require('net');
const { waitForBoardRepl } = require('../src/simulatorRepl');

suite('Simulator REPL readiness', () => {
    async function fixture(handler, run) {
        const sockets = new Set();
        const server = net.createServer(socket => {
            sockets.add(socket);
            socket.on('error', () => {});
            socket.on('close', () => sockets.delete(socket));
            handler(socket);
        });
        await new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(0, '127.0.0.1', resolve);
        });
        const controller = new AbortController();
        const options = {
            port: server.address().port, timeoutMs: 1500, bootGraceMs: 20,
            probeIntervalMs: 30, reconnectMs: 10, interruptAfterMs: 20, target: 'test board'
        };
        try { await run({ controller }, options); }
        finally {
            controller.abort();
            for (const socket of sockets) socket.destroy();
            await new Promise(resolve => server.close(resolve));
        }
    }

    test('recognizes a fragmented prompt with terminal colour codes', async () => {
        await fixture(socket => {
            socket.write('MicroPython\r\n\x1b[32m>');
            setTimeout(() => socket.write('>> \x1b[0m'), 10);
        }, async (session, options) => {
            await waitForBoardRepl(session, options);
        });
    });

    test('retries a lost interrupt after the initial prompt was missed', async () => {
        let interrupts = 0;
        await fixture(socket => {
            socket.on('data', bytes => {
                if (bytes.includes(3) && ++interrupts === 2) socket.write('\r\n>>> ');
            });
        }, async (session, options) => {
            await waitForBoardRepl(session, options);
            assert.equal(interrupts, 2);
        });
    });

    test('does not interrupt a silent guest before the interrupt grace', async () => {
        let interrupts = 0;
        await fixture(socket => {
            socket.on('data', bytes => {
                if (bytes.includes(3) && ++interrupts === 1) socket.write('\r\n>>> ');
            });
        }, async (session, options) => {
            const started = Date.now();
            await waitForBoardRepl(session, { ...options, timeoutMs: 3000, interruptAfterMs: 250 });
            assert.equal(interrupts, 1);
            assert.ok(Date.now() - started >= 200,
                'Ctrl-C must wait for console output or the interrupt grace');
        });
    });

    test('reconnects after the guest console closes', async () => {
        let connections = 0;
        await fixture(socket => {
            if (++connections === 1) socket.end();
            else socket.write('\r\n>>> ');
        }, async (session, options) => {
            await waitForBoardRepl(session, options);
            assert.equal(connections, 2);
        });
    });

    test('reports a bounded timeout with board and console diagnostics', async () => {
        await fixture(socket => socket.write('booting\r\n'), async (session, options) => {
            await assert.rejects(waitForBoardRepl(session, { ...options, timeoutMs: 100 }),
                /test board; .*console bytes/);
        });
    });

    test('Stop cancels the probe immediately', async () => {
        await fixture(() => {}, async (session, options) => {
            const pending = waitForBoardRepl(session, options);
            session.controller.abort();
            await assert.rejects(pending, /startup cancelled/);
        });
    });
});
