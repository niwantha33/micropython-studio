'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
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
        assert.ok(fixture && process.env.MPS_UI_HOME, 'Use the isolated npm test launcher');
        assert.strictEqual(canonicalPath(os.homedir()), canonicalPath(process.env.MPS_UI_HOME),
            'Refusing to run desktop checks against a real Studio home');
        assert.ok(vscode.workspace.isTrusted, 'Expected the isolated trusted fixture');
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

    async function openConfig(source = path.join(root, 'main.py'), expected = config, refresh = false) {
        const main = await vscode.workspace.openTextDocument(source);
        await vscode.window.showTextDocument(main, { preserveFocus: false });
        // No timer sleeps or retries: the command must work while the sidebar
        // refresh triggered by the editor change is still pending.
        if (refresh) await vscode.commands.executeCommand(id + 'refreshMcuSidebar');
        assert.strictEqual(await vscode.commands.executeCommand(id + 'openMcuConfig'), true);
        const uri = vscode.window.activeTextEditor?.document.uri;
        assert.ok(uri && uri.scheme === 'file', 'Expected the fixture configuration editor');
        assert.strictEqual(canonicalPath(uri.fsPath), canonicalPath(expected));
    }

    test('executed micropython-ide.refreshMcuSidebar', async () => {
        await openConfig(path.join(root, 'main.py'), config, true);
    });

    test('executed micropython-ide.openMcuConfig', async () => {
        await openConfig();
    });

    test('configuration command follows rapid project changes without using a stale sidebar cache', async () => {
        // The launcher owns this disposable workspace and removes it after the
        // extension host exits. Do not delete open/observed documents while
        // VS Code's Windows file watchers may still hold handles.
        const nested = fs.mkdtempSync(path.join(root, 'qa-sidebar-nested-'));
        const nestedMain = path.join(nested, 'main.py');
        const nestedConfig = path.join(nested, 'device.cfg');
        const original = fs.readFileSync(config);
        fs.writeFileSync(nestedMain, 'print("nested")\n', { flag: 'wx' });
        fs.writeFileSync(nestedConfig, original, { flag: 'wx' });
        await openConfig(nestedMain, nestedConfig);
        await openConfig();
        await openConfig(nestedMain, nestedConfig);
        await openConfig();
        assert.deepStrictEqual(fs.readFileSync(nestedConfig), original);
        assert.deepStrictEqual(fs.readFileSync(config), original);
    });

    test('executed micropython-ide.openFileManager', async () => {
        const before = fs.readFileSync(config);
        await vscode.commands.executeCommand(id + 'openFileManager');
        assert.deepStrictEqual(fs.readFileSync(config), before);
    });

    test('desktop announcement center opens and dismisses without opening an editor tab', async () => {
        const before = vscode.window.visibleTextEditors.map(editor => editor.document.uri.toString()).sort();
        assert.strictEqual(vscode.workspace.getConfiguration('micropython-ide').get('announcements.enabled'), false);
        try {
            await vscode.commands.executeCommand(id + 'openAnnouncementCenter');
            assert.deepStrictEqual(vscode.window.visibleTextEditors.map(editor => editor.document.uri.toString()).sort(), before);
        } finally {
            await vscode.commands.executeCommand(id + 'dismissAnnouncementCenter');
        }
    });

    test('executed micropython-ide.openStudioHelp', async () => {
        const extension = vscode.extensions.getExtension(manifest.publisher + '.' + manifest.name);
        const readme = vscode.Uri.joinPath(extension.extensionUri, 'README.md');
        await vscode.commands.executeCommand(id + 'openStudioHelp');
        assert.ok(vscode.workspace.textDocuments.some(doc => doc.uri.toString() === readme.toString()));
    });

    // Poll observable VS Code state instead of accepting a resolved command
    // promise as proof of success. The production syntax checker runs in the
    // fixture's actual Python interpreter; no stubbed diagnostics.
    async function waitFor(predicate, description) {
        const deadline = Date.now() + 12000;
        while (Date.now() < deadline) {
            if (predicate()) return;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        assert.fail('Timed out: ' + description);
    }

    function syntaxErrors(uri) {
        return vscode.languages.getDiagnostics(uri).filter(d =>
            d.source === 'MicroPython Studio (host CPython)' &&
            d.severity === vscode.DiagnosticSeverity.Error);
    }

    async function withSyntaxEditor(name, action) {
        const cfg = vscode.workspace.getConfiguration('micropython-ide');
        const original = cfg.inspect('liveSyntaxChecking').workspaceValue;
        const before = fs.readFileSync(config);
        const file = path.join(root, name + '.py');
        const bad = 'def broken(:\n    pass\n';
        fs.writeFileSync(file, bad, { flag: 'wx' });
        const doc = await vscode.workspace.openTextDocument(file);
        const editor = await vscode.window.showTextDocument(doc, { preview: false });
        assert.strictEqual(doc.languageId, 'python');
        try {
            await action(cfg, editor, doc, file);
            assert.deepStrictEqual(fs.readFileSync(config), before);
            assert.strictEqual(doc.isDirty, false);
        } finally {
            await cfg.update('liveSyntaxChecking', original, vscode.ConfigurationTarget.Workspace);
            // Close the actual editor; the launcher owns the whole fixture.
            if (vscode.window.activeTextEditor?.document === doc && !doc.isDirty) {
                await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
            }
        }
    }

    test('desktop workflow live syntax and editor save', async () => {
        await withSyntaxEditor('qa06_live', async (cfg, editor, doc, file) => {
            await cfg.update('liveSyntaxChecking', true, vscode.ConfigurationTarget.Workspace);
            await waitFor(() => syntaxErrors(doc.uri).length === 1, 'live syntax diagnostic');
            assert.strictEqual(syntaxErrors(doc.uri)[0].range.start.line, 0);
            // Correct the syntax using the actual VS Code editor and save.
            const corrected = 'def repaired():\n    return 42\n';
            assert.strictEqual(await editor.edit(edit => edit.replace(
                new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), corrected)), true);
            assert.ok(doc.isDirty);
            assert.strictEqual(await doc.save(), true);
            assert.strictEqual(fs.readFileSync(file, 'utf8'), corrected);
            await waitFor(() => syntaxErrors(doc.uri).length === 0, 'diagnostic cleared after correction');
        });
    });

    test('executed micropython-ide.togglePythonSyntax', async () => {
        await withSyntaxEditor('qa06_toggle', async (cfg, editor, doc) => {
            await cfg.update('liveSyntaxChecking', true, vscode.ConfigurationTarget.Workspace);
            await waitFor(() => syntaxErrors(doc.uri).length === 1, 'diagnostic before disabling');
            await vscode.commands.executeCommand(id + 'togglePythonSyntax');
            assert.strictEqual(vscode.workspace.getConfiguration('micropython-ide').get('liveSyntaxChecking'), false);
            await waitFor(() => syntaxErrors(doc.uri).length === 0, 'diagnostics removed when disabled');
            await vscode.commands.executeCommand(id + 'togglePythonSyntax');
            assert.strictEqual(vscode.workspace.getConfiguration('micropython-ide').get('liveSyntaxChecking'), true);
            await waitFor(() => syntaxErrors(doc.uri).length === 1, 'diagnostic after re-enabling');
        });
    });

    test('executed micropython-ide.checkPythonSyntax', async () => {
        await withSyntaxEditor('qa06_manual', async (cfg, editor, doc) => {
            await cfg.update('liveSyntaxChecking', true, vscode.ConfigurationTarget.Workspace);
            await waitFor(() => syntaxErrors(doc.uri).length === 1, 'initial automatic diagnostic');
            await cfg.update('liveSyntaxChecking', false, vscode.ConfigurationTarget.Workspace);
            await waitFor(() => syntaxErrors(doc.uri).length === 0, 'automatic checking off');
            await vscode.commands.executeCommand(id + 'checkPythonSyntax');
            await waitFor(() => syntaxErrors(doc.uri).length === 1, 'manual diagnostic with live checking off');
            assert.strictEqual(vscode.workspace.getConfiguration('micropython-ide').get('liveSyntaxChecking'), false);
            assert.strictEqual(syntaxErrors(doc.uri)[0].range.start.line, 0);
        });
    });

    test('executed micropython-ide.openStudioSettings', async () => {
        const before = fs.readFileSync(config);
        await vscode.commands.executeCommand(id + 'openStudioSettings');
        await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.label === 'Settings',
            'Settings editor active');
        assert.deepStrictEqual(fs.readFileSync(config), before);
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
