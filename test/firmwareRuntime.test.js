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
