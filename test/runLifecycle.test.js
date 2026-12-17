'use strict';
const assert = require('assert');
const { RunLifecycle } = require('../src/runLifecycle');
const samePort = (a, b) => a === b;

suite('RUN lifecycle and cancellation', () => {
    test('duplicate Run and unrelated queue operation are rejected', () => {
        const lifecycle = new RunLifecycle();
        const owner = lifecycle.begin('COM29', { stoppable: true });
        assert.throws(() => lifecycle.begin('COM29'), /already in progress/);
        assert.throws(() => lifecycle.assertQueueOwner(), /in progress/);
        assert.doesNotThrow(() => lifecycle.assertQueueOwner(owner));
        lifecycle.finish(owner);
        assert.strictEqual(lifecycle.active, null);
        assert.doesNotThrow(() => lifecycle.assertQueueOwner());
    });

    test('Host Stop signals once and verifies only after process and queue handoff complete', async () => {
        const lifecycle = new RunLifecycle();
        const owner = lifecycle.begin('COM29', { stoppable: true, managedBackend: true });
        const events = [];
        owner.attachStop(() => events.push('signal'));
        const first = lifecycle.stop('COM29', samePort, async () => {
            events.push('verify');
            assert.throws(() => lifecycle.begin('COM29'), /in progress/);
        });
        assert.strictEqual(lifecycle.stop('COM29', samePort, () => { throw Error('duplicate Stop'); }), first);
        await Promise.resolve();
        assert.deepStrictEqual(events, ['signal']);
        assert.throws(() => owner.check(), /cancelled/);
        lifecycle.finish(owner);
        await first;
        assert.deepStrictEqual(events, ['signal', 'verify']);
        assert.strictEqual(lifecycle.active, null);
    });

    test('Stop before backend attachment is not lost and blocks stale Run', async () => {
        const lifecycle = new RunLifecycle();
        const owner = lifecycle.begin('COM29', { stoppable: true });
        let signals = 0;
        const stop = lifecycle.stop('COM29', samePort, async () => {});
        owner.attachStop(() => { signals++; });
        await Promise.resolve();
        assert.strictEqual(signals, 1);
        assert.throws(() => owner.check(), /cancelled/);
        lifecycle.finish(owner);
        await stop;
    });

    test('foreign board and unsupported transport cannot cancel active Run', () => {
        const lifecycle = new RunLifecycle();
        const owner = lifecycle.begin('COM29');
        assert.throws(() => lifecycle.stop('COM30', samePort, () => {}), /another board/);
        assert.throws(() => lifecycle.stop('COM29', samePort, () => {}), /unavailable/);
        assert.strictEqual(owner.cancelled, false);
        lifecycle.finish(owner);
    });

    test('failed verification is propagated, reservation clears for retry', async () => {
        const lifecycle = new RunLifecycle();
        const owner = lifecycle.begin('COM29', { stoppable: true });
        const stop = lifecycle.stop('COM29', samePort, async () => { throw Error('REPL not verified'); });
        lifecycle.finish(owner);
        await assert.rejects(stop, /REPL not verified/);
        assert.strictEqual(lifecycle.active, null);
    });

    test('standalone Stop also excludes Run until verified', async () => {
        const lifecycle = new RunLifecycle();
        const stop = lifecycle.stop('COM29', samePort, async () => {
            assert.throws(() => lifecycle.begin('COM29'), /in progress/);
            assert.throws(() => lifecycle.assertQueueOwner(), /in progress/);
        });
        assert.throws(() => lifecycle.begin('COM29'), /in progress/);
        await stop;
        assert.strictEqual(lifecycle.active, null);
    });
});
