'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');
const { EventEmitter } = require('events');
const crypto = require('crypto');

function load(name, overrides) {
    const file=path.resolve(__dirname,'../src',name);
    const nativeRequire=createRequire(file);
    const module={exports:{}};
    const localRequire=id=>Object.prototype.hasOwnProperty.call(overrides,id)?overrides[id]:nativeRequire(id);
    vm.compileFunction(fs.readFileSync(file,'utf8'),['require','module','exports','__dirname','__filename'],
        {filename:file})(localRequire,module,module.exports,path.dirname(file),file);
    return module.exports;
}
const rootUsb={port:'COM22',vidpid:'2E8A:0005',serial:'ABC',location:'1-4:x.0',interface:''};
const board={port:'COM22',board:'RPI_PICO_W',variant:'',serial:'ABC'};
const runtime={deviceId:'a'.repeat(64),machine:'Raspberry Pi Pico W with RP2040',version:[1,27,0]};
const output=()=>({show(){},appendLine(){}});
function pico(failure) {
    const events=[];
    const usb={...rootUsb};
    let scans=0,probes=0;
    const warnings=[];
    const mock={
        './firmwareReleasePolicy':{destructiveFirmwareAllowed:()=>true,requireDestructiveFirmwareAllowed(){}}, // test-only loader injection
        vscode:{debug:{activeDebugSession:null},window:{
            showQuickPick:async items=>items[0],
            showWarningMessage:async (message,_options,button)=>{warnings.push(message);return button;},
            showErrorMessage:message=>events.push('error:'+message)
        }},
        './environmentUse':{execFile(_exe,args,_opts,cb){
            if(args[0]==='list'){scans++;cb(null,JSON.stringify([board]));}
            else if(args[0]==='flash'){
                events.push('write');
                cb(failure==='write'?new Error('writer failed'):null,'','');
            } else throw new Error('Unexpected process');
        }},
        './commonFxn':{getVenvPythonPathFolder:()=>'/test',getVenvToolPath:()=>'/test/mpflash'},
        './connectionManager':{isConnected:false},
        './firmwareIdentity':{
            scanUsb:async()=>{if(failure==='usb'&&scans>1)return [];return [usb];},
            usbIdentity:(_port,rows)=>rows[0]||null,
            sameUsbIdentity:(a,b)=>Boolean(a&&b&&a.serial===b.serial),
            picoProfile:()=> 'picow'
        },
        './firmwareRuntime':{
            probeRuntime:async()=>{probes++;events.push('probe'+probes);return failure==='swap'&&probes===2?{...runtime,deviceId:'b'.repeat(64)}:runtime;},
            runtimeMatchesBoard:()=>failure!=='wrong-board',
            verifyRuntime:()=>{events.push('runtime');if(failure==='runtime')throw Error('runtime mismatch');return {version:'1.27.0'};}
        },
        './firmwareBackup':{
            createBackup:async()=>{events.push('backup');if(failure==='backup')throw Error('disk full');return {file:'/backup',folder:'/backup'};},
            journal:async(_b,stage)=>{events.push(stage);if(failure==='journal'&&stage==='write-started')throw Error('disk full');},
            compareAfter:async()=>{events.push('compare');if(failure==='compare')throw Error('read failed');return {unchanged:true};}
        }
    };
    return {events,warnings,run:()=>load('flashFirmware.js',mock).flashFirmware(output(),{globalStorageUri:{fsPath:'/host'}})};
}

