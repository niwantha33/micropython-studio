'use strict';
const virtualFiles = require('./simulatorFileSession');

const crypto=require('crypto');
const fs=require('fs');
const path=require('path');
const {validPath,validateEntries,validateRecord,MAX_BYTES,MAX_ENTRIES,diffEntries,uidDigest,journal,readRecord}=require('./firmwareBackup');
const {backupConnectedMcu,readSnapshot,request}=require('./fullMcuBackup');
const {mutate,CHUNK,nativeSha256Code}=require('./fullMcuRestore');
const {samePort}=require('./devicePortSelection');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const parent=p=>p.slice(0,p.lastIndexOf('/'));
const recoveryName=/(?:^|\/)\.mps-[0-9a-f]{24}\.(?:tmp|bak)$/i;
const ordered=entries=>[...entries].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
const same=(a,b)=>a&&b&&a.type===b.type&&(a.type==='directory'||a.sha256===b.sha256);

function assertProtectedTarget(scope,port){
    if(!scope||scope.firmware!=='MicroPython'||scope.deviceRoot!=='/'||
        !virtualFiles.transferPort(port)||!samePort(scope.port,port))
        throw Error('Verified automatic backup requires the selected supported MicroPython USB Shell');
}
function assertPath(p){
    if(!validPath(p)||recoveryName.test(p))throw Error('Unsafe MCU mutation path');
    return p;
}

// Preserve recovery bytes using the existing explicit, backed-up Rename action.
// Never auto-delete, overwrite, or rename a directory or an unrelated file.
function isRecoveryRename(action,entry){
    return action?.kind==='rename' && entry?.type==='file' &&
        validPath(entry.path) && recoveryName.test(entry.path) &&
        action.from===entry.path && action.to===entry.path+'.recovered' &&
        validPath(action.to);
}
function assertRecoveryClear(record,action){
    const pending=record.entries.filter(e=>recoveryName.test(e.path));
    if(pending.length&&!pending.some(e=>isRecoveryRename(action,e)))
        throw Error('Unresolved MCU staging files: inspect '+pending[0].path+
            ' and rename it by appending .recovered after reviewing the backup. Other writes are blocked.');
}

// A lone .tmp contains uncommitted staged bytes. Preserve it using the
// existing guarded rename, never discard it. A .bak can be the sole copy
// of a previous destination: its intended path is unknown, so stop.
function planPackageRecovery(record){
    const pending=record.entries.filter(e=>recoveryName.test(e.path));
    if(!pending.length)return {operations:[],expected:record.entries};
    if(pending.some(e=>e.type!=='file'||!/\.tmp$/i.test(e.path)))
        throw Error('Unresolved MCU staging files: backup or non-file recovery artifact requires inspection. No package writes performed.');
    let entries=record.entries;
    const operations=[];
    for(const entry of pending){
        const to=entry.path+'.recovered';
        if(!isRecoveryRename({kind:'rename',from:entry.path,to},entry)||
            entries.some(e=>e.path.toLowerCase()===to.toLowerCase()))
            throw Error('Unresolved MCU staging files: recovery destination conflicts. No package writes performed.');
        operations.push({kind:'rename',entry,to});
        entries=ordered(entries.map(e=>e.path===entry.path?{...e,path:to}:e));
    }
    validateEntries(entries);
    return {operations,expected:entries};
}

function localFile(local,remote){
    assertPath(remote);
    const stat=fs.lstatSync(local);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size>MAX_BYTES)throw Error('Select a regular local file within the backup limits');
    const bytes=fs.readFileSync(local);
    if(bytes.length!==stat.size||bytes.length>MAX_BYTES)throw Error('Local file changed or exceeds backup limits');
    return {type:'file',path:remote,size:bytes.length,sha256:hash(bytes),data:bytes.toString('base64')};
}

