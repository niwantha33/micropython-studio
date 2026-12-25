'use strict';
const virtualFiles = require('./simulatorFileSession');

const crypto=require('crypto');
const fs=require('fs');
const path=require('path');
const {validateRecord,validateEntries,validPath,MAX_BYTES,MAX_ENTRIES,diffEntries,uidDigest}=require('./firmwareBackup');
const {backupConnectedMcu,readSnapshot,request}=require('./fullMcuBackup');

const CHUNK=512;
const recoveryName=/(?:^|\/)\.mps-[0-9a-f]{24}\.(?:tmp|bak)$/i;
const parent=p=>p.slice(0,p.lastIndexOf('/'));
const matches=(a,b)=>Boolean(a&&b&&a.type===b.type&&(a.type==='directory'||a.sha256===b.sha256));

function planRestore(source,current,selected=null) {
    validateRecord(source); validateRecord(current);
    if(source.deviceId!==current.deviceId||source.board!==current.board||source.intent?.virtualDisk!==current.intent?.virtualDisk) throw Error('Restore requires the original physical MCU and board');
    if([...source.entries,...current.entries].some(e=>recoveryName.test(e.path))) throw Error('Unresolved MCU staging files; inspect recovery artifacts before restore');
    const original=new Map(current.entries.map(e=>[e.path,e]));
    const target=new Map(source.entries.map(e=>[e.path,e]));
    const wanted=new Set();
    if(selected===null) for(const name of target.keys()) wanted.add(name);
    else {
        if(!Array.isArray(selected)||!selected.length||new Set(selected).size!==selected.length) throw Error('Select one or more distinct backup entries');
        for(const name of selected){
            if(!target.has(name)) throw Error('Selected entry is not in the verified backup');
            wanted.add(name);
            if(target.get(name).type==='directory') for(const key of target.keys()) if(key.startsWith(name+'/')) wanted.add(key);
            for(let p=parent(name);p;p=parent(p)) wanted.add(p);
        }
    }
    const expected=new Map(original), operations=[];
    const caseNames=new Map(current.entries.map(e=>[e.path.toLowerCase(),e.path]));
    for(const entry of source.entries){
        if(!wanted.has(entry.path)) continue;
        const prior=original.get(entry.path);
        const alias=caseNames.get(entry.path.toLowerCase());
        if(alias&&alias!==entry.path) throw Error('Case-colliding MCU destination');
        if(prior&&prior.type!==entry.type) throw Error('File/directory conflict; resolve manually before restore');
        expected.set(entry.path,entry);
        if(!matches(prior,entry)) operations.push({entry,prior:prior||null});
    }
    const entries=[...expected.values()].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
    const bytes=entries.reduce((n,e)=>n+(e.type==='file'?e.size:0),0);
    if(bytes>MAX_BYTES||entries.length>MAX_ENTRIES) throw Error('Result exceeds verified snapshot limits');
    validateEntries(entries);
    // Parent directories first; boot entry points last, with no automatic reset.
    operations.sort((a,b)=>{
        const rank=e=>e.type==='directory'?0:/^\/(?:boot|main)\.py$/.test(e.path)?2:1;
        return rank(a.entry)-rank(b.entry)||a.entry.path.split('/').length-b.entry.path.split('/').length||
            a.entry.path.localeCompare(b.entry.path);
    });
    return {operations,expected:entries,preserved:current.entries.filter(e=>!wanted.has(e.path)).length,
        selectedCount:wanted.size};
}

// MicroPython deliberately bypasses filesystem and cached extensible
// modules when sys.path is empty. Keep the user module and path untouched
// after obtaining the firmware's native SHA-256 constructor.
function nativeSha256Code(indent=''){
    return [
        'import sys',
        '_mps_saved_path=sys.path',
        'try:',
        ' sys.path=[]',
        ' import hashlib as _mps_native_hash',
        ' _mps_sha256=_mps_native_hash.sha256',
        'finally:',
        ' sys.path=_mps_saved_path'
    ].map(line=>indent+line);
}

