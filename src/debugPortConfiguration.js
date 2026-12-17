'use strict';

const vscode = require('vscode');
const { getConfigValue, updateCfgComponent } = require('./commonFxn');
const { normalizeSerialPort, samePort } = require('./devicePortSelection');
const { isEsp32C3Board, validateDebugPort, classifyAdapter, discoverDebugAdapters } = require('./debugAdapterConfig');

// Configuration is passive. A saved port is not proof of firmware support.
// The actual shared-mux or dedicated CDC handshake remains mandatory at attach.
async function readDebugPortSelection(cfg, replPort) {
    const repl = normalizeSerialPort(replPort);
    const board = await getConfigValue(cfg, 'device', 'mcu');
    const identity = await getConfigValue(cfg, 'device', 'deviceId');
    const saved = normalizeSerialPort(await getConfigValue(cfg, 'debug', 'adapter_port') ||
        await getConfigValue(cfg, 'debug', 'port') || '');
    const mode = await getConfigValue(cfg, 'debug', 'adapter_mode');
    const c3 = isEsp32C3Board(board);
    const validRepl = !!repl && !validateDebugPort(repl, '');
    const dedicated = !!saved && !validateDebugPort(saved, repl);
    const native = c3 && String(identity || '').trim().toLowerCase() === '303a:1001';
    const shared = validRepl && c3 && (
        (mode === 'shared' && samePort(saved, repl)) ||
        (native && !(mode === 'dedicated' && dedicated))
    );
    return { shared, c3, port: shared ? repl : dedicated ? saved : '', saved, mode };
}

function configurationItems(inventory, repl, selection) {
    const items = [];
    const seen = new Set();
    if (selection.c3) {
        items.push({ label: '$(debug-alt) ' + repl + ' (Shared with Shell)',
            description: selection.shared ? 'Currently selected' : 'ESP32-C3 single USB port',
            port: repl });
        seen.add(repl.toLowerCase());
    }
    for (const d of inventory.devices || []) {
        if (!d || validateDebugPort(d.port, repl) || classifyAdapter(d) === 'excluded') continue;
        const port = normalizeSerialPort(d.port);
        if (seen.has(port.toLowerCase())) continue;
        seen.add(port.toLowerCase());
        items.push({ label: '$(debug-alt) ' + port,
            description: samePort(port, selection.port) ? 'Currently selected' : 'Separate debug port',
            detail: [d.desc, d.interface, d.vidpid].filter(Boolean).join(' | '), port });
    }
    if (selection.port && !seen.has(selection.port.toLowerCase()) &&
        !validateDebugPort(selection.port, repl) &&
        !(inventory.devices || []).some(d => d && samePort(d.port, selection.port) && classifyAdapter(d) === 'excluded')) {
        items.push({ label: '$(warning) ' + selection.port,
            description: inventory.available ? 'Saved — not detected' : 'Saved — USB scan unavailable',
            port: selection.port });
    }
    items.push({ label: '$(edit) Enter debug port manually…', manual: true });
    return items;
}

// Refresh the passive inventory while the picker is open; never open a COM
// port, replace the user's selection, or leave a timer running after dismissal.
async function livePicker(scan, initial, repl, selection) {
    const picker = vscode.window.createQuickPick();
    picker.title = 'Select debug port';
    picker.placeholder = 'Shell: ' + repl + '. Choose the debug port.';
    picker.ignoreFocusOut = true;
    picker.items = configurationItems(initial, repl, selection);
    const current = picker.items.find(item => samePort(item.port, selection.port));
    if (current) picker.activeItems = [current];
    return new Promise(resolve => {
        let closed = false, timer;
        const subscriptions = [];
        const finish = choice => {
            if (closed) return;
            closed = true;
            clearTimeout(timer);
            for (const sub of subscriptions) sub.dispose();
            picker.dispose();
            resolve(choice);
        };
        async function refresh() {
            if (closed) return;
            try {
                const inventory = await scan();
                if (closed) return;
                const active = picker.activeItems[0];
                const items = configurationItems(inventory, repl, selection);
                // Avoid resetting keyboard navigation on an unchanged scan.
                if (JSON.stringify(items) !== JSON.stringify(picker.items)) {
                    picker.items = items;
                    const matching = items.find(item => active?.manual ? item.manual :
                        active?.port && samePort(item.port, active.port));
                    if (matching) picker.activeItems = [matching];
                }
            } catch (_) { /* A transient inventory failure must not close the picker. */ }
            if (!closed) timer = setTimeout(refresh, 2000);
        }
        subscriptions.push(picker.onDidAccept(() => finish(picker.selectedItems[0])));
        subscriptions.push(picker.onDidHide(() => finish(undefined)));
        picker.show();
        if (!closed) timer = setTimeout(refresh, 2000);
    });
}

async function configureDebugPort(cfg, replPort, options = {}) {
    if (!cfg) throw new Error('Open a MicroPython project first.');
    const repl = normalizeSerialPort(replPort);
    if (validateDebugPort(repl, '')) throw new Error('Select the board USB port first.');
    const selection = await readDebugPortSelection(cfg, repl);
    const scan = options.scan || discoverDebugAdapters;
    const inventory = await scan();
    const pick = options.showQuickPick
        ? await options.showQuickPick(configurationItems(inventory, repl, selection), {
            title: 'Select debug port', placeHolder: 'Shell: ' + repl, ignoreFocusOut: true })
        : await livePicker(scan, inventory, repl, selection);
    if (!pick) return null;
    const validate = value => selection.c3 && samePort(value, repl)
        ? validateDebugPort(value, '') : validateDebugPort(value, repl);
    let port = pick.port;
    if (pick.manual) {
        port = await (options.showInputBox || vscode.window.showInputBox)({
            title: 'Enter debug port', prompt: 'Enter a serial port, e.g. COM29.',
            value: selection.port, validateInput: validate, ignoreFocusOut: true
        });
        if (port === undefined) return null;
    }
    port = normalizeSerialPort(port);
    const error = validate(port);
    if (error) throw new Error(error);
    // Recheck inventory, not firmware: offline/manual values may be saved,
    // but known Bluetooth/virtual ports must never be accepted.
    const latest = await scan();
    const row = (latest.devices || []).find(d => d && samePort(d.port, port));
    if (classifyAdapter(row) === 'excluded') throw new Error('Bluetooth/virtual serial port is not supported.');
    if (options.canSave && !await options.canSave()) throw new Error('Project or debug session changed. Select the port again.');
    const mode = samePort(port, repl) ? 'shared' : 'dedicated';
    const unchanged = samePort(port, selection.saved) && selection.mode === mode;
    if (!unchanged) {
        // Clear the old trust pin first. Never certify a USB identity merely
        // because a user entered a port number in the configuration picker.
        await updateCfgComponent(cfg, 'debug', 'adapter_fingerprint', '');
        await updateCfgComponent(cfg, 'debug', 'adapter_port', port);
        await updateCfgComponent(cfg, 'debug', 'adapter_mode', mode);
    }
    return port;
}

module.exports = { readDebugPortSelection, configurationItems, configureDebugPort, livePicker };
