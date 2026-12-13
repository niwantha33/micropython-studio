'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runCommand } = require('../src/runCommand');
const { getConfigValue, updateCfgComponent, redactDevicePort } = require('../src/commonFxn');
const { initializeSecretStorage, getDeviceSecret, setDeviceSecret } = require('../src/deviceSecrets');
const { isSafeDeviceEntryName, isSafeProjectName, resolveProjectDirectory } = require('../src/pathSafety');

suite('Security and reliability hardening', () => {
    test('redacts wireless passwords while preserving serial port identity', () => {
        assert.strictEqual(redactDevicePort('COM7'), 'COM7');
        assert.strictEqual(redactDevicePort('ws:192.168.1.2,very-secret'), 'ws:192.168.1.2 [credential hidden]');
        assert.strictEqual(redactDevicePort('wss:board.local,very-secret'), 'wss:board.local [credential hidden]');
    });

    test('endpoint selection is password-free, project-bound and revocable', () => {
        const api=require('../src/wirelessCredentials');
        api.clearBindings();
        const cfg=path.join(os.tmpdir(),'fixture-a','device.cfg');
        const other=path.join(os.tmpdir(),'fixture-b','device.cfg');
        const revoked=[];
        const unsub=api.onRevoked(host=>revoked.push(host));
        try {
            const port=api.bindEndpoint(cfg,'Board.Local','fixture-secret');
            assert.strictEqual(port,'ws:board.local');
            assert.deepStrictEqual(api.lookupEndpoint(port),{ip:'board.local',password:'fixture-secret'});
            assert.strictEqual(api.lookupEndpoint('ws:board.local,fixture-secret'),null);
            assert.strictEqual(api.lookupEndpoint('wss:board.local'),null);
            assert.throws(()=>api.bindEndpoint(other,'board.local','different'),/another project/);
            assert.throws(()=>api.bindEndpoint(cfg,'user@invalid','fixture'),/Invalid/);
            assert.throws(()=>api.bindEndpoint(cfg,'board.local','bad\nsecret'),/Invalid/);
            const args=['mps_backend.py','--python','python','ls','--port',port];
            const options=api.backendCredentialOptions(args,{env:{PATH:'fixture',MPS_WEBREPL_SECRET:'stale'}});
            assert.strictEqual(options.env.MPS_WEBREPL_SECRET,'fixture-secret');
            assert.strictEqual(options.env.MPS_WEBREPL_HOST,'board.local');
            assert.ok(!args.join(' ').includes('fixture-secret'));
            assert.throws(()=>api.backendCredentialOptions([...args,'--port','COM29']),/Ambiguous/);
            assert.throws(()=>api.backendCredentialOptions(['mps_backend.py','--port='+port]),/Ambiguous/);
            assert.throws(()=>api.backendCredentialOptions(['mps_backend.py','--port']),/Missing/);
            assert.throws(()=>api.backendCredentialOptions(['mps_backend.py','--port','--other']),/Missing/);
            assert.strictEqual(api.backendCredentialOptions(['mps_backend.py','--port','COM29'],options).env.MPS_WEBREPL_SECRET,undefined);
            api.bindEndpoint(cfg,'board.local','rotated');
            assert.deepStrictEqual(revoked,['board.local']);
            api.bindEndpoint(cfg,'new.local','rotated');
            assert.strictEqual(api.lookupEndpoint(port),null);
            assert.throws(()=>api.backendCredentialOptions(args),/credential unavailable/i);
            api.revokeProject(cfg);
            assert.strictEqual(api.lookupEndpoint('ws:new.local'),null);
        } finally {unsub();api.clearBindings();}
    });
    test('new or changed WebREPL address requires approval before credential binding',async()=>{
        const api=require('../src/wirelessCredentials');
        const {authorizeWebReplEndpoint}=require('../src/deviceSecrets');
        api.clearBindings();
        const saved=new Map();
        initializeSecretStorage({secrets:{get:async k=>saved.get(k),store:async(k,v)=>saved.set(k,v),delete:async k=>saved.delete(k)}});
        const cfg=path.join(os.tmpdir(),'address-fixture','device.cfg');
        let prompts=0;
        const allow={trusted:true,showWarningMessage:async(_m,_o,button)=>{prompts++;return button;}};
        try{
            assert.strictEqual(await authorizeWebReplEndpoint(cfg,'board.local','fixture',allow),'ws:board.local');
            assert.strictEqual(await authorizeWebReplEndpoint(cfg,'BOARD.local','fixture',allow),'ws:board.local');
            assert.strictEqual(prompts,1);
            assert.strictEqual(await authorizeWebReplEndpoint(cfg,'other.local','fixture',
                {trusted:true,showWarningMessage:async()=>null}),null);
            assert.strictEqual(api.lookupEndpoint('ws:other.local'),null);
            assert.strictEqual(await authorizeWebReplEndpoint(cfg,'other.local','fixture',allow),'ws:other.local');
            assert.strictEqual(prompts,2);
            await assert.rejects(authorizeWebReplEndpoint(cfg,'other.local','fixture',{trusted:false}),/Trust/);
        }finally{api.clearBindings();}
    });

    test('wireless producers and backend boundary never embed passwords in endpoint strings',()=>{
        const source=name=>fs.readFileSync(path.join(__dirname,'../src',name),'utf8');
        for(const name of ['extension.js','refreshSettings.js','deviceDashboard.js']){
            assert.ok(source(name).includes('authorizeWebReplEndpoint('));
            assert.ok(!/ws:\$\{[^}]+\},\$\{/.test(source(name)));
        }
        assert.ok(source('environmentUse.js').includes('backendCredentialOptions'));
        assert.ok(!source('deviceDashboard.js').includes('_mpsLastPassword'));
        assert.ok(!source('deviceDashboard.js').includes('"_wifi_connect.py"'));
    });

    test('process runner passes shell metacharacters as literal argv', async () => {
        let output = '';
        const outputChannel = {
            append: value => { output += value; },
            appendLine: value => { output += value + '\n'; }
        };
        const payload = 'literal "quoted" & | ; $(echo unsafe) ^ % !';
        await runCommand(outputChannel, process.execPath,
            ['-e', 'process.stdout.write(process.argv[1])', payload], os.tmpdir());
        assert.ok(output.includes(payload), 'the complete argument must survive unchanged');
        assert.ok(output.includes('Command completed successfully'));
    });

    test('process runner rejects nonzero exit status and invalid argv', async () => {
        const output = { append() {}, appendLine() {} };
        await assert.rejects(runCommand(output, process.execPath,
            ['-e', 'process.exit(7)'], os.tmpdir()), /exit code 7/);
        await assert.rejects(runCommand(output, process.execPath,
            ['--version', { untrusted: true }], os.tmpdir()), /array of string arguments/);
    });

    test('plaintext passwords and embedded WebREPL port credentials migrate to SecretStorage', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-security-'));
        const config = path.join(dir, 'device.cfg');
        const other = path.join(dir, 'other.cfg');
        const entries = new Map();
        initializeSecretStorage({ secrets: {
            get: async key => entries.get(key),
            store: async (key, value) => { entries.set(key, value); },
            delete: async key => { entries.delete(key); }
        } });
        try {
            fs.writeFileSync(config, '[device]\nport = "ws:192.168.0.4,legacy-pass"\n[remote]\nwebrepl_password = "legacy-pass"\nwebworkflow_password = "workflow-pass"\n');
            assert.strictEqual(await getDeviceSecret(config, 'webrepl_password'), 'legacy-pass');
            assert.strictEqual(await getDeviceSecret(config, 'webworkflow_password'), 'workflow-pass');

            const migrated = fs.readFileSync(config, 'utf8');
            assert.ok(!migrated.includes('legacy-pass'), 'legacy WebREPL credential must be erased');
            assert.ok(!migrated.includes('workflow-pass'), 'legacy Web Workflow credential must be erased');
            assert.strictEqual(await getConfigValue(config, 'device', 'port'), 'NOT_SET');

            await updateCfgComponent(config, 'device', 'port', 'ws:10.0.0.1,never-write-me');
            assert.ok(!fs.readFileSync(config, 'utf8').includes('never-write-me'));

            await setDeviceSecret(config, 'webrepl_password', 'new-password');
            assert.strictEqual(await getDeviceSecret(config, 'webrepl_password'), 'new-password');
            assert.ok(!fs.readFileSync(config, 'utf8').includes('new-password'));

            fs.writeFileSync(other, '[remote]\nwebrepl_password = ""\n');
            await setDeviceSecret(other, 'webrepl_password', 'another-project');
            assert.strictEqual(await getDeviceSecret(other, 'webrepl_password'), 'another-project');
            assert.strictEqual(await getDeviceSecret(config, 'webrepl_password'), 'new-password');
            await assert.rejects(getDeviceSecret(config, 'not_a_secret'), /Unsupported credential key/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('rejects project traversal and unsafe device file names before any write', () => {
        assert.strictEqual(isSafeProjectName('pico-sensor_1'), true);
        for (const bad of ['..', '.', '../outside', 'hi/there', 'bad\\\\name', 'CON', 'COM1', 'NUL.txt', 'name.', 'name ', ' bad', 'x:evil']) {
            assert.strictEqual(isSafeProjectName(bad), false, bad);
            assert.throws(() => resolveProjectDirectory(os.tmpdir(), bad), /safe directory/);
        }
        assert.strictEqual(path.dirname(resolveProjectDirectory(os.tmpdir(), 'safe-project')), path.resolve(os.tmpdir()));
        assert.strictEqual(isSafeDeviceEntryName('main.py'), true);
        for (const name of ['..', '.', '/boot.py', '../boot.py', 'bad\\\\name', 'evil\u0000name', 'control\u0001']) {
            assert.strictEqual(isSafeDeviceEntryName(name), false, JSON.stringify(name));
        }
    });

    test('SecretStorage failure never erases plaintext credentials before migration', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-secret-fail-'));
        const cfg = path.join(dir, 'device.cfg');
        fs.writeFileSync(cfg, '[device]\nport = "ws:10.0.0.1,only-copy"\n[remote]\nwebrepl_password = "only-copy"\n');
        initializeSecretStorage({ secrets: {
            get: async () => null,
            store: async () => { throw new Error('secure storage unavailable'); },
            delete: async () => {}
        } });
        try {
            await assert.rejects(getDeviceSecret(cfg, 'webrepl_password'), /secure storage unavailable/);
            assert.strictEqual(await getConfigValue(cfg, 'remote', 'webrepl_password'), 'only-copy');
            assert.strictEqual(await getConfigValue(cfg, 'device', 'port'), 'ws:10.0.0.1,only-copy');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('device operations cannot interpolate paths into shell commands', () => {
        const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'deviceFileExplorer.js'), 'utf8');
        assert.ok(source.includes("const { execFile } = require('./environmentUse');"));
        assert.ok(source.includes("function backendExec("));
        assert.ok(!/\bexec\(cmd\b/.test(source));
        assert.ok(!/shell:\s*true/.test(source));
    });

    test('WebREPL webview cannot render untrusted filenames as HTML', () => {
        const bridge = fs.readFileSync(path.join(__dirname, '..', 'src', 'webreplBridge.js'), 'utf8');
        assert.ok(bridge.includes("document.getElementById('file-status').textContent = msg.text;"));
        assert.ok(bridge.includes("Buffer.byteLength(msg.name, 'utf8') > 64"));
        assert.ok(bridge.includes("getAccum.length + sz > MAX_WEBREPL_FILE_BYTES"));
        assert.ok(bridge.includes("!isSafeHost(ip)"));
        assert.ok(!bridge.includes("document.getElementById('file-status').innerHTML = msg.html"));
    });

    test('TCP REPL bridge is loopback-only unless remote exposure is explicitly permitted', () => {
        const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'rfc_server.py'), 'utf8');
        assert.ok(source.includes('host="127.0.0.1"'));
        assert.ok(source.includes('--allow-remote'));
        assert.ok(source.includes('reader.join(timeout=2.0)'));
    });
});