function esp(root,failure,chip='esp32s3',backupFirst=true) {
    const events=[];
    let handler, dispose, done;
    const completion=new Promise(resolve=>{done=resolve;});
    const messages=[];
    const device={...rootUsb,vidpid:'303A:1001'};
    const before={deviceId:'a'.repeat(64),machine:chip+' module with '+chip,version:[1,27,0]};
    let probes=0;
    const panel={webview:{html:'',postMessage(msg){messages.push(msg);if(msg.type==='processState'&&!msg.running)done();},
        onDidReceiveMessage(fn){handler=fn;}},onDidDispose(fn){dispose=fn;},reveal(){}};
    const bin=path.join(root,'image.bin');
    const ids={esp32:0,esp32s2:2,esp32s3:9,esp32c3:5};
    const bytes=Buffer.alloc(1024);bytes[0]=0xe9;bytes[1]=1;
    bytes.writeUInt16LE(failure==='wrong-chip' ? (ids[chip]===5?9:5) : ids[chip],12);fs.writeFileSync(bin,bytes);
    const offset=['esp32','esp32s2'].includes(chip)?'0x1000':'0x0';
    const context={extensionPath:root,globalStorageUri:{fsPath:root},globalState:{get:(_k,v)=>v}};
    const shell={isConnected:['idle-shell','idle-erase','idle-consent-cancel','disconnect-failed','changed-owner','script','other-port'].includes(failure),
        portName:failure==='other-port'?'COM23':failure==='busy'?null:'COM22',
        daemonProcess:['busy','idle-shell','idle-erase','idle-consent-cancel','disconnect-failed','changed-owner','script','other-port'].includes(failure)?{}:null,
        isScriptRunning:failure==='script',
        async disconnect(){events.push('disconnect');if(failure!=='disconnect-failed'){this.daemonProcess=null;this.isConnected=false;}}};
    const mock={
        './firmwareReleasePolicy':require('../src/firmwareReleasePolicy'),
        './wsQueue':{pending:failure==='queued'?1:0},
        vscode:{ViewColumn:{One:1},debug:{activeDebugSession:null},window:{createWebviewPanel:()=>panel,
            showWarningMessage:async(_m,_o,button,protectedButton)=>{if(failure==='changed-owner')shell.daemonProcess={};return ['consent','idle-consent-cancel'].includes(failure)?undefined:backupFirst?protectedButton:button;}}},
        './environmentUse':{
            execFile(_exe,_args,_opts,cb){cb(null,JSON.stringify([{port:'COM22',desc:'Fixture'}]));},
            spawn(_exe,args){
                const command=['flash-id','write-flash','verify-flash','erase-flash'].find(x=>args.includes(x));
                assert.ok(command);assert.ok(!args.includes('--force'));
                const stage=command.replaceAll('-','_');events.push(stage);
                if(stage==='write_flash'||stage==='verify_flash') {
                    assert.strictEqual(args[args.indexOf('--flash-size')+1],'keep');
                    assert.strictEqual(args[args.indexOf('--chip')+1],chip);
                }
                const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();
                let closed=false;
                const finish=code=>{if(!closed){closed=true;child.emit('close',code);}};
                child.kill=()=>finish(null);
                queueMicrotask(()=>{
                    if(failure==='cancel'&&stage==='write_flash'){void handler({command:'stopProcess'});return;}
                    finish(failure===stage?1:0);
                });
                return child;
            }
        },
        './commonFxn':{getVenvPythonPathFolder:()=>root,getVenvPythonPath:()=>bin},
        './connectionManager':shell,
        './firmwareIdentity':{
            scanUsb:async()=>failure==='usb'&&events.includes('write_flash')?[]:[device],
            usbIdentity:(_p,rows)=>rows[0]||null,
            sameUsbIdentity:(a,b)=>Boolean(a&&b&&a.serial===b.serial)
        },
        './firmwareRuntime':{
            probeRuntime:async()=>{events.push('probe'+(++probes));if(failure==='blank'||failure==='probe')throw Error('No MicroPython runtime');return before;},
            runtimeMatchesBoard:()=>true,
            verifyRuntime:()=>{events.push('runtime');if(failure==='runtime')throw Error('runtime mismatch');return {sameMcuObserved:true};}
        },
        './firmwareBackup':{
            createBackup:async()=>{events.push('backup');if(failure==='backup')throw Error('disk full');return {file:'/backup'};},
            journal:async(_b,stage)=>{events.push(stage);if(failure==='journal'&&stage==='write-started')throw Error('disk full');},
            compareAfter:async()=>{events.push('compare');return {unchanged:true};}
        }
    };
    return {events,messages,run:async(action='startFlash')=>{
        await load('espFlashTool.js',mock).openEspFlashTool(context,output(),'COM22');
        try{
            assert.ok(!/id="btn-start"[^>]*disabled/.test(panel.webview.html));
            assert.ok(!/id="btn-erase"[^>]*disabled/.test(panel.webview.html));
            assert.ok(!panel.webview.html.includes('>ESP32-C6</option>'));
            assert.ok(/id="advanced-toggle" hidden disabled/.test(panel.webview.html));
            await handler({command:action,settings:{port:'COM22',chipType:chip,baudRate:'115200',advanced:failure==='advanced',rows:[{path:bin,offset:failure==='wrong-offset'?(offset==='0x0'?'0x1000':'0x0'):offset,enabled:true}]}});
            if(!['busy','consent','advanced','script','other-port','queued','idle-consent-cancel'].includes(failure)) await completion;
        }finally{dispose();}
    }};
}

