'use strict';
// Host-only firmware qualification. No VS Code download, no physical ports,
// no network, no real flashing subprocesses. Uses the production JS modules
// and command handlers with injected transport/process/UI fixtures.
const fs=require('fs');
const path=require('path');
const { spawnSync }=require('child_process');
const root=path.resolve(__dirname,'../..');
const required=['firmwareSafety.test.js','firmwareIdentityArtifact.test.js','firmwareBinary.test.js',
    'firmwareRuntime.test.js','firmwareBackup.test.js','firmwareWorkflow.test.js',
    'simpleFirmwareDownload.test.js','debugFirmwareSafety.test.js'];
async function main(){
    const arg=process.argv.slice(2);
    if(arg.length && (arg.length!==2 || arg[0]!=='--report'))throw Error('Usage: firmware.cjs [--report FILE]');
    const target=arg.length?path.resolve(arg[1]):path.join(root,'reports','qualification','firmware-host.json');
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.rmSync(target,{force:true}); // Never let a failed run reuse old evidence.
    const tests=[];
    const records=[];
    let group='';
    let file='';
    global.suite=(name,fn)=>{group=name;fn();};
    global.test=(name,fn)=>tests.push({file,title:group+' / '+name,fn});
    for(const name of required){
        file=name;
        const count=tests.length;
        require(path.join(root,'test',name));
        if(tests.length===count)throw Error('Missing tests in '+name);
    }
    for(const {file,title,fn} of tests){
        const start=Date.now();
        let timer;
        try{
            await Promise.race([Promise.resolve().then(fn),new Promise((_,reject)=>{
                timer=setTimeout(()=>reject(Error('Test timed out')),15000);
            })]);
            records.push({file,title,status:'PASS',elapsedMs:Date.now()-start});
            console.log('PASS '+title);
        }catch(error){
            records.push({file,title,status:'FAIL',error:error.message,elapsedMs:Date.now()-start});
            console.error('FAIL '+title+': '+error.message);
        }finally{clearTimeout(timer);}
    }
    delete global.suite;
    delete global.test;
    const git=spawnSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',timeout:5000});
    const state=spawnSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8',timeout:5000});
    const report={schema:1,scope:'HOST MOCKS ONLY',commit:git.status===0?git.stdout.trim():'UNKNOWN',
        dirty:state.status!==0||Boolean(state.stdout.trim()),at:new Date().toISOString(),
        status:records.length&&records.every(x=>x.status==='PASS')?'PASS':'FAIL',
        desktop:'NOT RUN',physicalHardware:'NOT RUN',managedFirmwareRelease:'BLOCKED',
        total:records.length,passed:records.filter(x=>x.status==='PASS').length,
        failed:records.filter(x=>x.status==='FAIL').length,records};
    fs.writeFileSync(target,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
    console.log('Firmware host qualification: '+report.status+' ('+report.passed+'/'+report.total+')');
    console.log('Physical hardware: NOT RUN; managed firmware release: BLOCKED');
    process.exitCode=report.status==='PASS'?0:1;
}
main().catch(error=>{console.error(error.stack||error.message);process.exitCode=1;});
