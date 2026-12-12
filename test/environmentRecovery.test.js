'use strict';
const assert = require('assert');
const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const { randomUUID } = require('crypto');
const { withRecoveryLock, readJournal, writeJournal, newAttempt, requiresRestart,
    requiresRepair, failureState } = require('../src/environmentRecovery');
const { prepareEnvironment } = require('../src/environmentMigration');

suite('REL-14C environment failure and interruption recovery', () => {
    let studio, root;
    setup(async () => {
        studio = await fs.mkdtemp(path.join(os.tmpdir(), 'mps-env-recovery-'));
        root = path.join(studio, '.venv');
    });
    teardown(async () => fs.rm(studio, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

    test('journal survives process restart and distinguishes failed and uncertain setup', async () => {
        assert.strictEqual(await readJournal(studio), null);
        const attempt = newAttempt();
        await writeJournal(studio, attempt);
        assert.deepStrictEqual(await readJournal(studio), attempt);
        assert.strictEqual(requiresRestart(await readJournal(studio)), true);
        const failed = { ...attempt, state: 'FAILED', phase: 'INSTALL' };
        await writeJournal(studio, failed);
        assert.strictEqual(requiresRepair(await readJournal(studio)), true);
        assert.strictEqual(requiresRestart(await readJournal(studio)), false);
        const uncertain = { ...failed, state: 'UNCERTAIN' };
        await writeJournal(studio, uncertain);
        assert.strictEqual(requiresRestart(await readJournal(studio)), true);
        const ready = { ...failed, state: 'READY', phase: 'COMPLETE' };
        await writeJournal(studio, ready);
        assert.deepStrictEqual(await readJournal(studio), ready);
        assert.strictEqual(requiresRepair(await readJournal(studio)), false);
        assert.strictEqual(failureState(new Error('pip exit')), 'FAILED');
        assert.strictEqual(failureState({ code: 'MPS_PROCESS_UNCERTAIN' }), 'UNCERTAIN');
    });

    test('invalid journal and untrusted backup name fail closed', async () => {
        const attempt = newAttempt();
        await assert.rejects(writeJournal(studio, { ...attempt, backup: '../unrelated' }), /Invalid setup/);
        await fs.writeFile(path.join(studio, '.environment-setup-state.json'), '{broken');
        await assert.rejects(readJournal(studio), /Invalid environment recovery journal/);
        assert.strictEqual(await fs.readFile(path.join(studio, '.environment-setup-state.json'), 'utf8'), '{broken');
    });

    test('live owner prevents recovery even if user confirms restart', async () => {
        const leases = path.join(studio, '.environment-setup-v2');
        await fs.mkdir(leases);
        const live = path.join(leases, '123-' + randomUUID());
        await fs.mkdir(live);
        await assert.rejects(withRecoveryLock(studio, async () => assert.fail('unexpected setup'), {
            alive: () => true, confirmRecovery: async () => assert.fail('must not prompt')
        }), /Another Studio/);
        assert.deepStrictEqual(await fs.readdir(leases), [path.basename(live)]);
    });

    test('stale lock needs explicit restart confirmation; legacy lock is preserved', async () => {
        const leases = path.join(studio, '.environment-setup-v2');
        const legacy = path.join(studio, '.environment-setup.lock');
        await fs.mkdir(leases);
        await fs.mkdir(legacy);
        const stale = path.join(leases, '123-' + randomUUID());
        await fs.mkdir(stale);
        const alive = () => false;
        assert.strictEqual(await withRecoveryLock(studio, async () => assert.fail('unexpected setup'),
            { alive, confirmRecovery: async () => false }), null);
        await fs.access(stale);
        await fs.access(legacy);
        const result = await withRecoveryLock(studio, async () => {
            await fs.access(legacy);
            return 'ok';
        }, { alive, confirmRecovery: async () => true });
        assert.strictEqual(result, 'ok');
        assert.deepStrictEqual(await fs.readdir(leases), []);
        await assert.rejects(fs.access(legacy));
        assert.strictEqual((await fs.readdir(studio)).filter(n => n.startsWith('.environment-setup-lock-preserved-')).length, 1);
    });

    test('a second contender cannot enter while the first holds the lease', async () => {
        await withRecoveryLock(studio, async () => {
            await assert.rejects(withRecoveryLock(studio, async () => assert.fail('concurrent setup')), /Another Studio/);
        });
        assert.strictEqual(await withRecoveryLock(studio, async () => 'ready'), 'ready');
    });

    test('unrecognized lease contents are not deleted or recovered', async () => {
        const leases = path.join(studio, '.environment-setup-v2');
        await fs.mkdir(leases);
        const unexpected = path.join(leases, 'unrelated');
        await fs.writeFile(unexpected, 'keep');
        await assert.rejects(withRecoveryLock(studio, async () => assert.fail('unexpected setup'),
            { confirmRecovery: async () => true }), /Unexpected setup lease/);
        assert.strictEqual(await fs.readFile(unexpected, 'utf8'), 'keep');
    });

    test('failed install followed by retry preserves original and partial environment', async () => {
        await fs.mkdir(root);
        await fs.writeFile(path.join(root, 'original.txt'), 'original bytes');
        let attempt, originalBackup, partialBackup;
        const base = {
            root, python: path.join(root, 'python-fixture'),
            inspect: async () => ({ state: 'INCOMPLETE', reason: 'repair needed' }),
            verifyCreated: async () => ({ state: 'COMPATIBLE' }),
            consent: async () => true,
            ensureIdle: async () => {},
            basePython: async () => ({ command: path.join(studio, 'base-fixture'), args: [] }),
            beforeMutation: async () => {
                attempt = newAttempt();
                await writeJournal(studio, attempt);
            }
        };
        await assert.rejects(prepareEnvironment({
            ...base,
            onBackup: async backup => {
                originalBackup = backup;
                assert.strictEqual((await readJournal(studio)).state, 'RUNNING');
                attempt = { ...attempt, backup: path.basename(backup) };
                await writeJournal(studio, attempt);
            },
            create: async () => {
                await fs.writeFile(path.join(root, 'partial.txt'), 'partial bytes');
                throw new Error('offline install');
            }
        }), /offline install/);
        await writeJournal(studio, { ...attempt, state: 'FAILED', phase: 'CREATE' });
        assert.strictEqual(requiresRepair(await readJournal(studio)), true);
        const result = await prepareEnvironment({
            ...base,
            onBackup: async backup => { partialBackup = backup; },
            create: async () => fs.writeFile(path.join(root, 'new.txt'), 'new bytes')
        });
        assert.strictEqual(result.backup, partialBackup);
        assert.notStrictEqual(originalBackup, partialBackup);
        assert.strictEqual(await fs.readFile(path.join(originalBackup, 'original.txt'), 'utf8'), 'original bytes');
        assert.strictEqual(await fs.readFile(path.join(partialBackup, 'partial.txt'), 'utf8'), 'partial bytes');
        assert.strictEqual(await fs.readFile(path.join(root, 'new.txt'), 'utf8'), 'new bytes');
    });

    test('journal persistence failure prevents initial rename or creation', async () => {
        await fs.mkdir(root);
        await fs.writeFile(path.join(root, 'original.txt'), 'keep');
        await assert.rejects(prepareEnvironment({
            root, python: path.join(root, 'python-fixture'),
            inspect: async () => ({ state: 'INCOMPLETE', reason: 'repair needed' }),
            consent: async () => true, ensureIdle: async () => {},
            basePython: async () => ({ command: path.join(studio, 'base-fixture'), args: [] }),
            beforeMutation: async () => { throw new Error('journal unavailable'); },
            create: async () => assert.fail('must not create')
        }), /journal unavailable/);
        assert.strictEqual(await fs.readFile(path.join(root, 'original.txt'), 'utf8'), 'keep');
        assert.deepStrictEqual(await fs.readdir(studio), ['.venv']);
    });
});
