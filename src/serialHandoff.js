'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { samePort } = require('./devicePortSelection');

const RESERVATION = 'MPS_SERIAL_HANDOFF';
const PORT = 'MPS_SERIAL_HANDOFF_PORT';

function isBackend(args) {
    return Array.isArray(args) && typeof args[0] === 'string' &&
        path.basename(args[0]) === 'mps_backend.py';
}

function backendLaunchOptions(args, options, manager, io = fs, hostPid = process.pid) {
    const env = { ...(options?.env || process.env) };
    // No unrelated or inherited reservation is propagated to a new backend.
    delete env[RESERVATION];
    delete env[PORT];
    const index = args.indexOf('--port');
    const port = index >= 0 ? args[index + 1] : null;
    if (manager.isConnected && manager.isSuspended && samePort(port, manager.portName)) {
        const reservation = manager.suspendedReservation;
        if (manager.sharedSerial || typeof reservation !== 'string' ||
            !reservation.startsWith(hostPid + ':suspended_lock:')) {
            throw new Error('No acknowledged serial reservation for backend handoff.');
        }
        const name = 'mps_lock_' + manager.portName.replace(/[/\\:]/g, '_') + '.lock';
        const lock = path.join(os.tmpdir(), name);
        if (io.readFileSync(lock, 'utf8').trim() !== reservation) {
            throw new Error('Serial reservation changed before backend launch.');
        }
        env[RESERVATION] = reservation;
        env[PORT] = port;
    }
    return { ...options, env };
}

module.exports = { isBackend, backendLaunchOptions };
