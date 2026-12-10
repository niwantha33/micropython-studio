'use strict';
const assert = require('assert');
const { groups, contextual } = require('../src/featureMenu');
const pkg = require('../package.json');
const { validatePath, validateText, responseLine, buildSave, readRemote, saveRemote } = require('../src/liveDeviceProtocol');

suite('FM01/FM02 device file management', () => {
    test('every contributed command appears exactly once in a feature heading', () => {
        const ids = Object.values(groups).flat();
        assert.strictEqual(new Set(ids).size, ids.length);
        assert.deepStrictEqual(ids.map(id => 'micropython-ide.' + id).sort(),
            pkg.contributes.commands.map(c => c.command).sort());
        assert.ok(contextual.deleteDeviceFile);
        assert.ok(contextual.uploadFolderToDevice);
    });
    test('rejects traversal, binary and oversized text', () => {
        for (const path of ['/../main.py', '/lib//main.py', '/lib\\main.py', '/data.mpy', '/']) {
            assert.throws(() => validatePath(path));
        }
        assert.strictEqual(validatePath('/lib/test.py'), '/lib/test.py');
        assert.throws(() => validateText(Buffer.from([0])));
        assert.throws(() => validateText(Buffer.from([0xff])));
        assert.throws(() => validateText(Buffer.alloc(8193, 65)));
        assert.deepStrictEqual(validateText(Buffer.from('print("ok")')), Buffer.from('print("ok")'));
    });
    test('acknowledgement must be unique and stderr-free', () => {
        assert.strictEqual(responseLine({ stdout: 'noise\nTAG:OK\n' }, 'TAG:'), 'OK');
        assert.throws(() => responseLine({ stdout: 'TAG:OK\nTAG:OK' }, 'TAG:'));
        assert.throws(() => responseLine({ stdout: 'TAG:OK', stderr: 'error' }, 'TAG:'));
        assert.throws(() => responseLine({ stdout: 'noise' }, 'TAG:'));
    });
    test('save stages and verifies before moving original, preserving backup until verified', () => {
        const op = buildSave('/lib/main.py', 'aabb', Buffer.from('old'), Buffer.from('new'), 'a'.repeat(24));
        assert.ok(op.backup.startsWith('/lib/.mps-'));
        const s = op.script;
        assert.ok(s.indexOf('return "IDENTITY"') < s.indexOf('with open(_stage, "wb")'));
        assert.ok(s.indexOf('return "CONFLICT"') < s.indexOf('with open(_stage, "wb")'));
        assert.ok(s.indexOf('if not _new_matches(_stage)') < s.indexOf('_os.rename(_p, _backup)'));
        assert.ok(s.indexOf('if not _new_matches(_p)') < s.indexOf('_os.remove(_backup)'));
        assert.ok(s.includes('if _absent(_p): _os.rename(_backup, _p)'));
        assert.ok(buildSave('/empty.py', 'aa', Buffer.alloc(0), Buffer.alloc(0), 'b'.repeat(24)).script.includes('        pass'));
    });
    test('read and save handle real bytes and reject conflict or lost acknowledgement', async () => {
        const fake = status => ({ runCodeSilently: async script => {
            const tag = script.match(/MPS_[0-9a-f]+:/)[0];
            return { stdout: tag + status, stderr: '' };
        } });
        const read = await readRemote(fake('aabb:6869'), '/main.py');
        assert.strictEqual(read.identity, 'aabb');
        assert.strictEqual(read.bytes.toString(), 'hi');
        await assert.rejects(readRemote(fake('aabb:6'), '/main.py'), /Invalid/);
        const args = ['/main.py', 'aabb', Buffer.from('hi'), Buffer.from('bye')];
        await saveRemote(fake('OK'), ...args);
        await assert.rejects(saveRemote(fake('unexpected status'), ...args), /uncertain.*\.bak.*\.tmp/);
        await assert.rejects(saveRemote(fake('CONFLICT'), ...args), /changed/);
        await assert.rejects(saveRemote(fake('IDENTITY'), ...args), /physical device/);
        await assert.rejects(saveRemote({ runCodeSilently: async () => { throw Error('lost'); } }, ...args), /uncertain.*Recovery files/);
    });
});
