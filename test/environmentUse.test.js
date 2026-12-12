'use strict';
const assert = require('assert');
const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const { randomUUID } = require('crypto');
const { beginUse, assertAvailable, listUsers, assertNoUsers, clearInterruptedUsers } = require('../src/environmentUse');
const { withRecoveryLock, newAttempt, writeJournal } = require('../src/environmentRecovery');

suite('REL-14D/E environment operation coordination', () => {
    let studio;
    setup(async () => { studio = await fs.mkdtemp(path.join(os.tmpdir(), 'mps-use-')); });
    teardown(async () => fs.rm(studio, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

    test('active operations hold distinct leases and release independently', () => {
        const first = beginUse(studio);
        const second = beginUse(studio);
        try {
            assert.strictEqual(listUsers(studio).length, 2);
            assert.throws(() => assertNoUsers(studio), /host tools are active/);
            first();
            first();
            assert.strictEqual(listUsers(studio).length, 1);
        } finally { first(); second(); }
        assertNoUsers(studio);
    });

    test('repair refuses mutation while another covered operation owns the environment', async () => {
        const release = beginUse(studio);
        let mutated = false;
        try {
            await assert.rejects(withRecoveryLock(studio, async () => {
                assertNoUsers(studio);
                mutated = true;
            }), /host tools are active/);
            assert.strictEqual(mutated, false);
            assert.strictEqual(listUsers(studio).length, 1);
        } finally { release(); }
        await withRecoveryLock(studio, async () => {
            assertNoUsers(studio);
            assert.throws(() => beginUse(studio), /maintenance is active/);
            assert.strictEqual(listUsers(studio).length, 0);
        });
        beginUse(studio)();
    });

    test('failed and interrupted journals block new operations until verified ready', async () => {
        const attempt = newAttempt();
        for (const state of ['RUNNING', 'FAILED', 'UNCERTAIN']) {
            await writeJournal(studio, { ...attempt, state });
            assert.throws(() => beginUse(studio), /requires recovery/);
        }
        await writeJournal(studio, { ...attempt, state: 'READY', phase: 'COMPLETE' });
        beginUse(studio)();
    });

    test('stale leases need explicit recovery and live owners cannot be cleared', async () => {
        const dir = path.join(studio, '.environment-use-v1');
        await fs.mkdir(dir);
        const name = '123-' + randomUUID();
        await fs.mkdir(path.join(dir, name));
        assert.throws(() => assertNoUsers(studio), /host tools are active/);
        assert.throws(() => clearInterruptedUsers(studio, () => true), /still active/);
        assert.deepStrictEqual(await fs.readdir(dir), [name]);
        await withRecoveryLock(studio, async () => {
            clearInterruptedUsers(studio, () => false);
            assertNoUsers(studio);
        });
    });

    test('invalid journal and foreign lease files fail closed without deletion', async () => {
        await fs.writeFile(path.join(studio, '.environment-setup-state.json'), '{broken');
        assert.throws(() => assertAvailable(studio), /maintenance is active/);
        const dir = path.join(studio, '.environment-use-v1');
        await fs.mkdir(dir);
        await fs.writeFile(path.join(dir, 'foreign'), 'preserve');
        assert.throws(() => clearInterruptedUsers(studio, () => false), /Unexpected environment-use lease/);
        assert.strictEqual(await fs.readFile(path.join(dir, 'foreign'), 'utf8'), 'preserve');
    });

    test('real promisified subprocess preserves both streams and releases its lease', async () => {
        const { promisify } = require('util');
        const { execFile } = require('../src/environmentUse');
        const run = promisify(execFile);
        const result = await run(process.execPath, ['-e', 'process.stdout.write("out"); process.stderr.write("err")']);
        assert.strictEqual(result.stdout, 'out');
        assert.strictEqual(result.stderr, 'err');
        await assert.rejects(run(process.execPath, ['-e', 'process.stderr.write("failure"); process.exit(7)']),
            error => error.code === 7 && error.stderr === 'failure');
    });

    test('repair command is exposed and included in the feature catalog', () => {
        const manifest = require('../package.json');
        const catalog = require('../src/featureMenuModel').buildCatalog(manifest.contributes.commands);
        const entry = catalog.find(item => item.id === 'repairEnvironment');
        assert.strictEqual(entry.group, 'Project');
        assert.strictEqual(entry.target, 'micropython-ide.repairEnvironment');
        assert.ok(manifest.contributes.menus.commandPalette.some(item => item.command === entry.target));
    });
});
