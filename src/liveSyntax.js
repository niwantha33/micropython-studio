'use strict';

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const { MAX_SOURCE, checkSource, diagnosticSpan } = require('./liveSyntaxCore');

const CONFIG = 'micropython-ide';
const KEY = 'liveSyntaxChecking';
const DEBOUNCE_MS = 400;

function registerLiveSyntax(context, { getPython, output }) {
    const diagnostics = vscode.languages.createDiagnosticCollection('micropython-studio-syntax');
    const pending = new Map();
    const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 47);
    status.command = 'micropython-ide.checkPythonSyntax';
    let timer = null;
    let running = false;
    let disposed = false;
    let revision = 0;
    let lastFailure = '';
    const results = new Map();

    function enabled() {
        return vscode.workspace.isTrusted && vscode.workspace.getConfiguration(CONFIG).get(KEY, true);
    }
    function supported(doc) {
        if (!doc || doc.languageId !== 'python' || !vscode.workspace.isTrusted) return false;
        if (doc.uri.scheme === 'mps-device') return true;
        if (doc.uri.scheme !== 'file') return false;
        const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
        if (!folder || folder.uri.scheme !== 'file') return false;
        const root = path.resolve(folder.uri.fsPath);
        let directory = path.dirname(doc.uri.fsPath);
        for (;;) {
            const relative = path.relative(root, directory);
            if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return false;
            if (fs.existsSync(path.join(directory, 'device.cfg'))) return true;
            if (directory === root || directory === path.dirname(directory)) return false;
            directory = path.dirname(directory);
        }
    }
    function updateStatus() {
        if (disposed) return;
        const doc = vscode.window.activeTextEditor?.document;
        if (!supported(doc)) { status.hide(); return; }
        const current = results.get(doc.uri.toString());
        const state = current?.version === doc.version ? current.label + (enabled() ? '' : ' (manual)') : !enabled() ? 'Off' : 'Waiting';
        status.text = '$(checklist) MCU Syntax: ' + state;
        status.tooltip = 'Host CPython syntax check only; click to check now. Does not run code or establish firmware compatibility.';
        status.show();
    }
    function enqueue(doc, manual = false) {
        if (disposed || !supported(doc) || (!manual && !enabled())) return;
        const key = doc.uri.toString();
        const previous = pending.get(key);
        pending.set(key, { doc, version: doc.version, manual: manual || Boolean(previous?.manual), revision });
        diagnostics.delete(doc.uri);
        results.delete(key);
        updateStatus();
        if (timer !== null) clearTimeout(timer);
        timer = setTimeout(() => {
            timer = null;
            void drain();
        }, manual ? 0 : DEBOUNCE_MS);
    }
    function current(job) {
        return !disposed && job.revision === revision && !job.doc.isClosed &&
            job.doc.version === job.version && supported(job.doc) && (job.manual || enabled());
    }
    async function drain() {
        if (disposed || running) return;
        running = true;
        try {
            while (pending.size && !disposed) {
                const [key, job] = pending.entries().next().value;
                pending.delete(key);
                if (!current(job)) continue;
                const doc = job.doc;
                try {
                    const source = doc.getText();
                    if (Buffer.byteLength(source, 'utf8') > MAX_SOURCE) throw new Error('Syntax check limited to 256 KiB.');
                    const python = getPython();
                    if (!python || !path.isAbsolute(python) || !fs.existsSync(python)) throw new Error('Run Setup Development Environment to install the Studio host Python.');
                    const result = await checkSource(python, source);
                    if (!current(job)) continue;
                    if (result.kind === 'syntax') {
                        const span = diagnosticSpan(source.split(/\r\n|\n|\r/), result);
                        const range = new vscode.Range(span.line, span.start, span.endLine, span.end);
                        const diagnostic = new vscode.Diagnostic(range, result.message, vscode.DiagnosticSeverity.Error);
                        diagnostic.source = 'MicroPython Studio (host CPython)';
                        diagnostics.set(doc.uri, [diagnostic]);
                        results.set(key, { version: job.version, label: 'Error' });
                    } else {
                        diagnostics.delete(doc.uri);
                        results.set(key, { version: job.version, label: 'OK' });
                        if (job.manual) void vscode.window.showInformationMessage('Host CPython syntax check passed. Firmware/API compatibility not checked.');
                    }
                    lastFailure = '';
                } catch (error) {
                    if (!current(job)) continue;
                    diagnostics.delete(doc.uri);
                    results.set(key, { version: job.version, label: 'Unavailable' });
                    if (lastFailure !== error.message) {
                        output.appendLine('[Syntax] ' + error.message);
                        lastFailure = error.message;
                    }
                    if (job.manual) void vscode.window.showWarningMessage('Syntax check unavailable: ' + error.message);
                }
                updateStatus();
                // A new edit's debounce timer owns the next pass.
                if (timer !== null) break;
            }
        } finally {
            running = false;
            if (pending.size && timer === null && !disposed) void drain();
        }
    }
    function reset() {
        revision++;
        if (timer !== null) clearTimeout(timer);
        timer = null;
        pending.clear();
        results.clear();
        diagnostics.clear();
        if (enabled()) {
            for (const editor of vscode.window.visibleTextEditors) enqueue(editor.document);
        }
        updateStatus();
    }
    context.subscriptions.push(diagnostics, status,
        vscode.workspace.onDidOpenTextDocument(doc => enqueue(doc)),
        vscode.workspace.onDidChangeTextDocument(event => {
            if (!event.contentChanges.length) return;
            if (!enabled()) {
                pending.delete(event.document.uri.toString());
                results.delete(event.document.uri.toString());
                diagnostics.delete(event.document.uri);
                updateStatus();
                return;
            }
            enqueue(event.document);
        }),
        vscode.workspace.onDidSaveTextDocument(doc => enqueue(doc)),
        vscode.workspace.onDidCloseTextDocument(doc => {
            const key = doc.uri.toString();
            pending.delete(key);
            results.delete(key);
            diagnostics.delete(doc.uri);
            updateStatus();
        }),
        vscode.workspace.onDidChangeConfiguration(event => {
            if (event.affectsConfiguration(CONFIG + '.' + KEY)) reset();
        }),
        vscode.workspace.onDidChangeWorkspaceFolders(reset),
        vscode.workspace.onDidGrantWorkspaceTrust(reset),
        vscode.window.onDidChangeActiveTextEditor(editor => {
            if (editor && !results.has(editor.document.uri.toString())) enqueue(editor.document);
            updateStatus();
        }),
        vscode.commands.registerCommand('micropython-ide.checkPythonSyntax', () => {
            const doc = vscode.window.activeTextEditor?.document;
            if (!supported(doc)) {
                void vscode.window.showWarningMessage('Open a Python file in a trusted MicroPython project or live device editor.');
                return;
            }
            enqueue(doc, true);
        }),
        vscode.commands.registerCommand('micropython-ide.togglePythonSyntax', async () => {
            const config = vscode.workspace.getConfiguration(CONFIG);
            const next = !config.get(KEY, true);
            try {
                const target = vscode.workspace.workspaceFolders?.length ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
                await config.update(KEY, next, target);
                void vscode.window.showInformationMessage('Live syntax checking ' + (next ? 'enabled' : 'disabled') + '.');
            } catch (error) { void vscode.window.showErrorMessage('Cannot change syntax setting: ' + error.message); }
        }),
        new vscode.Disposable(() => {
            disposed = true;
            revision++;
            if (timer !== null) clearTimeout(timer);
            pending.clear();
            results.clear();
        }));
    reset();
}

module.exports = { registerLiveSyntax };
