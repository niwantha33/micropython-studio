'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseSnapshot, validateRecord, diffEntries, exportBackup } = require('../src/firmwareBackup');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const uid='0123456789abcdef';
const deviceId=hash(Buffer.from(uid,'hex'));
const stream=rows=>rows.map(row=>'MPS_BACKUP='+JSON.stringify(row)).join('\n');
function example() {
    return parseSnapshot(stream([['START',uid],['D','/lib'],['F','/lib/test.mpy',3],
        ['B','00ff80'],['E'],['F','/boot.py',0],['E'],['DONE',3,3,uid]]),deviceId);
}
function record(entries=example()) {
    const r={schema:1,board:'RPI_PICO_W',deviceId,entries,snapshotSha256:hash(JSON.stringify(entries))};
    r.recordSha256=hash(JSON.stringify(r));
    return r;
}
suite('Firmware backup and recovery',()=>{
    test('binary, empty files and nested directories are retained',()=>{
        const entries=example();
        assert.strictEqual(entries.length,3);
        assert.strictEqual(entries[1].sha256,hash(Buffer.from('00ff80','hex')));
        assert.strictEqual(entries[2].size,0);
        assert.doesNotThrow(()=>validateRecord(record(entries)));
    });
    test('wrong device, incomplete data and wrong counts fail closed',()=>{
        assert.throws(()=>parseSnapshot(stream([['START',uid],['DONE',0,0,'ffffffff']]),deviceId));
        assert.throws(()=>parseSnapshot(stream([['START',uid],['F','/a',2],['B','01'],['E'],['DONE',1,1,uid]]),deviceId));
        assert.throws(()=>parseSnapshot(stream([['START',uid]]),deviceId));
        assert.throws(()=>parseSnapshot(stream([['START',uid],['DONE',1,0,uid]]),deviceId));
    });
    test('unsafe paths and case collisions cannot reach host export',()=>{
        for(const name of ['/../x','/a/../../x','/CON.txt','/x\\y','/a.','/a:b']){
            assert.throws(()=>parseSnapshot(stream([['START',uid],['D',name],['DONE',1,0,uid]]),deviceId));
        }
        assert.throws(()=>parseSnapshot(stream([['START',uid],['D','/Lib'],['D','/lib'],['DONE',2,0,uid]]),deviceId));
        assert.throws(()=>parseSnapshot(stream([['START',uid],['D','/Lib'],['F','/lib/x',0],['E'],['DONE',2,0,uid]]),deviceId));
    });
    test('modified contents or board metadata invalidate the record',()=>{
        const a=record(); a.board='RPI_PICO2_W';
        assert.throws(()=>validateRecord(a));
        const b=record(); b.entries[1].data='AAAA';
        assert.throws(()=>validateRecord(b));
    });
    test('post-flash filesystem comparison detects deletion, addition and content change',()=>{
        const before=example();
        assert.strictEqual(diffEntries(before,example()).unchanged,true);
        const after=parseSnapshot(stream([['START',uid],['D','/lib'],['F','/lib/test.mpy',1],['B','01'],['E'],['D','/new'],['DONE',3,1,uid]]),deviceId);
        assert.deepStrictEqual(diffEntries(before,after),{missing:['/boot.py'],changed:['/lib/test.mpy'],added:['/new'],unchanged:false});
    });
    test('recovery export uses a new local folder and verifies binary content',async()=>{
        const root=fs.mkdtempSync(path.join(os.tmpdir(),'mps-fw-test-'));
        try{
            const a=await exportBackup(record(),root);
            const b=await exportBackup(record(),root);
            assert.notStrictEqual(a,b);
            assert.deepStrictEqual(fs.readFileSync(path.join(a,'lib','test.mpy')),Buffer.from('00ff80','hex'));
            assert.strictEqual(fs.statSync(path.join(a,'boot.py')).size,0);
        }finally{fs.rmSync(root,{recursive:true,force:true});}
    });
});
