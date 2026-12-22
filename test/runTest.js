const path = require('path');
const fs = require('fs');
const os = require('os');
const { runTests, downloadAndUnzipVSCode } = require('@vscode/test-electron');
const { recordStage } = require('./suite/qualificationProgress');
const { cleanupFixture } = require('./suite/qualificationCleanup');
const { spawnSync } = require('child_process');

// Build an offline, disposable interpreter at the production Studio path.
// Do not run the environment installer or use the developer's Studio home.
function prepareHostPython(home) {
    const venv = path.join(home, '.micropython-studio', '.venv');
    const candidates = process.env.MPS_QUALIFY_PYTHON
        ? [[process.env.MPS_QUALIFY_PYTHON]]
        : process.platform === 'win32' ? [['python'], ['py', '-3']] : [['python3'], ['python']];
    for (const [command, ...prefix] of candidates) {
        const result = spawnSync(command, [...prefix, '-m', 'venv', '--without-pip', venv],
            { encoding: 'utf8', timeout: 60000, windowsHide: true });
        if (result.error?.code === 'ENOENT') continue;
        if (result.error || result.status !== 0) {
            throw new Error('Could not create isolated qualification Python: ' +
                (result.error?.message || result.stderr || String(result.status)));
        }
        const python = path.join(venv, process.platform === 'win32' ? 'Scripts' : 'bin',
            process.platform === 'win32' ? 'python.exe' : 'python');
        const probe = spawnSync(python, ['-I', '-S', '-B', '-c', 'print("MPS_QA06")'],
            { encoding: 'utf8', timeout: 10000, windowsHide: true });
        if (probe.status !== 0 || probe.stdout.trim() !== 'MPS_QA06') {
            throw new Error('Isolated qualification Python did not execute');
        }
        return;
    }
    throw new Error('Python 3 is required for desktop workflow qualification');
}

async function main() {
    recordStage('PREPARE_FIXTURE');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-ui-'));
    let hostExited = false;
    let runError;
    try {
        const home = path.join(root, 'home');
        fs.mkdirSync(home);
        recordStage('PREPARE_PYTHON');
        prepareHostPython(home);
        const workspace = path.join(root, 'workspace');
        fs.mkdirSync(workspace);
        fs.writeFileSync(path.join(workspace, 'device.cfg'),
            '[device]\nmcu = Raspberry Pi Pico 2 W\nport = NOT_SET\n');
        fs.writeFileSync(path.join(workspace, 'main.py'), 'print(42)\n');
        fs.mkdirSync(path.join(workspace, '.vscode'));
        fs.writeFileSync(path.join(workspace, '.vscode', 'settings.json'), JSON.stringify({
            'files.autoSave': 'off', 'micropython-ide.liveSyntaxChecking': true
        }));
        const userSettings = path.join(root, 'user-data', 'User');
        fs.mkdirSync(userSettings, { recursive: true });
        fs.writeFileSync(path.join(userSettings, 'settings.json'), JSON.stringify({
            'micropython-ide.announcements.enabled': false, 'micropython-ide.announcements.showSponsors': false
        }));
        recordStage('DOWNLOAD_VSCODE');
        const version = process.env.MPS_TEST_VSCODE_VERSION || '1.105.1';
        const vscodeExecutablePath = await downloadAndUnzipVSCode(version);
        recordStage('LAUNCH_VSCODE');
        const qualificationEnv = {};
        for (const key of ['MPS_QUALIFY_JS_RESULTS', 'MPS_QUALIFY_JS_STAGE']) {
            if (process.env[key]) qualificationEnv[key] = process.env[key];
        }
        await runTests({
            vscodeExecutablePath,
            extensionDevelopmentPath: path.resolve(__dirname, '..'),
            extensionTestsPath: path.resolve(__dirname, 'suite', 'index'),
            extensionTestsEnv: { ...qualificationEnv, MPS_UI_FIXTURE: workspace, MPS_UI_HOME: home,
                HOME: home, USERPROFILE: home },
            launchArgs: [workspace, '--user-data-dir', path.join(root, 'user-data'),
                '--extensions-dir', path.join(root, 'extensions'),
                '--disable-extensions', '--skip-welcome', '--skip-release-notes',
                '--disable-workspace-trust', '--locale=en'],
        });
        hostExited = true;
        recordStage('HOST_EXITED');
    } catch (error) {
        runError = error;
        throw error;
    } finally {
        try {
            await cleanupFixture(root);
        } catch (error) {
            if (hostExited) recordStage('FIXTURE_CLEANUP_FAILED');
            if (runError) throw new AggregateError([runError, error], 'Host run and fixture cleanup failed');
            throw error;
        }
    }
    recordStage('HOST_CLEANED');
}

main().catch(error => {
    console.error('Failed to run VS Code extension tests', error);
    process.exitCode = 1;
});
