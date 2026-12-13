'use strict';
// Developer-only. Exercises production snapshot/restore/mutation engines.
// Physical mode must be explicitly requested; no device writes outside one fixture.
const assert=require('assert');
const fs=require('fs');
const os=require('os');
const path=require('path');
const crypto=require('crypto');
const {spawn,spawnSync}=require('child_process');
const readline=require('readline');
const {once}=require('events');
const {backupConnectedMcu,readSnapshot,request}=require('../../src/fullMcuBackup');
const {restoreConnectedMcu}=require('../../src/fullMcuRestore');
const {protectMutation}=require('../../src/protectedFileMutation');
const {readRecord,validateRecord,diffEntries,exportBackup}=require('../../src/firmwareBackup');
const {listBackups,compareBackups}=require('../../src/backupBrowserCore');
const ROOT=path.resolve(__dirname,'../..');
const boards=['RPI_PICO','RPI_PICO_W','RPI_PICO2','RPI_PICO2_W','esp32c3','esp32s3'];
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const dir=p=>({type:'directory',path:p});
const file=(p,b)=>({type:'file',path:p,size:b.length,sha256:hash(b),data:b.toString('base64')});
const codes=['BKR-01','BKR-02','BKR-03','BKR-04','BKR-05','BKR-06','BKR-07','BKR-08','BKR-09','BKR-10','BKR-11','BKR-12'];
const descriptions=[
    'Baseline verified and board identity','Binary nested empty and paginated fixture upload',
    'Backup manifest and independent byte checks','Offline inventory comparison and export',
    'Protected overwrite and rename','Selective restore preserves unrelated entries',
    'Full restore preserves extra files','Protected recursive deletion and baseline recovery',
    'Tampered manifest and wrong identity rejected','Failed backup prevents mutation',
    'Interrupted restore retains recovery evidence','Adapter closed and ownership released'
];
function opts(args){
    const out={};
    for(let i=0;i<args.length;i++){
        const key=args[i];
        if(['--host','--confirm-dedicated-board','--confirm-idle-board'].includes(key)){
            if(out[key])throw Error('Duplicate option');out[key]=true;
        }else if(['--port','--board','--python','--private-dir','--report'].includes(key)){
            if(out[key]||!args[i+1]||args[i+1].startsWith('--'))throw Error('Missing or duplicate option');
            out[key]=args[++i];
        }else throw Error('Unknown option');
    }
    out.board=out['--board']||'esp32c3';
    if(!boards.includes(out.board))throw Error('Unsupported board profile');
    if(out['--host']){
        if(out['--port']||out['--private-dir']||out['--confirm-dedicated-board']||out['--confirm-idle-board'])
            throw Error('Host qualification never accepts hardware options');
    }else if(!out['--port']||!out['--board']||!out['--private-dir']||
        !out['--confirm-dedicated-board']||!out['--confirm-idle-board']||
        /^(?:wss?|tcp):/i.test(out['--port'])){
        throw Error('Physical mode requires --board --port --private-dir --confirm-dedicated-board --confirm-idle-board');
    }
    return out;
}
function privateRoot(config){
    if(config['--host'])return fs.mkdtempSync(path.join(os.tmpdir(),'mps-backup-host-'));
    const root=fs.realpathSync(config['--private-dir']);
    const project=fs.realpathSync(ROOT);
    const norm=p=>process.platform==='win32'?p.toLowerCase():p;
    const relative=path.relative(norm(project),norm(root));
    if(!relative||(!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative)))
        throw Error('Choose a private directory outside the repository');
    if(!fs.statSync(root).isDirectory())throw Error('Private storage must be a directory');
    return fs.mkdtempSync(path.join(root,'mps-backup-hil-'));
}
class Adapter{
    constructor(config){
        const python=config['--python']||process.env.MPS_QUALIFY_PYTHON||(process.platform==='win32'?'python':'python3');
        const args=['-u',path.join(__dirname,'backup_adapter.py'),'--board',config.board];
        if(config['--port'])args.push('--port',config['--port']);
        this.proc=spawn(python,args,{cwd:ROOT,stdio:['pipe','pipe','ignore'],windowsHide:true});
        this.exit=once(this.proc,'close').catch(()=>[1]);
        this.proc.stdin.on('error',()=>{});
        this.proc.on('error',()=>{});
        this.lines=readline.createInterface({input:this.proc.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]();
        this.counter=0;
    }
    async next(){
        let timer;
        try{
            const line=await Promise.race([this.lines.next(),new Promise((_,reject)=>{
                timer=setTimeout(()=>reject(Error('Adapter response timed out')),80000);
            })]);
            if(line.done||line.value.length>100000)throw Error('Invalid adapter response');
            const result=JSON.parse(line.value);
            if(result.error)throw Error('Adapter failed');
            return result;
        }finally{clearTimeout(timer);}
    }
    async ready(){assert.strictEqual((await this.next()).ready,true);}
    async runCodeSilently(code){
        const id=++this.counter;
        this.proc.stdin.write(JSON.stringify({id,code})+'\n');
        const response=await this.next();
        if(response.id!==id)throw Error('Adapter response identity mismatch');
        return response;
    }
    async close(){
        try{
            this.proc.stdin.end(JSON.stringify({action:'close'})+'\n');
            assert.strictEqual((await this.next()).closed,true);
            assert.strictEqual((await this.exit)[0],0);
        }catch(error){
            this.proc.kill();
            await this.exit;
            throw error;
        }
    }
}
function git(...args){
    const result=spawnSync('git',args,{cwd:ROOT,encoding:'utf8',timeout:5000});
    return result.status===0?result.stdout.trim():null;
}
async function main(){
    const cfg=opts(process.argv.slice(2));
    const host=!!cfg['--host'];
    const reportPath=path.resolve(cfg['--report']||path.join(ROOT,'reports','qualification','backup-recovery',
        (host?'host':'physical')+'-'+cfg.board+'-'+crypto.randomBytes(8).toString('hex')+'.json'));
    fs.mkdirSync(path.dirname(reportPath),{recursive:true});
    // Reserve a new report before any hardware access; never overwrite evidence.
    const fd=fs.openSync(reportPath,'wx',0o600);
    const commit=git('rev-parse','HEAD');
    const dirty=git('status','--porcelain','--untracked-files=all');
    const report={schema:1,scope:host?'HOST CPYTHON COMPATIBILITY FIXTURE':'PHYSICAL USB DEDICATED BOARD',
        board:cfg.board,commit:commit||'UNKNOWN',workingTree:dirty===null||dirty?'DIRTY_OR_UNKNOWN':'CLEAN',
        physicalHardware:host?'NOT RUN':'NOT RUN',sharedSerialDebugger:'NOT RUN',packageInstall:'NOT RUN',
        desktop:'NOT RUN',managedFirmwareRelease:'BLOCKED',status:'FAIL',checks:codes.map((id,i)=>({id,name:descriptions[i],status:'NOT RUN'}))};
    let root,adapter,baseline,source,deviceId;
    const fixture='/mpsq_'+crypto.randomBytes(12).toString('hex');
    const payload=Buffer.from(Array.from({length:4353},(_,i)=>i%256));
    const entries=[dir(fixture),dir(fixture+'/nested'),file(fixture+'/nested/data.bin',payload),
        file(fixture+'/zero',Buffer.alloc(0)),...Array.from({length:17},(_,i)=>file(fixture+'/p'+String(i).padStart(2,'0'),Buffer.from([i])))];
    const sorted=values=>[...values].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
    const deadline=Date.now()+(host?120000:1800000);
    const guard=()=>{if(Date.now()>deadline)throw Error('Qualification deadline exceeded');};
    const check=async(id,fn)=>{
        const row=report.checks.find(x=>x.id===id),start=Date.now();
        try{await fn();row.status='PASS';}
        catch(_){row.status='FAIL';throw Error(id+' failed');}
        finally{row.elapsedMs=Date.now()-start;console.log(id+' '+row.status);}
    };
    const snapshot=()=>readSnapshot((op,p,offset)=>request(adapter,op,p,offset,deviceId,guard),guard);
    const backup=()=>backupConnectedMcu({connection:adapter,root,guard,intentKind:'qualification'});
    const apply=action=>protectMutation({connection:adapter,root,action,guard});
    const unchanged=async expected=>assert.ok(diffEntries(expected,await snapshot()).unchanged);
    const assertFixtureScope=async()=>{
        const actual=await snapshot();
        const outside=actual.filter(e=>e.path!==fixture&&!e.path.startsWith(fixture+'/'));
        assert.ok(diffEntries(baseline.record.entries,outside).unchanged);
    };
    const withExtra=()=>file(fixture+'/extra',Buffer.from('preserved'));
    try{
        root=privateRoot(cfg);
        adapter=new Adapter(cfg);
        await check('BKR-01',async()=>{
            await adapter.ready();
            baseline=await backup();
            assert.strictEqual(baseline.record.board,cfg.board);
            deviceId=baseline.record.deviceId;
            assert.ok(!baseline.record.entries.some(e=>e.path===fixture||e.path.startsWith(fixture+'/')));
            if(!host)assert.ok(baseline.record.entries.length<=64&&baseline.record.entries.reduce((n,e)=>n+(e.size||0),0)<=131072,
                'Dedicated test board baseline too large');
        });
        await check('BKR-02',async()=>{
            const result=await apply({kind:'upload',entries:sorted(entries)});
            assert.strictEqual(result.status,'verified');
            assert.ok(fs.existsSync(path.join(result.backup.folder,'write-started.json')));
            assert.ok(fs.existsSync(path.join(result.backup.folder,'write-observed.json')));
            await assertFixtureScope();
        });
        await check('BKR-03',async()=>{
            source=await backup();
            const record=await readRecord(source.file);
            for(const expected of entries){
                const actual=record.entries.find(e=>e.path===expected.path);
                assert.deepStrictEqual(actual,expected);
            }
            await assertFixtureScope();
        });
        await check('BKR-04',async()=>{
            const list=await listBackups(root);
            assert.strictEqual(list.invalid,0);
            assert.ok(list.records.some(x=>x.digest===source.record.recordSha256));
            const comparison=compareBackups(baseline.record,source.record);
            assert.strictEqual(comparison.counts.added,entries.length);
            assert.strictEqual(comparison.counts.removed+comparison.counts.changed,0);
            const dest=await exportBackup(source.record,root);
            assert.deepStrictEqual(fs.readFileSync(path.join(dest,fixture.slice(1),'nested','data.bin')),payload);
            assert.strictEqual(fs.statSync(path.join(dest,fixture.slice(1),'zero')).size,0);
        });
        await check('BKR-05',async()=>{
            await assertFixtureScope();
            await apply({kind:'upload',entries:sorted([dir(fixture),dir(fixture+'/nested'),
                file(fixture+'/nested/data.bin',Buffer.from('modified')),withExtra()])});
            await apply({kind:'rename',from:fixture+'/zero',to:fixture+'/renamed'});
            const now=await snapshot();
            assert.ok(now.some(e=>e.path===fixture+'/renamed'));
            assert.ok(!now.some(e=>e.path===fixture+'/zero'));
        });
        await check('BKR-06',async()=>{
            await assertFixtureScope();
            const result=await restoreConnectedMcu({connection:adapter,root,source:source.record,
                selected:[fixture+'/nested/data.bin',fixture+'/zero'],guard,confirm:async()=>true});
            assert.strictEqual(result.status,'verified');
            const now=await snapshot();
            assert.strictEqual(now.find(e=>e.path===fixture+'/nested/data.bin').sha256,hash(payload));
            assert.ok(now.some(e=>e.path===fixture+'/extra'));
            assert.ok(now.some(e=>e.path===fixture+'/renamed'));
            assert.ok(fs.existsSync(path.join(result.backup.folder,'restore-completed.json')));
            await assertFixtureScope();
        });
        // Full restore is intentionally synthetic-only: never authorize a physical
        // test to rewrite any user file outside the unique fixture subtree.
        if(host)await check('BKR-07',async()=>{
            await apply({kind:'delete',path:fixture+'/p00',recursive:false});
            const result=await restoreConnectedMcu({connection:adapter,root,source:source.record,guard,confirm:async()=>true});
            assert.strictEqual(result.status,'verified');
            const now=await snapshot();
            assert.ok(now.some(e=>e.path===fixture+'/p00'));
            assert.ok(now.some(e=>e.path===fixture+'/extra'));
            await assertFixtureScope();
        });
        await check('BKR-08',async()=>{
            await assertFixtureScope();
            const result=await apply({kind:'delete',path:fixture,recursive:true});
            assert.strictEqual(result.status,'verified');
            await unchanged(baseline.record.entries);
        });
        if(host){
            await check('BKR-09',async()=>{
                const tampered=JSON.parse(JSON.stringify(source.record));
                tampered.entries.find(e=>e.type==='file').sha256='0'.repeat(64);
                assert.throws(()=>validateRecord(tampered));
                const wrong={...source.record,deviceId:'b'.repeat(64)};
                delete wrong.recordSha256;
                wrong.recordSha256=hash(JSON.stringify(wrong));
                await assert.rejects(restoreConnectedMcu({connection:adapter,root,source:wrong,
                    selected:[fixture],guard,confirm:async()=>{throw Error('Must not reach consent');}}),/original physical/);
                await unchanged(baseline.record.entries);
            });
            await check('BKR-10',async()=>{
                let mutations=0;
                const failing={runCodeSilently:async code=>{
                    if(code.includes('def _mps_full_backup():'))return {stderr:'Injected read fault'};
                    if(code.includes('def _mps_restore():')||code.includes('def _mps_protected():'))mutations++;
                    return adapter.runCodeSilently(code);
                }};
                await assert.rejects(protectMutation({connection:failing,root,action:{kind:'upload',entries:sorted(entries)},guard}));
                assert.strictEqual(mutations,0);
                await unchanged(baseline.record.entries);
            });
            await check('BKR-11',async()=>{
                // Inject a lost acknowledgement after a real stage creation.
                let lost=0,mutations=0,before;
                const failing={runCodeSilently:async code=>{
                    const result=await adapter.runCodeSilently(code);
                    if(code.includes('def _mps_restore():'))mutations++;
                    if(code.includes('with open(stage,"wb")')){
                        lost++;
                        return {stdout:'',stderr:'Injected acknowledgement loss'};
                    }
                    return result;
                }};
                await assert.rejects(restoreConnectedMcu({connection:failing,root,source:source.record,
                    selected:[fixture+'/nested/data.bin'],guard,confirm:async(_plan,b)=>{before=b;return true;}}),/interrupted or unconfirmed/);
                assert.strictEqual(lost,1);
                assert.strictEqual(mutations,3); // two mkdirs, one stage; no append or retry
                assert.ok(fs.existsSync(before.file));
                assert.ok(fs.existsSync(path.join(before.folder,'restore-uncertain.json')));
                assert.ok(!fs.existsSync(path.join(before.folder,'restore-completed.json')));
            });
        }
    }catch(_){
        // Only check IDs and fixed labels are emitted. Keep private physical
        // backups and fixture on any failure; no blind cleanup or reset.
    }finally{
        if(adapter){
            try{await check('BKR-12',()=>adapter.close());}catch(_){}
        }
        const required=host?codes:codes.filter(id=>!['BKR-07','BKR-09','BKR-10','BKR-11'].includes(id));
        report.status=required.every(id=>report.checks.find(x=>x.id===id).status==='PASS')?'PASS':'FAIL';
        if(!host)report.physicalHardware=report.status;
        const finalCommit=git('rev-parse','HEAD');
        if(!commit||finalCommit!==commit){report.status='FAIL';if(!host)report.physicalHardware='FAIL';}
        report.finishedAt=new Date().toISOString();
        fs.writeFileSync(fd,JSON.stringify(report,null,2)+'\n');fs.fsyncSync(fd);fs.closeSync(fd);
        if(host&&root)fs.rmSync(root,{recursive:true,force:true});
        if(!host&&root)console.log('Private recovery folder retained: '+root);
        console.log('Backup/recovery qualification: '+report.status+' ('+report.scope+')');
        console.log('Report: '+reportPath);
        process.exitCode=report.status==='PASS'?0:1;
    }
}
if(require.main===module)main().catch(()=>{console.error('Backup qualification configuration or report failure');process.exitCode=1;});
module.exports={opts};