function buildMutation(op,entry,prior,token,deviceId,tag,offset=0,hex=''){
    if(!entry||!validPath(entry.path)||!['file','directory'].includes(entry.type)||
        !/^[0-9a-f]{24}$/.test(token)||!/^[0-9a-f]{64}$/.test(deviceId)||
        !/^MPS_RESTORE_[0-9a-f]{24}=$/.test(tag)||
        !['mkdir','stage','append','commit'].includes(op)||
        (op==='mkdir'?entry.type!=='directory':entry.type!=='file')||
        (entry.type==='file'&&(!Number.isSafeInteger(entry.size)||entry.size<0||entry.size>MAX_BYTES||
            !/^[0-9a-f]{64}$/.test(entry.sha256)))||
        (prior&&(prior.path!==entry.path||prior.type!=='file'||!Number.isSafeInteger(prior.size)||prior.size<0||
            !/^[0-9a-f]{64}$/.test(prior.sha256)))||
        !Number.isSafeInteger(offset)||offset<0||offset>MAX_BYTES||
        typeof hex!=='string'||hex.length>CHUNK*2||!/^(?:[0-9a-f]{2})*$/.test(hex)||
        (op==='append'&&(!hex.length||offset+hex.length/2>entry.size))) throw Error('Invalid restore mutation');
    const p=entry.path, base=parent(p)+'/.mps-'+token;
    const code=[
        'def _mps_restore():',
        ' import os, machine, binascii',
        ...nativeSha256Code(' '),
        ' def digest(d): return binascii.hexlify(_mps_sha256(d).digest()).decode()',
        ' if digest(machine.unique_id())!='+JSON.stringify(deviceId)+': raise ValueError("identity")',
        ' p='+JSON.stringify(p),
        ' stage='+JSON.stringify(base+'.tmp'),
        ' old='+JSON.stringify(base+'.bak'),
        ' def stat_or_none(name):',
        '  try: return os.stat(name)',
        '  except OSError as e:',
        '   if e.args and e.args[0]==2: return None',
        '   raise',
        ' def absent(name): return stat_or_none(name) is None',
        ' def file_matches(name,size,sha):',
        '  st=stat_or_none(name)',
        '  if st is None or st[0]&0xf000!=0x8000 or st[6]!=size: return False',
        '  h=_mps_sha256()',
        '  with open(name,"rb") as f:',
        '   while True:',
        '    data=f.read(512)',
        '    if not data: break',
        '    h.update(data)',
        '  return binascii.hexlify(h.digest()).decode()==sha',
        ' def check_target():',
        prior?'  if not file_matches(p,'+prior.size+','+JSON.stringify(prior.sha256)+'): raise ValueError("target changed")':
            '  if not absent(p): raise ValueError("target appeared")'
    ];
    if(op==='mkdir') code.push(' check_target()',' os.mkdir(p)');
    if(op==='stage') code.push(' check_target()',' if not absent(stage) or not absent(old): raise ValueError("staging collision")',
        ' with open(stage,"wb") as f: pass');
    if(op==='append') code.push(
        ' st=stat_or_none(stage)',
        ' if st is None or st[0]&0xf000!=0x8000 or st[6]!='+offset+': raise ValueError("stage changed")',
        ' data=binascii.unhexlify('+JSON.stringify(hex)+')',
        ' with open(stage,"ab") as f:',
        '  if f.write(data)!=len(data): raise OSError("short write")',
        ' if os.stat(stage)[6]!='+(offset+hex.length/2)+': raise ValueError("stage length")');
    if(op==='commit') {
        const newCheck='file_matches(stage,'+entry.size+','+JSON.stringify(entry.sha256)+')';
        const finalCheck='file_matches(p,'+entry.size+','+JSON.stringify(entry.sha256)+')';
        code.push(' if not '+newCheck+': raise ValueError("stage digest")',
            ' check_target()',' if not absent(old): raise ValueError("recovery collision")');
        if(prior) code.push(' os.rename(p,old)');
        // No blind rollback or automatic retry if the outcome is uncertain.
        code.push(' os.rename(stage,p)',' if not '+finalCheck+': raise ValueError("final digest")');
        if(prior) code.push(' if not file_matches(old,'+prior.size+','+JSON.stringify(prior.sha256)+'): raise ValueError("recovery digest")',
            ' os.remove(old)');
    }
    code.push(' print('+JSON.stringify(tag)+'+binascii.hexlify(machine.unique_id()).decode())',
        '_mps_restore()','del _mps_restore');
    return code.join('\n');
}

