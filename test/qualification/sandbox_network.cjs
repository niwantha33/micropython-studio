'use strict';
// JSON stdin only: credentials never appear in process arguments.
const fs = require('fs');
const crypto = require('crypto');
const net = require('net');
const { buildWifiScanScript, parseWifiScanOutput } = require('../../src/wifiScan');
const session = require('../../src/webreplSession');
const { WebReplClient } = require('../../src/webreplClient');

async function remoteRun(host, password) {
    if (net.isIP(host) !== 4 || typeof password !== 'string' || password.length < 4 || password.length > 9) {
        throw new Error('Invalid WebREPL configuration');
    }
    const token = crypto.randomBytes(12).toString('hex');
    const marker = 'MPS_HIL_' + token;
    const client = new WebReplClient(host, password);
    await new Promise((resolve, reject) => {
        let data = '';
        let done = false;
        const settle = err => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            client.disconnect();
            if (err) reject(err); else resolve();
        };
        const timer = setTimeout(() => settle(new Error('Remote execution timeout')), 18000);
        client.onDisconnect = () => settle(new Error('WebREPL disconnected'));
        client.onConnect = () => {
            // Split the marker so echoed command cannot satisfy the assertion.
            client.sendText('\x03\x03\rprint("MPS_HIL_"+"' + token + '")\r');
        };
        client.onData = chunk => {
            data += chunk.toString('utf8');
            if (data.length > 16384) return settle(new Error('Unexpected terminal output'));
            if (data.split(/\r?\n/).some(line => line.trim() === marker)) settle();
        };
        client.connect();
    });
    return { ok: true };
}

async function main() {
    const input = JSON.parse(fs.readFileSync(0, 'utf8'));
    switch (input.op) {
    case 'scan-script': return { script: buildWifiScanScript() };
    case 'parse-scan': return { count: parseWifiScanOutput(input.raw).length };
    case 'status-script': return { script: session.buildWebReplStatusScript() };
    case 'parse-status': return session.parseWebReplStatus(input.raw);
    case 'start-script': return { script: session.buildSessionWebReplScript(input.password) };
    case 'parse-start': return { ip: session.parseSessionWebReplResult(input.raw) };
    case 'remote-run': return remoteRun(input.host, input.password);
    default: throw new Error('Unknown operation');
    }
}

main().then(result => process.stdout.write(JSON.stringify(result))).catch(() => {
    // Do not include incoming JSON, credentials or echoed REPL content.
    process.stderr.write('Sandbox network operation failed\n');
    process.exitCode = 1;
});
