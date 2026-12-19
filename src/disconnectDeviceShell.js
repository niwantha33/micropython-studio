'use strict';

// Closing a terminal is intentionally passive. Disconnect is a separate,
// explicit operation; never interrupt a known running upload or script.
function assertIdle(connection, queue, debugActive) {
    if (connection.sharedSerial) {
        throw new Error('Use Disconnect Shared Serial for a shared debugger session.');
    }
    if (debugActive || queue.pending || connection.isScriptRunning ||
        connection._foregroundPending || connection._runCodeRequests?.size ||
        connection._connectPromise || connection._suspendPending ||
        connection._resumePending || connection.isSuspended || connection.isReconnecting) {
        throw new Error('Stop debugging or running scripts and wait for device operations to finish before disconnecting.');
    }
}

async function disconnectIdleShell(connection, queue, isDebugActive, confirm) {
    assertIdle(connection, queue, isDebugActive());
    if (!connection.daemonProcess && !connection.isConnected) return 'disconnected';
    const owner = connection.daemonProcess;
    const port = connection.portName;
    if (!await confirm(port)) return 'cancelled';
    assertIdle(connection, queue, isDebugActive());
    if (connection.daemonProcess !== owner || connection.portName !== port) {
        throw new Error('Serial connection changed. Retry disconnect.');
    }
    await connection.disconnect();
    if (connection.daemonProcess || connection.isConnected) {
        throw new Error('Serial connection did not close or was reopened. Close other device tools and retry.');
    }
    return 'disconnected';
}

// The same preflight is used before opening progress and during setup itself.
function environmentSetupBlocker(connection, queue, debugActive, terminalActive = false) {
    if (debugActive) return { message: 'Stop debugging before updating the Python environment.' };
    if (connection.isScriptRunning || connection._foregroundPending || connection._runCodeRequests?.size)
        return { message: 'Press Stop and wait for the script to finish before updating the Python environment.' };
    if (queue.pending || connection._suspendPending || connection._resumePending || connection.isSuspended)
        return { message: 'Wait for device operations to finish before updating the Python environment.' };
    if (connection._connectPromise || connection.isReconnecting)
        return { message: 'Wait for the serial connection to settle before updating the Python environment.' };
    if (terminalActive) return { message: 'Close the MicroPython Studio terminal before updating the Python environment.' };
    if (connection.sharedSerial) return { message: 'Disconnect Shared Serial before updating the Python environment.' };
    if (connection.isConnected || connection.daemonProcess)
        return { message: 'Disconnect the device before updating the Python environment.', disconnect: true };
    return null;
}

async function prepareEnvironmentSetup(connection, queue, isDebugActive, isTerminalActive, notify) {
    const blocker = () => environmentSetupBlocker(connection, queue, isDebugActive(), isTerminalActive());
    const initial = blocker();
    if (!initial) return true;
    if (!initial.disconnect) {
        await notify(initial.message);
        return false;
    }
    // Capture and recheck the actual connection owner using the existing idle
    // disconnect guard; the notification button is explicit user consent.
    const result = await disconnectIdleShell(connection, queue, isDebugActive, async () => {
        if (isTerminalActive()) return false;
        return (await notify(initial.message, 'Disconnect Device')) === 'Disconnect Device' && !isTerminalActive();
    });
    if (result !== 'disconnected') return false;
    const remaining = blocker();
    if (remaining) {
        await notify(remaining.message);
        return false;
    }
    return true;
}

module.exports = { disconnectIdleShell, assertIdle, environmentSetupBlocker, prepareEnvironmentSetup };
