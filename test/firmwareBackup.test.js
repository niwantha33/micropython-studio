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
        assert.ok(recovery.includes("require('./backupBrowser').registerBackupBrowser(context,"));
        assert.ok(ui.includes('registerTextDocumentContentProvider'));
        assert.ok(ui.includes("'vscode.diff'"));
        assert.ok(!/runCodeSilently|writeFile|flashFirmware|execFile|writeRemote/.test(ui));
    });
});

suite('REG-04D verified restore',()=>{
    const {planRestore,buildMutation,mutate,restoreConnectedMcu,CHUNK}=require('../src/fullMcuRestore');
    const {PROBE}=require('../src/firmwareRuntime');
    const guard=()=>{};
    const token='a'.repeat(24),tag='MPS_RESTORE_'+token+'=';
    const file=(name,value)=>{
        const bytes=Buffer.from(value);
        return {type:'file',path:name,size:bytes.length,sha256:hash(bytes),data:bytes.toString('base64')};
    };
    const dir=name=>({type:'directory',path:name});
    function seal(entries,extra={}){
        const value={schema:1,board:'esp32c3',deviceId,...extra,entries,snapshotSha256:hash(JSON.stringify(entries))};
        value.recordSha256=hash(JSON.stringify(value));
        return value;
    }
    test('selective restore includes parent directories and preserves unrelated entries',()=>{
        const source=seal([dir('/lib'),file('/lib/a.mpy',[0,255]),file('/lib/b.py','b'),file('/boot.py','boot')]);
        const current=seal([file('/extra.py','keep'),file('/boot.py','current')]);
        const plan=planRestore(source,current,['/lib/a.mpy']);
        assert.deepStrictEqual(plan.operations.map(x=>x.entry.path),['/lib','/lib/a.mpy']);
        assert.deepStrictEqual(plan.expected.map(x=>x.path),['/boot.py','/extra.py','/lib','/lib/a.mpy']);
        assert.strictEqual(plan.preserved,2);
        assert.strictEqual(plan.expected[0].sha256,hash(Buffer.from('current')));
        assert.strictEqual(planRestore(source,current,['/lib']).operations.length,3);
    });
    test('full restore skips identical entries and orders boot files after data',()=>{
        const source=seal([file('/boot.py','boot'),file('/main.py','main'),dir('/lib'),file('/lib/a.py','a'),file('/same','same')]);
        const current=seal([file('/extra','keep'),file('/same','same')]);
        const plan=planRestore(source,current);
        assert.deepStrictEqual(plan.operations.map(x=>x.entry.path),['/lib','/lib/a.py','/boot.py','/main.py']);
        assert.strictEqual(plan.preserved,1);
        assert.strictEqual(plan.expected.find(x=>x.path==='/extra').sha256,hash(Buffer.from('keep')));
        assert.strictEqual(planRestore(source,source).operations.length,0);
    });
    test('wrong identity, invalid selection, type conflict, case collision and staging artifacts block restore',()=>{
        const source=seal([dir('/lib'),file('/lib/a.py','a')]);
        for(const [current,pattern] of [
            [seal([],{deviceId:'b'.repeat(64)}),/original physical/],
            [seal([],{board:'esp32s3'}),/original physical/],
            [seal([file('/lib','x')]),/File\/directory conflict/],
            [seal([dir('/LIB')]),/Case-colliding/],
            [seal([file('/.mps-'+token+'.bak','x')]),/Unresolved MCU staging/]
        ]) assert.throws(()=>planRestore(source,current),pattern);
        assert.throws(()=>planRestore(source,seal([]),['/unknown']),/not in/);
        assert.throws(()=>planRestore(source,seal([]),[]),/Select/);
        assert.throws(()=>planRestore(source,seal([]),['/lib','/lib']),/distinct/);
    });
    test('mutation stages bounded binary data, checks same identity and baseline before replacing',()=>{
        const entry=file('/lib/a.mpy',[0,255]),prior=file('/lib/a.mpy','old');
        const stage=buildMutation('stage',entry,prior,token,deviceId,tag);
        assert.ok(stage.includes('digest(machine.unique_id())'));
        assert.ok(stage.includes(prior.sha256));
        assert.ok(stage.includes('with open(stage,"wb")'));
        assert.ok(!stage.includes('os.rename(p,old)'));
        const append=buildMutation('append',entry,prior,token,deviceId,tag,0,'00ff');
        assert.ok(append.includes('binascii.unhexlify("00ff")'));
        assert.ok(append.includes('with open(stage,"ab")'));
        const commit=buildMutation('commit',entry,prior,token,deviceId,tag);
        assert.ok(commit.indexOf('stage digest')<commit.indexOf('os.rename(p,old)'));
        assert.ok(commit.indexOf('os.rename(stage,p)')<commit.indexOf('final digest'));
        assert.ok(commit.indexOf('final digest')<commit.indexOf('os.remove(old)'));
        assert.throws(()=>buildMutation('append',entry,prior,token,deviceId,tag,1,'00ff'),/Invalid/);
        assert.throws(()=>buildMutation('append',entry,prior,token,deviceId,tag,0,'00'.repeat(CHUNK+1)),/Invalid/);
        assert.throws(()=>buildMutation('stage',{...entry,path:'/../escape'},null,token,deviceId,tag),/Invalid/);
    });
    test('mutation rejects missing acknowledgement, MCU change and cancellation',async()=>{
        const entry=file('/a','new');
        const fake={runCodeSilently:async()=>({stdout:'',stderr:''})};
        await assert.rejects(mutate(fake,'stage',entry,null,token,deviceId,guard),/acknowledgement/);
        fake.runCodeSilently=async code=>({stdout:code.match(/MPS_RESTORE_[0-9a-f]+=/)[0]+'ffffffff'});
        await assert.rejects(mutate(fake,'stage',entry,null,token,deviceId,guard),/identity/);
        let calls=0;
        fake.runCodeSilently=async()=>{calls++;};
        await assert.rejects(mutate(fake,'stage',entry,null,token,deviceId,()=>{throw Error('cancelled');}),/cancelled/);
        assert.strictEqual(calls,0);
    });
    // Transport fixture models the MCU filesystem independently of the host
    // restore plan, while checking the actual generated operation sequence.
    function fixture(initial,{failAppend=false}={}){
        const files=new Map(initial.map(e=>[e.path,e.type==='directory'?null:Buffer.from(e.data,'base64')]));
        const operations=[];
        const runtime={implementation:'micropython',version:[1,30,0],machine:'ESP32C3 module with ESP32C3',
            release:'1.30.0',uid,debug_present:false};
        const connection={runCodeSilently:async code=>{
            if(code===PROBE)return {stdout:'MPS_FW_ID='+JSON.stringify(runtime)};
            const snapshotTag=code.match(/MPS_SNAPSHOT_[0-9a-f]+=/);
            if(snapshotTag){
                const remote=JSON.parse(code.match(/ p=(.*)\n/)[1]);
                const offset=Number(code.match(/ offset=(\d+)/)[1]);
                let value;
                if(code.includes('names=[]')){
                    const prefix=remote==='/'?'/':remote+'/';
                    const items=[...files].filter(([p])=>p.startsWith(prefix)&&!p.slice(prefix.length).includes('/'))
                        .map(([p,data])=>[p.slice(prefix.length),data===null?'D':'F',data===null?0:data.length])
                        .sort((a,b)=>a[0].localeCompare(b[0]));
                    value=[items.length,items.slice(offset,offset+16)];
                }else{
                    const data=files.get(remote);
                    value=[data.length,data.subarray(offset,offset+4096).toString('hex')];
                }
                return {stdout:snapshotTag[0]+JSON.stringify([uid,value])};
            }
            const restoreTag=code.match(/MPS_RESTORE_[0-9a-f]+=/)[0];
            if(!code.includes('def _mps_restore():'))return {stdout:restoreTag+deviceId};
            const remote=JSON.parse(code.match(/ p=(.*)\n/)[1]);
            const stage=JSON.parse(code.match(/ stage=(.*)\n/)[1]);
            if(code.includes(' os.mkdir(p)')){operations.push('mkdir');files.set(remote,null);}
            else if(code.includes('with open(stage,"wb")')){operations.push('stage');files.set(stage,Buffer.alloc(0));}
            else if(code.includes('with open(stage,"ab")')){
                operations.push('append');
                if(failAppend)throw Error('simulated disconnect');
                const data=Buffer.from(code.match(/data=binascii.unhexlify\("([0-9a-f]+)"\)/)[1],'hex');
                files.set(stage,Buffer.concat([files.get(stage),data]));
            }else if(code.includes('os.rename(stage,p)')){
                operations.push('commit');files.set(remote,files.get(stage));files.delete(stage);
            }else throw Error('Unexpected mutation');
            return {stdout:restoreTag+uid};
        }};
        return {connection,files,operations};
    }
    test('successful restore retains pre-backup, journal and extras; verifies final snapshot',async()=>{
        const root=fs.mkdtempSync(path.join(os.tmpdir(),'mps-restore-'));
        try{
            const f=fixture([file('/a','old'),file('/extra','keep')]);
            const source=seal([file('/a',Buffer.alloc(CHUNK+1,255)),dir('/lib'),file('/lib/empty','')]);
            const result=await restoreConnectedMcu({connection:f.connection,root,source,guard,
                confirm:async(plan,backup)=>{
                    assert.ok(fs.existsSync(backup.file));
                    assert.strictEqual(plan.operations.length,3);
                    assert.deepStrictEqual(f.operations,[]);
                    return true;
                }});
            assert.strictEqual(result.status,'verified');
            assert.strictEqual(result.restored,3);
            assert.strictEqual(f.files.get('/extra').toString(),'keep');
            assert.deepStrictEqual(f.files.get('/a'),Buffer.alloc(CHUNK+1,255));
            assert.strictEqual(f.operations.filter(x=>x==='append').length,2);
            assert.ok(fs.existsSync(path.join(result.backup.folder,'restore-completed.json')));
            assert.ok(fs.existsSync(path.join(result.backup.folder,'restore-started.json')));
        }finally{fs.rmSync(root,{recursive:true,force:true});}
    });
    test('declining confirmation produces no device writes; interrupted write retains evidence without retry',async()=>{
        const root=fs.mkdtempSync(path.join(os.tmpdir(),'mps-restore-'));
        try{
            const source=seal([file('/a','new')]);
            const f=fixture([file('/a','old')]);
            const cancelled=await restoreConnectedMcu({connection:f.connection,root,source,guard,confirm:async()=>false});
            assert.strictEqual(cancelled.status,'cancelled');
            assert.deepStrictEqual(f.operations,[]);
            const interrupted=fixture([file('/a','old')],{failAppend:true});
            let backupFolder;
            await assert.rejects(restoreConnectedMcu({connection:interrupted.connection,root,source,guard,
                confirm:async(_plan,backup)=>{backupFolder=backup.folder;return true;}}),/Restore interrupted or unconfirmed/);
            assert.deepStrictEqual(interrupted.operations,['stage','append']);
            assert.strictEqual(interrupted.files.get('/a').toString(),'old');
            assert.ok(fs.existsSync(path.join(backupFolder,'backup.json')));
            assert.ok(fs.existsSync(path.join(backupFolder,'restore-uncertain.json')));
            assert.ok(!fs.existsSync(path.join(backupFolder,'restore-completed.json')));
        }finally{fs.rmSync(root,{recursive:true,force:true});}
    });
});

