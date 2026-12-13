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

suite('REG-04A/B connected full MCU backup',()=>{
    const { readSnapshot, request, backupConnectedMcu, CHUNK, PAGE } = require('../src/fullMcuBackup');
    const { readRecord, createVerifiedBackup } = require('../src/firmwareBackup');
    const { PROBE } = require('../src/firmwareRuntime');
    const guard=()=>{};
    const bytes=Buffer.alloc(CHUNK+23,0x80);
    const dirs={'/':[['boot.py','F',0],['lib','D',0]],'/lib':[['binary.mpy','F',bytes.length]]};
    function fixture(op,remote,offset){
        if(op==='list') return [dirs[remote].length,dirs[remote].slice(offset,offset+PAGE)];
        const data=remote==='/boot.py'?Buffer.alloc(0):bytes;
        return [data.length,data.subarray(offset,offset+CHUNK).toString('hex')];
    }
    test('standalone commands are contributed and registered through the recovery session',()=>{
        const pkg=require('../package.json');
        const ui=fs.readFileSync(path.join(__dirname,'../src/fileRecovery.js'),'utf8');
        for(const id of ['backupMcuFilesystem','openMcuFilesystemBackups']){
            assert.ok(pkg.contributes.commands.some(c=>c.command==='micropython-ide.'+id));
            assert.ok(ui.includes("registerCommand('micropython-ide."+id+"'"));
        }
        assert.ok(ui.includes("run(session, 'Full MCU filesystem backup'"));
        assert.ok(ui.includes('token.isCancellationRequested'));
    });
    test('bounded reads retain nested binary data, directories and zero-byte files',async()=>{
        const calls=[];
        const entries=await readSnapshot(async (...args)=>{calls.push(args);return fixture(...args);},guard);
        assert.strictEqual(entries.length,3);
        assert.strictEqual(entries[0].size,0);
        assert.strictEqual(entries[1].type,'directory');
        assert.deepStrictEqual(Buffer.from(entries[2].data,'base64'),bytes);
        assert.ok(calls.some(c=>c[0]==='read'&&c[2]===CHUNK));
        assert.strictEqual(entries[2].sha256,hash(bytes));
    });
    test('directory pagination does not omit entries',async()=>{
        const names=Array.from({length:PAGE+1},(_,i)=>['f'+i.toString().padStart(2,'0'),'F',0]);
        const entries=await readSnapshot(async (op,_remote,offset)=>
            op==='list'?[names.length,names.slice(offset,offset+PAGE)]:[0,''],guard);
        assert.strictEqual(entries.length,PAGE+1);
    });
    test('unsafe names, changed sizes, incomplete chunks and limit violations fail closed',async()=>{
        await assert.rejects(readSnapshot(async()=>[1,[['../x','F',0]]],guard),/Invalid MCU entry|Unsupported/);
        await assert.rejects(readSnapshot(async()=>[1,[['x','F',4194305]]],guard),/4 MiB/);
        await assert.rejects(readSnapshot(async(op)=>op==='list'?[1,[['x','F',2]]]:[2,'01'],guard),/incomplete/);
        await assert.rejects(readSnapshot(async(op)=>op==='list'?[1,[['x','F',0]]]:[1,''],guard),/changed/);
        await assert.rejects(readSnapshot(async(op,_p,offset)=>op==='list'?
            [offset?PAGE+2:PAGE+1,Array.from({length:PAGE},(_,i)=>['f'+i,'F',0])]:[0,''],guard),/Directory changed/);
    });
    test('request validates same MCU and never uses a write operation',async()=>{
        const fake={runCodeSilently:async code=>{
            assert.ok(code.includes('with open(p,"rb")'));
            assert.ok(!/os\.(remove|rename|mkdir)|machine\.reset|open\(p,"wb"\)/.test(code));
            const tag=code.match(/MPS_SNAPSHOT_[0-9a-f]+=/)[0];
            return {stdout:tag+JSON.stringify(['ffffffff',[0,'']])};
        }};
        await assert.rejects(request(fake,'read','/a',0,deviceId,guard),/Different physical MCU/);
    });
    test('same-board two-pass readback creates private checksum manifest with no raw UID',async()=>{
        const root=fs.mkdtempSync(path.join(os.tmpdir(),'mps-full-backup-'));
        let passes=0;
        const runtime={implementation:'micropython',version:[1,30,0],machine:'ESP32C3 module with ESP32C3',release:'1.30.0',uid,debug_present:false};
        const connection={runCodeSilently:async code=>{
            if(code===PROBE)return {stdout:'MPS_FW_ID='+JSON.stringify(runtime)};
            const tag=code.match(/MPS_SNAPSHOT_[0-9a-f]+=/)[0];
            const remote=JSON.parse(code.match(/ p=(.*)\n/)[1]);
            const offset=Number(code.match(/ offset=(\d+)/)[1]);
            const op=code.includes('names=[]')?'list':'read';
            if(op==='list'&&remote==='/'&&offset===0)passes++;
            return {stdout:tag+JSON.stringify([uid,fixture(op,remote,offset)])};
        }};
        try{
            const backup=await backupConnectedMcu({connection,root,guard});
            assert.strictEqual(passes,2);
            const saved=await readRecord(backup.file);
            assert.strictEqual(saved.board,'esp32c3');
            assert.strictEqual(saved.deviceId,deviceId);
            assert.strictEqual(saved.intent.kind,'manual-filesystem-backup');
            assert.ok(!fs.readFileSync(backup.file,'utf8').includes(uid));
            assert.strictEqual(saved.entries[2].sha256,hash(bytes));
        }finally{fs.rmSync(root,{recursive:true,force:true});}
    });
    test('changing snapshot and cancellation never produce a completed backup',async()=>{
        const root=fs.mkdtempSync(path.join(os.tmpdir(),'mps-full-backup-'));
        try{
            let reads=0;
            const before={deviceId};
            await assert.rejects(createVerifiedBackup({root,before,board:'esp32c3',intent:{kind:'manual'},guard,
                readSnapshot:async()=>++reads===1?example():[]}),/changed during backup/);
            assert.deepStrictEqual(fs.readdirSync(root),[]);
            let cancelled=false;
            await assert.rejects(createVerifiedBackup({root,before,board:'esp32c3',intent:{kind:'manual'},
                guard:()=>{if(cancelled)throw Error('Backup cancelled');},
                readSnapshot:async()=>{cancelled=true;return example();}}),/cancelled/);
            assert.deepStrictEqual(fs.readdirSync(root),[]);
        }finally{fs.rmSync(root,{recursive:true,force:true});}
    });
});

