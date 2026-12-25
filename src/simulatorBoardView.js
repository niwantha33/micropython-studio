'use strict';

const vscode = require('vscode');
const crypto = require('crypto');
const { BOARDS, renderBoard } = require('./simulatorBoardArt');

function renderBoardView(id, status, cspNonce) {
    if (!Object.hasOwn(BOARDS, id)) throw new Error('Invalid board view state.');
    const board = BOARDS[id];
    if (!board || !['running', 'stopped', 'preview'].includes(status)) throw new Error('Invalid board view state.');
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${cspNonce}'; script-src 'nonce-${cspNonce}';">
<title>Simulator Board</title>
<style nonce="${cspNonce}">
*{box-sizing:border-box}
body{margin:0;background:var(--vscode-editor-background);color:var(--vscode-foreground);font:14px var(--vscode-font-family,system-ui,sans-serif)}
main{max-width:1000px;margin:auto;padding:clamp(16px,4vw,40px)}
header,.toolbar,.details{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.brand{margin:0 0 8px;font-size:10px;letter-spacing:.18em;font-weight:700;color:var(--vscode-descriptionForeground)}
h1{font-size:clamp(25px,4vw,38px);letter-spacing:-.045em;margin:0}
.status{display:inline-flex;align-items:center;gap:8px;border:1px solid var(--vscode-panel-border,#68736c);border-radius:30px;padding:7px 13px;font-size:12px;font-weight:600}
.dot{width:9px;height:9px;border-radius:50%;background:#8c9690}
body[data-status=running] .dot{background:#4bd889;box-shadow:0 0 9px #4bd88988}
.stage{margin-top:22px;border:1px solid var(--vscode-panel-border,#53625a);border-radius:18px;overflow:hidden;background:radial-gradient(ellipse at 50% 35%,#233b35,#12231f 65%,#0c1715);position:relative}
.stage:before{content:"";position:absolute;inset:0;background-image:radial-gradient(#a3c4ad33 1px,transparent 1px);background-size:19px 19px;pointer-events:none}
.board-art{display:block;position:relative;width:100%;max-height:65vh}
.toolbar{position:relative;padding:12px 18px;background:#0c1916bb;color:#c4d7ca;border-top:1px solid #456052;font:11px var(--vscode-editor-font-family,monospace);letter-spacing:.05em}
.details{margin-top:16px;align-items:stretch}
.card{flex:1;min-width:155px;border:1px solid var(--vscode-panel-border,#68736c);border-radius:12px;padding:16px;background:var(--vscode-sideBar-background,var(--vscode-editor-background))}
.label{font-size:11px;color:var(--vscode-descriptionForeground);margin:0 0 6px}
.value{font-size:15px;font-weight:600;margin:0}
.note{color:var(--vscode-descriptionForeground);line-height:1.5;font-size:12px}
button{border:0;border-radius:6px;padding:8px 14px;background:var(--vscode-button-background);color:var(--vscode-button-foreground);font:inherit;cursor:pointer}
button:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:2px}
button:disabled{opacity:.5;cursor:default}
</style></head><body data-status="${status}"><main>
<header><div><p class="brand">MICROPYTHON STUDIO · SIMULATOR</p><h1>${board.name}</h1></div>
<span class="status" role="status"><i class="dot" aria-hidden="true"></i><span id="status">${status === 'running' ? 'Running' : status === 'stopped' ? 'Stopped' : 'Preview'}</span></span></header>
<section class="stage" aria-label="Board illustration">${renderBoard(id)}
<div class="toolbar"><span>BOARD VIEW</span><span>ILLUSTRATION</span></div></section>
<section class="details"><div class="card"><p class="label">Processor</p><p class="value">${board.chip}</p></div>
<div class="card"><p class="label">Simulator</p><p class="value" id="connection">${status === 'running' ? 'Active' : 'Inactive'}</p></div>
<div class="card"><p class="label">Session control</p><button id="stop" ${status === 'running' ? '' : 'disabled'}>Stop simulator</button></div></section>
<p class="note">Representative board illustration. Components and pin positions are decorative. GPIO and LED states are not displayed here.</p>
</main><script nonce="${cspNonce}">
const api = acquireVsCodeApi();
const stop = document.getElementById('stop');
stop.addEventListener('click', () => { stop.disabled = true; api.postMessage({type:'stop'}); });
window.addEventListener('message', event => {
    const state = event.data;
    if (state?.type !== 'status' || !['running','stopped','preview'].includes(state.status)) return;
    document.body.dataset.status = state.status;
    document.getElementById('status').textContent = state.status[0].toUpperCase() + state.status.slice(1);
    document.getElementById('connection').textContent = state.status === 'running' ? 'Active' : 'Inactive';
    stop.disabled = state.status !== 'running';
});
api.postMessage({type:'ready'});
</script></body></html>`;
}

function registerSimulatorBoardView(context, getSelection) {
    let panel, currentId, status = 'preview';
    const render = () => {
        if (!panel) return;
        panel.title = 'Simulator Board · ' + BOARDS[currentId].name;
        panel.webview.html = renderBoardView(currentId, status, crypto.randomBytes(24).toString('base64'));
    };
    const update = (id, nextStatus) => {
        if (!Object.hasOwn(BOARDS, id) || !['running', 'stopped', 'preview'].includes(nextStatus)) return;
        const changedBoard = currentId !== id;
        currentId = id;
        status = nextStatus;
        if (changedBoard) render();
        else if (panel) void panel.webview.postMessage({ type: 'status', status });
    };
    const show = (id, nextStatus) => {
        update(id, nextStatus);
        if (panel) { panel.reveal(vscode.ViewColumn.Beside, true); return; }
        panel = vscode.window.createWebviewPanel('micropythonSimulatorBoard',
            'Simulator Board', vscode.ViewColumn.Beside, { enableScripts: true });
        const view = panel;
        render();
        const listener = view.webview.onDidReceiveMessage(async message => {
            if (panel !== view) return;
            if (message?.type === 'ready') {
                void view.webview.postMessage({ type: 'status', status });
                return;
            }
            if (message?.type !== 'stop' || status !== 'running') return;
            try { await vscode.commands.executeCommand('micropython-ide.stopSimulator'); }
            catch (error) { void vscode.window.showErrorMessage('Simulator stop failed: ' + error.message); }
            finally { if (panel === view) void view.webview.postMessage({ type: 'status', status }); }
        });
        view.onDidDispose(() => { listener.dispose(); if (panel === view) panel = undefined; });
    };
    const command = vscode.commands.registerCommand('micropython-ide.openSimulatorBoard', () => {
        const selection = getSelection();
        show(selection.id, selection.status);
    });
    context.subscriptions.push(command, { dispose: () => panel?.dispose() });
    return { show, update };
}

module.exports = { renderBoardView, registerSimulatorBoardView };
