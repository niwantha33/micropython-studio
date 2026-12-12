'use strict';
const assert = require('assert');
const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const { inspectEnvironment, verifyBasePython, withSetupLock, prepareEnvironment } = require('../src/environmentMigration');

suite('REL-14A/B environment compatibility and migration', () => {
    let studio, root, python;
    setup(async () => {
        studio = await fs.mkdtemp(path.join(os.tmpdir(), 'mps-env-'));
        root = path.join(studio, '.venv');
        python = path.join(root, 'python-fixture');
    });
    teardown(async () => fs.rm(studio, { recursive: true, force: true, maxRetries: 5 }));
    const probe = (value, error = null) => (command, args, options, callback) => {
        assert.strictEqual(options.shell, false);
        callback(error, JSON.stringify(value));
    };
    async function fixture() {
        await fs.mkdir(root);
        await fs.writeFile(path.join(root, 'pyvenv.cfg'), 'include-system-site-packages = false\n');
        await fs.writeFile(python, 'fixture');
        await fs.writeFile(path.join(root, 'original.txt'), 'preserve these bytes');
    }
    const healthy = { supported: true, retired: false, pip: true };
    const inspect = (result = healthy) => inspectEnvironment(root, python, { execute: probe(result) });

    test('distinguishes missing, incomplete, retired and compatible environments', async () => {
        assert.strictEqual((await inspect()).state, 'MISSING');
        await fs.mkdir(root);
        assert.strictEqual((await inspect()).state, 'INCOMPLETE');
        await fs.rmdir(root);
        await fixture();
        assert.strictEqual((await inspect({ ...healthy, retired: true })).state, 'INCOMPATIBLE');
        assert.strictEqual((await inspect({ ...healthy, supported: false })).state, 'INCOMPATIBLE');
        assert.strictEqual((await inspect({ ...healthy, pip: false })).state, 'INCOMPLETE');
        assert.strictEqual((await inspect({})).state, 'INCOMPLETE');
        assert.strictEqual((await inspect()).state, 'COMPATIBLE');
        await fs.writeFile(path.join(root, 'pyvenv.cfg'), 'include-system-site-packages = true\n');
        assert.strictEqual((await inspect()).state, 'INCOMPATIBLE');
    });

    test('real isolated Python metadata probe detects legacy package without importing it', async function () {
        this.timeout(30000);
        const { promisify } = require('util');
        const exec = promisify(require('child_process').execFile);
        const { findPythonCommand } = require('../src/pythonCommand');
        const host = await verifyBasePython(await findPythonCommand({
            pythonPath: process.env.MPS_QUALIFY_PYTHON || ''
        }));
        await exec(host.command, [...host.args, '-I', '-m', 'venv', '--without-pip', root],
            { timeout: 20000, windowsHide: true });
        const actualPython = path.join(root, process.platform === 'win32' ? 'Scripts' : 'bin',
            process.platform === 'win32' ? 'python.exe' : 'python');
        assert.strictEqual((await inspectEnvironment(root, actualPython)).state, 'INCOMPLETE');
        const version = (await exec(actualPython, ['-I', '-S', '-c',
            'import sys; print("python%d.%d" % sys.version_info[:2])'])).stdout.trim();
        const site = process.platform === 'win32' ? path.join(root, 'Lib', 'site-packages')
            : path.join(root, 'lib', version, 'site-packages');
        async function metadata(name) {
            const directory = path.join(site, name + '-0.0.dist-info');
            await fs.mkdir(directory, { recursive: true });
            await fs.writeFile(path.join(directory, 'METADATA'), 'Name: ' + name + '\nVersion: 0.0\n');
        }
        await metadata('pip');
        assert.strictEqual((await inspectEnvironment(root, actualPython)).state, 'COMPATIBLE');
        await metadata('diskcache');
        assert.strictEqual((await inspectEnvironment(root, actualPython)).state, 'INCOMPATIBLE');
    });

    test('rejects unexpected environment path without following it', async () => {
        await fs.writeFile(root, 'not a directory');
        assert.strictEqual((await inspect()).state, 'UNSAFE');
    });

    function options(overrides = {}) {
        return {
            root, python,
            inspect: () => inspect({ ...healthy, retired: true }),
            consent: async () => true,
            ensureIdle: async () => {},
            basePython: async () => ({ command: 'fixture', args: [] }),
            create: async () => assert.fail('unexpected creation'),
            ...overrides
        };
    }

    test('declined repair leaves exact original files and never starts Python', async () => {
        await fixture();
        const result = await prepareEnvironment(options({
            consent: async () => false,
            basePython: async () => assert.fail('unexpected base probe')
        }));
        assert.strictEqual(result.state, 'CANCELLED');
        assert.strictEqual(await fs.readFile(path.join(root, 'original.txt'), 'utf8'), 'preserve these bytes');
        assert.deepStrictEqual(await fs.readdir(studio), ['.venv']);
    });

    test('base Python or busy preflight failure does not move the legacy environment', async () => {
        await fixture();
        await assert.rejects(prepareEnvironment(options({
            basePython: async () => { throw new Error('base unavailable'); }
        })), /base unavailable/);
        await assert.rejects(prepareEnvironment(options({
            ensureIdle: async () => { throw new Error('busy'); }
        })), /busy/);
        assert.deepStrictEqual(await fs.readdir(studio), ['.venv']);
    });

    test('legacy migration preserves bytes and creates replacement at final path', async () => {
        await fixture();
        let created = false, backup;
        const result = await prepareEnvironment(options({
            inspect: () => inspect({ ...healthy, retired: !created }),
            onBackup: value => { backup = value; },
            create: async (host, destination) => {
                assert.strictEqual(destination, root);
                assert.strictEqual(await fs.readFile(path.join(backup, 'original.txt'), 'utf8'), 'preserve these bytes');
                await fs.writeFile(path.join(root, 'pyvenv.cfg'), 'include-system-site-packages = false\n');
                await fs.writeFile(python, 'replacement');
                created = true;
            }
        }));
        assert.strictEqual(result.backup, backup);
        assert.strictEqual(await fs.readFile(python, 'utf8'), 'replacement');
        assert.strictEqual(await fs.readFile(path.join(backup, 'original.txt'), 'utf8'), 'preserve these bytes');
        await assert.rejects(fs.access(path.join(root, 'original.txt')));
    });

    test('failed migration retains both original backup and incomplete replacement', async () => {
        await fixture();
        let backup;
        await assert.rejects(prepareEnvironment(options({
            onBackup: value => { backup = value; },
            create: async () => {
                await fs.writeFile(path.join(root, 'partial.txt'), 'partial');
                throw new Error('installation failed');
            }
        })), /installation failed/);
        assert.strictEqual(await fs.readFile(path.join(backup, 'original.txt'), 'utf8'), 'preserve these bytes');
        assert.strictEqual(await fs.readFile(path.join(root, 'partial.txt'), 'utf8'), 'partial');
    });

    test('compatible environment is not backed up or recreated', async () => {
        await fixture();
        const result = await prepareEnvironment(options({
            inspect: () => inspect(),
            consent: async () => assert.fail('unexpected consent')
        }));
        assert.strictEqual(result.state, 'COMPATIBLE');
        assert.deepStrictEqual(await fs.readdir(studio), ['.venv']);
    });

    test('exclusive setup lock blocks concurrent setup and is released on failure', async () => {
        await assert.rejects(withSetupLock(studio, async () => {
            await assert.rejects(withSetupLock(studio, async () => assert.fail('unexpected setup')), /Another Studio/);
            throw new Error('setup failure');
        }), /setup failure/);
        assert.strictEqual(await withSetupLock(studio, async () => 'ok'), 'ok');
    });

    test('Store Python uses a verified absolute alias when its package executable is denied', async () => {
        const localAppData = 'C:\\Users\\fixture\\AppData\\Local';
        const executable = 'C:\\Program Files\\WindowsApps\\PythonSoftwareFoundation.Python.3.13_fixture\\python3.13.exe';
        const alias = path.win32.join(localAppData, 'Microsoft', 'WindowsApps', 'python3.13.exe');
        const calls = [];
        const execute = (command, args, options, callback) => {
            calls.push(command);
            assert.strictEqual(options.shell, false);
            assert.ok(args.includes('-I'));
            if (command === executable) return callback(Object.assign(new Error('denied'), { code: 'EPERM' }));
            assert.ok(command === 'python' || command === alias);
            callback(null, JSON.stringify({ base: true, executable }));
        };
        assert.deepStrictEqual(await verifyBasePython({ command: 'python', args: [] },
            { execute, platform: 'win32', localAppData }), { command: alias, args: [] });
        assert.deepStrictEqual(calls, ['python', executable, alias]);
    });

    test('Store Python refuses aliases that identify a different interpreter or a venv', async () => {
        const executable = 'C:\\Program Files\\WindowsApps\\PythonSoftwareFoundation.Python.3.13_fixture\\python3.13.exe';
        const execute = (command, _args, _options, callback) => {
            if (command === executable) return callback(Object.assign(new Error('denied'), { code: 'EPERM' }));
            callback(null, JSON.stringify(command === 'python' ? { base: true, executable } :
                { base: command.endsWith('python.exe'), executable: 'C:\\Other\\python.exe' }));
        };
        await assert.rejects(verifyBasePython({ command: 'python', args: [] }, {
            execute, platform: 'win32', localAppData: 'C:\\Users\\fixture\\AppData\\Local'
        }), /verified absolute path/);
    });

    test('regular Python resolution pins and re-probes the reported executable', async () => {
        const executable = path.resolve(studio, 'base-python');
        const calls = [];
        const execute = (command, args, _options, callback) => {
            calls.push({ command, args });
            callback(null, JSON.stringify({ base: true, executable }));
        };
        assert.deepStrictEqual(await verifyBasePython({ command: 'py', args: ['-3'] }, { execute }),
            { command: executable, args: [] });
        assert.strictEqual(calls[0].args[0], '-3');
        assert.strictEqual(calls[1].command, executable);
        assert.strictEqual(calls[1].args[0], '-I');
    });

    test('unlaunchable resolved Python fails before migration changes original files', async () => {
        await fixture();
        const executable = path.resolve(studio, 'base-python');
        const execute = (command, _args, _options, callback) => {
            if (command === executable) return callback(Object.assign(new Error('denied'), { code: 'EPERM' }));
            callback(null, JSON.stringify({ base: true, executable }));
        };
        await assert.rejects(prepareEnvironment(options({
            basePython: () => verifyBasePython({ command: 'python', args: [] }, { execute })
        })), /verified absolute path/);
        assert.deepStrictEqual(await fs.readdir(studio), ['.venv']);
        assert.strictEqual(await fs.readFile(path.join(root, 'original.txt'), 'utf8'), 'preserve these bytes');
    });

    test('base Python must not be another virtual environment', async () => {
        const command = path.resolve(studio, 'base-python');
        await assert.rejects(verifyBasePython({ command, args: [] },
            { execute: probe({ base: false, executable: command }) }), /base CPython/);
        assert.deepStrictEqual(await verifyBasePython({ command, args: [] },
            { execute: probe({ base: true, executable: command }) }), { command, args: [] });
    });
});
