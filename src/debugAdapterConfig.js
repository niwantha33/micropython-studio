'use strict';

// The REPL and debugger may be separate CDC interfaces of the same board.
// Never infer that one is the other from VID:PID, COM ordering, or serial number.
const path = require('path');
const vscode = require('vscode');
const crypto = require('crypto');
const { scanUsb } = require('./firmwareIdentity');
const { getConfigValue, updateCfgComponent } = require('./commonFxn');
const { findProjectRoot } = require('./refreshSettings');
const { isSavedUsbPort, samePort, normalizeSerialPort } = require('./devicePortSelection');
const { validateManualPort } = require('./serialAdapterPicker');

const DEBUG_SECTION = 'debug';
const DEBUG_PORT_KEY = 'adapter_port';

// A C3 project selection is a hint, not proof of firmware capabilities.
// Never silently route the single native USB debug transport to another COM.
function isEsp32C3Board(value) {
    return /(?:^|[^a-z0-9])esp32[-_\s]*c3(?:$|[^a-z0-9])/i.test(String(value || '')) ||
        /^ESP32_GENERIC_C3$/i.test(String(value || '').trim());
}

async function confirmDedicatedTransport(configPath, replPort, options = {}) {
    const board = await getConfigValue(configPath, 'device', 'mcu');
    if (!isEsp32C3Board(board)) return true;
    const showWarning = options.showWarningMessage || vscode.window.showWarningMessage;
    const choice = await showWarning(
        'ESP32-C3 normally uses one native USB serial interface (' + replPort + '). ' +
        'A saved second COM port does not establish a dedicated debugger. ' +
        'For a verified shared-serial candidate, close the current connection and use Connect Shared Serial Debugger (Experimental). ' +
        'Diagnostic-only firmware is not sufficient proof of shared-serial support. Continue only if you have a separately verified dedicated debug adapter.',
        { modal: true }, 'Use Verified Dedicated Adapter');
    return choice === 'Use Verified Dedicated Adapter';
}

function validateDebugPort(value, replPort) {
    const port = typeof value === 'string' ? value.trim() : '';
    if (!isSavedUsbPort(port) || validateManualPort(port) !== null || port.length > 256 ||
        /[\x00-\x1f\x7f]/.test(port) || /^tcp:/i.test(port)) {
        return 'Enter a dedicated serial debug adapter port (e.g. COM13 or /dev/ttyACM1).';
    }
    if (samePort(port, replPort)) {
        return 'This is the REPL/upload port. Select the OTHER, dedicated debug CDC port.';
    }
    return null;
}

/**
 * Only suggest (never auto-select) a possible second CDC when the same
 * physical board exposes two ports with a reliable, non-empty serial and
 * a matching VID:PID. Shared VID:PID alone is not sufficient evidence.
 */
function findPotentialDebugPorts(replPort, devices) {
    if (!Array.isArray(devices)) return [];
    const repl = devices.find(device => samePort(device?.port, replPort));
    if (!repl || !(repl.serial_number || repl.serial) || (repl.serial_number || repl.serial) === 'None' ||
        !repl.vidpid || repl.vidpid === '0000:0000') return [];
    return devices.filter(device => device && !samePort(device.port, replPort) &&
        !validateDebugPort(device.port, replPort) &&
        (device.serial_number || device.serial) === (repl.serial_number || repl.serial) && device.vidpid === repl.vidpid && classifyAdapter(device)==='usb');
}

async function findDebugConfigPath(folder) {
    const startDir = folder?.uri?.fsPath ||
        vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath;
    if (!startDir) return null;
    const root = await findProjectRoot(startDir);
    return root ? path.join(root, 'device.cfg') : null;
}