suite('REG-04C verified backup browser',()=>{
    const { listBackups,loadBackup,compareBackups,previewPair,textContent }=require('../src/backupBrowserCore');
    function seal(entries,extras={}){
        const value={schema:1,board:'esp32c3',deviceId,createdAt:'2026-12-13T00:00:00Z',...extras,
            entries,snapshotSha256:hash(JSON.stringify(entries))};
        value.recordSha256=hash(JSON.stringify(value));
        return value;
    }
    function file(name,bytes){
        return {type:'file',path:name,size:bytes.length,sha256:hash(bytes),data:bytes.toString('base64')};
    }
    function store(root,id,value){
        const folder=path.join(root,id);
        fs.mkdirSync(folder);
        fs.writeFileSync(path.join(folder,'backup.json'),JSON.stringify(value));
    }
    test('inventory verifies manifests and excludes partial, corrupt and foreign folders',async()=>{
        const root=fs.mkdtempSync(path.join(os.tmpdir(),'mps-browser-'));
        try{
            const good=seal([file('/a.py',Buffer.from('pass'))]);
            store(root,'fw-good01',good);
            const tampered={...good,board:'esp32s3'};
            store(root,'fw-bad001',tampered);
            fs.mkdirSync(path.join(root,'fw-temp01'));
            fs.writeFileSync(path.join(root,'fw-temp01','backup.pending'),'partial');
            store(root,'not-a-snapshot',good);
            const result=await listBackups(root);
            assert.strictEqual(result.invalid,1);
            assert.strictEqual(result.incomplete,1);
            assert.strictEqual(result.omitted,0);
            assert.strictEqual(result.records.length,1);
            assert.strictEqual(result.records[0].id,'fw-good01');
            assert.strictEqual(result.records[0].files,1);
            assert.strictEqual(result.records[0].bytes,4);
            assert.ok(!Object.hasOwn(result.records[0],'entries'));
            assert.deepStrictEqual(await loadBackup(root,'fw-good01',good.recordSha256),good);
            await assert.rejects(loadBackup(root,'../escape'),/identifier/);
            await assert.rejects(loadBackup(root,'fw-good01','a'.repeat(64)),/changed/);
            await assert.rejects(listBackups(root,()=>{throw Error('cancelled');}),/cancelled/);
        }finally{fs.rmSync(root,{recursive:true,force:true});}
    });
    test('compare same-board snapshots and report all four statuses',()=>{
        const before=seal([file('/change.py',Buffer.from('old')),file('/remove.py',Buffer.from('gone')),
            file('/same.mpy',Buffer.from([0,255]))]);
        const after=seal([file('/change.py',Buffer.from('new')),file('/add.py',Buffer.from('')),
            file('/same.mpy',Buffer.from([0,255]))]);
        const result=compareBackups(before,after);
        assert.deepStrictEqual(result.counts,{added:1,removed:1,changed:1,unchanged:1});
        const row=name=>result.rows.find(r=>r.path===name);
        assert.deepStrictEqual(previewPair(row('/change.py')),{kind:'text',left:'old',right:'new'});
        assert.deepStrictEqual(previewPair(row('/add.py')),{kind:'text',left:'',right:''});
        assert.strictEqual(previewPair(row('/remove.py')).right,'');
        assert.strictEqual(previewPair(row('/same.mpy')).kind,'metadata');
        assert.throws(()=>compareBackups(before,seal(after.entries,{deviceId:'b'.repeat(64)})),/same MCU/);
        assert.throws(()=>compareBackups(before,seal(after.entries,{board:'esp32s3'})),/same MCU/);
    });
    test('binary, oversized and directory entries use metadata rather than text conversion',()=>{
        for(const entry of [file('/binary.mpy',Buffer.from([0xff])),file('/large.txt',Buffer.alloc(131073,65)),
            {type:'directory',path:'/lib'}]){
            assert.strictEqual(textContent(entry),null);
            const result=previewPair({before:entry,after:null});
            assert.strictEqual(result.kind,'metadata');
            assert.strictEqual(result.right,'Not present in this snapshot');
        }
        assert.strictEqual(textContent(file('/empty.py',Buffer.alloc(0))),'');
        assert.strictEqual(textContent(file('/utf8.py',Buffer.from('hello π'))),'hello π');
    });
    test('browser is offline, read-only and registered in Device Files',()=>{
        const pkg=require('../package.json');
        const ui=fs.readFileSync(path.join(__dirname,'../src/backupBrowser.js'),'utf8');
        const recovery=fs.readFileSync(path.join(__dirname,'../src/fileRecovery.js'),'utf8');
        const command='micropython-ide.browseMcuFilesystemBackups';
        assert.ok(pkg.contributes.commands.some(c=>c.command===command));
        assert.ok(pkg.contributes.menus['view/title'].some(c=>c.command===command&&c.when==='view == micropython-ide-device-files'));
        assert.ok(recovery.includes("require('./backupBrowser').registerBackupBrowser(context)"));
        assert.ok(ui.includes('registerTextDocumentContentProvider'));
        assert.ok(ui.includes("'vscode.diff'"));
        assert.ok(!/runCodeSilently|writeFile|flashFirmware|execFile|writeRemote/.test(ui));
    });
});
