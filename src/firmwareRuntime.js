'use strict';
const crypto = require('crypto');
const path = require('path');
const { execFile } = require('./environmentUse');
const { getVenvPythonPathFolder, getVenvToolPath, getVenvPythonPath } = require('./commonFxn');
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

function parseRuntime(stdout, { allowVirtualUid = false } = {}) {
    const lines = String(stdout).split(/\r?\n/).filter(line => line.startsWith('MPS_FW_ID='));
    if (lines.length !== 1) throw new Error('Missing or ambiguous runtime identity');
    const value = JSON.parse(lines[0].slice('MPS_FW_ID='.length));
    if (value.implementation !== 'micropython' || !/^(?:[a-f0-9]{2}){4,64}$/i.test(value.uid || '') ||
        (!allowVirtualUid && /^0+$/.test(value.uid)) || !Array.isArray(value.version) || value.version.length !== 3 ||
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
        // Official RPI_PICO2 firmware identifies itself as "Raspberry Pi Pico2
        // with RP2350"; older builds can include a space. Recognise that exact
        // model alias without accepting a different wireless model or chip.
        const match = /^raspberry pi (pico(?: 2)?(?: w)?|pico2) with (rp2040|rp2350)\b/.exec(machine);
        const model = match?.[1] === 'pico2' ? 'pico 2' : match?.[1];
        return Boolean(match && model === pico[board][0] && match[2] === pico[board][1]);
    }
    const arm = {'mps2-an385':'cortex-m3','mps2-an386':'cortex-m4','mps2-an500':'cortex-m7'};
    if (arm[board]) return machine === board + ' with ' + arm[board];
    if (['esp32','esp32s2','esp32s3','esp32c3','esp32c6'].includes(board)) {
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

// ESP32 native USB/JTAG needs the same passive modem-line and raw REPL
// synchronization as Studio's existing serial backend. Do not fall back to
// a reset, a bootloader write, another COM port, or an unverified backup.
function firmwareReadError(error, stderr, direct, kind) {
    const label = kind === 'backup' ? 'Filesystem backup' : 'Runtime probe';
    const codes = {
        MPS_FW_PORT_BUSY: 'USB port is busy or unavailable. Close other serial tools and check the selected port.',
        MPS_FW_RAW_ENTRY: 'MicroPython REPL did not answer. Leave BOOT mode, stop the program, and reset the board normally if a shared debugger session was used.',
        MPS_FW_RAW_EXEC: 'MicroPython rejected the read or did not complete the raw REPL response.',
        MPS_FW_CLOSE: 'Serial cleanup failed. Reconnect the USB cable before retrying.',
        MPS_FW_SETUP: 'Firmware serial reader unavailable. Run Setup Environment.',
        MPS_FW_INVALID: 'Invalid firmware read request.'
    };
    if (error?.code === 'ENOENT') return new Error(label + ': environment tool missing. Run Setup Environment.');
    if (error?.killed || error?.signal || error?.code === 'ETIMEDOUT') return new Error(label + ': timed out. Check the board is running MicroPython and the correct USB port is selected.');
    if (direct) {
        // Never echo raw MCU stdout/stderr (backup bytes, paths, credentials).
        const lines = String(stderr || '').split(/\r?\n/);
        const code = Object.keys(codes).find(key => lines.includes(key));
        if (code) return new Error(label + ': ' + codes[code]);
    }
    return new Error(label + ': read failed. Check the USB port and that MicroPython is running.');
}
async function runFirmwareRead(port, code, kind, direct = false) {
    if (!['runtime','backup'].includes(kind)) throw new Error('Invalid firmware read kind');
    const folder = getVenvPythonPathFolder();
    const file = direct ? getVenvPythonPath(folder) : getVenvToolPath(folder, 'mpremote');
    const args = direct ? [path.join(__dirname,'firmware_probe.py'), port, kind, code]
        : ['connect',port,'resume','exec',code];
    return new Promise((resolve,reject) => {
        execFile(file,args,{timeout:direct?(kind==='backup'?210000:45000):(kind==='backup'?180000:15000),
            maxBuffer:kind==='backup'?16*1024*1024:128*1024,windowsHide:true},
        (error,out,stderr) => {
            if(error) reject(firmwareReadError(error,stderr,direct,kind));
            else if (direct && String(stderr || '').trim()) reject(firmwareReadError({},stderr,direct,kind));
            else resolve(out);
        });
    });
}
async function probeRuntime(port, expectedUsb, guard = () => {}, direct = false) {
    const check = async () => {
        guard();
        if (!expectedUsb || !sameUsbIdentity(expectedUsb, usbIdentity(port, await scanUsb()))) {
            throw new Error('USB interface changed or became unavailable');
        }
        guard();
    };
    await check();
    const stdout = await runFirmwareRead(port, PROBE, 'runtime', direct);
    await check();
    return parseRuntime(stdout);
}
module.exports = { parseRuntime, runtimeMatchesBoard, verifyRuntime, probeRuntime, runFirmwareRead, PROBE };