// Only passive inventory: no port is opened during discovery. USB identity
// is not proof that an interface speaks the MicroPython debug protocol.
function classifyAdapter(device) {
    if(!device)return 'missing';
    const info=[device.desc,device.hwid,device.interface].join(' ');
    if(/\bbluetooth\b|BTHENUM|BTHMODEM|\bcom0com\b|\bvirtual serial\b|\bvirtual com port pair\b/i.test(info))return 'excluded';
    const vidpid=String(device.vidpid||'').toUpperCase();
    if(!/^[0-9A-F]{4}:[0-9A-F]{4}$/.test(vidpid)||vidpid.startsWith('0000:')||vidpid.endsWith(':0000'))return 'unverified';
    return 'usb';
}
function adapterFingerprint(device) {
    if(classifyAdapter(device)!=='usb')return '';
    const serial=String(device.serial_number||device.serial||'').trim();
    if(!serial||/^none$|^0+$/i.test(serial))return '';
    return crypto.createHash('sha256').update(JSON.stringify([
        normalizeSerialPort(device.port),String(device.vidpid).toUpperCase(),serial,
        device.location||'',device.interface||''
    ])).digest('hex');
}
async function discoverDebugAdapters() {
    try {return {available:true,devices:await scanUsb()};}
    catch (_) {return {available:false,devices:[]};}
}
async function chooseDebugAdapter(configPath, replPort, options = {}) {
    if (!configPath) throw new Error('Open a MicroPython project containing device.cfg first.');
    if (validateDebugPort(replPort, '')) throw new Error('Select a USB REPL/upload port before configuring debugging.');
    if (!await confirmDedicatedTransport(configPath, replPort, options)) return null;
    const primarySaved = (await getConfigValue(configPath, DEBUG_SECTION, DEBUG_PORT_KEY) || '').trim();
    const saved = primarySaved || (await getConfigValue(configPath, DEBUG_SECTION, 'port') || '').trim();
    const pinned = (await getConfigValue(configPath, DEBUG_SECTION, 'adapter_fingerprint') || '').trim();
    const requested = normalizeSerialPort(options.requestedPort || '');
    const inventory = Array.isArray(options.devices)?
        {available:options.inventoryAvailable!==false,devices:options.devices}:await discoverDebugAdapters();
    const seen = new Set();
    const detected = inventory.devices.filter(d=>{
        if(!d||validateDebugPort(d.port,replPort))return false;
        const key=normalizeSerialPort(d.port).toLowerCase();
        if(seen.has(key))return false;
        seen.add(key);
        return true;
    });
    const lookup=port=>detected.find(d=>samePort(d.port,port));
    const savedDevice=lookup(saved);
    const savedValid=!!saved&&!validateDebugPort(saved,replPort);
    const showWarning=options.showWarningMessage||vscode.window.showWarningMessage;
    async function accept(port,explicit=false) {
        port=normalizeSerialPort(port);
        const error=validateDebugPort(port,replPort);
        if(error)throw new Error(error);
        const device=lookup(port),kind=classifyAdapter(device),fingerprint=adapterFingerprint(device);
        if(kind==='excluded')throw new Error('Bluetooth/virtual serial port is not a supported dedicated debugger adapter.');
        if(inventory.available&&!device)throw new Error('Debug adapter is not currently detected. Connect it and refresh the adapter picker.');
        if(kind!=='usb'||!fingerprint){
            const answer=await showWarning('Physical USB identity for '+port+' is unverified. Continue only with a known separate wired debugger adapter. No automatic port substitution will occur.',
                {modal:true},'Use Unverified Adapter');
            if(answer!=='Use Unverified Adapter')return null;
        }else if(explicit||!samePort(port,saved)||pinned!==fingerprint){
            const answer=await showWarning('Confirm '+port+' is the dedicated debugger interface, separate from REPL '+replPort+'. '+(pinned&&samePort(port,saved)&&pinned!==fingerprint?'The saved USB identity has changed. ':'')+
                'USB detection does not prove debugger firmware compatibility.',{modal:true},'Confirm Debug Adapter');
            if(answer!=='Confirm Debug Adapter')return null;
        }
        // Write fingerprint before port: an interrupted config update cannot
        // silently bless the previous COM with a different fingerprint.
        if(pinned!==fingerprint)await updateCfgComponent(configPath,DEBUG_SECTION,'adapter_fingerprint',fingerprint);
        if(port!==primarySaved)await updateCfgComponent(configPath,DEBUG_SECTION,DEBUG_PORT_KEY,port);
        return port;
    }
    if(requested)return accept(requested,true);
    if(savedValid&&!options.force&&savedDevice&&adapterFingerprint(savedDevice)&&adapterFingerprint(savedDevice)===pinned)
        return accept(saved);
    const items=detected.filter(d=>classifyAdapter(d)!=='excluded').map(d=>({
        label:'$(debug-alt) '+normalizeSerialPort(d.port),
        description:classifyAdapter(d)==='usb'?'USB candidate — confirm debugger CDC':'Unverified serial adapter — manual confirmation required',
        detail:[d.desc,d.interface,d.vidpid].filter(Boolean).join(' | '),
        port:normalizeSerialPort(d.port)
    }));
    if(savedValid&&!savedDevice)items.unshift({label:'$(warning) '+saved,
        description:inventory.available?'Saved adapter missing — reconnect first':'Discovery unavailable — manual confirmation required',
        port:saved});
    items.push({label:'$(edit) Enter adapter port manually…',manual:true});
    const pick=await (options.showQuickPick||vscode.window.showQuickPick)(items,{
        title:'MicroPython Studio — Configure Debug Adapter',
        placeHolder:'REPL '+replPort+' is reserved. Select the separate debug CDC port.',
        ignoreFocusOut:true
    });
    if(!pick)return null;
    let selected=pick.port;
    if(pick.manual)selected=await (options.showInputBox||vscode.window.showInputBox)({
        title:'Dedicated MicroPython Debug Adapter',prompt:'Enter the debug CDC port (NOT the REPL port '+replPort+')',
        value:savedValid?saved:'',placeHolder:process.platform==='win32'?'COM13':'/dev/ttyACM1',
        ignoreFocusOut:true,validateInput:value=>validateDebugPort(value,replPort)
    });
    return selected?accept(selected):null;
}

module.exports = {
    chooseDebugAdapter, findDebugConfigPath, findPotentialDebugPorts, validateDebugPort,
    DEBUG_SECTION, DEBUG_PORT_KEY, isEsp32C3Board, classifyAdapter, adapterFingerprint, discoverDebugAdapters
};
