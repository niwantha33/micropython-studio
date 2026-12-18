'use strict';

const assert = require('assert');
const net = require('net');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { WebReplClient } = require('../src/webreplClient');

function serverFrame(message) {
    const data = Buffer.from(message);
    if (data.length < 126) return Buffer.concat([Buffer.from([0x81,data.length]),data]);
    const head = Buffer.alloc(4);
    head[0] = 0x81; head[1] = 126; head.writeUInt16BE(data.length,2);
    return Buffer.concat([head,data]);
}
function wsUpgrade(headers) {
    const match = headers.match(/Sec-WebSocket-Key:\s*([^\r\n]+)/i);
    assert.ok(match, 'client did not send Sec-WebSocket-Key');
    const accept = crypto.createHash('sha1')
        .update(match[1].trim() + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    return 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n';
}

async function createServer(onData) {
    const srv = net.createServer(socket => {
        let buffer = Buffer.alloc(0), upgraded = false;
        socket.on('data', bytes => {
            buffer = Buffer.concat([buffer,bytes]);
            if (!upgraded) {
                const sep = buffer.indexOf('\r\n\r\n');
                if (sep < 0) return;
                const header = buffer.subarray(0,sep+4).toString();
                buffer = buffer.subarray(sep+4);
                upgraded = true;
                onData({type:'handshake', socket, header});
            }
            while (buffer.length >= 6) {
                const b1 = buffer[1], masked = !!(b1 & 0x80);
                let size = b1 & 127, offset = 2;
                if (size === 126) {
                    if (buffer.length < 4) break;
                    size = buffer.readUInt16BE(2);
                    offset = 4;
                } else if (size === 127) throw new Error('Mock does not support huge frames');
                if (!masked || buffer.length < offset+4+size) break;
                const mask = buffer.subarray(offset,offset+4);
                const payload = Buffer.from(buffer.subarray(offset+4,offset+4+size));
                for (let i=0;i<size;i++) payload[i] ^= mask[i%4];
                const opcode = buffer[0] & 15;
                buffer = buffer.subarray(offset+4+size);
                onData({type:'frame', socket, opcode, payload});
            }
        });
    });
    await new Promise((resolve,reject) => srv.once('error',reject).listen(0,'127.0.0.1',resolve));
    return srv;
}
function awaitSignal(setup, timeoutMs = 3000) {
    return new Promise((resolve,reject) => {
        const timer = setTimeout(() => reject(new Error('mock socket operation timed out')),timeoutMs);
        setup((...items) => {clearTimeout(timer); resolve(items);});
    });
}

suite('WebREPL terminal handshake, authentication and lifecycle', function() {
    this.timeout(7000);
    test('sends password in TEXT frame and connects only after server approves login', async () => {
        const received = [], secret = 'mock-password-not-logged';
        const srv = await createServer(({type,socket,header,opcode,payload}) => {
            if (type === 'handshake') {
                socket.write(wsUpgrade(header));
                socket.write(serverFrame('Pass'));
                socket.write(serverFrame('word: '));
            } else if (type === 'frame') {
                received.push({opcode,payload:payload.toString()});
                if (received.length === 1) {
                    socket.write(serverFrame('WebREPL con'));
                    socket.write(serverFrame('nected\r\n>>> '));
                }
            }
        });
        const client = new WebReplClient('127.0.0.1',secret,srv.address().port);
        try {
            const signal = await awaitSignal(done => {
                client.onConnect = () => done();
                client.onDisconnect = reason => done('failed',reason);
                client.connect();
            });
            assert.deepStrictEqual(signal,[]);
            assert.strictEqual(client.state,'connected');
            assert.strictEqual(received.length,1);
            assert.strictEqual(received[0].opcode,1);
            assert.strictEqual(received[0].payload,secret + '\r');
            client.sendText('help()\r\n');
            await new Promise(resolve=>setTimeout(resolve,30));
            assert.strictEqual(received[1].opcode,1);
            assert.strictEqual(received[1].payload,'help()\r\n');
        } finally { client.disconnect(); await new Promise(r=>srv.close(r)); }
    });
    test('invalid password is reported; no premature onConnect', async () => {
        const srv = await createServer(({type,socket,header}) => {
            if(type==='handshake') socket.write(wsUpgrade(header)+serverFrame('Password: ').toString('binary'),'binary');
            else socket.write(serverFrame('Access denied\r\n'));
        });
        const client = new WebReplClient('127.0.0.1','incorrect',srv.address().port);
        let connected=false;
        try {
            const result = await awaitSignal(done => {
                client.onConnect = () => {connected=true; done('connected');};
                client.onDisconnect = reason => done(reason);
                client.connect();
            });
            assert.strictEqual(connected,false);
            assert.match(result[0],/password rejected/i);
        } finally { client.disconnect(); await new Promise(r=>srv.close(r)); }
    });
    test('rejects non-101 HTTP responses instead of hanging CONNECTING', async () => {
        const srv = await createServer(({type,socket}) => {
            if(type==='handshake') socket.write('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n');
        });
        const client = new WebReplClient('127.0.0.1','ignored',srv.address().port);
        try {
            const msg = await awaitSignal(done => {
                client.onDisconnect = reason => done(reason);
                client.connect();
            });
            assert.match(msg[0],/rejected WebSocket upgrade.*404/);
        } finally { client.disconnect(); await new Promise(r=>srv.close(r)); }
    });
    test('qualification ignores stale prompts and verifies complete raw identity envelope', async () => {
        const { remoteRun } = require('./qualification/sandbox_network.cjs');
        const identity = {path:'/mps_wifi_0123456789abcdef/identity.txt', token:'a'.repeat(32)};
        for (const [outcome, code] of [['valid', null], ['wrong', 'IDENTITY_MISMATCH'],
            ['echo', 'IDENTITY_MISMATCH'], ['stderr', 'IDENTITY_COMMAND_ERROR'],
            ['malformed', 'IDENTITY_PROTOCOL_ERROR'], ['denied', 'PASSWORD_REJECTED']]) {
            const frames = [];
            const srv = await createServer(({type,socket,header,payload,opcode}) => {
                if (type === 'handshake') {
                    socket.write(wsUpgrade(header));
                    socket.write(serverFrame('Password: '));
                    return;
                }
                assert.strictEqual(opcode,1);
                frames.push(payload.toString());
                if (frames.length === 1) {
                    socket.write(serverFrame(outcome === 'denied' ? 'Access denied\r\n' : 'WebREPL connected\r\n>>> '));
                } else if (frames.length === 2) {
                    assert.strictEqual(frames[1], '\x03\x03\x01');
                    // Real friendly REPL can emit several stale prompts for
                    // Ctrl+C. Split the raw entry acknowledgement too.
                    socket.write(serverFrame('\r\n>>> '));
                    socket.write(serverFrame('\r\n>>> '));
                    socket.write(serverFrame('raw REPL; CTRL-B'));
                    socket.write(serverFrame(' to exit\r\n'));
                    socket.write(serverFrame('>'));
                } else if (frames.length === 3) {
                    assert.ok(frames[2].includes(identity.path));
                    assert.ok(!frames[2].includes(identity.token));
                    const token = frames[2].match(/"([a-f0-9]{24})"\)\n\x04$/)[1];
                    const marker = 'MPS_HIL_' + identity.token + token;
                    const stdout = outcome === 'echo' ? frames[2].slice(0,-1) :
                        outcome === 'wrong' ? 'MPS_HIL_' + 'b'.repeat(32) + token : marker;
                    socket.write(serverFrame(outcome === 'malformed' ? 'NO' : 'O'));
                    if (outcome !== 'malformed') socket.write(serverFrame('K'));
                    socket.write(serverFrame(stdout + '\r\n'));
                    socket.write(serverFrame('\x04'));
                    if (outcome === 'stderr') socket.write(serverFrame('OSError: fixture read failed'));
                    socket.write(serverFrame('\x04'));
                    socket.write(serverFrame('>'));
                } else if (frames.length === 4) {
                    assert.strictEqual(frames[3], '\x02');
                    socket.write(serverFrame('\r\nMicroPython\r\n>>'));
                    socket.write(serverFrame('> '));
                }
            });
            try {
                const result = await remoteRun('127.0.0.1', 'testpass', identity, srv.address().port);
                assert.deepStrictEqual(result, code ? {ok:false, code} : {ok:true});
                assert.strictEqual(frames.length, outcome === 'denied' ? 1 : 4);
            } finally { await new Promise(r=>srv.close(r)); }
        }
    });

    test('opening Shell twice reuses the same WebREPL client until disposal', async () => {
        const vm = require('vm');
        const module = { exports: {} };
        let created = 0, revealed = 0, disconnected = 0, disposed;
        const panel = { webview: { asWebviewUri: () => 'resource', onDidReceiveMessage() {}, postMessage() {} },
            reveal() { revealed++; }, onDidDispose(fn) { disposed = fn; } };
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/webreplBridge.js'), 'utf8'), {
            module, exports: module.exports, Buffer, setTimeout,
            require(name) {
                if (name === 'vscode') return { ViewColumn: { One: 1 }, Uri: { file: p => p },
                    window: { createWebviewPanel() { created++; return panel; } } };
                if (name === './webreplClient') return { WebReplClient: class { disconnect() { disconnected++; } } };
                if (name === './wirelessCredentials') return {lookupEndpoint:()=>({ip:'192.0.2.10',password:'fixture'}),onRevoked:()=>()=>{}};
                if (name === './commonFxn' || name === './deviceSecrets' || name === './pathSafety') return {};
                return require(name);
            }
        });
        const { openWebReplTerminal, hasWebReplConsole } = module.exports;
        const context = { extensionPath: '/fixture' };
        const port = 'ws:192.0.2.10';
        await openWebReplTerminal(context, port);
        await openWebReplTerminal(context, port);
        assert.strictEqual(created, 1);
        assert.strictEqual(revealed, 1);
        assert.strictEqual(hasWebReplConsole(port), true);
        disposed();
        assert.strictEqual(disconnected, 1);
        assert.strictEqual(hasWebReplConsole(port), false);
        await openWebReplTerminal(context, port);
        assert.strictEqual(created, 2);
        disposed();
    });
    test('revoked console cannot reconnect using a captured credential',async()=>{
        const vm=require('vm'),module={exports:{}};
        let callback,dispose,revoked,connects=0,disconnects=0,secret='fixture';
        const panel={webview:{asWebviewUri:()=>'',onDidReceiveMessage(fn){callback=fn;},postMessage(){}},
            reveal(){},onDidDispose(fn){dispose=fn;},dispose(){dispose();}};
        vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/webreplBridge.js'),'utf8'),{
            module,exports:module.exports,Buffer,setTimeout,require(name){
                if(name==='vscode')return {workspace:{isTrusted:true},ViewColumn:{One:1},Uri:{file:p=>p},window:{createWebviewPanel:()=>panel}};
                if(name==='./webreplClient')return {WebReplClient:class{connect(){connects++;}disconnect(){disconnects++;}}};
                if(name==='./wirelessCredentials')return {
                    lookupEndpoint:()=>secret?{ip:'board.local',password:secret}:null,
                    onRevoked(fn){revoked=fn;return ()=>{};}
                };
                if(['./commonFxn','./deviceSecrets','./pathSafety'].includes(name))return {};
                return require(name);
            }
        });
        await module.exports.openWebReplTerminal({extensionPath:'/fixture'},'ws:board.local');
        await callback({type:'ready'});
        assert.strictEqual(connects,1);
        secret='rotated';
        await callback({type:'reconnect'});
        assert.strictEqual(connects,1);
        revoked('board.local');
        await callback({type:'reconnect'});
        assert.strictEqual(connects,1);
        assert.strictEqual(disconnects,1);
        assert.strictEqual(module.exports.hasWebReplConsole('ws:board.local'),false);
    });

    test('wireless memory probes authenticate, require raw reply and restore friendly REPL', async () => {
        const {wirelessMemoryProbe}=require('../src/wirelessMemoryProbe');
        for(const collect of [false,true]){
            const frames=[];
            const srv=await createServer(({type,socket,header,payload,opcode})=>{
                if(type==='handshake'){
                    socket.write(wsUpgrade(header));socket.write(serverFrame('Password: '));return;
                }
                assert.strictEqual(opcode,1);
                const input=payload.toString();
                frames.push(input);
                if(frames.length===1)socket.write(serverFrame('WebREPL connected\r\n>>> '));
                else if(frames.length===2){
                    assert.strictEqual(input,'\x03\x03\x01');
                    socket.write(serverFrame('\r\n>>> \r\nraw REPL; CTRL-B'));
                    socket.write(serverFrame(' to exit\r\n>'));
                }else if(frames.length===3){
                    assert.strictEqual(input.endsWith('\x04'),true);
                    assert.strictEqual(input.includes('_mps_gc.collect()'),collect);
                    const marker=input.match(/MPS_PROBE_DONE_[a-f0-9]{24}/)[0];
                    const identity={implementation:'micropython',version:[1,30,0],machine:'ESP32C3 module with ESP32C3',release:'fixture',uid:'0123456789abcdef',debug_present:false};
                    socket.write(serverFrame('O'));
                    socket.write(serverFrame('KMPS_MEMORY_V1:800,200,500,500,1250,-1\r\nMPS_FW_ID='+JSON.stringify(identity)+'\r\n'+marker+'\r\n'));
                    socket.write(serverFrame('\x04'));socket.write(serverFrame('\x04>'));
                }else if(frames.length===4){
                    assert.strictEqual(input,'\x02');
                    socket.write(serverFrame('\r\n>>'));socket.write(serverFrame('> '));
                }
            });
            try{
                const result=await wirelessMemoryProbe({host:'127.0.0.1',password:'fixture'},{collect,port:srv.address().port});
                assert.strictEqual(result.sample.allocated,500);
                assert.strictEqual(result.sample.reclaimed,collect?300:null);
                assert.strictEqual(result.identity.deviceId,crypto.createHash('sha256').update(Buffer.from('0123456789abcdef','hex')).digest('hex'));
                assert.ok(!Object.hasOwn(result.identity,'uid'));
                assert.strictEqual(result.stages.length,4);
                assert.strictEqual(frames.length,4);
            }finally{await new Promise(r=>srv.close(r));}
        }
    });
    test('wireless diagnostics and memory reject bad raw envelopes without leaking credentials', async () => {
        const {wirelessMemoryProbe}=require('../src/wirelessMemoryProbe');
        for(const outcome of ['diagnostics','wrong-marker','stderr','bad-runtime','denied']){
            let step=0;
            const srv=await createServer(({type,socket,header,payload})=>{
                if(type==='handshake'){socket.write(wsUpgrade(header));socket.write(serverFrame('Password: '));return;}
                step++;
                if(step===1)socket.write(serverFrame(outcome==='denied'?'Access denied':'WebREPL connected\r\n>>> '));
                if(step===2)socket.write(serverFrame('raw REPL; CTRL-B to exit\r\n>'));
                if(step===3){
                    const code=payload.toString();
                    const token=code.match(/MPS_PROBE_DONE_[a-f0-9]{24}/)[0];
                    assert.ok(!code.includes('_mps_gc.collect()'));
                    const identity={implementation:'micropython',version:[1,30,0],machine:'Pico',release:'fixture',uid:'0123456789abcdef',debug_present:false};
                    socket.write(serverFrame('OKMPS_FW_ID='+(outcome==='bad-runtime'?'{}':JSON.stringify(identity))+'\n'+
                        (outcome==='wrong-marker'?'stale':token)+'\r\n\x04'+(outcome==='stderr'?'private fixture error':'')+'\x04>'));
                }
                if(step===4)socket.write(serverFrame('\r\n>>> '));
            });
            try{
                const task=wirelessMemoryProbe({host:'127.0.0.1',password:'fixture'},{diagnostics:true,port:srv.address().port});
                if(outcome==='diagnostics'){
                    const result=await task;
                    assert.strictEqual(result.sample,undefined);
                    assert.strictEqual(result.stages.length,4);
                }else{
                    const codes={'wrong-marker':'RAW_PROTOCOL',stderr:'DEVICE_ERROR','bad-runtime':'INVALID_PROBE',denied:'PASSWORD_REJECTED'};
                    await assert.rejects(task,error=>error.code===codes[outcome]&&!error.message.includes('private fixture error'));
                }
                assert.strictEqual(step,outcome==='denied'?1:4);
            }finally{await new Promise(r=>srv.close(r));}
        }
    });
    test('endpoint reservation blocks a new console and existing console blocks a probe',async()=>{
        const vm=require('vm'),module={exports:{}};
        let created=0,disposed,warnings=0;
        const panel={webview:{asWebviewUri:()=>'',onDidReceiveMessage(){},postMessage(){}},
            reveal(){},onDidDispose(fn){disposed=fn;}};
        vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/webreplBridge.js'),'utf8'),{
            module,exports:module.exports,Buffer,setTimeout,require(name){
                if(name==='vscode')return {ViewColumn:{One:1},Uri:{file:p=>p},window:{
                    createWebviewPanel(){created++;return panel;},showWarningMessage(){warnings++;}
                }};
                if(name==='./webreplClient')return {WebReplClient:class{disconnect(){}}};
                if(name==='./wirelessCredentials')return {lookupEndpoint:()=>({ip:'board.local',password:'fixture'}),onRevoked:()=>()=>{}};
                if(['./commonFxn','./deviceSecrets','./pathSafety'].includes(name))return {};
                return require(name);
            }
        });
        const api=module.exports,port='ws:board.local',context={extensionPath:'/fixture'};
        const release=api.reserveNetworkOperation(port);
        try{
            assert.throws(()=>api.reserveNetworkOperation('ws:BOARD.local'),/Close the WebREPL/);
            await api.openWebReplTerminal(context,port);
            assert.strictEqual(created,0);
            assert.strictEqual(warnings,1);
        }finally{release();}
        await api.openWebReplTerminal(context,port);
        assert.strictEqual(created,1);
        assert.throws(()=>api.reserveNetworkOperation(port),/Close the WebREPL/);
        disposed();
        api.reserveNetworkOperation(port)();
    });
    test('wireless queue releases reservation after success or failure without USB handoff',async()=>{
        const vm=require('vm'),module={exports:{}};
        let owned=false,claims=0,releases=0;
        const lifecycle = new (require('../src/runLifecycle').RunLifecycle)();
        const manager={portName:'COM29',isConnected:true,suspend(){throw Error('Unexpected USB suspension');}};
        vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/wsQueue.js'),'utf8'),{
            module,exports:module.exports,console:{log(){}},process,setTimeout,
            require(name){
                if(name==='./connectionManager')return manager;
                if(name==='./devicePortSelection')return require('../src/devicePortSelection');
                if(name==='./firmwareOperation')return require('../src/firmwareOperation');
                if(name==='./runLifecycle')return lifecycle;
                if(name==='./environmentUse')return {beginUse:()=>()=>{}};
                if(name==='./webreplBridge')return {reserveNetworkOperation(port){
                    assert.strictEqual(port,'ws:board.local');
                    assert.strictEqual(owned,false);owned=true;claims++;
                    return ()=>{owned=false;releases++;};
                }};
                return require(name);
            }
        });
        const queue=module.exports,port='ws:board.local';
        await assert.rejects(queue.run(async()=>{assert.ok(owned);throw Error('fixture failure');},'probe',true,port),/fixture failure/);
        assert.strictEqual(await queue.run(async()=>{assert.ok(owned);return 42;},'probe',true,port),42);
        assert.strictEqual(claims,2);assert.strictEqual(releases,2);assert.strictEqual(owned,false);
    });
    test('wireless probe selection guard blocks connection before sending credentials',async()=>{
        const {runRawProbe}=require('../src/wirelessMemoryProbe');
        let connects=0,disconnects=0;
        const client={connect(){connects++;},disconnect(){disconnects++;}};
        await assert.rejects(runRawProbe({host:'board.local',password:'fixture',source:'print(1)',
            guard:()=>{throw Error('selection changed');},clientFactory:()=>client}),
            error=>error.code==='SELECTION_CHANGED');
        assert.strictEqual(connects,0);assert.strictEqual(disconnects,1);
    });
    test('UI waits for ready and supports real reconnect instead of webview reload', () => {
        const text=fs.readFileSync(path.join(__dirname,'..','src','webreplBridge.js'),'utf8');
        assert.ok(text.includes("if (msg.type === 'ready')"));
        assert.ok(text.includes("if (msg.type === 'reconnect')"));
        assert.ok(text.includes("vscodeApi.postMessage({ type: 'ready' })"));
        assert.ok(text.includes("const { WebReplClient } = require('./webreplClient')"));
        assert.ok(!text.includes('window.location.reload()'));
    });
});
