'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRequire } = require('module');
const vm = require('vm');
const { execFileSync } = require('child_process');
const { findPythonCommand } = require('../src/pythonCommand');
const { verifyBasePython } = require('../src/environmentMigration');
const { beginUse } = require('../src/environmentUse');

function loadController(overrides) {
    const file = path.resolve(__dirname, '../src/setupEnv.js');
    const nativeRequire = createRequire(file);
    const module = { exports: {} };
    vm.compileFunction(fs.readFileSync(file, 'utf8'), ['require', 'module', 'exports'], { filename: file })(
        name => Object.hasOwn(overrides, name) ? overrides[name] : nativeRequire(name), module, module.exports);
    return module.exports;
}

suite('REL-14F setup controller upgrade recovery (isolated metadata fixtures)', () => {
    let studio, root, python, host, context, controller, prompts, actions, stages, commands, failInstall;
    const source = path.resolve(__dirname, '..');
    const output = { appendLine() {}, append() {}, show() {} };
    function run(exe, args) {
        return execFileSync(exe, args, { encoding: 'utf8', windowsHide: true, timeout: 20000 });
    }
    function seedMetadata(name, version) {
        const site = run(python, ['-I', '-c', 'import sysconfig; print(sysconfig.get_path("purelib"))']).trim();
        const dist = path.join(site, name.replace(/-/g, '_') + '-' + version + '.dist-info');
        fs.mkdirSync(dist, { recursive: true });
        fs.writeFileSync(path.join(dist, 'METADATA'), 'Metadata-Version: 2.1\nName: ' + name + '\nVersion: ' + version + '\n');
    }
    function createFixture() {
        run(host.command, [...host.args, '-I', '-m', 'venv', '--without-pip', root]);
        seedMetadata('pip', '1.0');
    }
    setup(async function () {
        this.timeout(30000);
        studio = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-controller-'));
        root = path.join(studio, '.venv');
        python = path.join(root, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
        host = await verifyBasePython(await findPythonCommand({ pythonPath: process.env.MPS_QUALIFY_PYTHON || '' }));
        context = { extensionPath: source };
        prompts = []; actions = []; stages = []; commands = []; failInstall = null;
        controller = loadController({
            vscode: {
                workspace: { getConfiguration: () => ({ get: () => host.command }) },
                debug: {},
                window: {
                    showWarningMessage: async (message, _options, action) => { prompts.push(message); return actions.shift() ? action : undefined; },
                    showInformationMessage() {},
                    showErrorMessage: async () => undefined
                }
            },
            './commonFxn': { getMicropythonStudioPath: () => studio, getVenvPythonPath: () => python },
            './connectionManager': {}, './wsQueue': { pending: 0 },
            './runCommand': { runSetupCommand: async (_out, exe, args) => {
                commands.push(args.join(' '));
                if (args.includes('venv')) {
                    run(exe, [...args.slice(0, -1), '--without-pip', root]);
                    seedMetadata('pip', '1.0');
                } else if (args.includes('-r')) {
                    if (failInstall) throw failInstall;
                    for (const line of fs.readFileSync(path.join(source, 'requirements.txt'), 'utf8').split(/\r?\n/)) {
                        const match = /^([\w.-]+)==([^\s]+)$/.exec(line);
                        if (match) seedMetadata(match[1], match[2]);
                    }
                } else if (args.some(arg => arg.endsWith('host_tool_versions.py'))) {
                    run(exe, args);
                } else if (!args.includes('pip')) {
                    throw new Error('Unexpected installer operation');
                }
                // Network installation and pip check are deliberately simulated.
            }}
        });
    });
    teardown(function () {
        this.timeout(15000);
        fs.rmSync(studio, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });
    const backups = () => fs.readdirSync(studio).filter(name => name.startsWith('.venv-backup-'));
    const journal = () => JSON.parse(fs.readFileSync(path.join(studio, '.environment-setup-state.json'), 'utf8'));
    const setupNow = (forceRepair = false) => controller.setupVirtualEnv(context, output, { forceRepair, progress: { report: value => stages.push(value.message) } });

    test('legacy cancellation preserves files then consent migrates and healthy setup reuses', async function () {
        this.timeout(120000);
        createFixture();
        seedMetadata('diskcache', '1.0');
        fs.writeFileSync(path.join(root, 'fixture.txt'), 'original');
        assert.strictEqual(await setupNow(), null);
        assert.strictEqual(fs.readFileSync(path.join(root, 'fixture.txt'), 'utf8'), 'original');
        assert.strictEqual(backups().length, 0);
        assert.strictEqual(commands.length, 0);
        actions.push(true);
        assert.strictEqual(await setupNow(), python);
        assert.strictEqual(backups().length, 1);
        assert.strictEqual(fs.readFileSync(path.join(studio, backups()[0], 'fixture.txt'), 'utf8'), 'original');
        assert.strictEqual(journal().state, 'READY');
        assert.ok(stages.some(message => message.includes('verified')));
        commands.length = 0;
        assert.strictEqual(await setupNow(), python);
        assert.ok(!commands.some(command => command.includes('venv') && command.includes('-m venv')));
        assert.strictEqual(backups().length, 1);
    });
    test('failed installer blocks use, safe retry preserves partial replacement and completes', async function () {
        this.timeout(120000);
        createFixture();
        seedMetadata('mpflash', '1.0');
        fs.writeFileSync(path.join(root, 'fixture.txt'), 'original');
        actions.push(true);
        failInstall = new Error('simulated offline install');
        await assert.rejects(setupNow(), /simulated offline/);
        assert.strictEqual(journal().state, 'FAILED');
        assert.throws(() => beginUse(studio), /requires recovery/);
        fs.writeFileSync(path.join(root, 'partial.txt'), 'partial');
        actions.push(true);
        failInstall = null;
        assert.strictEqual(await setupNow(), python);
        assert.strictEqual(journal().state, 'READY');
        assert.strictEqual(backups().length, 2);
        assert.ok(backups().some(name => fs.existsSync(path.join(studio, name, 'fixture.txt'))));
        assert.ok(backups().some(name => fs.existsSync(path.join(studio, name, 'partial.txt'))));
    });
    test('uncertain installer requires restart confirmation before fresh repair', async function () {
        this.timeout(120000);
        failInstall = Object.assign(new Error('simulated timeout'), { code: 'MPS_PROCESS_UNCERTAIN' });
        await assert.rejects(setupNow(), /simulated timeout/);
        assert.strictEqual(journal().state, 'UNCERTAIN');
        const count = commands.length;
        assert.strictEqual(await setupNow(), null);
        assert.strictEqual(commands.length, count);
        actions.push(true, true);
        failInstall = null;
        assert.strictEqual(await setupNow(), python);
        assert.strictEqual(journal().state, 'READY');
    });
    test('active tool prevents repair before any installer or journal mutation', async () => {
        const release = beginUse(studio);
        try {
            await assert.rejects(setupNow(true), /still active/);
            assert.strictEqual(commands.length, 0);
            assert.strictEqual(fs.existsSync(root), false);
        } finally { release(); }
    });
});
