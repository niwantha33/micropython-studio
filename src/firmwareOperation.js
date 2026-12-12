'use strict';
// Extension-host local lease across firmware entry points. Not a serial
// driver lock and cannot prevent external tools from opening a port.
let owner = null;
function acquireFirmwareOperation() {
    if (owner) return null;
    const token = Symbol('firmware-operation');
    owner = token;
    return () => { if (owner === token) owner = null; };
}
module.exports = { acquireFirmwareOperation };
