'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createHash } = require('crypto');
const { startSimulator, stopSimulator, verifySha256, loadVerifiedManifest } = require('../src/simulator');

suite('Simulator qualification safety boundary', () => {
    async function fixture(action) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-sim-'));
        try {
            fs.mkdirSync(path.join(dir, 'resource'));
            const manifest = value => fs.writeFileSync(path.join(dir, 'resource', 'simulator-manifest.json'), JSON.stringify(value));
            await action(dir, manifest);
        } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    }
    test('shipped 2.8.0 manifest blocks simulator startup without device or binary access', async () => {
        const context = { extensionPath: path.resolve(__dirname, '..') };
        const manifest = require('../resource/simulator-manifest.json');
        assert.strictEqual(manifest.enabled, false);
        await assert.rejects(startSimulator(context, {
            appendLine() { throw Error('Launch must not be attempted'); }
        }, () => { throw Error('Must not connect'); }), /disabled/);
    });
    test('disabled or missing manifest prevents launch before any binary access', async () => {
        await fixture(async (dir, manifest) => {
            const context = { extensionPath: dir };
            const output = { appendLine() { throw Error('Launch must not be attempted'); } };
            await assert.rejects(startSimulator(context, output, () => { throw Error('Must not connect'); }), /no approved asset manifest/);
            manifest({ enabled: false, reason: 'unqualified' });
            await assert.rejects(startSimulator(context, output), /disabled/);
            assert.ok(!fs.existsSync(path.join(dir, 'bin')));
            stopSimulator();
        });
    });
    test('unapproved URL and missing executable digest are rejected', async () => {
        await fixture(async (dir, manifest) => {
            const good = { url: 'https://github.com/example/assets/releases/download/v1/qemu.zip', sha256: 'a'.repeat(64), executableSha256: 'b'.repeat(64) };
            const firmware = { url: 'https://github.com/example/assets/releases/download/v1/firmware.elf', sha256: 'c'.repeat(64) };
            const value = qemu => ({ enabled: true, platforms: { [process.platform]: qemu }, firmware });
            manifest(value({ ...good, url: 'https://example.org/qemu.zip' }));
            assert.throws(() => loadVerifiedManifest({ extensionPath: dir }), /approved HTTPS/);
            manifest(value({ ...good, executableSha256: '' }));
            assert.throws(() => loadVerifiedManifest({ extensionPath: dir }), /executable checksum/);
            manifest(value(good));
            assert.deepStrictEqual(loadVerifiedManifest({ extensionPath: dir }), { qemu: good, firmware });
        });
    });
    test('complete artifact hash accepts exact bytes and rejects changes', async () => {
        await fixture(async dir => {
            const file = path.join(dir, 'artifact');
            const data = Buffer.from('verified test fixture');
            fs.writeFileSync(file, data);
            const hash = createHash('sha256').update(data).digest('hex');
            await verifySha256(file, hash);
            fs.appendFileSync(file, 'tampered');
            await assert.rejects(verifySha256(file, hash), /mismatch/);
            await assert.rejects(verifySha256(file, ''), /Missing pinned checksum/);
        });
    });
});
