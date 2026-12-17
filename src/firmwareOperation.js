'use strict';
// Extension-host local lease across firmware entry points. Not a serial
// driver lock and cannot prevent external tools from opening a port.
let owner = null;
let exclusiveSerial = false;
function acquireFirmwareOperation(options = {}) {
    if (owner) return null;
    const token = Symbol('firmware-operation');
    owner = token;
    exclusiveSerial = options.exclusiveSerial === true;
    return () => { if (owner === token) { owner = null; exclusiveSerial = false; } };
}
function isSerialReservedForFirmware() { return exclusiveSerial; }
module.exports = { acquireFirmwareOperation, isSerialReservedForFirmware };
