'use strict';
const assert = require('assert');
const { parseRuntime, runtimeMatchesBoard, verifyRuntime } = require('../src/firmwareRuntime');
function runtime(changes = {}) {
    return parseRuntime('MPS_FW_ID=' + JSON.stringify({
        implementation: 'micropython', uid: '0123456789abcdef',
        machine: 'Raspberry Pi Pico 2 W with RP2350', version: [1, 27, 0], release: '1.27.0',
        debug_present: false, pump_protocol: null, pump_build: null, scope_api: false, ...changes
    }));
}
suite('Firmware runtime verification', () => {
    test('firmware operation lease rejects competing owners and stale release', () => {
        const { acquireFirmwareOperation } = require('../src/firmwareOperation');
        const release = acquireFirmwareOperation();
        assert.ok(release);
        try { assert.strictEqual(acquireFirmwareOperation(), null); }
        finally { release(); }
        const next = acquireFirmwareOperation();
        assert.ok(next);
        try { release(); assert.strictEqual(acquireFirmwareOperation(), null); }
        finally { next(); }
    });
    test('ESP reads use reset-free serial reader; errors redact device data and recheck identity', async () => {
        const fs=require('fs'),path=require('path'),vm=require('vm');
        const filename=path.join(__dirname,'../src/firmwareRuntime.js');
        const module={exports:{}};
        const usb={port:'COM29',serial:'fixture',vidpid:'303A:1001',location:'fixture'};
        let calls=[],failure=null,stderr='',inventory=usb,guards=0;
        vm.runInNewContext(fs.readFileSync(filename,'utf8'),{
            module,exports:module.exports,__dirname:path.dirname(filename),Buffer,
            require(name){
                if(name==='./environmentUse')return {execFile(file,args,options,done){
                    calls.push({file,args,options});
                    done(failure,'MPS_FW_ID='+JSON.stringify({
                        implementation:'micropython',uid:'0123456789abcdef',
                        machine:'ESP32C3 module with ESP32C3',version:[1,30,0],release:'preview',
                        debug_present:true}),stderr);
                }};
                if(name==='./commonFxn')return {getVenvPythonPathFolder:()=>'/venv',
                    getVenvPythonPath:()=>'/venv/python',getVenvToolPath:()=>'/venv/mpremote'};
                if(name==='./firmwareIdentity')return {scanUsb:async()=>[inventory],
                    usbIdentity:(_port,rows)=>rows[0],sameUsbIdentity:(a,b)=>a===b};
                return require(name);
            }
        });
        const api=module.exports;
        assert.strictEqual((await api.probeRuntime('COM29',usb,()=>guards++,true)).machine,'ESP32C3 module with ESP32C3');
        assert.strictEqual(guards,4);
        assert.strictEqual(calls[0].file,'/venv/python');
        assert.strictEqual(path.basename(calls[0].args[0]),'firmware_probe.py');
        assert.deepStrictEqual(Array.from(calls[0].args.slice(1,3)),['COM29','runtime']);
        await api.runFirmwareRead('COM29','backup source','backup',true);
        assert.strictEqual(calls[1].args[2],'backup');
        assert.strictEqual(calls[1].options.maxBuffer,16*1024*1024);
        await api.probeRuntime('COM29',usb);
        assert.strictEqual(calls[2].file,'/venv/mpremote');
        assert.deepStrictEqual(Array.from(calls[2].args.slice(0,4)),['connect','COM29','resume','exec']);
        failure={code:1};stderr='private device data\nMPS_FW_RAW_ENTRY\n';
        await assert.rejects(api.probeRuntime('COM29',usb,()=>{},true),error=>
            /REPL did not answer/.test(error.message)&&!error.message.includes('private device data'));
        failure={code:'ENOENT'};stderr='';
        await assert.rejects(api.probeRuntime('COM29',usb,()=>{},true),/Setup Environment/);
        failure={killed:true};
        await assert.rejects(api.probeRuntime('COM29',usb,()=>{},true),/timed out/);
        failure=null;inventory={...usb};
        const before=calls.length;
        await assert.rejects(api.probeRuntime('COM29',usb,()=>{},true),/USB interface changed/);
        assert.strictEqual(calls.length,before);
    });
    test('parse requires exactly one valid MicroPython identity and hashes MCU UID', () => {
        const result = runtime();
        assert.strictEqual(result.deviceId.length, 64);
        assert.ok(!('uid' in result));
        assert.throws(() => runtime({uid: '00000000'}));
        assert.throws(() => runtime({implementation: 'circuitpython'}));
        assert.throws(() => parseRuntime('unrelated output'));
        assert.throws(() => parseRuntime('MPS_FW_ID={}\nMPS_FW_ID={}'));
    });
    test('same family wrong wireless model is rejected', () => {
        const observed = runtime();
        assert.ok(runtimeMatchesBoard(observed, 'RPI_PICO2_W'));
        assert.ok(!runtimeMatchesBoard(observed, 'RPI_PICO2'));
        assert.ok(!runtimeMatchesBoard(observed, 'RPI_PICO_W'));
        assert.ok(runtimeMatchesBoard(runtime({machine:'ESP32S3 module with ESP32S3'}), 'esp32s3'));
        assert.ok(!runtimeMatchesBoard(runtime({machine:'ESP32S3 module with ESP32S3'}), 'esp32'));
    });
    test('native ESP32-C6 identity matches only the C6 family', () => {
        const observed = runtime({machine:'ESP32C6 module with ESP32-C6'});
        assert.ok(runtimeMatchesBoard(observed, 'esp32c6'));
        for (const id of ['esp32','esp32s2','esp32s3','esp32c3']) {
            assert.ok(!runtimeMatchesBoard(observed, id), id);
            assert.ok(!runtimeMatchesBoard(runtime({machine:'ESP32C3 module with ESP32-C3'}), 'esp32c6'));
        }
    });
    test('official Pico2 runtime alias matches only the non-wireless RP2350 board', () => {
        for (const machine of ['Raspberry Pi Pico2 with RP2350', 'Raspberry Pi Pico 2 with RP2350']) {
            const observed = runtime({machine});
            assert.ok(runtimeMatchesBoard(observed, 'RPI_PICO2'));
            for (const board of ['RPI_PICO','RPI_PICO_W','RPI_PICO2_W','esp32c3']) {
                assert.ok(!runtimeMatchesBoard(observed, board), board);
            }
        }
        for (const machine of ['Raspberry Pi Pico2 with RP2040','Raspberry Pi Pico20 with RP2350',
            'Raspberry Pi Pico 2 W with RP2350','Other Pico2 with RP2350']) {
            assert.ok(!runtimeMatchesBoard(runtime({machine}), 'RPI_PICO2'), machine);
        }
    });
    test('same MCU and version observed is not exact image verification', () => {
        const before = runtime();
        const receipt = verifyRuntime({before, after: runtime(), board: 'RPI_PICO2_W', channel: 'standard', version: '1.27.0'});
        assert.strictEqual(receipt.sameMcuObserved, true);
        assert.strictEqual(receipt.exactImageVerified, false);
        assert.strictEqual(receipt.channelObservation, 'NO DEBUG MARKERS OBSERVED');
        assert.throws(() => verifyRuntime({before, after:runtime({uid:'0123456789abcdef01'}), board:'RPI_PICO2_W'}));
        assert.throws(() => verifyRuntime({before, after:runtime(), board:'RPI_PICO2_W', version:'1.25.0'}));
    });
    test('debug channel needs observed protocol and exact pump build', () => {
        const after = runtime({debug_present:true, pump_protocol:5, pump_build:'2026-10-07-rta-viewer-v5',scope_api:true});
        const options = {after,board:'RPI_PICO2_W',channel:'debug',protocol:5,pumpBuild:'2026-10-07-rta-viewer-v5'};
        const receipt = verifyRuntime(options);
        assert.strictEqual(receipt.channelObservation,'DEBUG PROTOCOL OBSERVED');
        assert.strictEqual(receipt.sameMcuObserved,false);
        assert.strictEqual(receipt.exactImageVerified,false);
        assert.throws(() => verifyRuntime({...options,protocol:6}));
        assert.throws(() => verifyRuntime({...options,pumpBuild:'wrong'}));
        assert.throws(() => verifyRuntime({...options,after:runtime()}));
        assert.throws(() => verifyRuntime({...options,channel:'standard'}));
    });
});