async function mutate(connection,op,entry,prior,token,deviceId,guard,offset=0,hex=''){
    guard();
    const tag='MPS_RESTORE_'+crypto.randomBytes(12).toString('hex')+'=';
    const code=buildMutation(op,entry,prior,token,deviceId,tag,offset,hex);
    let result;
    try{result=await connection.runCodeSilently(code,45);}
    catch(_){throw Error('Restore operation unconfirmed; inspect MCU before retrying');}
    guard();
    if(!result||result.stderr?.trim()) throw Error('Restore operation unconfirmed; inspect MCU before retrying');
    const lines=String(result.stdout||'').split(/\r?\n/).filter(l=>l.startsWith(tag));
    if(lines.length!==1||uidDigest(lines[0].slice(tag.length), Boolean(virtualFiles.diskFor(connection.portName)))!==deviceId) throw Error('Restore acknowledgement or identity mismatch');
}

async function journal(folder,name,data){
    const handle=await fs.promises.open(path.join(folder,name),'wx',0o600);
    try{await handle.writeFile(JSON.stringify(data));await handle.sync();}
    finally{await handle.close();}
}

async function restoreConnectedMcu({connection,root,source,selected=null,guard,confirm}){
    validateRecord(source);
    guard();
    const backup=await backupConnectedMcu({connection,root,guard});
    const plan=planRestore(source,backup.record,selected);
    if(!plan.operations.length) return {status:'unchanged',restored:0,preserved:plan.preserved,backup};
    if(!await confirm(plan,backup)) return {status:'cancelled',restored:0,preserved:plan.preserved,backup};
    guard();
    const snapshot=()=>readSnapshot((op,remote,offset)=>request(connection,op,remote,offset,source.deviceId,guard),guard);
    // Preflight again after the confirmation dialog; no changed baseline allowed.
    const now=await snapshot();
    if(!diffEntries(backup.record.entries,now).unchanged) throw Error('MCU changed after pre-restore backup; restart inspection');
    guard();
    // Confirm SHA-256 support before any mutation (including directory creation).
    const checkTag='MPS_RESTORE_'+crypto.randomBytes(12).toString('hex')+'=';
    const result=await connection.runCodeSilently([
        'import binascii, machine',
        ...nativeSha256Code(),
        'print('+JSON.stringify(checkTag)+'+binascii.hexlify(_mps_sha256(machine.unique_id()).digest()).decode())'
    ].join('\n'),45);
    guard();
    if(!result||result.stderr?.trim()||String(result.stdout||'').split(/\r?\n/).filter(l=>l===checkTag+source.deviceId).length!==1)
        throw Error('MCU SHA-256/identity preflight failed');
    const token=crypto.randomBytes(12).toString('hex');
    const started={at:new Date().toISOString(),sourceDigest:source.recordSha256,deviceId:source.deviceId,token,
        paths:plan.operations.map(({entry})=>entry.path)};
    await journal(backup.folder,'restore-started.json',started);
    let restored=0;
    try{
        for(const {entry,prior} of plan.operations){
            guard();
            if(entry.type==='directory') await mutate(connection,'mkdir',entry,null,token,source.deviceId,guard);
            else {
                const bytes=Buffer.from(entry.data,'base64');
                await mutate(connection,'stage',entry,prior,token,source.deviceId,guard);
                for(let pos=0;pos<bytes.length;pos+=CHUNK){
                    await mutate(connection,'append',entry,prior,token,source.deviceId,guard,pos,bytes.subarray(pos,pos+CHUNK).toString('hex'));
                }
                await mutate(connection,'commit',entry,prior,token,source.deviceId,guard);
            }
            restored++;
            await journal(backup.folder,'restore-entry-'+restored+'.json',{path:entry.path,verified:true});
        }
        guard();
        const final=await snapshot();
        if(!diffEntries(plan.expected,final).unchanged) throw Error('Final filesystem verification failed');
        guard();
        await journal(backup.folder,'restore-completed.json',{at:new Date().toISOString(),restored,preserved:plan.preserved});
        return {status:'verified',restored,preserved:plan.preserved,backup};
    }catch(_){
        // Retain the pre-restore backup and all recovery evidence; never retry a mutation.
        try{await journal(backup.folder,'restore-uncertain.json',{at:new Date().toISOString(),restored});}catch(_){/* started journal remains */}
        throw Error('Restore interrupted or unconfirmed. '+restored+' entries acknowledged. Inspect the pre-restore backup and .mps recovery files before retrying. Backup: '+path.basename(backup.folder));
    }
}

module.exports={planRestore,buildMutation,mutate,restoreConnectedMcu,CHUNK,nativeSha256Code};
