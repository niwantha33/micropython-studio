'use strict';
const assert = require('assert');
const net = require('net');
const { PythonDebugTransport } = require('../src/qemuPythonDebugProtocol');
const { allocateDebugEndpoints, debugArguments } = require('../src/qemuDebugLab');

async function pair() {
    const server = net.createServer();
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const accepted = new Promise(r => server.once('connection', r));
    const client = net.createConnection(server.address().port, '127.0.0.1');
    await new Promise((r,j) => { client.once('connect', r); client.once('error', j); });
    const peer = await accepted; server.close();
    return [client, peer];
}
async function fixture(callback) {
    const [wire, guest] = await pair(), [repl, raw] = await pair();
    const t = new PythonDebugTransport(wire, repl);
    const peer = { guest, raw, t };
    try { await callback(peer); }
    finally { t.close(); guest.destroy(); raw.destroy(); }
}
function jsonPeer(socket, fn) {
    let buffer = '';
    socket.on('data', chunk => {
        buffer += chunk.toString();
        for (;;) {
            const i = buffer.indexOf('\n'); if (i < 0) break;
            const data = JSON.parse(buffer.slice(0,i)); buffer = buffer.slice(i+1); fn(data);
        }
    });
}
function once(emitter, name) { return new Promise(r => emitter.once(name, r)); }
suite('QEMU Python source debug protocol', () => {
    test('allocates distinct loopback UART1 without altering legacy endpoint arguments', async () => {
        const old = await allocateDebugEndpoints(), e = await allocateDebugEndpoints(true);
        assert(!old.sourcePort); assert.equal(new Set([e.qmpPort,e.gdbPort,e.sourcePort]).size,3);
        assert(debugArguments(e).includes('tcp:127.0.0.1:' + e.sourcePort + ',server,nowait'));
        assert(!debugArguments(old).includes('-serial'));
    });
    test('raw REPL bootstrap, session identity, fragmented reply, native stop event and output', async () => fixture(async ({t,guest,raw}) => {
        raw.on('data', data => {
            if (data.includes(1)) raw.write('raw REPL; CTRL-B to exit\r\n>');
            if (data.includes(4)) raw.write('OK');
        });
        jsonPeer(guest, q => {
            const line = JSON.stringify({id:q.id, session:q.session, ok:true, protocol:1,target:'mps2-an385',source:'mps_user.py',locals:true})+'\n';
            guest.write(line.slice(0,15)); guest.write(line.slice(15));
        });
        await t.bootstrap();
        const stopped = once(t,'stopped');
        guest.write(JSON.stringify({session:t.session,event:'stopped',frames:[{line:4,name:'inner',locals:[{name:'y',value:'6'}],globals:[]} ]})+'\n');
        assert.equal((await stopped).frames[0].locals[0].value,'6');
        let output=''; t.on('output', val=>output+=val);
        const rawDone = once(t,'rawDone'); raw.write('7\r\n\x04\x04>'); await rawDone;
        assert.equal(output,'7\r\n');
        const end=once(t,'terminated'); guest.write(JSON.stringify({session:t.session,event:'terminated',reason:'completed'})+'\n');
        assert.equal((await end).reason,'completed');
    }));
    test('foreign session fails closed and rejects outstanding requests', async () => fixture(async ({t,guest}) => {
        jsonPeer(guest,q=>guest.write(JSON.stringify({id:q.id,session:'foreign',ok:true})+'\n'));
        await assert.rejects(t.request('ping'),/session/);
        assert(t.closed);
    }));
    test('malformed packet fails closed', async () => fixture(async ({t,guest}) => {
        const lost=once(t,'lost'); guest.write('{bad\n');
        assert.match((await lost).message,/Malformed/);
    }));
    test('oversize launch rejected without writing', async () => fixture(async ({t}) => {
        await assert.rejects(t.request('launch',{source:'x'.repeat(65536)}),/64 KiB/);
        assert(!t.closed);
    }));
    test('guest termination rejects pending request and prevents later sends', async () => fixture(async ({t,guest}) => {
        jsonPeer(guest,()=>guest.write(JSON.stringify({session:t.session,event:'terminated',reason:'cancelled'})+'\n'));
        await assert.rejects(t.request('stop'),/terminated/);
        await assert.rejects(t.request('ping'),/unavailable/);
    }));
});

