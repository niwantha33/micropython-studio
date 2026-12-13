'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('./environmentUse');
const { getVenvPythonPathFolder, getVenvToolPath } = require('./commonFxn');
const { scanUsb, usbIdentity, sameUsbIdentity } = require('./firmwareIdentity');

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_ENTRIES = 512;
const MAX_RECORD = 8 * 1024 * 1024;
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const validDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const BACKUP_PROBE = [
    'def _mps_backup():',
    ' import os, machine, binascii, json',
    ' count=0',
    ' total=0',
    ' def emit(v): print("MPS_BACKUP="+json.dumps(v))',
    ' def walk(root, depth):',
    '  nonlocal count,total',
    '  if depth>12: raise ValueError("depth limit")',
    '  for name in sorted(os.listdir(root)):',
    '   count+=1',
    '   if count>512: raise ValueError("entry limit")',
    '   p=(root if root!="/" else "")+"/"+name',
    '   st=os.stat(p)',
    '   mode=st[0]&0xf000',
    '   if mode==0x4000:',
    '    emit(["D",p])',
    '    walk(p,depth+1)',
    '   elif mode==0x8000:',
    '    emit(["F",p,st[6]])',
    '    n=0',
    '    with open(p,"rb") as f:',
    '     while True:',
    '      b=f.read(256)',
    '      if not b: break',
    '      n+=len(b)',
    '      total+=len(b)',
    '      if total>4194304: raise ValueError("byte limit")',
    '      emit(["B",binascii.hexlify(b).decode()])',
    '    if n!=st[6]: raise ValueError("file changed")',
    '    emit(["E"])',
    '   else: raise ValueError("unsupported file type")',
    ' emit(["START",binascii.hexlify(machine.unique_id()).decode()])',
    ' walk("/",0)',
    ' emit(["DONE",count,total,binascii.hexlify(machine.unique_id()).decode()])',
    '_mps_backup()',
    'del _mps_backup'
].join('\n');

