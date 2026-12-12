'use strict';
const { execFile } = require('./environmentUse');
const path = require('path');
const { getVenvPythonPath, getVenvPythonPathFolder } = require('./commonFxn');

function usbIdentity(port, inventory) {
    if (!Array.isArray(inventory) || typeof port !== 'string') return null;
    const rows = inventory.filter(row => row && typeof row.port === 'string' &&
        row.port.toLowerCase() === port.toLowerCase());
    if (rows.length !== 1) return null;
    const row = rows[0];
    const serial = typeof row.serial_number === 'string' ? row.serial_number.trim() : '';
    const vidpid = typeof row.vidpid === 'string' ? row.vidpid.toUpperCase() : '';
    if (!serial || /^0+$/.test(serial) || !/^[0-9A-F]{4}:[0-9A-F]{4}$/.test(vidpid) ||
        vidpid.startsWith('0000:') || vidpid.endsWith(':0000')) return null;
    const peers = inventory.filter(other => other && other !== row &&
        typeof other.serial_number === 'string' && other.serial_number.trim() === serial &&
        String(other.vidpid || '').toUpperCase() === vidpid);
    // Dual CDC interfaces may share one serial. Distinct physical USB
    // locations with the same serial cannot be safely correlated.
    const physicalLocation = value => typeof value === 'string' ? value.split(':')[0] : '';
    if (peers.some(other => !physicalLocation(row.location) ||
        physicalLocation(other.location) !== physicalLocation(row.location))) return null;
    return { port: row.port, serial, vidpid, location: row.location || '', interface: row.interface || '' };
}

function sameUsbIdentity(a, b) {
    return Boolean(a && b && a.port === b.port && a.serial === b.serial &&
        a.vidpid === b.vidpid && a.location === b.location && a.interface === b.interface);
}

// These are exact runtime board IDs, not a claim of physical attestation.
const PICO_IDS = Object.freeze({
    RPI_PICO: 'pico', RPI_PICO_W: 'picow', RPI_PICO2: 'pico2', RPI_PICO2_W: 'pico2w'
});
function picoProfile(board, usb) {
    return usb && usb.vidpid.startsWith('2E8A:') &&
        Object.prototype.hasOwnProperty.call(PICO_IDS, board) ? PICO_IDS[board] : null;
}

function scanUsb() {
    const python = getVenvPythonPath(getVenvPythonPathFolder());
    return new Promise((resolve, reject) => {
        execFile(python, [path.join(__dirname, 'fast_port_scan.py')],
            { timeout: 15000, maxBuffer: 1024 * 1024, windowsHide: true }, (error, stdout) => {
                if (error) { reject(new Error('USB inventory unavailable')); return; }
                try {
                    const rows = JSON.parse(stdout);
                    if (!Array.isArray(rows)) throw new Error('Invalid inventory');
                    resolve(rows);
                } catch (_) { reject(new Error('USB inventory could not be parsed')); }
            });
    });
}
module.exports = { usbIdentity, sameUsbIdentity, picoProfile, scanUsb };
