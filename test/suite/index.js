const path = require('path');
const { recordStage, recordResults } = require('./qualificationProgress');

// Mocha 12 exposes its constructor as a named export.
const { Mocha } = require('mocha');
const { globSync } = require('glob');

async function run() {
    recordStage('LOAD_TESTS');
    const mocha = new Mocha({
        ui: 'tdd',
        color: true,
    });

    const testsRoot = path.resolve(__dirname, '..');
    const files = globSync('**/*.test.js', {
        cwd: testsRoot,
        absolute: true,
        ignore: ['suite/**'],
    });

    if (!files.length) throw new Error('No VS Code test files discovered');
    files.sort().forEach(file => mocha.addFile(file));
    await mocha.loadFilesAsync();
    recordResults([]);
    recordStage('RUN_TESTS');

    return new Promise((resolve, reject) => {
        const results = [];
        let ordinal = 0;
        let checkpointError;
        const runner = mocha.run(failures => {
            if (checkpointError) {
                reject(checkpointError);
                return;
            }
            try {
                recordResults(results);
                recordStage(failures > 0 ? 'TEST_FAILURES' : 'COMPLETE');
                if (failures > 0) reject(new Error(`${failures} test(s) failed.`));
                else resolve();
            } catch (error) {
                reject(new Error('Qualification progress checkpoint failed', { cause: error }));
            }
        });
        // EventEmitter does not await listeners. An exception from a progress
        // checkpoint must fail the runner explicitly rather than escape as an
        // unhandled rejection from Mocha, or be mistaken for a test failure.
        function persist(checkpoint) {
            if (checkpointError) return;
            try {
                checkpoint();
            } catch (error) {
                checkpointError = new Error('Qualification progress checkpoint failed', { cause: error });
                runner.abort();
            }
        }
        runner.on('test', test => persist(() => recordStage('RUN_TESTS', test.file, ++ordinal)));
        for (const status of ['pass', 'fail', 'pending']) {
            runner.on(status, (test, error) => persist(() => {
                results.push({ file: test.file ? path.basename(test.file) : null,
                    title: test.fullTitle(), status,
                    error: error ? String(error.message || error) : '' });
                recordResults(results);
            }));
        }
    });
}

module.exports = { run };
