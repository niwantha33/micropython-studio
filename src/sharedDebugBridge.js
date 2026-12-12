'use strict';
const { EventEmitter } = require('events');

// Adapt existing debugger panel's line-oriented process interface to the
// daemon. No subprocess, no physical serial open. QUIT ends the entire mux
// session because a paused VM cannot safely be left behind.
function createSharedDebugBridge(connection, port) {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = new EventEmitter();
    child.killed = false;
    let ended = false;
    const onEvent = event => {
        if (!ended) child.stdout.emit('data', Buffer.from(JSON.stringify(event) + '\n'));
    };
    function finish(code) {
        if (ended) return;
        ended = true;
        child.killed = true;
        connection.removeListener('debug-event', onEvent);
        connection.removeListener('disconnected', onDisconnect);
        child.emit('close', code, null);
    }
    const onDisconnect = () => finish(0);
    connection.on('debug-event', onEvent);
    connection.on('disconnected', onDisconnect);
    child.kill = () => {
        if (ended || child.killed) return;
        child.killed = true;
        Promise.resolve(connection.disconnect()).then(() => finish(0), error => {
            if (!ended) child.emit('error', error);
            finish(1);
        });
    };
    child.stdin.write = line => {
        if (ended || child.killed) throw new Error('Shared debugger closed.');
        const command = JSON.parse(String(line));
        if (command.op === 'quit') child.kill();
        else connection.sendSharedDebug(command);
        return true;
    };
    queueMicrotask(() => {
        if (!ended && !child.killed) onEvent({ evt: 'open', port });
    });
    return child;
}
module.exports = { createSharedDebugBridge };
