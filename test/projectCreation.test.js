'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { getVenvPythonPathFolder, getVenvPythonPath } = require('../src/commonFxn');
const { createNewProject, buildProjectConfig, getStubPackageForBoard, resolveSitePackages } = require('../src/createNewProject');

suite('Project creation production scaffold', () => {
    async function fixture(language, action, family, target) {
        const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-project-'));
        try {
            const config = await buildProjectConfig({
                projectName: 'offline-demo', progLanguage: language,
                selectedMcuFamily: family || (language === 'CircuitPython' ? 'ESP' : 'RP2'),
                selectedMcuTarget: target || (language === 'CircuitPython' ? 'esp32s3' : 'rp2-pico2w')
            }, [{ fsPath: parent }]);
            const opened = [], installs = [];
            const services = { selectProject: async () => config, selectDevice: async () => ({ port: null, vidpid: null }),
                findDrive: async () => { throw Error('Offline fixture must not scan drives'); },
                installStubs: async name => { installs.push(name); },
                openWorkspace: async file => { opened.push(file); } };
            await action(parent, config, services, opened, installs);
        } finally { fs.rmSync(parent, { recursive: true, force: true }); }
    }
    const expectedPurelib = () => JSON.parse(execFileSync(
        getVenvPythonPath(getVenvPythonPathFolder()),
        ['-I', '-c', 'import json, sysconfig; print(json.dumps(sysconfig.get_path("purelib")))'],
        { encoding: 'utf8', timeout: 10000, windowsHide: true }
    ));
    const context = { globalState: { update() { throw Error('Offline creation must not persist a port'); } } };
    for (const language of ['MicroPython', 'CircuitPython']) {
        test('offline ' + language + ' creation writes a real isolated project', async () => {
            await fixture(language, async (parent, config, services, opened, installs) => {
                assert.strictEqual(await createNewProject(context, services), true);
                const code = path.join(config.deviceCodeDir, language === 'MicroPython' ? 'main.py' : 'code.py');
                assert.match(fs.readFileSync(code, 'utf8'), /Hello from offline-demo/);
                assert.ok(fs.statSync(path.join(config.deviceCodeDir, 'lib')).isDirectory());
                assert.match(fs.readFileSync(path.join(config.projectDir, 'device.cfg'), 'utf8'), /^port = NOT_SET$/m);
                assert.strictEqual(fs.readFileSync(path.join(config.deviceCodeDir, '.mcu'), 'utf8'), config.selectedMcuTarget);
                assert.ok(fs.readFileSync(path.join(config.projectDir, '.gitignore'), 'utf8').includes('device.cfg'));
                const settings = JSON.parse(fs.readFileSync(path.join(config.settingsDir, 'settings.json'), 'utf8'));
                assert.strictEqual(settings['micropython-ide.targetMCU'], config.selectedMcuTarget);
                const purelib = expectedPurelib();
                assert.ok(fs.statSync(purelib).isDirectory());
                assert.ok(settings['python.analysis.extraPaths'].includes(purelib));
                assert.deepStrictEqual(settings['python.autoComplete.extraPaths'], settings['python.analysis.extraPaths']);
                const launch = path.join(config.settingsDir, 'launch.json');
                if (language === 'MicroPython') assert.strictEqual(JSON.parse(fs.readFileSync(launch, 'utf8')).configurations[0].request, 'attach');
                else assert.ok(!fs.existsSync(launch));
                const workspace = path.join(parent, 'offline-demo.code-workspace');
                assert.strictEqual(JSON.parse(fs.readFileSync(workspace, 'utf8')).folders[0].path, 'offline-demo');
                assert.deepStrictEqual(opened, [workspace]);
                assert.deepStrictEqual(installs, [getStubPackageForBoard(config.selectedMcuTarget, config.selectedMcuFamily, language === 'CircuitPython')]);
                const before = fs.readFileSync(code);
                await createNewProject(context, services);
                assert.deepStrictEqual(fs.readFileSync(code), before);
                assert.strictEqual(opened.length, 1);
            });
        });
    }
    test('offline ESP32-S3 uses the exact selected interpreter purelib', async () => {
        await fixture('MicroPython', async (parent, config, services) => {
            assert.strictEqual(await createNewProject(context, services), true);
            const settings = JSON.parse(fs.readFileSync(path.join(config.settingsDir, 'settings.json'), 'utf8'));
            const expected = expectedPurelib();
            assert.ok(settings['python.analysis.extraPaths'].includes(expected));
            assert.deepStrictEqual(settings['python.analysis.extraPaths'], settings['python.autoComplete.extraPaths']);
            assert.strictEqual(settings['python.defaultInterpreterPath'], getVenvPythonPath(getVenvPythonPathFolder()));
            assert.ok(fs.existsSync(path.join(config.deviceCodeDir, 'main.py')));
        }, 'ESP', 'esp32s3');
    });
    test('interpreter in a venv path with spaces and Unicode resolves its real purelib', async () => {
        const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-purelib-'));
        try {
            const venv = path.join(parent, 'Python tools é');
            const python = getVenvPythonPath(venv);
            execFileSync(getVenvPythonPath(getVenvPythonPathFolder()),
                ['-m', 'venv', '--without-pip', venv], { timeout: 30000, windowsHide: true });
            const expected = JSON.parse(execFileSync(python,
                ['-I', '-c', 'import json, sysconfig; print(json.dumps(sysconfig.get_path("purelib")))'],
                { encoding: 'utf8', timeout: 10000, windowsHide: true }));
            assert.strictEqual(await resolveSitePackages(python), expected);
            assert.ok(fs.statSync(expected).isDirectory());
        } finally { fs.rmSync(parent, { recursive: true, force: true }); }
    });
    test('missing interpreter leaves offline project usable and preserves XBee common stubs', async () => {
        await fixture('MicroPython', async (parent, config, services, opened, installs) => {
            const missing = path.join(parent, 'missing venv');
            assert.strictEqual(await resolveSitePackages(getVenvPythonPath(missing)), null);
            assert.strictEqual(await createNewProject(context, {
                ...services, getVenvPythonPathFolder: () => missing
            }), true);
            const settings = JSON.parse(fs.readFileSync(path.join(config.settingsDir, 'settings.json'), 'utf8'));
            const paths = settings['python.analysis.extraPaths'];
            assert.strictEqual(paths.length, 2);
            assert.strictEqual(path.basename(paths[0]), 'xbee-stubs');
            assert.strictEqual(paths[1], path.join(paths[0], 'common'));
            assert.deepStrictEqual(settings['python.autoComplete.extraPaths'], paths);
            assert.ok(fs.existsSync(path.join(config.deviceCodeDir, 'main.py')));
            assert.strictEqual(opened.length, 1);
            assert.deepStrictEqual(installs, ['xbee-stubs']);
        }, 'XBee', 'xbee');
    });
    test('first project guidance distinguishes offline creation from simulator execution', () => {
        const root = path.join(__dirname, '..');
        const setup = fs.readFileSync(path.join(root, 'resource/onboarding/setup.md'), 'utf8');
        const project = fs.readFileSync(path.join(root, 'resource/onboarding/project.md'), 'utf8');
        const walkthrough = require('../package.json').contributes.walkthroughs[0];
        assert.match(setup, /CPython 3\.10 or newer with venv/);
        assert.match(project, /Continue offline.*without a board/);
        assert.match(project, /Start QEMU separately on a qualified host/);
        assert.match(walkthrough.steps.find(step => step.id === 'project').description, /Continue offline.*without a board.*Start QEMU separately on a qualified host/);
    });
    test('cancellation does not create any project files', async () => {
        await fixture('MicroPython', async (parent, config, services, opened, installs) => {
            await createNewProject(context, { ...services, selectDevice: async () => undefined });
            assert.ok(!fs.existsSync(config.projectDir));
            assert.deepStrictEqual(fs.readdirSync(parent), []);
            assert.deepStrictEqual(opened, []);
            assert.deepStrictEqual(installs, []);
        });
    });
    test('unsafe names and stub routing', async () => {
        assert.strictEqual(getStubPackageForBoard('esp32s3', 'ESP', false), 'micropython-esp32-stubs');
        assert.strictEqual(getStubPackageForBoard('pico2w', 'RP2', false), 'micropython-rp2-stubs');
        assert.strictEqual(getStubPackageForBoard('any', 'SAM', true), 'circuitpython-stubs');
        await assert.rejects(buildProjectConfig({ projectName: '../escape' }, [{ fsPath: os.tmpdir() }]), /safe directory/);
    });
});
