'use strict';
const assert = require('assert');
const crypto = require('crypto');
const { usbIdentity, sameUsbIdentity, picoProfile } = require('../src/firmwareIdentity');
const { approvedArtifact, verifyBytes } = require('../src/firmwareArtifact');
const catalog = require('../src/debug_firmware.json');

suite('USB identity and pinned firmware integrity', () => {
    const repl = { port: 'COM22', vidpid: '2E8A:0005', serial_number: ['SYNTHETIC', 'FIXTURE', String(1)].join('-'), location: '1-4:x.0' };
    const dbg = { ...repl, port: 'COM23', location: '1-4:x.2' };
    test('two interfaces can share one device but are not interchangeable', () => {
        const rows = [repl, dbg];
        const a = usbIdentity('COM22', rows);
        const b = usbIdentity('COM23', rows);
        assert.ok(a && b);
        assert.strictEqual(sameUsbIdentity(a, b), false);
        assert.strictEqual(sameUsbIdentity(a, usbIdentity('COM22', rows)), true);
    });
    test('reject missing, duplicate and changed USB identity', () => {
        assert.strictEqual(usbIdentity('COM22', [repl, repl]), null);
        assert.strictEqual(usbIdentity('COM22', [{ ...repl, serial_number: '' }]), null);
        assert.strictEqual(usbIdentity('COM22', [repl, { ...dbg, location: '1-5:x.0' }]), null);
        assert.strictEqual(sameUsbIdentity(usbIdentity('COM22', [repl]),
            usbIdentity('COM22', [{ ...repl, serial_number: 'OTHER' }])), false);
    });
    test('exact Pico IDs distinguish all four board profiles despite identical VID/PID', () => {
        const usb = usbIdentity('COM22', [repl]);
        for (const [board, profile] of Object.entries({
            RPI_PICO: 'pico', RPI_PICO_W: 'picow', RPI_PICO2: 'pico2', RPI_PICO2_W: 'pico2w'
        })) assert.strictEqual(picoProfile(board, usb), profile);
        assert.strictEqual(picoProfile('RP2040', usb), null);
        assert.strictEqual(picoProfile('RPI_PICO_W', { ...usb, vidpid: '303A:1001' }), null);
    });
    test('only the approved exact Pico W release has a usable download record', () => {
        const picoW = catalog.boards.find(b => b.id === 'picow');
        assert.strictEqual(approvedArtifact(picoW).sha256,
            'f60599ccbb1e5ede74a87349b21e10a013d80e7b869aa1ee3072b7cdfa072630');
        for (const b of catalog.boards.filter(b => b.id !== 'picow')) assert.throws(() => approvedArtifact(b));
        for (const changed of [{ ...picoW, sha256: '' }, { ...picoW, board_id: 'RPI_PICO2_W' },
            { ...picoW, channel: 'preview' }, { ...picoW, sha256: 'a'.repeat(64) },
            { ...picoW, source_commit: 'b'.repeat(40) }, { ...picoW, download_url: 'https://evil.example/file.uf2' }]) {
            assert.throws(() => approvedArtifact(changed));
        }
    });
    test('online audit validates published asset metadata and rejects wrong tags, boards and incomplete manifests',()=>{
        const {profiles,validateRelease,validateVersion,versionFields}=require('./qualification/firmware-distribution.cjs');
        for(const p of profiles){
            const names=[p.binary,p.version,p.sums,...(p.guide?[p.guide]:[])];
            const meta={tag_name:p.tag,draft:false,prerelease:p.preview,
                assets:names.map(name=>({name,state:'uploaded',size:100,browser_download_url:
                    'https://github.com/niwantha33/micropython_live_dbg_firmware/releases/download/'+p.tag+'/'+name}))};
            validateRelease(meta,p);
            assert.throws(()=>validateRelease({...meta,draft:true},p));
            assert.throws(()=>validateRelease({...meta,prerelease:!p.preview},p));
            assert.throws(()=>validateRelease({...meta,assets:meta.assets.slice(1)},p));
            assert.throws(()=>validateRelease({...meta,assets:[...meta.assets,meta.assets[0]]},p));
            assert.throws(()=>validateRelease({...meta,assets:meta.assets.map((a,i)=>i?a:{...a,browser_download_url:'https://example.invalid/wrong'})},p));
            const version=Buffer.from(['board: '+p.board,'source_commit: '+p.source,
                'micropython_commit: '+'a129b2fba1a3348088c94d0462eef16d20874dea',
                'sha256: '+p.digest,'transport: '+p.transport].join('\n'));
            validateVersion(version,p);
            assert.throws(()=>validateVersion(version,{...p,board:'ESP32_GENERIC_C3'}));
            assert.throws(()=>versionFields(Buffer.concat([version,Buffer.from('\nboard: duplicate')])));
        }
    });
    test('C3 weekly audit accepts only the reviewed test-only candidate metadata', () => {
        const { C3_WEEKLY, validateC3WeeklyMetadata } = require('./qualification/firmware-distribution.cjs');
        const row = { ...C3_WEEKLY, hardware_validated: false, scope_step_revision: null };
        const fields = {
            board: 'ESP32_GENERIC_C3', source_commit: row.source_commit,
            micropython_commit: 'a129b2fba1a3348088c94d0462eef16d20874dea',
            built_at: row.built_at, sha256: row.sha256, physical_transport: 'usb-serial-jtag',
            flash_frequency: '40m', flash_mode: 'dio', flash_size: '4MB', user_startup: 'enabled',
            serial_credit_revision: '2', pump_protocol: '5', transport_completion: 'UNVERIFIED',
            qualification: 'UNVALIDATED_SHARED_SERIAL_DEBUGGER'
        };
        const version = obj => Buffer.from(Object.entries(obj).map(([k,v]) => k + ': ' + v).join('\n'));
        validateC3WeeklyMetadata(row, version(fields));
        for (const change of [{ sha256: 'a'.repeat(64) }, { hardware_validated: true },
            { path: 'TestBuilds/other.bin' }, { source_commit: 'a'.repeat(40) }]) {
            assert.throws(() => validateC3WeeklyMetadata({ ...row, ...change }, version(fields)));
        }
        assert.throws(() => validateC3WeeklyMetadata(row, version({ ...fields, board: 'ESP32_GENERIC_S3' })));
        assert.throws(() => validateC3WeeklyMetadata(row, version({ ...fields, qualification: 'APPROVED' })));
    });
    test('digest mismatch, missing digest, empty and oversized buffers fail closed', () => {
        const good = Buffer.from('fixture');
        const digest = crypto.createHash('sha256').update(good).digest('hex');
        assert.strictEqual(verifyBytes(good, digest), good);
        assert.throws(() => verifyBytes(Buffer.from('different'), digest));
        assert.throws(() => verifyBytes(good, ''));
        assert.throws(() => verifyBytes(Buffer.alloc(0), digest));
        assert.throws(() => verifyBytes(Buffer.alloc(16 * 1024 * 1024 + 1), digest));
    });
});
