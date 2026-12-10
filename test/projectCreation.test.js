'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createNewProject, buildProjectConfig, getStubPackageForBoard } = require('../src/createNewProject');

suite('Project creation production scaffold', () => {
    async function fixture(language, action) {
        const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-project-'));
        try {
            const config = await buildProjectConfig({
                projectName: 'offline-demo', progLanguage: language,
                selectedMcuFamily: language === 'CircuitPython' ? 'ESP' : 'RP2',
                selectedMcuTarget: language === 'CircuitPython' ? 'esp32s3' : 'rp2-pico2w'
            }, [{ fsPath: parent }]);
            const opened = [], installs = [];
            const services = { selectProject: async () => config, selectDevice: async () => ({ port: null, vidpid: null }),
                findDrive: async () => { throw Error('Offline fixture must not scan drives'); },
                installStubs: async name => { installs.push(name); },
                openWorkspace: async file => { opened.push(file); } };
            await action(parent, config, services, opened, installs);
        } finally { fs.rmSync(parent, { recursive: true, force: true }); }
    }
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
