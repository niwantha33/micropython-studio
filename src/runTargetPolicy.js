'use strict';
const { isSimulatorPort } = require('./devicePortSelection');
const { transportOf } = require('./deviceStatusModel');

function runTargetPolicy({port, firmware, codeDir, shared}) {
    const transport = transportOf(port);
    const cp = !isSimulatorPort(port) && (firmware === 'CircuitPython' || (typeof codeDir === 'string' && /^[A-Za-z]:[/\\]?$/.test(codeDir.replace(/[/\\]+$/, '') + '\\')));
    const serial = transport === 'serial';
    const wireless = transport === 'wireless';
    const simulator = transport === 'simulator';
    const run = serial || wireless || simulator;
    return {
        run, shell: !cp && (serial || wireless || isSimulatorPort(port)),
        host: !cp && serial && !shared && Boolean(codeDir),
        direct: !cp && (serial || isSimulatorPort(port)),
        reason: !run ? 'Select a device first.' : cp ? 'Shell is unavailable for CircuitPython.' : ''
    };
}
function effectiveTarget(requested, policy) {
    return requested === 'Host' && policy.host ? 'Host' : 'MCU';
}
module.exports = { runTargetPolicy, effectiveTarget };
