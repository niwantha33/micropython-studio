'use strict';

const vscode = require('vscode');
const connectionManager = require('./connectionManager');
const { StringDecoder } = require('string_decoder');
const { samePort } = require('./devicePortSelection');
const { onDebugExecutionState, getDebugExecutionState } = require('./debugExecutionState');
const { ensureStopped } = require('./stopExecution');
const runLifecycle = require('./runLifecycle');

let activeTerminal = null;
let activePort = null;
let activeOpening = null;

function terminalNotice(message) {
    return `\x1b[90m${message}\x1b[0m\r\n`;
}

/**
 * A first physical REPL connection interrupts startup code and confirms idle.
 * Revealing an existing terminal or closing it never interrupts or resets MCU.
 *
 * The connection manager is shared with the file browser/other features,
 * so closing the terminal only unsubscribes this terminal's listeners.
 */
async function openDeviceTerminal(_context, devicePort) {
    const transport = require('./deviceStatusModel').transportOf(devicePort);
    if (!['serial','wireless'].includes(transport))
        throw new Error('Select a USB or WebREPL port first.');

    // WebREPL is a network protocol, never a pyserial port. Reuse the
    // WebREPL panel rather than leaking its credential-bearing address to PTY logs.
    if (/^wss?:/i.test(devicePort)) {
        await require('./webreplBridge').openWebReplTerminal(_context, devicePort);
        return;
    }

    async function ensureConnection() {
        if (connectionManager.isConnected && samePort(connectionManager.portName, devicePort)) {
            return; // Revealing Shell must not interrupt a running program.
        }
        if (connectionManager.isScriptRunning || connectionManager._foregroundPending ||
            connectionManager.isSuspended || connectionManager.isReconnecting ||
            connectionManager._runCodeRequests?.size || connectionManager.sharedSerial) {
            throw new Error('Stop the current program or wait for the device operation to finish.');
        }
        await connectionManager.connect(devicePort);
        if (!connectionManager.isConnected || !samePort(connectionManager.portName, devicePort))
            throw new Error('Device connection was not confirmed.');
    }
    if (activeTerminal && samePort(activePort, devicePort)) {
        activeTerminal.show();
        if (activeOpening) return activeOpening;
        const opening = ensureConnection();
        activeOpening = opening;
        try { await opening; } finally { if (activeOpening === opening) activeOpening = null; }
        return;
    }
    if (activeOpening) throw new Error('Wait for the current Shell connection to finish.');

    if (activeTerminal) {
        // Changing COM ports is an explicit user action. The old terminal
        // detaches its listeners but never disconnects other device features.
        activeTerminal.dispose();
        activeTerminal = null;
        activePort = null;
    }

    const emitter = new vscode.EventEmitter();
    let terminal = null;
    let closed = false;
    const decoder = new StringDecoder('utf8');
    let ptyReady = false;
    let pendingOutput = '';
    const emit = text => {
        if (closed) return;
        if (!ptyReady) { pendingOutput = (pendingOutput + text).slice(-65536); return; }
        emitter.fire(text);
    };
    // Serial RX may split a multibyte UTF-8 character between read() calls.
    const ownsPort = () => samePort(connectionManager.portName, devicePort);
    const onData = data => { if (ownsPort()) emit(decoder.write(data)); };
    const onRunStarted = () => emit(terminalNotice(
        'MCU script running on ' + devicePort + '. Output is live; press Ctrl+C to interrupt.'
    ));
    const onRunFinished = result => {
        if (!result.success) {
            emit(terminalNotice('MCU execution/serial error: ' + result.error +
                '. Reconnect the REPL if no prompt appears.'));
            return;
        }
        if (connectionManager.isConnected && !connectionManager.isSuspended) {
            emit('\r\n>>> ');
        }
    };
    const onDebugState = state => {
        if (!state.replPort || !samePort(state.replPort, devicePort)) return;
        if (state.status === 'paused') {
            const source = state.location?.path
                ? ' at ' + state.location.path.split(/[\\/]/).pop() + ':' + state.location.line : '';
            emit(terminalNotice('MicroPython VM PAUSED by debugger ' + state.debugPort +
                source + '. No new print() output appears until Continue or Step.'));
        } else if (state.status === 'running') {
            emit(terminalNotice('MicroPython VM resumed by debugger; target output can continue.'));
        }
    };
    const debugSubscription = onDebugExecutionState(onDebugState);
    const onConnected = port => {
        if (port && !samePort(port, devicePort)) return;
        emit(terminalNotice(`Connected to ${devicePort}. Press Enter to see the REPL prompt.`));
    };
    const onDisconnected = () => emit(terminalNotice('Shell disconnected. Open Shell to try again.'));
    const onError = err => emit(terminalNotice(`REPL connection error: ${err.message}`));

    const listeners = [
        ['data', onData], ['connected', onConnected],
        ['reconnecting', () => emit(terminalNotice('Reconnecting… Plug the same board back in.'))],
        ['disconnected', onDisconnected], ['error', onError],
        ['run-started', onRunStarted], ['run-finished', onRunFinished],
    ];
    for (const [name, listener] of listeners) connectionManager.on(name, listener);

    const pty = {
        onDidWrite: emitter.event,
        open: () => {
            ptyReady = true;
            emit(terminalNotice(`Opening REPL on ${devicePort} (first connection stops startup code; no reset).`));
            if (pendingOutput) { emitter.fire(pendingOutput); pendingOutput = ''; }
            onDebugState(getDebugExecutionState());
            if (connectionManager.isConnected && ownsPort()) {
                if (connectionManager.isSuspended) emit(terminalNotice('Device busy. Wait for the operation to finish.'));
                else if (connectionManager.isScriptRunning) onRunStarted();
                else onConnected(devicePort);
            }
        },
        close: () => {
            closed = true;
            for (const [name, listener] of listeners) {
                connectionManager.removeListener(name, listener);
            }
            debugSubscription.dispose();
            decoder.end();
            emitter.dispose();
            if (activeTerminal === terminal) {
                activeTerminal = null;
                activePort = null;
            }
        },
        handleInput: async data => {
            // Ctrl+C is an emergency control, not an ordinary REPL write.
            // Never reject it merely because a raw operation marked the
            // connection busy: Stop must reach the daemon's priority reader.
            const bytes = Buffer.from(data);
            if (bytes.includes(3)) {
                try {
                    await runLifecycle.stop(devicePort, samePort, () => ensureStopped(devicePort));
                } catch (err) {
                    emit(terminalNotice('Ctrl+C failed: ' + err.message));
                }
                return;
            }
            if (!connectionManager.isConnected) {
                emit(terminalNotice('Shell is not connected. Open Shell to try again.'));
                return;
            }
            if (!samePort(connectionManager.portName, devicePort)) {
                emit(terminalNotice('Shell is connected to a different board. Select the correct port.'));
                return;
            }
            if (connectionManager.isReconnecting) {
                emit(terminalNotice('USB reconnecting. Wait for Shell to reconnect.'));
                return;
            }
            if (connectionManager.isSuspended || connectionManager.isLocked) {
                emit(terminalNotice('Device busy. Wait for the operation to finish.'));
                return;
            }
            try {
                // Match backspace behaviour expected by MicroPython friendly REPL.
                for (let i = 0; i < bytes.length; ++i) {
                    if (bytes[i] === 127) bytes[i] = 8;
                }
                await connectionManager.write(bytes);
            } catch (err) {
                emit(terminalNotice(`Cannot send REPL input: ${err.message}`));
            }
        }
    };

    terminal = vscode.window.createTerminal({ name: `MicroPython REPL (${devicePort})`, pty });
    activeTerminal = terminal;
    activePort = devicePort;
    terminal.show();
    // Await the daemon here, not in the VS Code PTY open callback. Callers
    // can now reliably wait for the connection before running or listing files.
    const opening = ensureConnection();
    activeOpening = opening;
    try { await opening; }
    catch (error) { emit(terminalNotice('Cannot open Shell: ' + error.message)); throw error; }
    finally { if (activeOpening === opening) activeOpening = null; }
}

module.exports = { openDeviceTerminal };