suite('REG-04E automatic pre-mutation backup gate',()=>{
    const {assertProtectedTarget,collectUploads,planMutation,buildRemoveOrRename,protectMutation}=require('../src/protectedFileMutation');
    const {createVerifiedBackup,readRecord}=require('../src/firmwareBackup');
    const file=(name,value)=>{
        const bytes=Buffer.from(value);
        return {type:'file',path:name,size:bytes.length,sha256:hash(bytes),data:bytes.toString('base64')};
    };
    const dir=name=>({type:'directory',path:name});
    const guard=()=>{};
    const baseline=[dir('/lib'),file('/lib/a.mpy',[0,255]),file('/main.py','old'),file('/keep','keep')];
    function makeBackup(root,entries=baseline){
        return createVerifiedBackup({root,before:{deviceId},board:'esp32c3',intent:{kind:'test'},
            guard,readSnapshot:async()=>entries});
    }
    test('unsupported transports, wrong ports and other runtimes fail closed',()=>{
        const scope={firmware:'MicroPython',deviceRoot:'/',port:'COM29'};
        assert.doesNotThrow(()=>assertProtectedTarget(scope,'com29'));
        for(const [s,p] of [[scope,'COM30'],[{...scope,port:'ws:board'},'ws:board'],
            [{...scope,deviceRoot:'/flash'},'COM29'],[{...scope,firmware:'CircuitPython'},'COM29']])
            assert.throws(()=>assertProtectedTarget(s,p),/USB Shell/);
    });
    test('recursive delete plans children first and never targets unselected paths',()=>{
        const plan=planMutation(record(baseline),{kind:'delete',path:'/lib',recursive:true});
        assert.deepStrictEqual(plan.operations.map(x=>x.entry.path),['/lib/a.mpy','/lib']);
        assert.deepStrictEqual(plan.expected.map(x=>x.path),['/keep','/main.py']);
        assert.throws(()=>planMutation(record(baseline),{kind:'delete',path:'/',recursive:true}),/Unsafe/);
        assert.throws(()=>planMutation(record(baseline),{kind:'delete',path:'/lib',recursive:false}),/changed or missing/);
        const code=buildRemoveOrRename(plan.operations[0],deviceId,'MPS_MUTATION_'+'a'.repeat(24)+'=');
        assert.ok(code.indexOf(deviceId)<code.indexOf('os.remove(p)'));
        assert.ok(code.indexOf(baseline[1].sha256)<code.indexOf('os.remove(p)'));
    });
    test('rename refuses overwrite, case aliases and subtree escape',()=>{
        const plan=planMutation(record(baseline),{kind:'rename',from:'/lib',to:'/moved'});
        assert.deepStrictEqual(plan.expected.map(x=>x.path),['/keep','/main.py','/moved','/moved/a.mpy']);
        for(const dest of ['/keep','/LIB','/lib/new','/missing/subdir'])
            assert.throws(()=>planMutation(record(baseline),{kind:'rename',from:'/lib',to:dest}),/conflicts/);
    });
    test('local upload captures bytes, creates required parents, preserves extras and orders boot last',()=>{
        const root=fs.mkdtempSync(path.join(os.tmpdir(),'mps-auto-backup-'));
        try{
            const local=path.join(root,'binary');
            fs.writeFileSync(local,Buffer.from([0,255,128]));
            const entries=collectUploads([{local,remote:'/new/a.mpy'},{local,remote:'/main.py'}]);
            assert.deepStrictEqual(entries.map(e=>e.path),['/main.py','/new','/new/a.mpy']);
            const plan=planMutation(record(baseline),{kind:'upload',entries});
            assert.deepStrictEqual(plan.operations.map(x=>x.entry.path),['/new','/new/a.mpy','/main.py']);
            assert.ok(plan.expected.some(e=>e.path==='/keep'));
            assert.deepStrictEqual(Buffer.from(entries[2].data,'base64'),Buffer.from([0,255,128]));
            assert.throws(()=>collectUploads([{local,remote:'/../escape'}]),/Unsafe/);
            assert.throws(()=>collectUploads([{local,remote:'/a'},{local,remote:'/a'}]),/Duplicate/);
        }finally{fs.rmSync(root,{recursive:true,force:true});}
    });
    test('staging deadlock permits only a verified preservation rename of the selected artifact',async()=>{
        const root=fs.mkdtempSync(path.join(os.tmpdir(),'mps-staging-recovery-'));
        const artifact='/lib/.mps-'+'a'.repeat(24)+'.tmp';
        const second='/lib/.mps-'+'b'.repeat(24)+'.bak';
        const entries=[...baseline,file(artifact,'partial'),file(second,'original')];
        const action={kind:'rename',from:artifact,to:artifact+'.recovered'};
        try{
            const backup=await makeBackup(root,entries);
            const plan=planMutation(backup.record,action);
            assert.strictEqual(plan.operations.length,1);
            assert.ok(plan.expected.some(e=>e.path===second));
            assert.strictEqual(plan.expected.find(e=>e.path===action.to).sha256,hash(Buffer.from('partial')));
            for(const blocked of [
                {kind:'upload',entries:[file('/new.py','new')]},
                {kind:'delete',path:artifact,recursive:false},
                {kind:'rename',from:artifact,to:'/lib/other'},
                {kind:'rename',from:'/main.py',to:'/other.py'}
            ])assert.throws(()=>planMutation(backup.record,blocked),/Unresolved MCU staging/);
            const code=buildRemoveOrRename(plan.operations[0],deviceId,'MPS_MUTATION_'+'c'.repeat(24)+'=');
            assert.ok(code.includes('os.rename(p,dest)'));
            assert.ok(code.includes(plan.operations[0].entry.sha256));
            let calls=0,snapshots=0;
            const result=await protectMutation({connection:{},root,action,guard,backupFn:async()=>backup,
                snapshotFn:async()=>++snapshots===1?entries:plan.expected,
                apply:async(_,op)=>{
                    assert.ok(fs.existsSync(path.join(backup.folder,'write-started.json')));
                    assert.strictEqual(op.entry.path,artifact);
                    calls++;
                }});
            assert.strictEqual(calls,1);
            assert.strictEqual(result.status,'verified');
            assert.ok((await readRecord(backup.file)).entries.some(e=>e.path===artifact));
            await assert.rejects(protectMutation({connection:{},root,guard,action:{kind:'package'},
                backupFn:async()=>backup,external:async()=>{throw Error('must not run');}}),/Unresolved MCU staging/);
            assert.throws(()=>planMutation(record([...entries,file(action.to,'existing')]),action),/conflicts/);
        }finally{fs.rmSync(root,{recursive:true,force:true});}
    });
    test('backup failure or changed preflight means no mutation',async()=>{
        const root=fs.mkdtempSync(path.join(os.tmpdir(),'mps-auto-backup-'));
        let calls=0;
        const action={kind:'delete',path:'/main.py',recursive:false};
        try{
            await assert.rejects(protectMutation({connection:{},root,action,guard,
                backupFn:async()=>{throw Error('disk full');},apply:async()=>{calls++;}}),/disk full/);
            assert.strictEqual(calls,0);
            const backup=await makeBackup(root);
            await assert.rejects(protectMutation({connection:{},root,action,guard,
                backupFn:async()=>backup,snapshotFn:async()=>[],apply:async()=>{calls++;}}),/changed after backup/);
            assert.strictEqual(calls,0);
            assert.ok(!fs.existsSync(path.join(backup.folder,'write-started.json')));
        }finally{fs.rmSync(root,{recursive:true,force:true});}
    });
    test('verified backup and journal precede mutation; final snapshot is checked',async()=>{
        const root=fs.mkdtempSync(path.join(os.tmpdir(),'mps-auto-backup-'));
        try{
            const backup=await makeBackup(root);
            const action={kind:'delete',path:'/main.py',recursive:false};
            const expected=planMutation(backup.record,action).expected;
            let snapshots=0,calls=0;
            const result=await protectMutation({connection:{},root,action,guard,backupFn:async()=>backup,
                snapshotFn:async()=>++snapshots===1?baseline:expected,
                apply:async(_conn,op,id)=>{
                    assert.strictEqual(id,deviceId);
                    assert.strictEqual(op.entry.path,'/main.py');
                    assert.ok(fs.existsSync(path.join(backup.folder,'write-started.json')));
                    assert.strictEqual((await readRecord(backup.file)).deviceId,id);
                    calls++;
                }});
            assert.strictEqual(calls,1);
            assert.strictEqual(result.status,'verified');
            assert.ok(fs.existsSync(path.join(backup.folder,'write-observed.json')));
            assert.strictEqual(JSON.parse(fs.readFileSync(path.join(backup.folder,'filesystem-after.json'),'utf8')).expectedVerified,true);
        }finally{fs.rmSync(root,{recursive:true,force:true});}
    });
    test('interrupted operation retains backup and unknown journal without retry',async()=>{
        const root=fs.mkdtempSync(path.join(os.tmpdir(),'mps-auto-backup-'));
        try{
            const backup=await makeBackup(root);
            let calls=0;
            await assert.rejects(protectMutation({connection:{},root,guard,
                action:{kind:'delete',path:'/lib',recursive:true},backupFn:async()=>backup,
                snapshotFn:async()=>baseline,apply:async()=>{calls++;throw Error('lost');}}),/interrupted or unconfirmed/);
            assert.strictEqual(calls,1);
            assert.ok(fs.existsSync(backup.file));
            assert.ok(fs.existsSync(path.join(backup.folder,'write-unknown.json')));
            assert.ok(!fs.existsSync(path.join(backup.folder,'write-observed.json')));
        }finally{fs.rmSync(root,{recursive:true,force:true});}
    });
    test('package installation automatically preserves orphan staging bytes before the runner',async()=>{
        const root=fs.mkdtempSync(path.join(os.tmpdir(),'mps-auto-stage-'));
        const tmp='/lib/.mps-'+'a'.repeat(24)+'.tmp';
        const before=[...baseline,file(tmp,'interrupted package')];
        const preserved=before.map(e=>e.path===tmp?{...e,path:tmp+'.recovered'}:e);
        try{
            const backup=await makeBackup(root,before);
            let actual=before, calls=0, writes=0;
            const result=await protectMutation({connection:{},root,guard,action:{kind:'package'},
                backupFn:async()=>backup,snapshotFn:async()=>actual,
                apply:async(_,op,id)=>{
                    assert.strictEqual(id,deviceId);
                    assert.strictEqual(op.entry.path,tmp);
                    assert.strictEqual(op.to,tmp+'.recovered');
                    assert.ok(fs.existsSync(path.join(backup.folder,'write-started.json')));
                    actual=preserved;
                    writes++;
                },external:async id=>{
                    assert.strictEqual(id,deviceId);
                    assert.strictEqual(writes,1);
                    assert.ok(actual.some(e=>e.path===tmp+'.recovered'));
                    calls++;
                }});
            assert.strictEqual(result.status,'observed');
            assert.strictEqual(calls,1);
            assert.ok((await readRecord(backup.file)).entries.some(e=>e.path===tmp));
            assert.ok(fs.existsSync(path.join(backup.folder,'write-observed.json')));
        }finally{fs.rmSync(root,{recursive:true,force:true});}
    });
    test('automatic package recovery blocks backup artifacts, collisions and unverified renames',async()=>{
        const root=fs.mkdtempSync(path.join(os.tmpdir(),'mps-auto-stage-fail-'));
        const tmp='/lib/.mps-'+'a'.repeat(24)+'.tmp';
        const before=[...baseline,file(tmp,'partial')];
        try{
            for(const entries of [
                [...before,file(tmp.slice(0,-4)+'.bak','original')],
                [...before,file(tmp+'.recovered','collision')],
                [...baseline,dir(tmp)]
            ]){
                const backup=await makeBackup(root,entries);
                await assert.rejects(protectMutation({connection:{},root,guard,action:{kind:'package'},
                    backupFn:async()=>backup,snapshotFn:async()=>entries,
                    apply:async()=>assert.fail('must not rename'),
                    external:async()=>assert.fail('must not install')}),/Unresolved MCU staging/);
                assert.ok(!fs.existsSync(path.join(backup.folder,'write-started.json')));
            }
            for(const scenario of ['lost','changed']){
                const backup=await makeBackup(root,before);
                let writes=0,calls=0;
                await assert.rejects(protectMutation({connection:{},root,guard,action:{kind:'package'},
                    backupFn:async()=>backup,snapshotFn:async()=>before,
                    apply:async()=>{writes++;if(scenario==='lost')throw Error('lost');},
                    external:async()=>{calls++;}}),/interrupted or unconfirmed/);
                assert.strictEqual(writes,1);
                assert.strictEqual(calls,0);
                assert.ok(fs.existsSync(path.join(backup.folder,'write-unknown.json')));
            }
        }finally{fs.rmSync(root,{recursive:true,force:true});}
    });
    test('package runner receives pinned MCU identity only after durable backup and records observed result',async()=>{
        const root=fs.mkdtempSync(path.join(os.tmpdir(),'mps-auto-backup-'));
        try{
            const backup=await makeBackup(root);
            let calls=0;
            const result=await protectMutation({connection:{},root,guard,action:{kind:'package'},
                backupFn:async()=>backup,snapshotFn:async()=>baseline,external:async id=>{
                    assert.strictEqual(id,deviceId);
                    assert.ok(fs.existsSync(path.join(backup.folder,'write-started.json')));
                    calls++;
                }});
            assert.strictEqual(calls,1);
            assert.strictEqual(result.status,'observed');
            const evidence=JSON.parse(fs.readFileSync(path.join(backup.folder,'filesystem-after.json'),'utf8'));
            assert.strictEqual(evidence.expectedVerified,false);
        }finally{fs.rmSync(root,{recursive:true,force:true});}
    });
});
