'use strict';

const vscode = require('vscode');
const crypto = require('crypto');
const { createLabModel } = require('./virtualHardwareLabCore');

function registerVirtualHardwareLab(context) {
    let panel;
    const model = createLabModel(state => {
        if (panel) panel.webview.postMessage({ type: 'state', state });
    });
    const command = vscode.commands.registerCommand('micropython-ide.openVirtualHardwareLab', () => {
        if (panel) { panel.reveal(vscode.ViewColumn.Beside); return; }
        const root = vscode.Uri.joinPath(context.extensionUri, 'resource', 'virtual-hardware-lab');
        const view = vscode.window.createWebviewPanel(
            'micropythonVirtualHardwareLab', 'Virtual Hardware Lab', vscode.ViewColumn.Beside,
            { enableScripts: true, localResourceRoots: [root] }
        );
        panel = view;
        const listener = view.webview.onDidReceiveMessage(message => {
            if (panel !== view || !message) return;
            if (message.type === 'ready') view.webview.postMessage({ type: 'state', state: model.snapshot() });
            else if (message.type === 'preview' && typeof message.level === 'boolean') model.setPreview(message.level);
        });
        view.onDidDispose(() => {
            listener.dispose();
            if (panel === view) { panel = undefined; model.setPreview(false); }
        });
        const nonce = crypto.randomBytes(24).toString('base64');
        const asset = name => view.webview.asWebviewUri(vscode.Uri.joinPath(root, name));
        view.webview.html = renderLab(view.webview.cspSource, nonce, asset('lab.css'), asset('lab.js'));
    });
    context.subscriptions.push(command, { dispose: () => panel?.dispose() });
    return model;
}

function renderLab(cspSource, nonce, css, script) {
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${css}"><title>Virtual Hardware Lab</title></head>
<body>
<main class="lab">
<header><div><p class="brand">MICROPYTHON STUDIO</p><h1>Virtual Hardware Lab</h1></div><span id="mode" class="mode">Preview</span></header>
<p id="notice" class="notice">Interactive component preview. No QEMU session is connected.</p>
<div class="workspace">
<section class="board" aria-label="Virtual LED circuit">
  <div class="board-label"><span>MPS2 AN385</span><span>FPGAIO / USERLED0</span></div>
  <div class="circuit">
    <div class="chip"><span>ARM</span><strong>Cortex-M3</strong><small>FPGA IO</small></div>
    <div class="wire" aria-hidden="true"><i></i></div>
    <div class="component"><div class="led" id="led" data-level="off" role="img" aria-label="LED off"><div class="lens"></div><div class="rim"></div><div class="legs"></div></div><span>USERLED0</span></div>
  </div>
  <div class="board-footer"><span>0x40028000 · bit 0</span><span id="signal" aria-live="polite">LOW · 0</span></div>
</section>
<aside class="inspector"><h2>LED</h2><p>Digital output</p><div class="level"><span>Logic level</span><strong id="value">0</strong></div>
<div id="controls" class="controls"><button id="low" type="button" aria-pressed="true">Low</button><button id="high" type="button" aria-pressed="false">High</button></div>
<p id="hint" class="hint">Change the preview level to inspect the LED. This does not execute firmware.</p>
</aside></div>
<section class="example"><h2>MicroPython example</h2><p>For qualified MPS2 firmware with <code>machine.mem32</code> support.</p><pre><code>from machine import mem32
from time import sleep_ms

LED0 = 0x40028000
while True:
    mem32[LED0] ^= 1
    sleep_ms(500)</code></pre></section>
</main><script nonce="${nonce}" src="${script}"></script></body></html>`;
}
module.exports = { registerVirtualHardwareLab, renderLab };