function collectUploads(sources){
    if(!Array.isArray(sources)||!sources.length)throw Error('No local upload sources');
    const entries=new Map();
    let bytes=0;
    function add(entry){
        const old=entries.get(entry.path);
        if(old&&old.type==='directory'&&entry.type==='directory')return;
        if(old)throw Error('Duplicate local upload destination');
        entries.set(entry.path,entry);
        bytes+=entry.type==='file'?entry.size:0;
        if(entries.size>MAX_ENTRIES||bytes>MAX_BYTES)throw Error('Upload exceeds 4 MiB or 512-entry backup limits');
    }
    for(const {local,remote} of sources){
        assertPath(remote);
        for(let p=parent(remote);p;p=parent(p))add({type:'directory',path:assertPath(p)});
        add(localFile(local,remote));
    }
    const result=ordered(entries.values());
    validateEntries(result);
    return result;
}
function planMutation(record,action){
    validateRecord(record);
    assertRecoveryClear(record,action);
    const current=new Map(record.entries.map(e=>[e.path,e]));
    const expected=new Map(current);
    const operations=[];
    if(action.kind==='upload'){
        validateEntries(action.entries);
        for(const entry of action.entries){
            assertPath(entry.path);
            const prior=current.get(entry.path);
            if(prior&&prior.type!==entry.type)throw Error('File/directory conflict; no mutation started');
            if(!same(prior,entry))operations.push({kind:'upload',entry,prior:prior||null});
            expected.set(entry.path,entry);
        }
    }else if(action.kind==='delete'){
        const remote=assertPath(action.path), target=current.get(remote);
        if(!target||target.type!==(action.recursive?'directory':'file'))throw Error('MCU delete target changed or missing');
        const subtree=record.entries.filter(e=>e.path===remote||e.path.startsWith(remote+'/'));
        for(const entry of [...subtree].reverse()){
            operations.push({kind:'delete',entry});
            expected.delete(entry.path);
        }
    }else if(action.kind==='rename'){
        const entry=current.get(action.from);
        const src=isRecoveryRename(action,entry)?entry.path:assertPath(action.from),dst=assertPath(action.to);
        if(src===dst)return {operations:[],expected:record.entries};
        if(!entry||dst.startsWith(src+'/')||[...current.keys()].some(p=>p.toLowerCase()===dst.toLowerCase())||
            (parent(dst)&&current.get(parent(dst))?.type!=='directory'))throw Error('MCU rename destination conflicts or source is missing');
        for(const old of record.entries.filter(e=>e.path===src||e.path.startsWith(src+'/'))){
            expected.delete(old.path);
            expected.set(dst+old.path.slice(src.length),{...old,path:dst+old.path.slice(src.length)});
        }
        operations.push({kind:'rename',entry,to:dst});
    }else throw Error('Unsupported protected file operation');
    const entries=ordered(expected.values());
    validateEntries(entries);
    if(entries.some(e=>e.path.split('/').length-1-(e.type==='file'?1:0)>12))
        throw Error('Result exceeds backup directory depth limit');
    if(action.kind==='upload'){
        const rank=e=>e.type==='directory'?0:/^\/(?:boot|main)\.py$/.test(e.path)?2:1;
        operations.sort((a,b)=>rank(a.entry)-rank(b.entry)||
            a.entry.path.split('/').length-b.entry.path.split('/').length||a.entry.path.localeCompare(b.entry.path));
    }
    return {operations,expected:entries};
}

function buildRemoveOrRename(op,deviceId,tag){
    const e=op.entry;
    if(!isRecoveryRename({kind:op.kind,from:e.path,to:op.to},e))assertPath(e.path);
    if(op.kind==='rename')assertPath(op.to);
    if(!['delete','rename'].includes(op.kind)||!/^[0-9a-f]{64}$/.test(deviceId)||
        !/^MPS_MUTATION_[0-9a-f]{24}=$/.test(tag)||!['file','directory'].includes(e.type))
        throw Error('Invalid MCU mutation');
    const code=[
        'def _mps_protected():',
        ' import os, machine, binascii',
        ...nativeSha256Code(' '),
        ' if binascii.hexlify(_mps_sha256(machine.unique_id()).digest()).decode()!='+JSON.stringify(deviceId)+': raise ValueError("identity")',
        ' p='+JSON.stringify(e.path),
        ' st=os.stat(p)',
        ' if st[0]&0xf000!='+(e.type==='file'?0x8000:0x4000)+': raise ValueError("type changed")'
    ];
    if(e.type==='file'){
        if(!Number.isSafeInteger(e.size)||e.size<0||!/^[0-9a-f]{64}$/.test(e.sha256))throw Error('Invalid file baseline');
        code.push(' if st[6]!='+e.size+': raise ValueError("size changed")',
            ' h=_mps_sha256()',' with open(p,"rb") as f:','  while True:','   data=f.read(512)',
            '   if not data: break','   h.update(data)',
            ' if binascii.hexlify(h.digest()).decode()!='+JSON.stringify(e.sha256)+': raise ValueError("content changed")');
    }
    if(op.kind==='delete')code.push(e.type==='file'?' os.remove(p)':' os.rmdir(p)');
    else code.push(' dest='+JSON.stringify(op.to),' try: os.stat(dest)',
        ' except OSError as e:','  if not e.args or e.args[0]!=2: raise',
        ' else: raise ValueError("destination appeared")',' os.rename(p,dest)');
    code.push(' print('+JSON.stringify(tag)+'+binascii.hexlify(machine.unique_id()).decode())',
        '_mps_protected()','del _mps_protected');
    return code.join('\n');
}

