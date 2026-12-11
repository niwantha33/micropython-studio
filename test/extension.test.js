'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const manifest = require('../package.json');

// VS Code URI.fsPath may lowercase the Windows drive letter. Resolve actual
// filesystem paths before comparing, and normalize ONLY that drive letter.
// Do not lowercase entire paths: Windows directories may be case-sensitive.
function normalizeDriveLetter(value, platform = process.platform) {
    return platform === 'win32' ? value.replace(/^[a-z]:/i, drive => drive.toUpperCase()) : value;
}

function canonicalPath(value) {
    return normalizeDriveLetter(fs.realpathSync(value));
}

suite('Qualification path identity', function () {
    test('Windows drive-letter variants identify the same resolved path', () => {
        assert.strictEqual(normalizeDriveLetter('c:\\Fixture\\workspace', 'win32'),
            normalizeDriveLetter('C:\\Fixture\\workspace', 'win32'));
    });

    test('different drives, directory case and POSIX paths remain distinct', () => {
        const key = value => normalizeDriveLetter(value, 'win32');
        assert.notStrictEqual(key('c:\\Fixture'), key('D:\\Fixture'));
        assert.notStrictEqual(key('c:\\Fixture'), key('C:\\fixture'));
        assert.notStrictEqual(key('C:\\Fixture'), key('C:\\Other'));
        assert.notStrictEqual(normalizeDriveLetter('c:/Fixture', 'linux'),
            normalizeDriveLetter('C:/Fixture', 'linux'));
    });
});

suite('IDE command qualification', function () {
    this.timeout(30000);
    let root;
    let config;
    const commands = manifest.contributes.commands;
    const id = 'micropython-ide.';
    suiteSetup(async () => {
        // Refuse to run against any developer's real workspace.
        const fixture = process.env.MPS_UI_FIXTURE;
        assert.ok(fixture, 'Use the isolated npm test launcher');
        const folders = vscode.workspace.workspaceFolders || [];
        assert.strictEqual(folders.length, 1);
        assert.strictEqual(folders[0].uri.scheme, 'file');
        root = fs.realpathSync(folders[0].uri.fsPath);
        assert.strictEqual(canonicalPath(root), canonicalPath(fixture));
        config = path.join(root, 'device.cfg');
        assert.match(fs.readFileSync(config, 'utf8'), /^port = NOT_SET$/m);
        const extension = vscode.extensions.getExtension(manifest.publisher + '.' + manifest.name);
        assert.ok(extension);
        await extension.activate();
        assert.ok(extension.isActive);
    });

    for (const command of commands) {
        test('registered ' + command.command, async () => {
            const actual = await vscode.commands.getCommands(false);
            assert.ok(actual.includes(command.command), 'Missing registered command');
        });
    }

    async function openConfig() {
        const main = await vscode.workspace.openTextDocument(path.join(root, 'main.py'));
        await vscode.window.showTextDocument(main);
        // A sidebar refresh locates the fixture without touching hardware.
        await vscode.commands.executeCommand(id + 'refreshMcuSidebar');
        await vscode.commands.executeCommand(id + 'openMcuConfig');
        const uri = vscode.window.activeTextEditor?.document.uri;
        assert.ok(uri && uri.scheme === 'file', 'Expected the fixture configuration editor');
        assert.strictEqual(canonicalPath(uri.fsPath), canonicalPath(config));
    }

    test('executed micropython-ide.refreshMcuSidebar', async () => {
        await openConfig();
    });

    test('executed micropython-ide.openMcuConfig', async () => {
        await openConfig();
    });

    test('executed micropython-ide.openFileManager', async () => {
        const before = fs.readFileSync(config);
        await vscode.commands.executeCommand(id + 'openFileManager');
        assert.deepStrictEqual(fs.readFileSync(config), before);
    });

    test('executed micropython-ide.openStudioHelp', async () => {
        const extension = vscode.extensions.getExtension(manifest.publisher + '.' + manifest.name);
        const readme = vscode.Uri.joinPath(extension.extensionUri, 'README.md');
        await vscode.commands.executeCommand(id + 'openStudioHelp');
        assert.ok(vscode.workspace.textDocuments.some(doc => doc.uri.toString() === readme.toString()));
    });

    test('executed micropython-ide.configureNativeDebug', async () => {
        const launch = path.join(root, '.vscode', 'launch.json');
        assert.ok(!fs.existsSync(launch), 'Expected a clean fixture');
        const before = fs.readFileSync(config);
        await vscode.commands.executeCommand(id + 'configureNativeDebug');
        const generated = JSON.parse(fs.readFileSync(launch, 'utf8'));
        assert.ok(generated.configurations.some(item =>
            item.type === 'micropython-studio' && item.request === 'attach'));
        const uri = vscode.window.activeTextEditor?.document.uri;
        assert.ok(uri && uri.scheme === 'file', 'Expected the fixture launch editor');
        assert.strictEqual(canonicalPath(uri.fsPath), canonicalPath(launch));
        // Verify the existing-launch branch preserves the actual file bytes.
        const preserved = Buffer.from(JSON.stringify(generated, null, 4) + '\n');
        fs.writeFileSync(launch, preserved);
        await vscode.commands.executeCommand(id + 'configureNativeDebug');
        assert.deepStrictEqual(fs.readFileSync(launch), preserved);
        assert.deepStrictEqual(fs.readFileSync(config), before);
    });
});
