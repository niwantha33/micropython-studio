'use strict';
const crypto = require('crypto');
const { execFile } = require('./environmentUse');
const { getVenvPythonPathFolder, getVenvToolPath } = require('./commonFxn');
const { scanUsb, usbIdentity, sameUsbIdentity } = require('./firmwareIdentity');

const PROBE = [
    'def _mps_fw_probe():',
    ' import sys, os, machine, binascii, json',
    ' p = sys.modules.get("trace_pump")',
    ' d = sys.modules.get("dbg")',
    ' builtins = getattr(sys, "builtin_module_names", ())',
    ' print("MPS_FW_ID=" + json.dumps({"implementation":sys.implementation.name,"version":list(sys.implementation.version)[:3],"machine":os.uname().machine,"release":os.uname().release,"uid":binascii.hexlify(machine.unique_id()).decode(),"debug_present":d is not None or p is not None or "dbg" in builtins,"pump_protocol":getattr(p,"PUMP_PROTOCOL",None),"pump_build":getattr(p,"PUMP_BUILD",None),"scope_api":d is not None and hasattr(d,"scope_step_revision") and hasattr(d,"globals")}))',
    '_mps_fw_probe()',
    'del _mps_fw_probe'
].join('\n');

function parseRuntime(stdout) {
    const lines = String(stdout).split(/\r?\n/).filter(line => line.startsWith('MPS_FW_ID='));
    if (lines.length !== 1) throw new Error('Missing or ambiguous runtime identity');
    const value = JSON.parse(lines[0].slice('MPS_FW_ID='.length));
    if (value.implementation !== 'micropython' || !/^(?:[a-f0-9]{2}){4,64}$/i.test(value.uid || '') ||
        /^0+$/.test(value.uid) || !Array.isArray(value.version) || value.version.length !== 3 ||
        !value.version.every(v => Number.isInteger(v) && v >= 0) ||
        typeof value.machine !== 'string' || !value.machine || value.machine.length > 200 ||
        typeof value.release !== 'string' || typeof value.debug_present !== 'boolean') throw new Error('Invalid MicroPython runtime identity');
    const { uid, ...rest } = value;
    return { ...rest, deviceId: crypto.createHash('sha256').update(Buffer.from(uid,'hex')).digest('hex') };
}

function runtimeMatchesBoard(identity, board) {
    const machine = identity.machine.toLowerCase();
    const pico = {
        RPI_PICO: ['pico','rp2040'], RPI_PICO_W: ['pico w','rp2040'],
        RPI_PICO2: ['pico 2','rp2350'], RPI_PICO2_W: ['pico 2 w','rp2350']
    };
    if (Object.prototype.hasOwnProperty.call(pico, board)) {
        const match = /^raspberry pi (pico(?: 2)?(?: w)?) with (rp2040|rp2350)\b/.exec(machine);
        return Boolean(match && match[1] === pico[board][0] && match[2] === pico[board][1]);
    }
    if (['esp32','esp32s2','esp32s3','esp32c3'].includes(board)) {
        const chips = [...machine.matchAll(/\besp32(?:[-_ ]?([sc]\d+))?\b/g)].map(m => 'esp32' + (m[1] || ''));
        // Generic board labels can include a generic ESP32 prefix alongside the actual chip.
        const specific = [...new Set(chips.filter(x => x !== 'esp32'))];
        return specific.length ? specific.length === 1 && specific[0] === board :
            board === 'esp32' && chips.length > 0;
    }
    return false;
}

function verifyRuntime({ before, after, board, channel, version, protocol, pumpBuild }) {
    if (!after || !runtimeMatchesBoard(after, board)) throw new Error('Runtime board/chip mismatch');
    if (before && before.deviceId !== after.deviceId) throw new Error('MCU unique identity changed');
    if (version && version !== 'stable' && after.version.join('.') !== version) throw new Error('Runtime version mismatch');
    if (channel === 'standard' && after.debug_present) throw new Error('Debugger markers found in requested standard firmware');
    if (channel === 'debug' && (!after.debug_present || after.pump_protocol !== protocol ||
        (pumpBuild && after.pump_build !== pumpBuild))) throw new Error('Debugger protocol/build mismatch');
    return { board, version: after.version.join('.'), deviceId: after.deviceId,
        channelObservation: channel === 'standard' ? 'NO DEBUG MARKERS OBSERVED' :
            channel === 'debug' ? 'DEBUG PROTOCOL OBSERVED' : 'UNCLASSIFIED',
        pumpProtocol: after.pump_protocol, scopeApi: after.scope_api === true,
        runtimeObserved: true, sameMcuObserved: Boolean(before), exactImageVerified: false };
}

async function probeRuntime(port, expectedUsb, guard = () => {}) {
    const check = async () => {
        guard();
        if (!expectedUsb || !sameUsbIdentity(expectedUsb, usbIdentity(port, await scanUsb()))) {
            throw new Error('USB interface changed or became unavailable');
        }
        guard();
    };
    await check();
    const mpremote = getVenvToolPath(getVenvPythonPathFolder(), 'mpremote');
    const stdout = await new Promise((resolve, reject) => {
        // resume avoids mpremote's implicit soft reset. Raw REPL still
        // interrupts running code: only use after idle-board consent.
        execFile(mpremote, ['connect', port, 'resume', 'exec', PROBE],
            { timeout: 15000, maxBuffer: 128 * 1024, windowsHide: true }, (error, out) => {
                if (error) reject(new Error('Runtime probe failed or timed out'));
                else resolve(out);
            });
    });
    await check();
    return parseRuntime(stdout);
}
module.exports = { parseRuntime, runtimeMatchesBoard, verifyRuntime, probeRuntime, PROBE };
