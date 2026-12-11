'use strict';
// JSON stdin only: credentials never appear in process arguments.
const fs = require('fs');
const crypto = require('crypto');
const net = require('net');
const { buildWifiScanScript, parseWifiScanOutput } = require('../../src/wifiScan');
const session = require('../../src/webreplSession');
const { WebReplClient } = require('../../src/webreplClient');

// Only these fixed codes are returned to the qualification report.
// Never relay a host address, exception text, password or terminal buffer.
function connectionFailure(reason, phase, code) {
    if (['TCP_CONNECT_TIMEOUT', 'HTTP_UPGRADE_TIMEOUT', 'PASSWORD_PROMPT_TIMEOUT', 'PASSWORD_REPLY_TIMEOUT'].includes(code)) return code;
    if (/password rejected/i.test(reason || '')) return 'PASSWORD_REJECTED';
    if (/Cannot reach WebREPL/.test(reason || '')) return 'TCP_UNREACHABLE';
    if (/rejected WebSocket upgrade|Invalid WebREPL WebSocket handshake/.test(reason || '')) return 'HTTP_UPGRADE_FAILED';
    if (/within 12 seconds/.test(reason || '')) return 'LOGIN_TIMEOUT';
    if (/binary response during WebREPL login/.test(reason || '')) return 'LOGIN_PROTOCOL_ERROR';
    return phase === 'login' ? 'LOGIN_DISCONNECTED' : 'REPL_DISCONNECTED';
}

async function remoteRun(host, password, identity, port = 8266) {
    if (net.isIP(host) !== 4 || typeof password !== 'string' || password.length < 4 || password.length > 9) {
        throw new Error('Invalid WebREPL configuration');
    }
    const token = crypto.randomBytes(12).toString('hex');
    let marker = 'MPS_HIL_' + token;
    let command = 'print("MPS_HIL_"+"' + token + '")';
    if (identity !== undefined) {
        if (!identity || !/^\/mps_wifi_[a-f0-9]{16}\/identity\.txt$/.test(identity.path)
            || !/^[a-f0-9]{32}$/.test(identity.token)) {
            throw new Error('Invalid owned fixture identity');
        }
        marker = 'MPS_HIL_' + identity.token + token;
        command = 'print("MPS_HIL_"+open(' + JSON.stringify(identity.path)
            + ',"r").read()+"' + token + '")';
    }
    const client = new WebReplClient(host, password, port);
    return new Promise(resolve => {
        let data = '';
        let done = false;
        let phase = 'login';
        let timer;
        const settle = code => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            client.disconnect();
            resolve(code ? { ok: false, code } : { ok: true });
        };
        const deadline = (ms, code) => {
            clearTimeout(timer);
            timer = setTimeout(() => settle(code), ms);
        };
        deadline(15000, 'LOGIN_TIMEOUT');
        client.onDisconnect = (reason, code) => settle(connectionFailure(reason, phase, code));
        let identityError = null;
        const rawBanner = 'raw REPL; CTRL-B to exit\r\n>';
        client.onConnect = () => {
            // Authentication's >>> is a synthetic banner, not a VM reply.
            // Ctrl+C clears pending input, Ctrl+A requests a distinct raw
            // REPL banner. Never infer execution from a friendly prompt.
            phase = 'raw-entry';
            deadline(5000, 'REPL_PROMPT_TIMEOUT');
            client.sendText('\x03\x03\x01');
        };
        client.onData = chunk => {
            data += chunk.toString('utf8');
            if (data.length > 16384) return settle('TERMINAL_OUTPUT_LIMIT');
            if (phase === 'raw-entry') {
                if (!data.includes(rawBanner)) return;
                data = '';
                phase = 'identity';
                deadline(8000, 'IDENTITY_TIMEOUT');
                // Nonempty command and EOT in one ordered TEXT frame.
                // No Ctrl+D is sent before the raw-entry acknowledgement.
                client.sendText(command + '\n\x04');
                return;
            }
            if (phase === 'identity') {
                // Raw response is OK + stdout + EOT + stderr + EOT + >.
                // Wait for the full envelope, including split frames.
                const first = data.indexOf('\x04');
                if (first < 0) return;
                const second = data.indexOf('\x04', first + 1);
                if (second < 0 || data.length <= second + 1) return;
                if (!data.startsWith('OK') || data.slice(second + 1) !== '>') {
                    identityError = 'IDENTITY_PROTOCOL_ERROR';
                } else if (data.slice(first + 1, second).length) {
                    identityError = 'IDENTITY_COMMAND_ERROR';
                } else if (data.slice(2, first).trim() !== marker) {
                    identityError = 'IDENTITY_MISMATCH';
                }
                // Restore friendly mode even on an invalid identity reply.
                data = '';
                phase = 'restore';
                deadline(5000, 'REPL_RESTORE_TIMEOUT');
                client.sendText('\x02');
                return;
            }
            if (phase === 'restore' && /(?:^|\r?\n)>>> $/.test(data)) {
                settle(identityError);
            }
        };
        client.connect();
    });
}

async function rejectPassword(host, password) {
    if (net.isIP(host) !== 4 || typeof password !== 'string'
        || password.length < 4 || password.length > 9) throw new Error('Invalid credentials');
    const client = new WebReplClient(host, password);
    await new Promise((resolve, reject) => {
        let done = false;
        const settle = err => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            client.disconnect();
            if (err) reject(err); else resolve();
        };
        const timer = setTimeout(() => settle(new Error('Password rejection timeout')), 18000);
        client.onConnect = () => settle(new Error('Wrong password authenticated'));
        // A generic network error is not evidence of password rejection.
        client.onDisconnect = reason => settle(/password rejected/i.test(reason || '')
            ? null : new Error('No explicit password rejection'));
        client.connect();
    });
    return { rejected: true };
}

async function main() {
    const input = JSON.parse(fs.readFileSync(0, 'utf8'));
    switch (input.op) {
    case 'scan-script': return { script: buildWifiScanScript() };
    case 'parse-scan': return { count: parseWifiScanOutput(input.raw).length };
    case 'status-script': return { script: session.buildWebReplStatusScript() };
    case 'parse-status': return session.parseWebReplStatus(input.raw);
    case 'stop-script': return { script: session.buildWebReplStopScript() };
    case 'start-script': return { script: session.buildSessionWebReplScript(input.password) };
    case 'parse-start': return { ip: session.parseSessionWebReplResult(input.raw) };
    case 'remote-run': return remoteRun(input.host, input.password, input.identity);
    case 'reject-password': return rejectPassword(input.host, input.password);
    default: throw new Error('Unknown operation');
    }
}

if (require.main === module) main().then(result => process.stdout.write(JSON.stringify(result))).catch(() => {
    // Do not include incoming JSON, credentials or echoed REPL content.
    process.stderr.write('Sandbox network operation failed\n');
    process.exitCode = 1;
});

module.exports = { remoteRun, connectionFailure };
