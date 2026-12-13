'use strict';

const crypto=require('crypto');
const {WebReplClient}=require('./webreplClient');
const {PROBE,parseRuntime}=require('./firmwareRuntime');
const {buildProbeScript,parseMemorySample}=require('./memoryProbe');

const MAX_OUTPUT=16384;
const errors={
    TCP_CONNECT_TIMEOUT:'TCP connection timed out; check Wi-Fi and port 8266.',
    HTTP_UPGRADE_TIMEOUT:'WebSocket upgrade timed out.',
    PASSWORD_PROMPT_TIMEOUT:'WebREPL did not present a password prompt.',
    PASSWORD_REPLY_TIMEOUT:'WebREPL authentication timed out.',
    PASSWORD_REJECTED:'WebREPL password rejected; check Wi-Fi Manager configuration.',
    TCP_UNREACHABLE:'Cannot reach the WebREPL server on TCP port 8266.',
    HTTP_UPGRADE_FAILED:'WebSocket upgrade rejected; check WebREPL server and other clients.',
    LOGIN_FAILED:'WebREPL login failed; close other clients and check credentials.',
    RAW_ENTRY_TIMEOUT:'No raw REPL acknowledgement; check that the MCU is idle.',
    RAW_REPLY_TIMEOUT:'MCU reply timed out; operation outcome unconfirmed.',
    RAW_PROTOCOL:'Invalid raw REPL response; no sample accepted.',
    DEVICE_ERROR:'MCU rejected the probe; check MicroPython runtime support.',
    RESTORE_TIMEOUT:'Friendly REPL prompt not confirmed; reconnect manually.',
    DISCONNECTED:'WebREPL disconnected; operation outcome unconfirmed.',
    OUTPUT_LIMIT:'WebREPL probe exceeded its response limit.',
    SELECTION_CHANGED:'Selected MCU changed; operation cancelled.',
    INVALID_PROBE:'Invalid or missing runtime/memory response; no sample accepted.'
};
function failure(code){const error=new Error(errors[code]||errors.INVALID_PROBE);error.code=code;return error;}
function classify(reason,code,phase){
    if(Object.hasOwn(errors,code))return code;
    if(phase!=='login')return 'DISCONNECTED';
    if(/password rejected/i.test(reason||''))return 'PASSWORD_REJECTED';
    if(/Cannot reach WebREPL/i.test(reason||''))return 'TCP_UNREACHABLE';
    if(/upgrade|handshake/i.test(reason||''))return 'HTTP_UPGRADE_FAILED';
    return 'LOGIN_FAILED';
}

// Dedicated short-lived client. Caller must reserve the endpoint through
// wsQueue and explicitly confirm the MCU is idle. No reset or retry.
function runRawProbe({host,password,source,guard=()=>{},port=8266,clientFactory=(h,p,n)=>new WebReplClient(h,p,n)}){
    if(typeof host!=='string'||!/^[A-Za-z0-9.-]{1,253}$/.test(host)||host.startsWith('.')||
        host.endsWith('.')||host.includes('..')||typeof password!=='string'||!password||
        typeof source!=='string'||!source.trim()||source.length>8192||/[\x00-\x08]/.test(source))
        return Promise.reject(failure('INVALID_PROBE'));
    const token='MPS_PROBE_DONE_'+crypto.randomBytes(12).toString('hex');
    const command=source+'\nprint('+JSON.stringify(token)+')\n';
    const client=clientFactory(host,password,port);
    const start=Date.now();
    return new Promise((resolve,reject)=>{
        let timer,phase='login',done=false,stdout='',pendingError=null;
        let buffer=Buffer.alloc(0);
        const stages=[];
        function settle(error){
            if(done)return;
            done=true;clearTimeout(timer);
            client.onData=null;client.onConnect=null;client.onDisconnect=null;
            client.disconnect();
            if(error)reject(error);
            else resolve({stdout,stages,elapsedMs:Date.now()-start});
        }
        function deadline(ms,code){clearTimeout(timer);timer=setTimeout(()=>settle(failure(code)),ms);}
        function checked(fn){
            if(done)return;
            try{guard();fn();}catch(_){settle(failure('SELECTION_CHANGED'));}
        }
        function send(text){
            try{client.sendText(text);}
            catch(_){settle(failure('DISCONNECTED'));}
        }
        function stage(name){stages.push({name,elapsedMs:Date.now()-start});}
        deadline(15000,'PASSWORD_REPLY_TIMEOUT');
        client.onDisconnect=(reason,code)=>settle(failure(classify(reason,code,phase)));
        client.onConnect=()=>checked(()=>{
            stage('Authenticated');
            phase='entry';
            deadline(5000,'RAW_ENTRY_TIMEOUT');
            send('\x03\x03\x01');
        });
        client.onData=chunk=>checked(()=>{
            buffer=Buffer.concat([buffer,Buffer.from(chunk)]);
            if(buffer.length>MAX_OUTPUT){settle(failure('OUTPUT_LIMIT'));return;}
            if(phase==='entry'){
                const banner=Buffer.from('raw REPL; CTRL-B to exit\r\n>');
                const index=buffer.indexOf(banner);
                if(index<0)return;
                if(index+banner.length!==buffer.length){settle(failure('RAW_PROTOCOL'));return;}
                buffer=Buffer.alloc(0);stage('Raw REPL');
                phase='reply';deadline(10000,'RAW_REPLY_TIMEOUT');
                // Send code with EOT only after the distinct raw banner.
                // Non-empty input means Ctrl+D executes, not soft-resets.
                send(command+'\x04');
            }else if(phase==='reply'){
                const first=buffer.indexOf(4);
                if(first<0)return;
                const second=buffer.indexOf(4,first+1);
                if(second<0||buffer.length<=second+1)return;
                if(buffer.subarray(0,2).toString()!=='OK'||buffer.subarray(second+1).toString()!=='>')
                    pendingError=failure('RAW_PROTOCOL');
                else if(second!==first+1)pendingError=failure('DEVICE_ERROR');
                else{
                    const lines=buffer.subarray(2,first).toString('utf8').split(/\r?\n/);
                    if(lines.filter(l=>l===token).length!==1||lines.filter(Boolean).slice(-1)[0]!==token)
                        pendingError=failure('RAW_PROTOCOL');
                    else{stdout=lines.filter(l=>l!==token).join('\n');stage('Probe response');}
                }
                buffer=Buffer.alloc(0);phase='restore';deadline(5000,'RESTORE_TIMEOUT');send('\x02');
            }else if(phase==='restore'&&/(?:^|\r?\n)>>> $/.test(buffer.toString('utf8'))){
                stage('Friendly REPL restored');
                settle(pendingError);
            }
        });
        checked(()=>client.connect());
    });
}

async function wirelessMemoryProbe(credentials,{collect=false,diagnostics=false,guard,clientFactory,port}={}){
    if(collect&&diagnostics)throw failure('INVALID_PROBE');
    // Measure memory first so the runtime identity probe does not inflate the
    // measured heap unnecessarily. Identity is verified before publishing.
    const source=diagnostics?PROBE:buildProbeScript(collect)+'\n'+PROBE;
    const result=await runRawProbe({...credentials,source,guard,clientFactory,port});
    let identity,sample;
    try{
        identity=parseRuntime(result.stdout);
        if(!diagnostics)sample=parseMemorySample(result.stdout,collect);
    }catch(_){throw failure('INVALID_PROBE');}
    return {identity,sample,stages:result.stages,elapsedMs:result.elapsedMs};
}
module.exports={runRawProbe,wirelessMemoryProbe,classify};
