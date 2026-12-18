'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { cleanupFixture } = require('./qualificationCleanup');

test('cleanup removes the real disposable directory and is idempotent', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mps-cleanup-check-'));
    try {
        await fs.writeFile(path.join(root, 'fixture.txt'), 'fixture');
        await cleanupFixture(root);
        await assert.rejects(fs.stat(root), { code: 'ENOENT' });
        await cleanupFixture(root);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('cleanup survives Windows locks beyond the old retry window', async () => {
    let attempts = 0;
    let elapsed = 0;
    await cleanupFixture('fixture', {
        remove: async (root, options) => {
            assert.equal(root, 'fixture');
            assert.deepEqual(options, { recursive: true, force: true });
            if (++attempts <= 12) throw Object.assign(new Error('locked'), { code: 'EPERM' });
        },
        wait: async ms => { elapsed += ms; }
    });
    assert.equal(attempts, 13);
    assert.equal(elapsed, 3000);
});

test('persistent locks remain fatal after a bounded retry budget', async () => {
    const failure = Object.assign(new Error('locked'), { code: 'EBUSY' });
    let attempts = 0;
    let elapsed = 0;
    await assert.rejects(cleanupFixture('fixture', {
        remove: async () => { attempts++; throw failure; },
        wait: async ms => { elapsed += ms; }
    }), error => error === failure);
    assert.equal(attempts, 81);
    assert.equal(elapsed, 20000);
});

test('non-transient cleanup errors fail immediately', async () => {
    const failure = Object.assign(new Error('invalid'), { code: 'EINVAL' });
    await assert.rejects(cleanupFixture('fixture', {
        remove: async () => { throw failure; },
        wait: async () => { assert.fail('Unexpected retry'); }
    }), error => error === failure);
});
