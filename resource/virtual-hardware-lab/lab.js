/* global acquireVsCodeApi, document, window */
'use strict';
(() => {
    const vscode = acquireVsCodeApi();
    const el = id => document.getElementById(id);
    const draw = state => {
        if (!state || !['preview', 'live'].includes(state.mode) ||
            ![true, false, null].includes(state.level)) return;
        const live = state.mode === 'live';
        const unknown = state.level === null;
        const level = unknown ? 'unknown' : state.level ? 'on' : 'off';
        el('mode').textContent = live ? 'Live · QEMU' : 'Preview';
        el('notice').textContent = live ? 'Observing QEMU FPGAIO telemetry.' :
            'Interactive component preview. No QEMU session is connected.';
        el('led').dataset.level = level;
        el('led').setAttribute('aria-label', 'LED ' + level);
        el('signal').textContent = unknown ? 'UNKNOWN' : state.level ? 'HIGH · 1' : 'LOW · 0';
        el('value').textContent = unknown ? '—' : state.level ? '1' : '0';
        el('low').setAttribute('aria-pressed', String(state.level === false));
        el('high').setAttribute('aria-pressed', String(state.level === true));
        el('low').disabled = live;
        el('high').disabled = live;
        el('hint').textContent = live ? 'Read-only state from the emulated FPGA.' :
            'Change the preview level to inspect the LED. This does not execute firmware.';
    };
    el('low').addEventListener('click', () => vscode.postMessage({ type: 'preview', level: false }));
    el('high').addEventListener('click', () => vscode.postMessage({ type: 'preview', level: true }));
    window.addEventListener('message', event => {
        if (event.data?.type === 'state') draw(event.data.state);
    });
    vscode.postMessage({ type: 'ready' });
})();
