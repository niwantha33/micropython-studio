'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { atomicJson } = require('./qualificationProgress');

function fixture(action) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-progress-'));
    const file = path.join(folder, 'results.json');
    try {
        atomicJson(file, [{ status: 'pass' }]);
        action(file, folder);
    } finally {
        fs.rmSync(folder, { recursive: true, force: true });
    }
}
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const errorWith = code => Object.assign(new Error(code), { code });

test('replaces a checkpoint with complete JSON and leaves no temporary file', () => {
    fixture((file, folder) => {
        atomicJson(file, [{ status: 'pass' }, { status: 'fail' }]);
        assert.deepEqual(read(file), [{ status: 'pass' }, { status: 'fail' }]);
        assert.deepEqual(fs.readdirSync(folder), ['results.json']);
    });
});

test('transient Windows rename errors retry without removing previous evidence', () => {
    fixture((file, folder) => {
        const errors = ['EPERM', 'EACCES', 'EBUSY'];
        const waits = [];
        atomicJson(file, [{ status: 'fail' }], {
            rename(tmp, target) {
                assert.equal(target, file);
                assert.deepEqual(read(file), [{ status: 'pass' }]);
                assert.deepEqual(read(tmp), [{ status: 'fail' }]);
                if (errors.length) throw errorWith(errors.shift());
                fs.renameSync(tmp, target);
            },
            wait(ms) { waits.push(ms); }
        });
        assert.deepEqual(waits, [25, 50, 100]);
        assert.deepEqual(read(file), [{ status: 'fail' }]);
        assert.deepEqual(fs.readdirSync(folder), ['results.json']);
    });
});

test('persistent lock fails qualification after a bounded wait and preserves old evidence', () => {
    fixture((file, folder) => {
        let attempts = 0;
        const waits = [];
        assert.throws(() => atomicJson(file, [{ status: 'fail' }], {
            rename() { attempts++; throw errorWith('EPERM'); },
            wait(ms) { waits.push(ms); }
        }), { code: 'EPERM' });
        assert.equal(attempts, waits.length + 1);
        assert.ok(attempts > 1 && attempts <= 25);
        assert.ok(waits.reduce((a, b) => a + b, 0) <= 5500);
        assert.deepEqual(read(file), [{ status: 'pass' }]);
        assert.deepEqual(fs.readdirSync(folder), ['results.json']);
    });
});

test('nontransient failure is not retried and leaves the prior checkpoint intact', () => {
    fixture((file, folder) => {
        let attempts = 0;
        assert.throws(() => atomicJson(file, [{ status: 'fail' }], {
            rename() { attempts++; throw errorWith('ENOSPC'); },
            wait() { assert.fail('Must not retry ENOSPC'); }
        }), { code: 'ENOSPC' });
        assert.equal(attempts, 1);
        assert.deepEqual(read(file), [{ status: 'pass' }]);
        assert.deepEqual(fs.readdirSync(folder), ['results.json']);
    });
});

test('repeated stage and result checkpoints preserve latest ordinal and status', () => {
    fixture((file, folder) => {
        const stage = path.join(folder, 'stage.json');
        const results = [];
        for (let i = 1; i <= 400; i++) {
            atomicJson(stage, { stage: 'RUN_TESTS', ordinal: i });
            results.push({ status: i === 400 ? 'fail' : 'pass' });
            atomicJson(file, results);
        }
        assert.equal(read(stage).ordinal, 400);
        assert.equal(read(file).length, 400);
        assert.equal(read(file)[399].status, 'fail');
        assert.deepEqual(fs.readdirSync(folder).sort(), ['results.json', 'stage.json']);
    });
});

test('disabled reporting does not access the filesystem', () => {
    assert.doesNotThrow(() => atomicJson(undefined, { stage: 'COMPLETE' }, {
        rename() { assert.fail('reporting is disabled'); }
    }));
});

function fakeHost({ failStage, failResultsAt } = {}) {
    const vm = require('vm');
    const { EventEmitter } = require('events');
    const stages = [];
    let aborted = false;
    let writes = 0;
    const failure = errorWith('EPERM');
    const progress = {
        recordStage(stage, _file, ordinal) {
            if (stage === failStage && (stage !== 'RUN_TESTS' || ordinal)) throw failure;
            stages.push(stage);
        },
        recordResults() {
            if (++writes === failResultsAt) throw failure;
        }
    };
    class Mocha {
        addFile() {}
        async loadFilesAsync() {}
        run(done) {
            const runner = new EventEmitter();
            runner.abort = () => { aborted = true; };
            setImmediate(() => {
                const test = { file: 'example.test.js', fullTitle: () => 'example' };
                runner.emit('test', test);
                if (!aborted) runner.emit('pass', test);
                done(0);
            });
            return runner;
        }
    }
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8'), {
        module, __dirname,
        require(name) {
            if (name === 'mocha') return { Mocha };
            if (name === 'glob') return { globSync: () => ['example.test.js'] };
            if (name === './qualificationProgress') return progress;
            return require(name);
        }
    });
    return { run: module.exports.run, stages, aborted: () => aborted, failure };
}

test('permanently locked per-test result explicitly aborts the runner without COMPLETE', async () => {
    const f = fakeHost({ failResultsAt: 2 });
    await assert.rejects(f.run(), error => error.message === 'Qualification progress checkpoint failed' &&
        error.cause === f.failure);
    assert.equal(f.aborted(), true);
    assert.ok(!f.stages.includes('COMPLETE'));
});

test('permanently locked stage checkpoint aborts before reporting another result', async () => {
    const f = fakeHost({ failStage: 'RUN_TESTS' });
    await assert.rejects(f.run(), error => error.cause === f.failure);
    assert.equal(f.aborted(), true);
    assert.ok(!f.stages.includes('COMPLETE'));
});

test('failure writing final checkpoint rejects even when all Mocha tests passed', async () => {
    const f = fakeHost({ failResultsAt: 3 });
    await assert.rejects(f.run(), error => error.cause === f.failure);
    assert.ok(!f.stages.includes('COMPLETE'));
});

test('successful checkpoints allow normal completion', async () => {
    const f = fakeHost();
    await f.run();
    assert.equal(f.aborted(), false);
    assert.equal(f.stages.at(-1), 'COMPLETE');
});
