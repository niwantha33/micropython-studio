'use strict';

const net = require('net');
const { stripVTControlCharacters } = require('util');

// A TCP listener can be available before the guest console is ready. The
// initial prompt can also be printed before the probe connects.
function waitForBoardRepl(session, options = {}) {
    const {
        host = '127.0.0.1', port = 4444, timeoutMs = 90000,
        bootGraceMs = 25000, probeIntervalMs = 8000, reconnectMs = 250,
        interruptAfterMs = 25000,
        target = 'simulator'
    } = options;
    return new Promise((resolve, reject) => {
        const signal = session.controller.signal;
        let socket, retry, probe, timeout, finished = false;
        const startedAt = Date.now();
        let buffer = '', received = 0, attempts = 0, lastError = '';
        const finish = error => {
            if (finished) return;
            finished = true;
            if (process.env.MPS_SIMULATOR_TRACE === '1' && buffer)
                console.error('[simulator console tail] ' + buffer.slice(-2048));
            clearTimeout(retry);
            clearTimeout(probe);
            clearTimeout(timeout);
            signal.removeEventListener('abort', abort);
            socket?.destroy();
            if (error) reject(error);
            else resolve();
        };
        const abort = () => finish(new Error('Simulator startup cancelled.'));
        const wake = () => {
            if (finished || !socket || socket.destroyed) return;
            // Do not interrupt a guest that has produced no console output
            // yet: on a slow desktop it may still be mounting its
            // filesystem or running boot.py/main.py, and repeated Ctrl-C
            // during that window can derail startup before the banner.
            // Once output exists (or a long grace has passed, e.g. a
            // silent main.py loop), interrupt at a bounded rate; a single
            // interrupt can be lost while the guest initializes its UART
            // or USB CDC endpoint.
            if (received > 0 || Date.now() - startedAt >= interruptAfterMs)
                socket.write('\r\x03\x03');
            probe = setTimeout(wake, probeIntervalMs);
        };
        const connect = () => {
            if (finished) return;
            attempts++;
            buffer = '';
            const current = net.createConnection({ host, port });
            socket = current;
            current.on('connect', () => {
                if (!finished) probe = setTimeout(wake, bootGraceMs);
            });
            current.on('data', data => {
                if (finished) return;
                received += data.length;
                buffer = (buffer + data.toString('utf8')).slice(-65536);
                // Match the friendly prompt even when it arrives in chunks.
                if (/(?:^|[\r\n])>>> /.test(stripVTControlCharacters(buffer))) finish();
            });
            current.on('error', error => { lastError = error.code || 'socket error'; });
            current.on('close', () => {
                if (socket !== current || finished) return;
                clearTimeout(probe);
                socket = null;
                retry = setTimeout(connect, reconnectMs);
            });
        };
        timeout = setTimeout(() => finish(new Error(
            'Simulator firmware did not reach the MicroPython REPL (' + target +
            '; ' + attempts + ' connection attempts, ' + received + ' console bytes' +
            (lastError ? ', last socket error ' + lastError : '') +
            '). Check the simulator output and retry Start.'
        )), timeoutMs);
        if (signal.aborted) return abort();
        signal.addEventListener('abort', abort, { once: true });
        connect();
    });
}

module.exports = { waitForBoardRepl };
