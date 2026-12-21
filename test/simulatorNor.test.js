'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { once } = require('events');
const { openNor, startNor, TARGETS, BLOCK_BYTES } = require('../src/simulatorNor');
suite('UART NOR virtual peripheral', () => {
    async function fixture(fn) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-nor-'));
        try { await fn({storageUri:{fsPath:root}}); }
        finally { fs.rmSync(root,{recursive:true,force:true}); }
    }
    for (const target of TARGETS) {
        test(target + ' durable NOR and no automatic corruption recovery', () => fixture(context => {
            let disk = openNor(context,target,'a'.repeat(64));
            try {
                assert.deepStrictEqual(disk.execute(5,0,0,0),Buffer.from([1]));
                const payload = Buffer.alloc(256,0x5a);
                disk.execute(2,1,256,256,payload);
                assert.deepStrictEqual(disk.execute(1,1,256,256),payload);
                assert.throws(()=>disk.execute(2,1,256,256,Buffer.alloc(256,255)),/erase/);
                assert.throws(()=>disk.execute(1,1024,0,1),/range/);
                assert.throws(()=>disk.execute(3,0,1,4095),/Invalid/);
                assert.deepStrictEqual(disk.execute(5,0,0,0),Buffer.from([0]));
                const file = disk.file, uid = disk.execute(6,0,0,0);
                disk.close();
                disk = openNor(context,target,'a'.repeat(64));
                assert.deepStrictEqual(disk.execute(1,1,256,256),payload);
                assert.deepStrictEqual(disk.execute(6,0,0,0),uid);
                disk.execute(3,1,0,BLOCK_BYTES);
                assert.deepStrictEqual(disk.execute(5,0,0,0),Buffer.from([1]));
                disk.close();
                fs.truncateSync(file,1);
                assert.throws(()=>openNor(context,target,'a'.repeat(64)),/Preserve it/);
                assert.equal(fs.statSync(file).size,1);
            } finally { disk.close(); }
        }));
    }
    test('fragmented and coalesced real TCP UART requests; rejects second client', () => fixture(async context => {
        const disk = await startNor(context,'esp32s3','b'.repeat(64));
        const client = net.createConnection({host:'127.0.0.1',port:disk.port});
        const request = (op,block,offset,length) => {
            const data = Buffer.alloc(20);
            data.write('MPS1'); data[4]=op;
            data.writeUInt32LE(block,8); data.writeUInt32LE(offset,12);data.writeUInt32LE(length,16);
            return data;
        };
        try {
            await once(client,'connect');
            const second = net.createConnection({host:'127.0.0.1',port:disk.port});
            await once(second,'close');
            const payload=Buffer.alloc(256,0x33), header=request(2,0,0,256);
            const result = new Promise((resolve,reject)=>{
                let all=Buffer.alloc(0);
                const timer=setTimeout(()=>reject(Error('UART response timeout')),2000);
                client.on('data',data=>{all=Buffer.concat([all,data]);if(all.length>=258){clearTimeout(timer);resolve(all);}});
            });
            client.write(header.subarray(0,7));
            client.write(Buffer.concat([header.subarray(7),payload,request(1,0,0,256)]));
            assert.deepStrictEqual(await result,Buffer.concat([Buffer.from([0,0]),payload]));
        } finally { client.destroy();disk.close(); }
    }));
});