suite('QEMU Python DAP and ownership', () => {
    test('source mapping, locals, breakpoint validation, ownership and stop recovery', async () => {
        const { EventEmitter } = require('events');
        const { RunLifecycle } = require('../src/runLifecycle');
        const fs = require('fs'), path = require('path'), os = require('os'), vm = require('vm');
        const dir = fs.mkdtempSync(path.join(os.tmpdir(),'mps-python-dap-'));
        const program = path.join(dir,'main.py'); fs.writeFileSync(program,'x=1\nx=2\n');
        const lifecycle = new RunLifecycle();
        const lab = Object.assign(new EventEmitter(),{sourcePort:12345,breakpoints:new Set(),rsp:{running:true}});
        const transport = new EventEmitter();
        transport.close = () => { transport.closed=true; transport.emit('lost',Error('closed')); };
        const commands=[];
        transport.request=async (command, fields={}) => {
            commands.push(command);
            if (command==='launch') return {breakpoints:fields.lines.map(line=>({line,verified:line===1}))};
            if (command==='stop') {
                transport.ended=true; transport.rawDone=true;
                transport.emit('terminated',{reason:'cancelled'});
            }
            return {ok:true};
        };
        class Emitter {
            constructor(){this.e=new EventEmitter();this.event=fn=>this.e.on('message',fn);}
            fire(value){this.e.emit('message',value);}
            dispose(){this.e.removeAllListeners();}
        }
        const module={exports:{}};
        const mocks={
            vscode:{EventEmitter:Emitter,workspace:{textDocuments:[]},window:{showErrorMessage:()=>{}}},
            './simulator':{getActiveLab:()=>lab,stopSimulator:async()=>{throw Error('Unexpected simulator kill');}},
            './qemuPythonDebugProtocol':{PythonDebugTransport:{connect:async()=>transport}},
            './runLifecycle':lifecycle,'./wsQueue':{pending:0,run:async fn=>fn()}
        };
        vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/qemuPythonDebugAdapter.js'),'utf8'),{
            module, require:name=>mocks[name]||require(name), AbortController, setTimeout, Date, Buffer
        });
        const adapter=new module.exports.QemuPythonAdapter(), messages=[];
        adapter.onDidSendMessage(msg=>messages.push(msg)); let seq=0;
        async function request(command,args={}){
            const id=++seq; adapter.handleMessage({type:'request',seq:id,command,arguments:args});
            await adapter.tail; return messages.find(m=>m.request_seq===id);
        }
        try {
            assert((await request('initialize')).success);
            assert((await request('launch',{program})).success);
            assert.equal(lifecycle.active.port,'tcp:127.0.0.1:4444'); assert.equal(lab.debugOwner,adapter);
            const b=await request('setBreakpoints',{source:{path:program},breakpoints:[{line:1},{line:2,condition:'x'}]});
            assert.equal(b.body.breakpoints[1].verified,false);
            assert((await request('configurationDone')).success);
            assert(messages.some(m=>m.event==='breakpoint'&&m.body.breakpoint.verified));
            transport.emit('stopped',{reason:'breakpoint',frames:[{line:1,name:'main',locals:[{name:'x',value:'1'}],globals:[]}]});
            const stack=await request('stackTrace'); assert.equal(stack.body.stackFrames[0].source.path,program);
            const scopes=await request('scopes',{frameId:1}); assert.equal(scopes.body.scopes[0].variablesReference,2);
            const vars=await request('variables',{variablesReference:2}); assert.equal(vars.body.variables[0].value,'1');
            assert((await request('next')).success); assert(commands.includes('next'));
            assert((await request('disconnect')).success);
            assert.equal(lab.debugOwner,null); assert.equal(lifecycle.active,null);
            assert.equal(messages.filter(m=>m.event==='terminated').length,1);
        } finally { await adapter.shutdown(false); fs.rmSync(dir,{recursive:true,force:true}); }
    });
});
