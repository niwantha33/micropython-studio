'use strict';
// Read-only online verification. Requires gh authenticated for repository
// metadata. Release downloads use the production HTTPS downloader without
// passing GH_TOKEN. No serial, flashing, mutation or publication.
const assert=require('assert');
const {execFileSync}=require('child_process');
const crypto=require('crypto');
const {firmwareRoutes,C3,ARCHIVE_COMMIT,ARCHIVES}=require('../../src/firmwareRoutes');
const {downloadBytes,verifyBytes,approvedArtifact}=require('../../src/firmwareArtifact');
const {verifyUf2,verifyEspBin}=require('../../src/firmwareBinary');
const catalog=require('../../src/debug_firmware.json');
const REPO='niwantha33/micropython_live_dbg_firmware';
const ROOT='https://github.com/'+REPO;
const MAX=16*1024*1024;
const UPSTREAM='a129b2fba1a3348088c94d0462eef16d20874dea';
const profiles=[
    {id:'picow',tag:'v2.6.0',commit:'c705d7f75c2a81aa819e47e81e9438bed7be146d',
        source:'fa76d1d54fa6dfcfd390c43e363d1a343d5e6825',
        board:'RPI_PICO_W',binary:'micropython-studio-picow-debugger-v2.6.0.uf2',
        version:'PicoW-v2.6.0-VERSION.txt',sums:'SHA256SUMS.txt',
        digest:'f60599ccbb1e5ede74a87349b21e10a013d80e7b869aa1ee3072b7cdfa072630',
        transport:'PICO_CDC0=REPL_UPLOAD,PICO_CDC1=DEBUGGER',preview:false},
    {id:'esp32-s3',tag:'v2.6.0-esp32s3-preview',commit:'93ccd4c21eecbf506212d16eb1075aa86b5137d1',
        source:'bafa3c5aac7fa9a83bafdfa9f7c53f997292c0f4',
        board:'ESP32_GENERIC_S3',binary:'micropython-studio-esp32s3-debugger-v2.6.0-preview.bin',
        version:'ESP32S3-v2.6.0-preview-VERSION.txt',sums:'ESP32S3-SHA256SUMS.txt',
        guide:'ESP32S3-READ-ME-FIRST.txt',
        digest:'2dcf6b4a9d063a479e5a833b9831ea689d4ce81ac960395eaba2f741ca251da2',
        transport:'serial-jtag-repl-plus-native-usb-debugger',preview:true}
];
const weekly={
    pico:['Pico/firmware_pico.uf2','RPI_PICO'],
    picow:['Picow/firmware_pico_w.uf2','RPI_PICO_W'],
    pico2:['Pico2/firmware_pico2.uf2','RPI_PICO2'],
    pico2w:['Pico2w/firmware_pico2_w.uf2','RPI_PICO2_W'],
    'esp32-s3':['ESP32S3/firmware_esp32s3.bin','ESP32_GENERIC_S3']
};
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function gh(endpoint,raw=false){
    return execFileSync('gh',['api','--method','GET','-H',
        raw?'Accept: application/vnd.github.raw+json':'Accept: application/vnd.github+json',endpoint],
        {timeout:60000,maxBuffer:MAX,windowsHide:true,stdio:['ignore','pipe','pipe']});
}
function api(endpoint){return JSON.parse(gh('repos/'+REPO+'/'+endpoint).toString('utf8'));}
async function raw(path,commit){
    assert.match(commit,/^[a-f0-9]{40}$/);
    const archived = Object.values(ARCHIVES).some(a=>[a.binary,'VERSION.txt','SHA256SUMS.txt'].some(f=>path===a.folder+'/'+f));
    if (archived) assert.strictEqual(commit,ARCHIVE_COMMIT);
    else assert.match(path,/^(?:TestBuilds\/[A-Za-z0-9_./-]+|ESP32C3\/(?:firmware_esp32c3-serial-debugger\.bin|VERSION\.txt|PROVENANCE\.json|SHA256SUMS\.txt|ESP32C3-preview-bundle\.zip|ESP32C3-READ-ME-FIRST\.md))$/);
    assert.ok(!path.split('/').includes('..'));
    const response=await fetch('https://raw.githubusercontent.com/'+REPO+'/'+commit+'/'+path,
        {redirect:'error',signal:AbortSignal.timeout(60000)});
    assert.strictEqual(response.status,200,'Weekly artifact HTTP failure');
    assert.ok(Number(response.headers.get('content-length')||0)<=MAX,'Weekly artifact too large');
    const chunks=[];let size=0;
    for await(const chunk of response.body){
        size+=chunk.length;assert.ok(size<=MAX,'Weekly artifact too large');chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
}
function versionFields(bytes){
    assert.ok(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=65536);
    const out=Object.create(null);
    for(const line of bytes.toString('utf8').trim().split(/\r?\n/)){
        const i=line.indexOf(': ');
        assert.ok(i>0,'Invalid VERSION field');
        const field=line.slice(0,i);
        assert.ok(!Object.hasOwn(out,field),'Duplicate VERSION field');
        out[field]=line.slice(i+2);
    }
    return out;
}
function validateVersion(bytes,{board,source,digest,transport}){
    const fields=versionFields(bytes);
    assert.strictEqual(fields.board,board);
    assert.strictEqual(fields.source_commit,source);
    assert.strictEqual(fields.micropython_commit,UPSTREAM);
    assert.strictEqual(fields.sha256,digest);
    assert.strictEqual(fields.transport,transport);
}
function validateRelease(meta,p){
    assert.strictEqual(meta.tag_name,p.tag);
    assert.strictEqual(meta.draft,false);
    assert.strictEqual(meta.prerelease,p.preview);
    const names=[p.binary,p.version,p.sums,...(p.guide?[p.guide]:[])];
    assert.ok(Array.isArray(meta.assets)&&meta.assets.length===names.length);
    for(const name of names){
        const matches=meta.assets.filter(a=>a.name===name);
        assert.strictEqual(matches.length,1);
        const asset=matches[0];
        assert.strictEqual(asset.state,'uploaded');
        assert.ok(Number.isSafeInteger(asset.size)&&asset.size>0&&asset.size<=MAX);
        assert.strictEqual(asset.browser_download_url,ROOT+'/releases/download/'+p.tag+'/'+name);
    }
}
function validateBinary(bytes,board){
    if(board==='ESP32_GENERIC_S3')return verifyEspBin(bytes,'esp32s3','0x0');
    // Audit-only support for the exact SDK RP2350-E10 absolute preamble.
    // The full artifact hash is checked before this function; the ordinary
    // managed-flash verifier remains unchanged and rejects this format.
    if (board==='RPI_PICO2'||board==='RPI_PICO2_W') {
        if (Buffer.isBuffer(bytes)&&bytes.length>=512&&bytes.readUInt32LE(28)===0xe48bff57) {
            const first=bytes.subarray(0,512);
            const canonical=Buffer.alloc(512);
            for (const [offset,value] of [[0,0x0a324655],[4,0x9e5d5157],[8,0xa000],
                [12,0x10ffff00],[16,256],[20,0],[24,2],[28,0xe48bff57],
                [288,0x9957e304],[508,0x0ab16f30]]) canonical.writeUInt32LE(value,offset);
            canonical.fill(0xef,32,288);
            assert.ok(first.equals(canonical),'Unsupported RP2350-E10 preamble');
            return verifyUf2(bytes.subarray(512),board);
        }
    }
    return verifyUf2(bytes,board);
}
async function auditRelease(p){
    const meta=api('releases/tags/'+p.tag);
    validateRelease(meta,p);
    const tag=api('commits/'+p.tag);
    assert.strictEqual(tag.sha,p.commit);
    const downloaded={};
    for(const asset of meta.assets){
        const data=await downloadBytes(asset.browser_download_url);
        assert.strictEqual(data.length,asset.size);
        if(asset.digest)assert.strictEqual(asset.digest,'sha256:'+sha(data));
        downloaded[asset.name]=data;
    }
    const bytes=verifyBytes(downloaded[p.binary],p.digest);
    validateBinary(bytes,p.board);
    validateVersion(downloaded[p.version],p);
    assert.strictEqual(downloaded[p.sums].toString('utf8').trim(),p.digest+'  '+p.binary);
    if(p.guide)assert.ok(downloaded[p.guide].length>0);
    return {id:p.id,channel:p.preview?'PREVIEW':'APPROVED',tag:p.tag,commit:p.commit,
        sha256:p.digest,bytes:bytes.length,status:'PASS'};
}
function validateWeekly(row,id,profile,version,binary){
    const [relative,board]=profile;
    assert.strictEqual(row.path,'TestBuilds/'+relative);
    assert.strictEqual(row.hardware_validated,false);
    assert.match(row.source_commit,/^[a-f0-9]{40}$/);
    const transport=board==='ESP32_GENERIC_S3'?'serial-jtag-repl-plus-native-usb-debugger':'PICO_CDC0=REPL_UPLOAD,PICO_CDC1=DEBUGGER';
    validateVersion(version,{board,source:row.source_commit,digest:row.sha256,transport});
    assert.strictEqual(versionFields(version).built_at,row.built_at);
    verifyBytes(binary,row.sha256);
    validateBinary(binary,board);
    return {id,channel:'TEST_ONLY',status:'PASS',sha256:row.sha256,bytes:binary.length};
}
// Review only the exact newly observed weekly C3 candidate. It is distinct
// from the pinned IDE download; a changed digest requires another review.
const C3_WEEKLY = Object.freeze({
    path:'TestBuilds/ESP32C3/firmware_esp32c3-serial-debugger.bin',
    source_commit:'412b1099add6ea06bdfbf396974379d33069520a',
    built_at:'2026-12-14T21:55:38Z',
    sha256:'ea18a662d9888c6817b49b487cbe99f4e9e809dcf6df29bed8f630d544db8268'
});
function validateC3WeeklyMetadata(row,version){
    for(const [key,value] of Object.entries(C3_WEEKLY))assert.strictEqual(row[key],value,key);
    assert.strictEqual(row.hardware_validated,false);
    assert.strictEqual(row.scope_step_revision,null);
    const fields=versionFields(version);
    const required={board:C3.board,source_commit:C3_WEEKLY.source_commit,micropython_commit:UPSTREAM,
        built_at:C3_WEEKLY.built_at,sha256:C3_WEEKLY.sha256,physical_transport:'usb-serial-jtag',
        flash_frequency:'40m',flash_mode:'dio',flash_size:'4MB',user_startup:'enabled',
        serial_credit_revision:'2',pump_protocol:'5',transport_completion:'UNVERIFIED',
        qualification:'UNVALIDATED_SHARED_SERIAL_DEBUGGER'};
    for(const [key,value] of Object.entries(required))assert.strictEqual(fields[key],value,key);
}
async function auditC3Weekly(row,commit){
    const version=await raw('TestBuilds/ESP32C3/VERSION.txt',commit);
    validateC3WeeklyMetadata(row,version);
    const bytes=verifyBytes(await raw(C3_WEEKLY.path,commit),C3_WEEKLY.sha256);
    assert.ok(bytes.length<=4*1024*1024);
    verifyEspBin(bytes,'esp32c3','0x0');
    return {id:'esp32-c3 weekly',channel:'TEST_ONLY',status:'PASS',
        sha256:C3_WEEKLY.sha256,bytes:bytes.length,commit,ideRoute:'NOT_EXPOSED'};
}
async function auditC3Folder(){
    const prefix='ESP32C3/';
    const files=[C3.binary,'VERSION.txt','PROVENANCE.json','ESP32C3-preview-bundle.zip','ESP32C3-READ-ME-FIRST.md'];
    const sums=(await raw(prefix+'SHA256SUMS.txt',C3.commit)).toString('utf8').trim().split(/\r?\n/);
    assert.strictEqual(sums.length,files.length);
    const expected=new Map();
    for(const line of sums){
        const match=/^([a-f0-9]{64})  (.+)$/.exec(line);
        assert.ok(match&&files.includes(match[2])&&!expected.has(match[2]));
        expected.set(match[2],match[1]);
    }
    const contents={};
    for(const file of files)contents[file]=verifyBytes(await raw(prefix+file,C3.commit),expected.get(file));
    const bytes=verifyBytes(contents[C3.binary],C3.sha256);
    assert.ok(bytes.length<=4*1024*1024);
    verifyEspBin(bytes,'esp32c3','0x0');
    const version=versionFields(contents['VERSION.txt']);
    const required={board:C3.board,source_commit:C3.source,micropython_commit:UPSTREAM,
        sha256:C3.sha256,physical_transport:'usb-serial-jtag',flash_frequency:'40m',flash_mode:'dio',
        flash_size:'4MB',user_startup:'enabled',serial_credit_revision:'2',pump_protocol:'5',
        qualification:'UNVALIDATED_SHARED_SERIAL_DEBUGGER',transport_completion:'UNVERIFIED'};
    for(const [key,value] of Object.entries(required))assert.strictEqual(version[key],value,key);
    const provenance=JSON.parse(contents['PROVENANCE.json'].toString('utf8'));
    assert.strictEqual(provenance.channel,'TEST_ONLY');
    assert.strictEqual(provenance.hardware_validated,false);
    assert.strictEqual(provenance.firmware_source_commit,C3.source);
    assert.strictEqual(provenance.firmware_sha256,C3.sha256);
    assert.strictEqual(provenance.archive_sha256,sha(contents['ESP32C3-preview-bundle.zip']));
    assert.strictEqual(provenance.workflow_run,49095976736);
    assert.strictEqual(provenance.artifact_id,16668976776);
    return {id:'esp32-c3',channel:'TEST_ONLY',status:'PASS',sha256:C3.sha256,bytes:bytes.length,commit:C3.commit};
}
async function auditBoardArchive(id){
    const a=ARCHIVES[id];
    const prefix=a.folder+'/';
    const bytes=verifyBytes(await raw(prefix+a.binary,ARCHIVE_COMMIT),a.sha256);
    const sums=await raw(prefix+'SHA256SUMS.txt',ARCHIVE_COMMIT);
    assert.strictEqual(sums.toString('utf8').trim(),a.sha256+'  '+a.binary);
    const version=await raw(prefix+'VERSION.txt',ARCHIVE_COMMIT);
    const board=catalog.boards.find(b=>b.id===id);
    validateVersion(version,{board:board.board_id,source:a.source,digest:a.sha256,
        transport:id==='esp32-s3'?'serial-jtag-repl-plus-native-usb-debugger':'PICO_CDC0=REPL_UPLOAD,PICO_CDC1=DEBUGGER'});
    validateBinary(bytes,board.board_id);
    if(id==='pico2w') assert.strictEqual(versionFields(version).qualification,'UNVALIDATED');
    return {id:id+' board archive',channel:id==='picow'?'APPROVED':'TEST_ONLY',status:'PASS',
        sha256:a.sha256,bytes:bytes.length,commit:ARCHIVE_COMMIT};
}
async function main(){
    const routes=firmwareRoutes(catalog.boards);
    assert.strictEqual(routes.filter(x=>x.kind==='approved').length,1);
    approvedArtifact(catalog.boards.find(b=>b.id==='picow'));
    const report={schema:1,scope:'PUBLIC_FIRMWARE_BYTES_AND_ROUTES',status:'FAIL',
        physicalHardware:'NOT RUN',flashing:'DISABLED',rows:[]};
    async function check(id,fn){
        try{report.rows.push(await fn());console.log(id+' PASS');}
        catch(error){
            const reason=error.code==='ERR_ASSERTION'?'VALIDATION_ASSERTION':error.name==='TimeoutError'?'TIMEOUT':'DOWNLOAD_OR_VALIDATION_ERROR';
            report.rows.push({id,status:'FAIL',reason});console.log(id+' FAIL '+reason);
        }
    }
    for(const p of profiles)await check(p.id+' release',()=>auditRelease(p));
    await check('esp32-c3 pinned folder',auditC3Folder);
    for(const id of Object.keys(ARCHIVES)) await check(id+' board archive',()=>auditBoardArchive(id));
    try{
        const commit=api('commits/main').sha;
        assert.match(commit,/^[a-f0-9]{40}$/);
        report.distributionCommit=commit;
        const manifest=JSON.parse((await raw('TestBuilds/LATEST.json',commit)).toString('utf8'));
        assert.strictEqual(manifest.channel,'TEST_ONLY');
        for(const [id,profile] of Object.entries(weekly)){
            await check(id+' weekly',async()=>{
                const row=manifest.boards[id],relative=profile[0];
                assert.ok(row);
                const folder=relative.slice(0,relative.lastIndexOf('/'));
                return validateWeekly(row,id,profile,await raw('TestBuilds/'+folder+'/VERSION.txt',commit),
                    await raw('TestBuilds/'+relative,commit));
            });
        }
        // Detect newly published C3 evidence, never silently promote its route.
        const releases=api('releases?per_page=100');
        const c3=manifest.boards['esp32-c3'];
        const preview=releases.some(x=>x.tag_name==='v2.8.0-esp32c3-preview'&&!x.draft);
        // This exact weekly candidate is reviewed as a distribution artifact only.
        // It does not change the IDE route or qualify the firmware on hardware.
        if(c3)await check('esp32-c3 weekly',()=>auditC3Weekly(c3,commit));
        if(preview)report.rows.push({id:'esp32-c3 additional preview channel',status:'REVIEW_REQUIRED'});
        report.rows.push({id:'esp32',status:'UNAVAILABLE'});
        report.rows.push({id:'esp32-s2',status:'UNAVAILABLE'});
    }catch(_){report.rows.push({id:'distribution-manifest',status:'FAIL'});}
    const failed=report.rows.some(row=>row.status==='FAIL'||row.status==='REVIEW_REQUIRED');
    report.status=failed?'FAIL':'AVAILABLE_ROUTES_PASS';
    report.c3ReleaseIntegration='TEST_ONLY_PINNED_FOLDER; PRODUCTION_BLOCKED';
    // Public evidence contains only fixed IDs, public commits/digests and counts.
    console.log(JSON.stringify(report,null,2));
    process.exitCode=failed?1:0;
}
if(require.main===module)main().catch(()=>{console.error('Firmware audit setup failed');process.exitCode=1;});
module.exports={profiles,weekly,validateVersion,validateRelease,validateWeekly,versionFields,validateBinary,validateC3WeeklyMetadata,C3_WEEKLY};
