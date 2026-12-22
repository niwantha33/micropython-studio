'use strict';
const assert = require('assert');
const { BOARDS, renderBoard } = require('../src/simulatorBoardArt');

suite('Simulator board illustrations', () => {
    test('every simulator target has a distinct, accessible board label', () => {
        const { TARGETS } = require('../src/simulatorTargets');
        for (const target of TARGETS) {
            assert.ok(BOARDS[target.id], target.id);
            const svg = renderBoard(target.id);
            assert.ok(svg.includes('role="img"'));
            assert.ok(svg.includes(BOARDS[target.id].name));
            assert.ok(svg.includes(BOARDS[target.id].chip));
            assert.ok(svg.includes('</svg>'));
        }
    });
    test('unknown targets cannot inject markup', () => {
        assert.throws(() => renderBoard('<script>'), /Unknown simulator board/);
        assert.throws(() => renderBoard('constructor'), /Unknown simulator board/);
    });
    test('board panel follows simulator state and forwards Stop', async () => {
        const fs = require('fs');
        const path = require('path');
        const vm = require('vm');
        const { createRequire } = require('module');
        const source = path.resolve(__dirname, '../src/simulatorBoardView.js');
        const realRequire = createRequire(source);
        let command, receive, dispose, stopped = 0;
        const messages = [];
        const panel = {
            webview: {
                html: '', postMessage: message => messages.push(message),
                onDidReceiveMessage: fn => { receive = fn; return { dispose() {} }; }
            },
            onDidDispose: fn => { dispose = fn; }, reveal() {}, dispose() {}
        };
        const vscode = {
            ViewColumn: { Beside: 2 },
            window: { createWebviewPanel: () => panel, showErrorMessage() {} },
            commands: {
                registerCommand: (_id, fn) => { command = fn; return { dispose() {} }; },
                executeCommand: async id => { assert.equal(id, 'micropython-ide.stopSimulator'); stopped++; }
            }
        };
        const module = { exports: {} };
        vm.runInNewContext(fs.readFileSync(source, 'utf8'), {
            module, require: name => name === 'vscode' ? vscode : realRequire(name)
        });
        const view = module.exports.registerSimulatorBoardView({ subscriptions: [] },
            () => ({ id: 'rp2350', status: 'preview' }));
        command();
        assert.match(panel.webview.html, /Raspberry Pi Pico 2/);
        view.show('rp2350', 'running');
        await receive({ type: 'stop' });
        assert.equal(stopped, 1);
        view.update('rp2350', 'stopped');
        await receive({ type: 'ready' });
        assert.equal(messages[messages.length - 1].status, 'stopped');
        await receive({ type: 'stop' });
        assert.equal(stopped, 1);
        dispose();
    });
});
