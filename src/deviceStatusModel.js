'use strict';
const { samePort, isSimulatorPort } = require('./devicePortSelection');

function transportOf(port) {
    const value = typeof port === 'string' ? port.trim() : '';
    if (!value || /^(NOT_SET|NONE)$/i.test(value)) return 'none';
    if (/^wss?:/i.test(value)) return 'wireless';
    if (/^tcp:/i.test(value)) return 'simulator';
    if (/^COM[1-9][0-9]*$/i.test(value) || /^\/dev\/[a-zA-Z0-9_./-]+$/.test(value)) return 'serial';
    return 'other';
}
function deriveDeviceStatus({ port, firmware, connection = {}, queuePending = 0, debugActive = false }) {
    const transport = transportOf(port);
    const label = transport === 'serial' ? port.trim() :
        ({ wireless: 'WebREPL', simulator: 'Simulator', other: 'Selected transport', none: 'No device' })[transport];
    const same = samePort(connection.portName, port);
    const connecting = Boolean(connection._connectPromise && samePort(connection._connectingPort, port));
    const owns = Boolean(same && connection.isConnected && connection.daemonProcess &&
        connection.daemonProcess.exitCode == null && !connection.daemonProcess.killed);
    const result = (state, icon, text, detail, warning = false) => ({
        state, transport, icon, text, detail, warning
    });
    if (transport === 'none') return result('unselected', 'circle-slash', 'No device selected', 'Choose or detect a board.', true);
    if ((transport !== 'serial' && !isSimulatorPort(port)) || firmware === 'CircuitPython') return result(
        'unverified', 'question', label + ' · Unverified', 'Selected transport only; no persistent connection evidence.');
    if (connecting && !owns) return result('connecting', 'sync~spin', label + ' · Connecting', 'Waiting for serial daemon acknowledgement.');
    if (!owns) return result('offline', 'debug-disconnect', label + ' · Shell closed',
        transport === 'simulator' ? 'Open Shell to connect to the simulator.' : 'No matching active serial REPL. Cable presence is unknown.', true);
    if (connection.isReconnecting) return result('transition', 'sync~spin', label + ' · Reconnecting', 'Waiting for the same USB board. Keep it plugged in.');
    if (connection._resumePending || connection._suspendPending) return result(
        'transition', 'sync~spin', label + ' · Transition', 'Waiting for serial ownership transition.');
    if (connection.isSuspended) return result('suspended', 'clock', label + ' · Suspended', 'REPL is suspended for another owner.', true);
    if (debugActive) return result('debug', 'debug-alt', label + ' · Debug session', 'Studio debug session active; debugger transport/paused state not verified.');
    if (connection.isScriptRunning || connection._foregroundPending) return result('running', 'play', label + ' · Running', 'Foreground execution is active or starting.');
    if (queuePending > 0 || connection._runCodeRequests?.size > 0) return result(
        'busy', 'sync~spin', label + ' · Busy', 'Studio device operations pending; may concern another port.');
    return result('connected', 'plug', label + ' · REPL open', transport === 'simulator' ? 'Simulator REPL connection acknowledged.' : 'Matching serial daemon acknowledged connection. No heartbeat or cable test.');
}
module.exports = { transportOf, deriveDeviceStatus };
