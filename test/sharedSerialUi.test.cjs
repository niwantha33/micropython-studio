'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { EventEmitter } = require('node:events');
const { createSharedDebugBridge } = require('../src/sharedDebugBridge');
const files = require('../src/sharedSerialFiles');

test('logical bridge uses daemon only; quit closes shared session once', async () => {
    const conn = new EventEmitter();
    const commands = [];
    let closes = 0;
    conn.sendSharedDebug = command => commands.push(command);
    conn.disconnect = async () => { closes++; conn.emit('disconnected'); };
    const bridge = createSharedDebugBridge(conn, 'COM7');
    const events = [];
    bridge.stdout.on('data', data => events.push(JSON.parse(String(data))));
    await Promise.resolve();
    assert.equal(events[0].evt, 'open');
    bridge.stdin.write('{"op":"pump_info"}\n');
    assert.deepEqual(commands, [{op:'pump_info'}]);
    conn.emit('debug-event', {evt:'reply', text:'pump_info'});
    assert.equal(events[1].evt, 'reply');
    bridge.stdin.write('{"op":"quit"}\n');
    bridge.kill();
    await Promise.resolve();
    assert.equal(closes, 1);
    assert.equal(conn.listenerCount('debug-event'), 0);
});

test('binary read validates complete hex acknowledgement and path', async () => {
    const connection = {runCodeSilently: async (code, timeout) => {
        assert.equal(timeout, 45);
        const tag = code.match(/MPS_[0-9a-f]{24}:/)[0];
        return {stdout: tag + '00ff03aa\n', stderr:''};
    }};
    assert.deepEqual(await files.read(connection, '/data.bin'), Buffer.from([0,255,3,170]));
    await assert.rejects(files.read(connection, '/../data.bin'), /Unsafe/);
    connection.runCodeSilently = async code => ({stdout: code.match(/MPS_[0-9a-f]{24}:/)[0] + '0', stderr:''});
    await assert.rejects(files.read(connection, '/data.bin'), /Invalid/);
});

test('stages, verifies and retains backup; never retries uncertain write', async () => {
    let calls = 0;
    const connection = {runCodeSilently: async code => {
        calls++;
        assert.match(code, /Stage verification failed/);
        assert.match(code, /_o.rename\(_p, _bak\)/);
        assert.match(code, /Replacement verification failed/);
        assert.doesNotMatch(code, /remove\(_bak\)/);
        return {stdout: code.match(/MPS_[0-9a-f]{24}:/)[0] + 'OK', stderr:''};
    }};
    await files.write(connection, '/nested/test.bin', Buffer.from([1,2,3]));
    assert.equal(calls, 1);
    await assert.rejects(files.write(connection, '/data.bin', Buffer.alloc(files.LIMIT + 1)), /8 KiB/);
    connection.runCodeSilently = async () => { calls++; throw Error('lost'); };
    await assert.rejects(files.write(connection, '/data.bin', Buffer.from('x')), /outcome uncertain/);
    assert.equal(calls, 2);
});
