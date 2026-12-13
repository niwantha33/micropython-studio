'use strict';

const vscode = require('vscode');
const connectionManager = require('./connectionManager');
const { StringDecoder } = require('string_decoder');
const { samePort } = require('./devicePortSelection');
const { onDebugExecutionState, getDebugExecutionState } = require('./debugExecutionState');
const { stopExecution } = require('./stopExecution');

let activeTerminal = null;
let activePort = null;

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
    if (!devicePort) {
        vscode.window.showErrorMessage('Choose the MicroPython REPL port first.');
        return;
    }

    // WebREPL is a network protocol, never a pyserial port. Reuse the
    // WebREPL panel rather than leaking its credential-bearing address to PTY logs.
    if (/^wss?:/i.test(devicePort)) {
        await require('./webreplBridge').openWebReplTerminal(_context, devicePort);
        return;
    }

    if (activeTerminal && samePort(activePort, devicePort)) {
        activeTerminal.show();
        if (connectionManager.isConnected && samePort(connectionManager.portName, devicePort)) {
            if (connectionManager.isSuspended) {
                vscode.window.showInformationMessage('REPL is temporarily busy with a device operation. It will be available when the owner resumes it.');
            }
        } else {
            // A visible terminal can outlive its daemon after explicit
            // disconnect or debugger shutdown. Explicit Open Device Shell
            // must reconnect, not simply reveal an offline terminal.
            try {
                await connectionManager.connect(devicePort);
            } catch (error) {
                vscode.window.showErrorMessage('Could not reconnect Device Shell: ' + error.message);
            }
        }
        return;
    }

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

    const emit = text => { if (!closed) emitter.fire(text); };
    // Serial RX may split a multibyte UTF-8 character between read() calls.
    const onData = data => emit(decoder.write(data));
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
    const onConnected = () => {
        emit(terminalNotice(`Connected to ${devicePort}. Press Enter to see the REPL prompt.`));
    };
    const onDisconnected = () => emit(terminalNotice('Device disconnected. Check the selected COM port and USB cable.'));
    const onError = err => emit(terminalNotice(`REPL connection error: ${err.message}`));

    const listeners = [
        ['data', onData], ['connected', onConnected],
        ['disconnected', onDisconnected], ['error', onError],
        ['run-started', onRunStarted], ['run-finished', onRunFinished],
    ];
    for (const [name, listener] of listeners) connectionManager.on(name, listener);

    const pty = {
        onDidWrite: emitter.event,
        open: async () => {
            emit(terminalNotice(`Opening REPL on ${devicePort} (first connection stops startup code; no reset).`));
            onDebugState(getDebugExecutionState());
            try {
                if (connectionManager.isConnected && samePort(connectionManager.portName, devicePort)) {
                    if (connectionManager.isSuspended)
                        emit(terminalNotice('REPL temporarily busy with another device operation. No reset was sent.'));
                    else onConnected();
                } else {
                    await connectionManager.connect(devicePort);
                }
            } catch (err) {
                emit(terminalNotice(`Could not connect to ${devicePort}: ${err.message}`));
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
                    await stopExecution(devicePort);
                } catch (err) {
                    emit(terminalNotice('Ctrl+C failed: ' + err.message));
                }
                return;
            }
            if (!connectionManager.isConnected || connectionManager.isSuspended
                || connectionManager.isLocked || !samePort(connectionManager.portName, devicePort)) {
                emit(terminalNotice('REPL is unavailable while another operation owns the serial port.'));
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
}

module.exports = { openDeviceTerminal };
