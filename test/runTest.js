const path = require('path');
const fs = require('fs');
const os = require('os');
const { runTests } = require('@vscode/test-electron');

async function main() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-ui-'));
    try {
        const workspace = path.join(root, 'workspace');
        fs.mkdirSync(workspace);
        fs.writeFileSync(path.join(workspace, 'device.cfg'),
            '[device]\nmcu = Raspberry Pi Pico 2 W\nport = NOT_SET\n');
        fs.writeFileSync(path.join(workspace, 'main.py'), 'print(42)\n');
        await runTests({
            extensionDevelopmentPath: path.resolve(__dirname, '..'),
            extensionTestsPath: path.resolve(__dirname, 'suite', 'index'),
            version: process.env.MPS_TEST_VSCODE_VERSION || '1.105.1',
            extensionTestsEnv: { MPS_UI_FIXTURE: workspace },
            launchArgs: [workspace, '--user-data-dir', path.join(root, 'user-data'),
                '--extensions-dir', path.join(root, 'extensions'),
                '--disable-extensions', '--skip-welcome', '--skip-release-notes',
                '--disable-workspace-trust'],
        });
    } finally {
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
}

main().catch(error => {
    console.error('Failed to run VS Code extension tests', error);
    process.exitCode = 1;
});
