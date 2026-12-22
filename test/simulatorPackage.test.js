'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

suite('Simulator package protected staging', () => {
    function fixture({ stale = false, downloadError = false, verified = true } = {}) {
        const source = path.resolve(__dirname, '../src/simulatorPackage.js');
        const disk = { sessionId: 'owned-session' };
        let active = disk, staged, calls = 0;
        const mod = { exports: {} };
        const realRequire = createRequire(source);
        vm.runInNewContext(fs.readFileSync(source, 'utf8'), {
            module: mod,
            require(name) {
                if (name === './simulatorFileSession') return {
                    diskFor: () => active, transferPort: () => verified
                };
                if (name === './environmentUse') return {
                    execFile(_python, args, _options, callback) {
                        staged = args[1];
                        fs.mkdirSync(path.join(staged, 'lib'));
                        fs.writeFileSync(path.join(staged, 'lib', 'logging.py'), 'value = 1\n');
                        if (stale) active = { sessionId: 'new-session' };
                        callback(downloadError ? new Error('download failed') : null);
                    }
                };
                return realRequire(name);
            }
        }, { filename: source });
        const run = () => mod.exports.installSimulatorPackage({
            python: 'python', extensionPath: path.dirname(source), packageName: 'logging',
            port: 'tcp:127.0.0.1:4444', disk,
            protect: async (port, action) => {
                calls++;
                assert.equal(port, 'tcp:127.0.0.1:4444');
                assert.equal(action.kind, 'upload');
                assert.equal(action.virtualSession, disk.sessionId);
                const file = action.entries.find(entry => entry.path === '/lib/logging.py');
                assert.equal(file.size, 10);
                return { status: 'verified' };
            }
        });
        return { run, calls: () => calls, staged: () => staged };
    }

    test('real staging collection enters the protected upload gate and cleans up', async () => {
        const f = fixture();
        assert.equal((await f.run()).status, 'verified');
        assert.equal(f.calls(), 1);
        assert.ok(!fs.existsSync(f.staged()));
    });

    test('changed simulator session or failed download cannot reach protected upload', async () => {
        for (const options of [{ stale:true }, { downloadError:true }]) {
            const f = fixture(options);
            await assert.rejects(f.run(), /Simulator changed|Host package download failed/);
            assert.equal(f.calls(), 0);
            assert.ok(!fs.existsSync(f.staged()));
        }
    });

    test('unverified filesystem is rejected before host download', async () => {
        const f = fixture({ verified:false });
        await assert.rejects(f.run(), /Simulator changed/);
        assert.equal(f.calls(), 0);
        assert.equal(f.staged(), undefined);
    });
});
