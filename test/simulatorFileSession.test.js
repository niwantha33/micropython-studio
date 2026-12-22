'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const virtualFiles = require('../src/simulatorFileSession');
const { sameScope } = require('../src/fileSyncCore');
const { assertTransferReady } = require('../src/fileRecovery');
const { assertProtectedTarget } = require('../src/protectedFileMutation');
const { uidDigest } = require('../src/firmwareBackup');
const { parseRuntime } = require('../src/firmwareRuntime');
const PORT = 'tcp:127.0.0.1:4444';
const flash = path.resolve('virtual-disk','flash.bin');

function connection(data = [4096, 100, 80, 'a'.repeat(64)]) {
    return { portName: PORT, isConnected: true, daemonProcess: {}, async runCodeSilently(code) {
        const tag = /MPS_VFS_[a-f0-9]{24}=/.exec(code)[0];
        return { stdout: tag + JSON.stringify(data), stderr: '' };
    }};
}

suite('Virtual filesystem ownership and isolation', () => {
    test('TCP must be owned and guest capacity must be verified before transfers', async () => {
        const owner = {};
        assert.equal(virtualFiles.transferPort(PORT), false);
        assert.equal(virtualFiles.transferPort('COM29'), true);
        assert.equal(virtualFiles.transferPort('ws:device'), false);
        const disk = virtualFiles.publish('esp32c3', flash, owner);
        try {
            assert.equal(virtualFiles.transferPort(PORT), false);
            assert.equal(virtualFiles.transferPort('tcp:192.168.0.1:4444'), false);
            assert.deepStrictEqual(await virtualFiles.probe(connection(), PORT), { sessionId: disk.sessionId, bytes: 409600, free: 327680 });
            const scope = virtualFiles.selection({ port: PORT, firmware: 'MicroPython', deviceRoot: '/' });
            assert.doesNotThrow(() => assertProtectedTarget(scope, PORT));
            assert.doesNotThrow(() => assertTransferReady(scope, connection(), { trusted:true, disposed:false, debugActive:false }));
            assert.throws(() => assertProtectedTarget(scope, 'COM29'));
            assert.throws(() => assertTransferReady(scope, {...connection(),portName:'COM29'}, { trusted:true, disposed:false, debugActive:false }));
            assert.throws(() => assertTransferReady(scope, {...connection(),isScriptRunning:true}, { trusted:true, disposed:false, debugActive:false }));
            assert.equal(virtualFiles.backupRoot({globalStorageUri:{fsPath:path.resolve('physical')}}, PORT,'firmware-backups'), path.join(path.dirname(flash),'firmware-backups'));
            virtualFiles.clear({});
            assert.equal(virtualFiles.transferPort(PORT), true);
        } finally { virtualFiles.clear(owner); }
        assert.equal(virtualFiles.transferPort(PORT), false);
    });
    test('restart invalidates the session, disk namespace survives restart and other disks differ', () => {
        const owner = {};
        const first = virtualFiles.publish('esp32', flash, owner);
        const scope = virtualFiles.selection({port:PORT,firmware:'MicroPython'});
        virtualFiles.clear(owner);
        const second = virtualFiles.publish('esp32',flash,owner);
        try {
            assert.equal(first.diskId,second.diskId);
            assert.notEqual(first.sessionId,second.sessionId);
            assert.equal(sameScope(scope,virtualFiles.selection({port:PORT,firmware:'MicroPython'})),false);
        } finally { virtualFiles.clear(owner); }
        const third=virtualFiles.publish('esp32c3',path.resolve('another','flash.bin'),owner);
        try { assert.notEqual(third.diskId,first.diskId); } finally { virtualFiles.clear(owner); }
    });
    test('unavailable or malformed guest filesystem fails closed, including stale probe', async () => {
        const owner={};
        assert.throws(()=>virtualFiles.publish('mps2-an385',flash,owner),/Invalid/);
        virtualFiles.publish('esp32c3',flash,owner);
        try {
            await assert.rejects(virtualFiles.probe(connection([4096,0,0,'a'.repeat(64)]),PORT),/capacity/);
            assert.equal(virtualFiles.transferPort(PORT),false);
            let done;
            const pending=virtualFiles.probe({...connection(),runCodeSilently:code=>new Promise(resolve=>{done=()=>resolve({stdout:/MPS_VFS_[a-f0-9]{24}=/.exec(code)[0]+JSON.stringify([4096,100,80,'a'.repeat(64)])});})},PORT);
            virtualFiles.clear(owner);
            done();
            await assert.rejects(pending,/changed/);
        } finally { virtualFiles.clear(owner); }
    });
    test('disconnect invalidates filesystem proof and rejects an in-flight probe until reverified', async () => {
        const owner = {};
        virtualFiles.publish('esp32c6', flash, owner);
        try {
            await virtualFiles.probe(connection(), PORT);
            assert.equal(virtualFiles.transferPort(PORT), true);
            virtualFiles.invalidate(PORT);
            assert.equal(virtualFiles.transferPort(PORT), false);
            let finish;
            const pending = virtualFiles.probe({...connection(), runCodeSilently: code => new Promise(resolve => {
                finish = () => resolve({stdout: /MPS_VFS_[a-f0-9]{24}=/.exec(code)[0] + JSON.stringify([4096,100,80,'a'.repeat(64)])});
            })}, PORT);
            virtualFiles.invalidate(PORT);
            finish();
            await assert.rejects(pending, /changed/);
            assert.equal(virtualFiles.transferPort(PORT), false);
            await virtualFiles.probe(connection(), PORT);
            assert.equal(virtualFiles.transferPort(PORT), true);
        } finally { virtualFiles.clear(owner); }
    });
    test('verified virtual snapshots isolate zero-UID guests from physical and other virtual disks', async () => {
        const { backupConnectedMcu } = require('../src/fullMcuBackup');
        const { planRestore } = require('../src/fullMcuRestore');
        const { createVerifiedBackup } = require('../src/firmwareBackup');
        const owner = {}, root = fs.mkdtempSync(path.join(os.tmpdir(),'mps-virtual-backups-'));
        const disk = virtualFiles.publish('esp32c3', path.join(root,'flash.bin'), owner);
        try {
            const uid='000000000000';
            const conn = { ...connection(), async runCodeSilently(code) {
                if (code.includes('MPS_FW_ID=')) return { stdout: 'MPS_FW_ID='+JSON.stringify({
                    implementation:'micropython',uid,machine:'ESP32-C3 module',version:[1,29,0],
                    release:'1.29.0',debug_present:false}), stderr:'' };
                const tag=/MPS_SNAPSHOT_[a-f0-9]{24}=/.exec(code)[0];
                return {stdout:tag+JSON.stringify([uid,[0,[]]]),stderr:''};
            }};
            const snapshot=await backupConnectedMcu({connection:conn,root,guard:()=>{}});
            assert.equal(snapshot.record.intent.virtualDisk,disk.diskId);
            assert.equal(snapshot.record.deviceId,uidDigest(uid,true));
            const other=await createVerifiedBackup({root,before:{deviceId:snapshot.record.deviceId},board:'esp32c3',
                intent:{kind:'test',virtualDisk:'different'},guard:()=>{},readSnapshot:async()=>[]});
            const physical=await createVerifiedBackup({root,before:{deviceId:snapshot.record.deviceId},board:'esp32c3',
                intent:{kind:'test'},guard:()=>{},readSnapshot:async()=>[]});
            assert.throws(()=>planRestore(snapshot.record,other.record),/original physical MCU/);
            assert.throws(()=>planRestore(snapshot.record,physical.record),/original physical MCU/);
            assert.equal(planRestore(snapshot.record,snapshot.record).operations.length,0);
        } finally { virtualFiles.clear(owner); fs.rmSync(root,{recursive:true,force:true}); }
    });
    test('Pico 2 snapshots recognise the pinned firmware label but reject mismatched guests', async () => {
        const { backupConnectedMcu } = require('../src/fullMcuBackup');
        const owner = {}, root = fs.mkdtempSync(path.join(os.tmpdir(),'mps-pico2-backups-'));
        const disk = virtualFiles.publish('rp2350',path.join(root,'flash.bin'),owner);
        const uid = '0000000000000000';
        let machine = 'Raspberry Pi Pico2 with RP2350';
        let reads = 0;
        const conn = {...connection(), async runCodeSilently(code) {
            if (code.includes('MPS_FW_ID=')) return {stdout:'MPS_FW_ID='+JSON.stringify({
                implementation:'micropython',uid,machine,version:[1,29,0],release:'1.29.0',debug_present:false
            }),stderr:''};
            reads++;
            const tag = /MPS_SNAPSHOT_[a-f0-9]{24}=/.exec(code)[0];
            return {stdout:tag+JSON.stringify([uid,[0,[]]]),stderr:''};
        }};
        try {
            await virtualFiles.probe(connection(),PORT);
            const snapshot = await backupConnectedMcu({connection:conn,root,guard:()=>{}});
            assert.equal(snapshot.record.board,'RPI_PICO2');
            assert.equal(snapshot.record.intent.virtualDisk,disk.diskId);
            assert.equal(reads,2,'Both complete snapshot reads are required');
            for (machine of ['Raspberry Pi Pico 2 W with RP2350','Raspberry Pi Pico with RP2040']) {
                await assert.rejects(backupConnectedMcu({connection:conn,root,guard:()=>{}}),/verified supported board/);
                assert.equal(reads,2,'Wrong runtime was read or backed up');
            }
        } finally { virtualFiles.clear(owner); fs.rmSync(root,{recursive:true,force:true}); }
    });
    test('physical UID validation remains strict', () => {
        const report='MPS_FW_ID='+JSON.stringify({implementation:'micropython',uid:'000000000000',machine:'ESP32C3 module',version:[1,29,0],release:'1.29.0',debug_present:false});
        assert.throws(()=>parseRuntime(report),/Invalid/);
        assert.throws(()=>uidDigest('000000000000'),/Invalid/);
        assert.equal(parseRuntime(report,{allowVirtualUid:true}).deviceId,uidDigest('000000000000',true));
    });
});
