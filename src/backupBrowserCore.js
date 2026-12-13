'use strict';

const fs = require('fs');
const path = require('path');
const { TextDecoder } = require('util');
const { validateRecord, diffEntries } = require('./firmwareBackup');

const MAX_MANIFEST = 8 * 1024 * 1024;
const MAX_PREVIEW = 128 * 1024;
const MAX_HISTORY = 200;
const safeId = value => typeof value === 'string' && /^fw-[A-Za-z0-9]{6}$/.test(value);

async function loadBackup(root, id, expectedDigest) {
    if (!safeId(id)) throw new Error('Invalid backup folder identifier');
    const rootStat = await fs.promises.lstat(root);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('Invalid backup storage');
    const directory = path.join(root,id);
    const dirStat = await fs.promises.lstat(directory);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) throw new Error('Invalid backup folder');
    const file = path.join(directory,'backup.json');
    const stat = await fs.promises.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_MANIFEST) throw new Error('Invalid backup manifest');
    const handle = await fs.promises.open(file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    let record;
    try {
        const opened = await handle.stat();
        if (!opened.isFile() || opened.size !== stat.size || opened.ino !== stat.ino || opened.dev !== stat.dev) {
            throw new Error('Backup manifest changed during open');
        }
        const buffer = Buffer.alloc(opened.size+1);
        let count = 0;
        while (count < buffer.length) {
            const result = await handle.read(buffer,count,buffer.length-count,count);
            if (!result.bytesRead) break;
            count += result.bytesRead;
        }
        if (count !== opened.size) throw new Error('Backup manifest changed during read');
        record = validateRecord(JSON.parse(buffer.subarray(0,count).toString('utf8')));
    } finally { await handle.close(); }
    if (expectedDigest && record.recordSha256 !== expectedDigest) throw new Error('Backup changed; refresh the browser');
    return record;
}

function summarize(id, record) {
    validateRecord(record);
    const files = record.entries.filter(e=>e.type==='file');
    const date = typeof record.createdAt === 'string' ? Date.parse(record.createdAt) : NaN;
    const board = /^[A-Za-z0-9_ -]{1,80}$/.test(record.board) ? record.board : 'Unknown board';
    return {id,board,deviceId:record.deviceId,
        createdAt:Number.isFinite(date)?new Date(date).toISOString():'Unknown date',
        timestamp:Number.isFinite(date)?date:0,
        files:files.length,directories:record.entries.length-files.length,
        bytes:files.reduce((n,e)=>n+e.size,0),digest:record.recordSha256};
}

async function listBackups(root, guard=()=>{}) {
    let names;
    try {
        const stat = await fs.promises.lstat(root);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Invalid backup storage');
        names = await fs.promises.readdir(root,{withFileTypes:true});
    } catch (error) {
        if (error.code==='ENOENT') return {records:[],invalid:0,incomplete:0,omitted:0};
        throw error;
    }
    const eligible = names.filter(e=>safeId(e.name));
    // Explicitly bound history scanning without silently hiding the count.
    const selected = eligible.slice(0,MAX_HISTORY);
    const records=[];
    let invalid=0,incomplete=0;
    for (const entry of selected) {
        guard();
        try {
            const record=await loadBackup(root,entry.name);
            records.push(summarize(entry.name,record));
        } catch (error) {
            if (entry.isDirectory() && error.code==='ENOENT') incomplete++;
            else invalid++;
        }
    }
    guard();
    records.sort((a,b)=>b.timestamp-a.timestamp || a.id.localeCompare(b.id));
    return {records,invalid,incomplete,omitted:eligible.length-selected.length};
}

function compareBackups(before,after) {
    validateRecord(before);
    validateRecord(after);
    if (before.deviceId!==after.deviceId || before.board!==after.board) {
        throw new Error('Compare snapshots from the same MCU and board only');
    }
    const result=diffEntries(before.entries,after.entries);
    const a=new Map(before.entries.map(e=>[e.path,e]));
    const b=new Map(after.entries.map(e=>[e.path,e]));
    const sets={added:new Set(result.added),removed:new Set(result.missing),changed:new Set(result.changed)};
    const rows=[...new Set([...a.keys(),...b.keys()])].sort().map(remote=>{
        const status=sets.added.has(remote)?'added':sets.removed.has(remote)?'removed':
            sets.changed.has(remote)?'changed':'unchanged';
        return {path:remote,status,before:a.get(remote)||null,after:b.get(remote)||null};
    });
    return {rows,counts:rows.reduce((n,e)=>{n[e.status]++;return n;},
        {added:0,removed:0,changed:0,unchanged:0})};
}

function metadata(entry) {
    if (!entry) return 'Not present in this snapshot';
    if (entry.type==='directory') return 'Directory';
    return 'File: '+entry.size+' bytes\nSHA-256: '+entry.sha256;
}

function textContent(entry) {
    if (!entry || entry.type!=='file' || entry.size>MAX_PREVIEW) return null;
    const bytes=Buffer.from(entry.data,'base64');
    // Do not misrepresent binary data as text, including control-heavy files.
    if (bytes.some(b=>b<32 && b!==9 && b!==10 && b!==13 || b===127)) return null;
    try {
        return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    } catch (_) { return null; }
}

function previewPair(row) {
    const left=textContent(row.before), right=textContent(row.after);
    const canText=(row.before===null || left!==null) && (row.after===null || right!==null) &&
        (row.before!==null || row.after!==null);
    return canText?{kind:'text',left:left??'',right:right??''}:
        {kind:'metadata',left:metadata(row.before),right:metadata(row.after)};
}

module.exports={loadBackup,listBackups,summarize,compareBackups,metadata,textContent,previewPair,MAX_PREVIEW};