function validPath(value) {
    if (typeof value !== 'string' || !value.startsWith('/') || value.length > 240) return false;
    // Portable export subset. Reject instead of silently omitting a file.
    return value.slice(1).split('/').every(part => /^[A-Za-z0-9_. -]{1,80}$/.test(part) &&
        part !== '.' && part !== '..' && !/[. ]$/.test(part) &&
        !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}
function uidDigest(uid) {
    if (typeof uid !== 'string' || !/^(?:[a-f0-9]{2}){4,64}$/i.test(uid) || /^0+$/.test(uid)) throw new Error('Invalid MCU identity');
    return hash(Buffer.from(uid,'hex'));
}
function validateEntries(entries) {
    if (!Array.isArray(entries) || entries.length > MAX_ENTRIES) throw new Error('Invalid backup entry count');
    let total = 0;
    const names = new Map();
    const exactNames = new Map();
    for (const e of entries) {
        if (!e || !validPath(e.path) || names.has(e.path.toLowerCase())) throw new Error('Invalid or colliding backup path');
        const parent = e.path.slice(0,e.path.lastIndexOf('/'));
        if (parent && exactNames.get(parent) !== 'directory') throw new Error('Missing backup parent directory');
        if (e.type === 'file') {
            if (typeof e.data !== 'string' || e.data.length > MAX_BYTES * 2 || !validDigest(e.sha256)) throw new Error('Invalid backup file');
            const bytes = Buffer.from(e.data,'base64');
            if (bytes.toString('base64') !== e.data || bytes.length !== e.size || hash(bytes) !== e.sha256) throw new Error('Backup file checksum mismatch');
            total += bytes.length;
            if (total > MAX_BYTES) throw new Error('Backup byte limit');
        } else if (e.type !== 'directory') throw new Error('Invalid backup entry type');
        names.set(e.path.toLowerCase(), e.type);
        exactNames.set(e.path, e.type);
    }
    return total;
}
function parseSnapshot(stdout, expectedDevice) {
    const rows = String(stdout).split(/\r?\n/).filter(line => line.startsWith('MPS_BACKUP=')).map(line => JSON.parse(line.slice(11)));
    if (rows.length < 2 || rows[0][0] !== 'START' || rows.at(-1)[0] !== 'DONE' ||
        uidDigest(rows[0][1]) !== expectedDevice || uidDigest(rows.at(-1)[3]) !== expectedDevice) throw new Error('Incomplete or wrong-device backup');
    const entries = [];
    let file = null, total = 0;
    for (const row of rows.slice(1,-1)) {
        if (row[0] === 'D' && !file && validPath(row[1])) entries.push({type:'directory',path:row[1]});
        else if (row[0] === 'F' && !file && validPath(row[1]) && Number.isInteger(row[2]) && row[2]>=0 && row[2]<=MAX_BYTES) file={path:row[1],size:row[2],chunks:[],count:0};
        else if (row[0] === 'B' && file && typeof row[1]==='string' && /^(?:[a-f0-9]{2}){1,256}$/.test(row[1])) {
            const bytes=Buffer.from(row[1],'hex');
            file.count+=bytes.length; total+=bytes.length;
            if (file.count>file.size || total>MAX_BYTES) throw new Error('Backup byte limit or size mismatch');
            file.chunks.push(bytes);
        } else if (row[0]==='E' && file && file.count===file.size) {
            const bytes=Buffer.concat(file.chunks);
            entries.push({type:'file',path:file.path,size:file.size,sha256:hash(bytes),data:bytes.toString('base64')});
            file=null;
        } else throw new Error('Invalid backup stream');
        if (entries.length>MAX_ENTRIES) throw new Error('Backup entry limit');
    }
    if (file || rows.at(-1)[1]!==entries.length || rows.at(-1)[2]!==total || validateEntries(entries)!==total) throw new Error('Incomplete backup stream');
    return entries;
}

async function snapshot(port, usb, deviceId, guard) {
    const check = async () => {
        guard();
        if (!sameUsbIdentity(usb,usbIdentity(port,await scanUsb()))) throw new Error('Backup target USB changed');
        guard();
    };
    await check();
    const mpremote=getVenvToolPath(getVenvPythonPathFolder(),'mpremote');
    const output=await new Promise((resolve,reject)=>execFile(mpremote,['connect',port,'resume','exec',BACKUP_PROBE],
        {timeout:180000,maxBuffer:16*1024*1024,windowsHide:true},(error,stdout)=>{
            if(error) reject(new Error('Filesystem backup probe failed or exceeded limits'));
            else resolve(stdout);
        }));
    await check();
    return parseSnapshot(output,deviceId);
}

async function writeExclusive(file, bytes) {
    const handle=await fs.promises.open(file,'wx',0o600);
    try { await handle.writeFile(bytes); await handle.sync(); }
    finally { await handle.close(); }
}
function validateRecord(record) {
    if (!record || record.schema!==1 || !validDigest(record.deviceId) || !validDigest(record.recordSha256) ||
        !validDigest(record.snapshotSha256) || typeof record.board!=='string' ||
        hash(JSON.stringify(record.entries))!==record.snapshotSha256) throw new Error('Backup manifest integrity mismatch');
    const { recordSha256, ...payload } = record;
    if (hash(JSON.stringify(payload))!==recordSha256) throw new Error('Backup metadata checksum mismatch');
    validateEntries(record.entries);
    return record;
}
async function readRecord(file) {
    const stat=await fs.promises.stat(file);
    if (!stat.isFile() || stat.size>MAX_RECORD) throw new Error('Invalid backup manifest size');
    return validateRecord(JSON.parse(await fs.promises.readFile(file,'utf8')));
}
async function createBackup({root,port,usb,before,board,intent,guard}) {
    return createVerifiedBackup({root,before,board,intent,guard,
        readSnapshot:()=>snapshot(port,usb,before.deviceId,guard)});
}
async function createVerifiedBackup({root,before,board,intent,guard,readSnapshot}) {
    guard();
    const first=await readSnapshot();
    validateEntries(first);
    guard();
    const second=await readSnapshot();
    validateEntries(second);
    const digest=hash(JSON.stringify(first));
    if (hash(JSON.stringify(second))!==digest) throw new Error('Filesystem changed during backup; no write allowed');
    guard();
    await fs.promises.mkdir(root,{recursive:true,mode:0o700});
    const folder=await fs.promises.mkdtemp(path.join(root,'fw-'));
    const file=path.join(folder,'backup.json');
    const record={schema:1,createdAt:new Date().toISOString(),deviceId:before.deviceId,
        board,previousRuntime:before,intent,entries:first,snapshotSha256:digest};
    record.recordSha256=hash(JSON.stringify(record));
    try {
        guard();
        const pending=path.join(folder,'backup.pending');
        await writeExclusive(pending,JSON.stringify(record));
        const check=await readRecord(pending);
        if (check.snapshotSha256!==digest || check.deviceId!==before.deviceId) throw new Error('Backup readback mismatch');
        guard();
        // Only expose backup.json after the complete record passes readback.
        await fs.promises.rename(pending,file);
        guard();
        return {folder,file,record:check};
    } catch (error) {
        // Remove only the unique folder created by this attempt, never a prior backup.
        await fs.promises.rm(folder,{recursive:true,force:true});
        throw error;
    }
}
async function journal(backup,stage) {
    if (!backup || !['write-started','write-observed','write-unknown'].includes(stage)) throw new Error('Invalid recovery event');
    await writeExclusive(path.join(backup.folder,stage+'.json'),JSON.stringify({stage,at:new Date().toISOString(),snapshotSha256:backup.record.snapshotSha256}));
}
function diffEntries(previous,current) {
    validateEntries(previous); validateEntries(current);
    const before=new Map(previous.map(e=>[e.path,e]));
    const after=new Map(current.map(e=>[e.path,e]));
    const missing=[],changed=[],added=[];
    for (const [name,e] of before) {
        const next=after.get(name);
        if (!next) missing.push(name);
        else if (e.type!==next.type || (e.type==='file' && e.sha256!==next.sha256)) changed.push(name);
    }
    for (const name of after.keys()) if (!before.has(name)) added.push(name);
    return {missing,changed,added,unchanged:missing.length===0 && changed.length===0 && added.length===0};
}
async function compareAfter(backup,port,usb,guard) {
    const current=await snapshot(port,usb,backup.record.deviceId,guard);
    const result=diffEntries(backup.record.entries,current);
    await writeExclusive(path.join(backup.folder,'filesystem-after.json'),JSON.stringify({
        at:new Date().toISOString(),snapshotSha256:backup.record.snapshotSha256,...result}));
    return result;
}
async function exportBackup(record,destination) {
    validateRecord(record);
    // Only create a new isolated directory; never overwrite user files.
    const root=await fs.promises.mkdtemp(path.join(destination,'mps-recovery-'));
    for (const entry of record.entries) {
        const file=path.join(root,...entry.path.slice(1).split('/'));
        if (entry.type==='directory') await fs.promises.mkdir(file,{mode:0o700});
        else {
            const bytes=Buffer.from(entry.data,'base64');
            await writeExclusive(file,bytes);
            if(hash(await fs.promises.readFile(file))!==entry.sha256) throw new Error('Recovery export verification failed');
        }
    }
    return root;
}
module.exports={parseSnapshot,validateEntries,validateRecord,readRecord,createBackup,journal,exportBackup,diffEntries,compareAfter,createVerifiedBackup,validPath,uidDigest,MAX_BYTES,MAX_ENTRIES};
