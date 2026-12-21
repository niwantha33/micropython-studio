'use strict';

const connectionManager = require('./connectionManager');
const { samePort, isSavedUsbPort, isSimulatorPort, normalizeSerialPort } = require('./devicePortSelection');
const { getDebugExecutionState } = require('./debugExecutionState');

let pendingStop;

async function stopExecution(replPort) {
    if (!isSavedUsbPort(replPort) && !isSimulatorPort(replPort)) throw new Error('Select a board or simulator first.');
    if (pendingStop) {
        if (samePort(pendingStop.port, replPort)) return pendingStop.task;
        throw new Error('Wait for Stop to finish on the other board.');
    }
    const task = interruptAndConfirm(replPort);
    pendingStop = { port: replPort, task };
    try {
        await task;
    } finally {
        pendingStop = undefined;
    }
}

async function interruptAndConfirm(replPort) {
    if (!samePort(connectionManager.portName, replPort)) {
        throw new Error('Stop requires the selected REPL connection. Open Shell first.');
    }
    // First deliver the user interrupt on the REPL, independently of raw
    // operation queues. Only an explicit Stop may release a known debug pause.
    const confirmation = connectionManager.observeStop();
    try {
        await connectionManager.interrupt();
        const state = getDebugExecutionState();
        if (state.status === 'paused' && samePort(state.replPort, replPort)) {
            const { sendNativeCommand } = require('./mpyDebugger');
            if (!sendNativeCommand('continue')) {
                throw new Error('Ctrl+C was delivered, but the paused debugger transport is unavailable.');
            }
        }
        await confirmation.wait;
        await connectionManager.verifyStopped();
    } finally {
        confirmation.cancel();
    }
}

// Explicit Stop and debugger attach use the same idle barrier. A new
// daemon confirms idle REPL before acknowledging connect; an existing owner
// is interrupted in place. Never switch a different live port implicitly.
async function ensureStopped(replPort, options = {}) {
    replPort = normalizeSerialPort(replPort);
    if (!isSavedUsbPort(replPort) && !isSimulatorPort(replPort)) throw new Error('Select a board or simulator first.');
    if (connectionManager.isSuspended || connectionManager.isReconnecting)
        throw new Error('Wait for the transfer or reconnect to finish. Then press Stop again.');
    if (connectionManager.isConnected || connectionManager.daemonProcess) {
        if (!samePort(connectionManager.portName, replPort))
            throw new Error('Another REPL port is open. Disconnect Shell first.');
    }
    if (options.sharedSerial === true && (!connectionManager.isConnected || !connectionManager.sharedSerial))
        throw new Error('Open experimental shared serial session first.');
    if (!connectionManager.isConnected) {
        await connectionManager.connect(replPort);
        return;
    }
    await stopExecution(replPort);
}

module.exports = { stopExecution, ensureStopped };
