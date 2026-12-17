const assert = require('assert');
const fs = require('fs');
const path = require('path');

suite('Firmware-first debugger workflow', () => {
    const dbg = fs.readFileSync(path.join(__dirname, '..', 'src', 'mpyDebugger.js'), 'utf8');
    const ext = fs.readFileSync(path.join(__dirname, '..', 'src', 'extension.js'), 'utf8');

    test('start debugger exposes connect and firmware help, never uploads Python files', () => {
        assert.ok(dbg.includes("id: 'connect'"));
        assert.ok(dbg.includes("id: 'firmware'"));
        assert.ok(!dbg.includes('uploadDebuggerFiles('));
        assert.ok(!dbg.includes('verifyUploadedPumpFile('));
        assert.ok(!dbg.includes("id: 'upload'"));
        assert.ok(dbg.includes("micropython-ide.flashDebugFirmware"));
    });
    test('REPL port and debugger port must be different', async () => {
        assert.ok(dbg.includes("candidate.toUpperCase() === replPort.toUpperCase()"));
        const errors = [];
        const window = {
            showQuickPick: async () => ({id: 'connect'}),
            showInputBox: async options => {
                assert.match(options.validateInput(' com5 '), /Shell port.*other USB port/);
                assert.strictEqual(options.validateInput('COM6'), null);
                return ' com5 ';
            },
            showErrorMessage: message => errors.push(message)
        };
        const source = dbg.slice(dbg.indexOf('async function startDebugger('), dbg.indexOf('function getHtml(buildInfo)'));
        const start = require('vm').runInNewContext(source + '\nstartDebugger', {
            vscode: {window},
            require() { throw new Error('Rejected port must not reach the board'); },
            openDebuggerPanel() { throw new Error('Rejected port must not open the debugger'); }
        });
        await start({}, 'COM5', 'python');
        await start({}, 'COM5', 'python', async () => 'com5');
        assert.strictEqual(errors.length, 2);
        for (const message of errors) assert.match(message, /different USB port/);
    });
    test('firmware command uses validated download routes, never flashes or overwrites boot.py', () => {
        const start = ext.indexOf("registerCommand('micropython-ide.flashDebugFirmware'");
        const end = ext.indexOf('// Native VS Code Run & Debug', start);
        assert.ok(start >= 0 && end > start);
        const command = ext.slice(start, end);
        assert.ok(command.includes("require('./firmwareRoutes').firmwareRoutes(boards, channel)"));
        assert.ok(command.includes("const approved = pick.kind === 'approved'"));
        assert.ok(command.includes('await saveVerifiedArtifact(board, destination)'));
        assert.ok(command.includes('const url = pick.page;'));
        assert.ok(!/\b(?:flashFirmware|runMpflash|openEspFlashTool|uploadDebuggerFiles)\s*\(/.test(command));
        assert.ok(!command.includes('boot.py'));
        assert.ok(ext.includes("vscode.env.openExternal(uri)"));
        assert.ok(ext.includes('Experimental debugger firmware for debugging and testing your own code ONLY. NOT FOR PRODUCTION USE.'));
        assert.ok(!ext.includes("Firmware flashed. Pico is rebooting."));
        assert.ok(!dbg.includes("'--overwrite'"));
    });
});
