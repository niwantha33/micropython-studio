'use strict';
// Isolated candidate-only real QEMU integration. Not a release installer.
const assert = require('assert');
const net = require('net');
const { spawn } = require('child_process');
const { QemuDebugLab, allocateDebugEndpoints, debugArguments } = require('../../src/qemuDebugLab');
const { PythonDebugTransport } = require('../../src/qemuPythonDebugProtocol');

function event(emitter, kind, timeout = 15000) {
    return new Promise((resolve,reject) => {
        const timer = setTimeout(() => { emitter.removeListener(kind, listener); reject(Error('Timeout: ' + kind)); }, timeout);
        function listener(data) { clearTimeout(timer); resolve(data); }
        emitter.once(kind, listener);
    });
}
async function main(qemu, elf) {
    if (!qemu || !elf) throw Error('Pass isolated QEMU executable and candidate firmware ELF');
    const bind = net.createServer();
    await new Promise((r,j) => { bind.once('error',j); bind.listen(4444,'127.0.0.1',r); });
    await new Promise(r => bind.close(r));
    const endpoint = await allocateDebugEndpoints(true);
    assert(![endpoint.qmpPort, endpoint.gdbPort, endpoint.sourcePort].includes(4444));
    const controller = new AbortController();
    const child = spawn(qemu,['-machine','mps2-an385','-cpu','cortex-m3','-kernel',elf,
        '-serial','tcp:127.0.0.1:4444,server,nowait','-nographic','-monitor','null',
        '-semihosting-config','enable=off',...debugArguments(endpoint)], {stdio:['ignore','inherit','inherit']});
    const closed = new Promise(r=>child.once('close',r));
    child.on('error',()=>controller.abort()); child.once('close',()=>controller.abort());
    let lab, transport;
    try {
        lab = await QemuDebugLab.connect(endpoint,controller.signal);
        const initial = await lab.snapshot(); assert.equal(initial.running,false); assert.equal(initial.registers.length,17);
        const before = initial.registers.find(r=>r.name==='R15 / PC').value;
        await lab.control('step');
        const stepped = await lab.snapshot(); assert.equal(stepped.running,false);
        const pc = stepped.registers.find(r=>r.name==='R15 / PC').value;
        assert.notEqual(before,pc);
        await lab.control('addBreakpoint',pc);
        await lab.control('removeBreakpoint',pc);
        assert.equal((await lab.readMemory(0x20000000,32)).length,32);
        await lab.control('resume');
        console.log('QPY-01 actual GDB single instruction, register and memory inspection: PASS');

        transport = await PythonDebugTransport.connect(lab.sourcePort,controller.signal);
        const src = 'from machine import mem32\ndef f(x):\n    y=x+1\n    mem32[0x40028000]=1\n    z=y+1\n    mem32[0x40028000]=0\n    return z\nprint(f(5))\n';
        const first = event(transport,'stopped');
        const launch = await transport.request('launch',{source:src,lines:[4,5,7,999]});
        assert.deepEqual(launch.breakpoints.map(b=>b.verified),[true,true,true,false]);
        let stop = await first; assert.equal(stop.frames[0].line,4);
        assert.equal(stop.frames[0].locals.find(v=>v.name==='y').value,'6');
        assert.deepEqual((await lab.snapshot()).sample.leds,[false,false]);
        let next = event(transport,'stopped'); await transport.request('next'); stop=await next;
        assert.equal(stop.frames[0].line,5);
        assert.deepEqual((await lab.snapshot()).sample.leds,[true,false]);
        next=event(transport,'stopped'); await transport.request('continue'); stop=await next;
        assert.equal(stop.frames[0].line,7);
        assert.deepEqual((await lab.snapshot()).sample.leds,[false,false]);
        let output=''; transport.on('output',data=>output+=data);
        const end=event(transport,'terminated'), raw=event(transport,'rawDone');
        await transport.request('continue'); assert.equal((await end).reason,'completed'); await raw;
        assert(output.includes('7')); transport.close(); transport=null;
        console.log('QPY-02 actual Studio transport: Python breakpoints, stepping, locals, output and two LED samples: PASS');

        transport=await PythonDebugTransport.connect(lab.sourcePort,controller.signal);
        const entry=event(transport,'stopped');
        await transport.request('launch',{source:'x=1\nx=2\n',lines:[],stopOnEntry:true}); await entry;
        const halted=event(transport,'terminated'), recovered=event(transport,'rawDone');
        await transport.request('stop'); assert.equal((await halted).reason,'cancelled'); await recovered;
        transport.close(); transport=null;
        await lab.control('pause'); assert.equal((await lab.snapshot()).running,false);
        await lab.control('resume');
        console.log('QPY-03 real UART session restart, Stop acknowledgement and CPU control recovery: PASS');
    } finally {
        transport?.close(); lab?.close(); controller.abort();
        child.kill(); let timer;
        try {
            if (!await Promise.race([closed.then(()=>true),new Promise(r=>{timer=setTimeout(()=>r(false),3000);})])) {
                child.kill('SIGKILL'); await closed;
            }
        } finally { clearTimeout(timer); }
    }
    console.log('STUDIO QEMU PYTHON TRANSPORT QUALIFICATION: PASS');
}
main(process.argv[2],process.argv[3]).catch(error=>{ console.error(error); process.exitCode=1; });