async function applyOperation(connection,op,deviceId,guard){
    guard();
    const token=crypto.randomBytes(12).toString('hex');
    if(op.kind==='upload'){
        const {entry,prior}=op;
        if(entry.type==='directory')return mutate(connection,'mkdir',entry,null,token,deviceId,guard);
        await mutate(connection,'stage',entry,prior,token,deviceId,guard);
        const bytes=Buffer.from(entry.data,'base64');
        for(let pos=0;pos<bytes.length;pos+=CHUNK)
            await mutate(connection,'append',entry,prior,token,deviceId,guard,pos,bytes.subarray(pos,pos+CHUNK).toString('hex'));
        return mutate(connection,'commit',entry,prior,token,deviceId,guard);
    }
    const tag='MPS_MUTATION_'+token+'=';
    const result=await connection.runCodeSilently(buildRemoveOrRename(op,deviceId,tag),45);
    guard();
    const lines=String(result?.stdout||'').split(/\r?\n/).filter(l=>l.startsWith(tag));
    if(!result||result.stderr?.trim()||lines.length!==1||uidDigest(lines[0].slice(tag.length), Boolean(virtualFiles.diskFor(connection.portName)))!==deviceId)
        throw Error('MCU mutation not acknowledged');
}

// Caller holds the USB operation queue across backup and mutation. No nested queue.
async function protectMutation({connection,root,action,guard,backupFn=backupConnectedMcu,
    apply=applyOperation,snapshotFn,external}){
    guard();
    if(!action||!['upload','delete','rename','package'].includes(action.kind)||
        (action.kind==='package')!==(typeof external==='function'))throw Error('Invalid protected mutation');
    const backup=await backupFn({connection,root,guard,intentKind:'automatic-pre-'+action.kind});
    guard();
    const sealed=await readRecord(backup.file);
    if(sealed.recordSha256!==backup.record.recordSha256)throw Error('Pre-operation backup changed');
    const deviceId=sealed.deviceId;
    const recovery=external?planPackageRecovery(sealed):null;
    if(!external)assertRecoveryClear(sealed,action);
    const snapshot=snapshotFn||(()=>readSnapshot((op,p,offset)=>request(connection,op,p,offset,deviceId,guard),guard));
    const plan=external?null:planMutation(sealed,action);
    if(plan&&!plan.operations.length)return {status:'unchanged',backup};
    if(!diffEntries(sealed.entries,await snapshot()).unchanged)throw Error('MCU changed after backup; operation cancelled');
    guard();
    await journal(backup,'write-started');
    try{
        guard();
        if(external){
            for(const op of recovery.operations){
                guard();
                await apply(connection,op,deviceId,guard);
            }
            if(recovery.operations.length){
                guard();
                if(!diffEntries(recovery.expected,await snapshot()).unchanged)
                    throw Error('MCU staging recovery verification failed');
                guard();
            }
            await external(deviceId);
        }else for(const op of plan.operations)await apply(connection,op,deviceId,guard);
        guard();
        const final=await snapshot();
        if(plan&&!diffEntries(plan.expected,final).unchanged)throw Error('Filesystem verification failed');
        if(external&&(final.some(e=>recoveryName.test(e.path))||
            recovery.operations.some(op=>!same({...op.entry,path:op.to},final.find(e=>e.path===op.to)))))
            throw Error('Package recovery artifacts not verified');
        const report=await fs.promises.open(path.join(backup.folder,'filesystem-after.json'),'wx',0o600);
        try{
            await report.writeFile(JSON.stringify({at:new Date().toISOString(),kind:action.kind,
                expectedVerified:!external,finalSnapshotSha256:hash(JSON.stringify(final)),
                ...diffEntries(sealed.entries,final)}));
            await report.sync();
        }finally{await report.close();}
        await journal(backup,'write-observed');
        return {status:external?'observed':'verified',backup};
    }catch(_){
        await journal(backup,'write-unknown').catch(()=>{});
        throw Error('MCU operation interrupted or unconfirmed. Inspect verified backup '+path.basename(backup.folder)+' before retrying.');
    }
}
module.exports={assertProtectedTarget,collectUploads,planMutation,buildRemoveOrRename,protectMutation};