suite('Firmware workflow fault injection (host only)',()=>{
    test('shipped policy blocks Pico flashing before any device or UI access',async()=>{
        const policy=require('../src/firmwareReleasePolicy');
        assert.strictEqual(policy.destructiveFirmwareAllowed(),false);
        assert.throws(()=>policy.requireDestructiveFirmwareAllowed(),/disabled/);
        const warnings=[];
        const deny=()=>{throw Error('Unexpected device or UI access');};
        const mock={vscode:{window:{showWarningMessage:msg=>warnings.push(msg),createWebviewPanel:deny}},
            './environmentUse':{execFile:deny,spawn:deny},'./connectionManager':{},
            './commonFxn':{getVenvPythonPathFolder:deny,getVenvToolPath:deny,getVenvPythonPath:deny}};
        await load('flashFirmware.js',mock).flashFirmware(null,null);
        assert.strictEqual(warnings.length,1);
        assert.ok(warnings.every(x=>x===policy.BLOCKED_MESSAGE));
        const ext=fs.readFileSync(path.resolve(__dirname,'../src/extension.js'),'utf8');
        assert.ok(!ext.includes('await flashFirmware(outputChannel, context)'));
        assert.ok(ext.includes('openEspFlashTool(context, outputChannel, gRemoteDevicePort)'));
    });

    test('ESP configuration panel retains security and blocks writes when ESP policy is off', async () => {
        const policy = require('../src/firmwareReleasePolicy');
        let handler, dispose, panels = 0, scans = 0, reveals = 0;
        const warnings = [], posted = [], saved = [];
        const deny = () => { throw Error('Unexpected hardware or writer access'); };
        const panel = {webview:{html:'',postMessage(msg){posted.push(msg);},
            onDidReceiveMessage(fn){handler=fn;}},onDidDispose(fn){dispose=fn;},reveal(){reveals++;}};
        const malicious = '"><img src=x onerror=alert(1)>';
        const context = {extensionPath:'/test',globalState:{
            get(key, fallback){
                if(key==='espFlash.rows') return [{enabled:true,path:malicious,offset:'0x0'}];
                if(key==='espFlash.port') return 'ws:192.0.2.1,secret';
                if(key==='espFlash.chipType') return 'esp32c3';
                return fallback;
            },
            async update(key,value){saved.push({key,value});}
        }};
        const mock = {'./firmwareReleasePolicy':{...policy,espExpertFirmwareAllowed:()=>false,
            requireEspExpertFirmwareAllowed(){throw Error(policy.BLOCKED_MESSAGE);}},
            vscode:{ViewColumn:{One:1},window:{
            createWebviewPanel(){panels++;return panel;},
            showWarningMessage(message){warnings.push(message);},showOpenDialog:deny}},
            './environmentUse':{execFile(_exe,args,_opts,cb){
                scans++;assert.ok(args[0].endsWith('fast_port_scan.py'));
                cb(null,JSON.stringify([{port:'COM29',desc:malicious},{port:'COM30',desc:'Other board'},
                    {port:'ws:192.0.2.1,secret',desc:'Invalid'}]));
            },spawn:deny},
            fs:{existsSync:()=>true},
            './commonFxn':{getVenvPythonPathFolder:()=>'/test',getVenvPythonPath:()=>'/test/python'},
            './connectionManager':{},'./firmwareIdentity':{scanUsb:deny,usbIdentity:deny,sameUsbIdentity:deny},
            './firmwareRuntime':{probeRuntime:deny},'./firmwareBackup':{createBackup:deny,journal:deny},
            './firmwareOperation':{acquireFirmwareOperation:deny}
        };
        const tool = load('espFlashTool.js',mock);
        await tool.openEspFlashTool(context,output(),'COM29');
        assert.strictEqual(panels,1);assert.strictEqual(scans,1);
        assert.ok(panel.webview.html.includes('Flashing and erasing are disabled.'));
        assert.match(panel.webview.html,/id="btn-start"[^>]*disabled/);
        assert.match(panel.webview.html,/id="btn-erase"[^>]*disabled/);
        assert.match(panel.webview.html,/value="COM29" selected/);
        assert.ok(!panel.webview.html.includes(malicious));
        assert.ok(panel.webview.html.includes('&lt;img'));
        assert.ok(!panel.webview.html.includes('192.0.2.1,secret'));
        assert.ok(panel.webview.html.includes("default-src 'none'; script-src 'nonce-"));
        assert.ok(!/\s(?:onclick|onchange)=/.test(panel.webview.html));
        const script = /<script nonce="([a-f0-9]+)">([\s\S]*?)<\/script>/.exec(panel.webview.html);
        assert.ok(script && panel.webview.html.includes("'nonce-"+script[1]+"'"));
        new vm.Script(script[2]);
        await tool.openEspFlashTool(context,output(),'COM30');
        assert.strictEqual(reveals,1);assert.strictEqual(scans,1);
        for(const command of ['startFlash','eraseFlash']) {
            await handler({command,settings:{port:'COM29',chipType:'esp32c3',rows:[]}});
            await handler({command});
        }
        assert.strictEqual(warnings.length,4);
        assert.ok(warnings.every(message=>message===policy.BLOCKED_MESSAGE));
        await handler(null);await handler({command:'browseFile',rowIndex:9});
        await handler({command:'refreshPorts'});
        assert.strictEqual(scans,2);
        assert.deepStrictEqual(posted[0].ports.map(row=>row.port),['COM29','COM30']);
        await handler({command:'saveSettings',settings:{port:'ws:192.0.2.1,secret',chipType:'esp32c3',rows:[]}});
        assert.strictEqual(saved.find(row=>row.key==='espFlash.port').value,'');
        assert.strictEqual(saved.find(row=>row.key==='espFlash.rows').value[0].offset,'0x0');
        dispose();
        await handler({command:'refreshPorts'});
        assert.strictEqual(scans,2);
    });

    test('Firmware Manager opens the manual ESP tool without enabling Pico writes', async () => {
        const ext = fs.readFileSync(path.resolve(__dirname,'../src/extension.js'),'utf8');
        const prefix = "vscode.commands.registerCommand('micropython-ide.flashFirmware', ";
        const start=ext.indexOf(prefix);
        const end=ext.indexOf('\n        })',start);
        assert.ok(start>=0&&end>start);
        const opened=[],context={},outputChannel=output();
        const manager = vm.runInNewContext('('+ext.slice(start+prefix.length,end)+'\n        })',{
            vscode:{window:{showQuickPick:async items=>{
                const item=items.find(row=>row.type==='esp-flash');
                assert.ok(item && item.label.includes('ESP Flash Download Tool'));
                assert.match(item.description,/Install or erase ESP32 firmware manually/);
                return item;
            },showErrorMessage:message=>{throw Error(message);}}},
            require(name){
                assert.strictEqual(name,'./espFlashTool');
                return {openEspFlashTool:async(...args)=>opened.push(args)};
            },
            context,outputChannel,gRemoteDevicePort:'COM29'
        });
        await manager();
        assert.deepStrictEqual(opened,[[context,outputChannel,'COM29']]);
        assert.strictEqual(require('../src/firmwareReleasePolicy').destructiveFirmwareAllowed(),false);
        assert.strictEqual(require('../src/firmwareReleasePolicy').espExpertFirmwareAllowed(),true);
    });

    test('standard firmware opens only exact official board page, with no serial or subprocess access',async()=>{
        const opened=[];
        const deny=()=>{throw Error('Unexpected device access');};
        const mock={vscode:{window:{
            showQuickPick:async items=>items.find(item=>item.board==='RPI_PICO_W'),
            showWarningMessage:async()=> 'Open Official Firmware Page',
            showErrorMessage:deny
        },Uri:{parse:url=>url},env:{openExternal:async url=>{opened.push(url);return true;}}},
        './environmentUse':{execFile:deny,spawn:deny}, './connectionManager':{isConnected:false},
        './commonFxn':{getVenvPythonPathFolder:deny,getVenvToolPath:deny}};
        await load('flashFirmware.js',mock).downloadFirmware(output());
        assert.deepStrictEqual(opened,['https://micropython.org/download/RPI_PICO_W/']);
        mock.vscode.window.showWarningMessage=async()=>undefined;
        await load('flashFirmware.js',mock).downloadFirmware(output());
        assert.strictEqual(opened.length,1);
        mock.vscode.window.showQuickPick=async()=>({board:'../../wrong'});
        mock.vscode.window.showErrorMessage=()=>{};
        await load('flashFirmware.js',mock).downloadFirmware(output());
        assert.strictEqual(opened.length,1);
    });

    test('Pico real command handler gates write on backup, identity and journal',async()=>{
        for(const fault of ['wrong-board','usb','backup','swap','journal']){
            const f=pico(fault);await f.run();
            assert.ok(!f.events.includes('write'),fault);
            assert.ok(f.events.some(x=>x.startsWith('error:'))||fault==='usb',fault);
        }
        const f=pico();await f.run();
        assert.deepStrictEqual(f.events,['probe1','backup','probe2','write-started','write','probe3','runtime','compare','write-observed']);
    });
    test('Pico interrupted write, runtime mismatch or post-write filesystem failure records unknown',async()=>{
        for(const fault of ['write','runtime','compare']){
            const f=pico(fault);await f.run();
            assert.ok(f.events.includes('write'),fault);
            assert.ok(f.events.includes('write-unknown'),fault);
            assert.ok(!f.events.includes('write-observed'),fault);
        }
    });
    test('ESP real panel handler sequences backup, chip probe, write, readback and runtime',async()=>{
        const root=fs.mkdtempSync(path.join(os.tmpdir(),'mps-fw-workflow-'));
        try{
            const f=esp(root);await f.run();
            assert.deepStrictEqual(f.events,['probe1','backup','probe2','flash_id','write-started','write_flash','verify_flash','probe3','runtime','compare','write-observed']);
            const logs=f.messages.filter(x=>x.type==='log').map(x=>x.text).join('\n');
            assert.ok(logs.includes('approvedImage":false'));
        }finally{fs.rmSync(root,{recursive:true,force:true});}
    });
    test('Main policy enables manual ESP32/S2/S3/C3 with chip-specific offsets, but not Pico writes',async()=>{
        const root=fs.mkdtempSync(path.join(os.tmpdir(),'mps-fw-main-'));
        try{
            const policy=require('../src/firmwareReleasePolicy');
            assert.strictEqual(policy.destructiveFirmwareAllowed(),false);
            assert.strictEqual(policy.espExpertFirmwareAllowed(),true);
            for(const chip of ['esp32','esp32s2','esp32s3','esp32c3']){
                const f=esp(root,undefined,chip);await f.run();
                assert.deepStrictEqual(f.events,['probe1','backup','probe2','flash_id','write-started','write_flash','verify_flash','probe3','runtime','compare','write-observed']);
            }
            for(const failure of ['wrong-chip','wrong-offset','busy','consent','advanced']){
                const f=esp(root,failure,'esp32c3');await f.run();
                assert.ok(!f.events.includes('write_flash'),failure);
                assert.ok(!f.events.includes('flash_id'),failure);
            }
            const erased=esp(root,undefined,'esp32c3');await erased.run('eraseFlash');
            assert.deepStrictEqual(erased.events,['probe1','backup','probe2','flash_id','write-started','erase_flash','write-observed']);
        }finally{fs.rmSync(root,{recursive:true,force:true});}
    });
    test('ESP idle Shell handoff releases ownership before START or erase; active or changed owners block',async()=>{
        const root=fs.mkdtempSync(path.join(os.tmpdir(),'mps-fw-handoff-'));
        try{
            for(const [fault,action] of [['idle-shell','startFlash'],['idle-erase','eraseFlash']]){
                const f=esp(root,fault,'esp32c3');await f.run(action);
                assert.strictEqual(f.events[0],'disconnect');
                assert.ok(f.events.includes(action==='startFlash'?'write_flash':'erase_flash'));
                assert.ok(f.events.includes('write-observed'));
            }
            for(const fault of ['disconnect-failed','changed-owner','script','other-port','queued','idle-consent-cancel']){
                const f=esp(root,fault,'esp32c3');await f.run();
                assert.ok(!f.events.includes('flash_id'),fault);
                assert.ok(!f.events.includes('write_flash'),fault);
                if(fault==='idle-consent-cancel')assert.ok(!f.events.includes('disconnect'));
            }
        }finally{fs.rmSync(root,{recursive:true,force:true});}
    });
    test('ESP faults never become successful observations',async()=>{
        const root=fs.mkdtempSync(path.join(os.tmpdir(),'mps-fw-workflow-'));
        try{
            for(const fault of ['backup','journal','flash_id','write_flash','verify_flash','usb','runtime','cancel']){
                const f=esp(root,fault);await f.run();
                assert.ok(!f.events.includes('write-observed'),fault);
                if(['backup','journal','flash_id'].includes(fault)) assert.ok(!f.events.includes('write_flash'),fault);
                else assert.ok(f.events.includes('write-unknown'),fault);
                if(['write_flash','usb','cancel'].includes(fault)) assert.ok(!f.events.includes('verify_flash'),fault);
            }
        }finally{fs.rmSync(root,{recursive:true,force:true});}
    });
    test('ESP bootloader-only START and erase work with no readable MicroPython runtime',async()=>{
        const root=fs.mkdtempSync(path.join(os.tmpdir(),'mps-fw-blank-'));
        try{
            for(const chip of ['esp32','esp32s2','esp32s3','esp32c3']){
                const f=esp(root,'blank',chip,false);await f.run();
                assert.deepStrictEqual(f.events,['flash_id','write_flash','verify_flash']);
                const logs=f.messages.filter(x=>x.type==='log').map(x=>x.text).join('\n');
                assert.ok(logs.includes('[SUCCESS] Firmware written and flash bytes verified'));
                assert.ok(logs.includes('"runtimeObserved":false'));
            }
            const erase=esp(root,'blank','esp32c3',false);await erase.run('eraseFlash');
            assert.deepStrictEqual(erase.events,['flash_id','erase_flash']);
            const protect=esp(root,'blank','esp32c3',true);await protect.run();
            assert.deepStrictEqual(protect.events,['probe1']);
            for(const fault of ['flash_id','write_flash','verify_flash','usb','cancel','consent','wrong-chip','wrong-offset']){
                const f=esp(root,fault,'esp32c3',false);await f.run();
                const logs=f.messages.filter(x=>x.type==='log').map(x=>x.text).join('\n');
                assert.ok(!logs.includes('[SUCCESS] Firmware written'),fault);
                if(['flash_id','consent','wrong-chip','wrong-offset'].includes(fault))assert.ok(!f.events.includes('write_flash'),fault);
                assert.ok(!f.events.includes('probe1'),fault);
            }
        }finally{fs.rmSync(root,{recursive:true,force:true});}
    });
    test('ESP backup-selected erase is gated on mandatory backup and journal',async()=>{
        const root=fs.mkdtempSync(path.join(os.tmpdir(),'mps-fw-workflow-'));
        try{
            const blocked=esp(root,'backup');await blocked.run('eraseFlash');
            assert.ok(!blocked.events.includes('erase_flash'));
            const f=esp(root);await f.run('eraseFlash');
            assert.deepStrictEqual(f.events,['probe1','backup','probe2','flash_id','write-started','erase_flash','write-observed']);
        }finally{fs.rmSync(root,{recursive:true,force:true});}
    });
    test('actual backup transaction rejects changing contents, disconnect and storage failure',async()=>{
        const root=fs.mkdtempSync(path.join(os.tmpdir(),'mps-fw-backup-'));
        const uid='0123456789abcdef';
        const deviceId=crypto.createHash('sha256').update(Buffer.from(uid,'hex')).digest('hex');
        const stream=byte=>[['START',uid],['F','/main.py',1],['B',byte],['E'],['DONE',1,1,uid]]
            .map(row=>'MPS_BACKUP='+JSON.stringify(row)).join('\n');
        try{
            for(const board of ['RPI_PICO_W','esp32c3']) for(const fault of ['changed','disconnect','storage','none']){
                let reads=0;
                const directory=path.join(root,board+'-'+fault);
                if(fault==='storage')fs.writeFileSync(directory,'not a directory');
                const deps={
                    './commonFxn':{getVenvPythonPathFolder:()=>root,getVenvToolPath:()=>'/mock',getVenvPythonPath:()=>'/python'},
                    './firmwareIdentity':{scanUsb:async()=>fault==='disconnect'&&reads>0?[]:[rootUsb],
                        usbIdentity:(_p,rows)=>rows[0]||null,sameUsbIdentity:(a,b)=>Boolean(a&&b&&a.serial===b.serial)},
                    './environmentUse':{execFile(exe,args,_opts,cb){
                        if(board==='esp32c3'){
                            assert.strictEqual(exe,'/python');
                            assert.strictEqual(path.basename(args[0]),'firmware_probe.py');
                            assert.deepStrictEqual(args.slice(1,3),['COM22','backup']);
                        }else{
                            assert.strictEqual(exe,'/mock');
                            assert.deepStrictEqual(args.slice(0,4),['connect','COM22','resume','exec']);
                        }
                        reads++;cb(null,stream(fault==='changed'&&reads===2?'02':'01'));
                    }}
                };
                const backup=load('firmwareBackup.js',{...deps,'./firmwareRuntime':load('firmwareRuntime.js',deps)});
                const options={root:directory,port:'COM22',usb:rootUsb,before:{deviceId},board,intent:{action:'test'},guard(){}};
                if(fault!=='none'){
                    await assert.rejects(backup.createBackup(options));
                    if(fault!=='storage')assert.ok(!fs.existsSync(directory),fault);
                }else{
                    const result=await backup.createBackup(options);
                    assert.strictEqual(reads,2);
                    assert.strictEqual(result.record.entries[0].data,'AQ==');
                    await backup.journal(result,'write-started');
                    await assert.rejects(backup.journal(result,'write-started'),/EEXIST/);
                    assert.strictEqual((await backup.readRecord(result.file)).deviceId,deviceId);
                }
            }
        }finally{fs.rmSync(root,{recursive:true,force:true});}
    });
    test('approved artifact downloader refuses corrupt bytes and untrusted redirects before saving',async()=>{
        const root=fs.mkdtempSync(path.join(os.tmpdir(),'mps-fw-download-'));
        try{
            const block=Buffer.alloc(512);
            for(const [pos,value] of [[0,0x0a324655],[4,0x9e5d5157],[8,0x2000],[12,0x10000000],[16,256],[24,1],[28,0xe48bff56],[508,0x0ab16f30]])block.writeUInt32LE(value,pos);
            const catalog=require('../src/debug_firmware.json');
            const board={...catalog.boards.find(b=>b.id==='picow'),sha256:crypto.createHash('sha256').update(block).digest('hex')};
            const dest=path.join(root,'micropython-studio-picow-debugger-v2.6.0.uf2');
            // The real production policy must reject a modified release pin.
            assert.throws(()=>require('../src/firmwareArtifact').approvedArtifact(board),/Invalid approved Pico W release/);
            function downloader(fault){
                // Inject only the release pin policy for the synthetic UF2 fixture.
                // Downloader, redirect, digest, UF2 and exclusive-write checks remain real.
                return load('firmwareArtifact.js',{'./firmwareRoutes':{firmwareRoutes(boards,channel){
                    assert.strictEqual(channel,'debug');
                    assert.strictEqual(boards[0],board);
                }},https:{get(_url,cb){
                    const req=new EventEmitter();req.destroy=err=>req.emit('error',err);
                    queueMicrotask(()=>{
                        const res=new EventEmitter();res.statusCode=fault==='redirect'?302:200;
                        res.headers=fault==='redirect'?{location:'https://example.invalid/image'}:{};
                        res.resume=()=>{};res.destroy=err=>{if(err)res.emit('error',err);};
                        cb(res);
                        if(fault==='aborted')res.emit('aborted');
                        else if(fault!=='redirect'){res.emit('data',fault==='corrupt'?Buffer.alloc(512):block);res.emit('end');}
                        req.emit('close');
                    });return req;
                }}});
            }
            for(const fault of ['corrupt','redirect','aborted']){
                await assert.rejects(downloader(fault).saveVerifiedArtifact(board,dest),
                    {corrupt:/SHA-256 verification failed/,redirect:/Unapproved firmware download host/,aborted:/download interrupted/}[fault]);
                assert.ok(!fs.existsSync(dest),fault);
            }
            await downloader().saveVerifiedArtifact(board,dest);
            assert.deepStrictEqual(fs.readFileSync(dest),block);
            await assert.rejects(downloader().saveVerifiedArtifact(board,dest),/EEXIST/);
        }finally{fs.rmSync(root,{recursive:true,force:true});}
    });
});
