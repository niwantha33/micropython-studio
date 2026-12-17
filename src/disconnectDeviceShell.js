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

module.exports = { disconnectIdleShell, assertIdle };
