const vscode = require('vscode');
const path = require('path');
const { WebReplClient } = require('./webreplClient');
const { getConfigValue } = require('./commonFxn');
const { getDeviceSecret } = require('./deviceSecrets');
const { isSafeDeviceEntryName } = require('./pathSafety');

const MAX_WEBREPL_FILE_BYTES = 16 * 1024 * 1024;
// One console per endpoint: the firmware rejects concurrent WebREPL clients.
const activePanels = new Map();
const networkOperations = new Set();
function endpoint(port) {
    const match=typeof port==='string'&&/^wss?:([^,]+)(?:,|$)/i.exec(port);
    return match&&isSafeHost(match[1])?match[1].toLowerCase():null;
}
function reserveNetworkOperation(port) {
    const key=endpoint(port);
    if(!key)throw new Error('Invalid WebREPL endpoint.');
    if(activePanels.has(key)||networkOperations.has(key))
        throw new Error('Close the WebREPL console before this network operation; the board accepts one WebREPL client at a time.');
    networkOperations.add(key);
    let released=false;
    return ()=>{if(!released){released=true;networkOperations.delete(key);}};
}

function isSafeHost(host) {
    return typeof host === 'string' && host.length > 0 && host.length <= 253 &&
        /^[a-zA-Z0-9.-]+$/.test(host) && !host.startsWith('.') &&
        !host.endsWith('.') && !host.includes('..');
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function findDeviceCfgPath() {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) return null;
    const fs = require('fs').promises;
    let current = folders[0].uri.fsPath;
    while (true) {
        const candidate = path.join(current, 'device.cfg');
        try { await fs.access(candidate); return candidate; } catch (_) { }
        const parent = path.dirname(current);
        if (parent === current) return null;
        current = parent;
    }
}

async function resolveWebReplCredentials(devicePort) {
    if (typeof devicePort==='string'&&/^wss?:/i.test(devicePort)) {
        return require('./wirelessCredentials').lookupEndpoint(devicePort);
    }

    const cfgPath = await findDeviceCfgPath();
    if (!cfgPath) return null;

    const enabled = await getConfigValue(cfgPath, 'remote', 'webrepl_enabled');
    const ip = await getConfigValue(cfgPath, 'remote', 'webrepl_ip');
    const password = await getDeviceSecret(cfgPath, 'webrepl_password');

    const requested=endpoint(devicePort);
    if (requested&&(!ip||requested!==ip.toLowerCase())) return null;
    if (enabled === 'true' && ip && password) {
        const port=await require('./deviceSecrets').authorizeWebReplEndpoint(cfgPath,ip,password);
        return port?require('./wirelessCredentials').lookupEndpoint(port):null;
    }
    return null;
}

// ─── Main export ─────────────────────────────────────────────────────────────

async function openWebReplTerminal(context, devicePort) {
    if(vscode.workspace?.isTrusted===false){
        vscode.window.showWarningMessage('Trust the workspace before using WebREPL.');return;
    }
    const creds = await resolveWebReplCredentials(devicePort);
    if (!creds) {
        vscode.window.showErrorMessage(
            'WebREPL is optional. To use it, start WebREPL on the board through Wi-Fi Manager, then make sure this PC can reach the board on TCP port 8266. USB REPL and debugging work without WebREPL.'
        );
        return;
    }

    const { ip, password } = creds;
    if (!isSafeHost(ip)) {
        vscode.window.showErrorMessage('Invalid WebREPL hostname/address in device configuration.');
        return;
    }
    if (!password) {
        vscode.window.showErrorMessage('WebREPL password missing. Reconfigure via USB first.');
        return;
    }

    if (networkOperations.has(ip.toLowerCase())) {
        vscode.window.showWarningMessage('A WebREPL operation is in progress. Open the console after it completes.');
        return;
    }
    const existing = activePanels.get(ip.toLowerCase());
    if (existing) {
        existing.reveal();
        return;
    }
    const panel = vscode.window.createWebviewPanel(
        'webReplTerminal',
        `WebREPL — ${ip}`,
        vscode.ViewColumn.One,
        {
            enableScripts: true, retainContextWhenHidden: true,
            localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, 'resource', 'webrepl'))]
        }
    );

    const termJsUri = panel.webview.asWebviewUri(
        vscode.Uri.file(path.join(context.extensionPath, 'resource', 'webrepl', 'term.js'))
    );
    const fileSaverUri = panel.webview.asWebviewUri(
        vscode.Uri.file(path.join(context.extensionPath, 'resource', 'webrepl', 'FileSaver.js'))
    );
    const cssUri = panel.webview.asWebviewUri(
        vscode.Uri.file(path.join(context.extensionPath, 'resource', 'webrepl', 'webrepl.css'))
    );

    // CSP: no external network needed — all traffic goes through extension host
    const csp = [
        `default-src 'none'`,
        `style-src 'unsafe-inline' ${panel.webview.cspSource}`,
        `script-src 'unsafe-inline' ${panel.webview.cspSource}`
    ].join('; ');

    panel.webview.html = getHtml(ip, csp, termJsUri, fileSaverUri, cssUri);

    // Connect WebREPL in extension host
    const client = new WebReplClient(ip, password);
    let disposed=false;
    const credentialCurrent=()=>!disposed&&vscode.workspace?.isTrusted!==false&&
        require('./wirelessCredentials').lookupEndpoint('ws:'+ip)?.password===password;
    const unsubscribe = require('./wirelessCredentials').onRevoked(host=>{
        if(host===ip.toLowerCase())panel.dispose();
    });

    // ── Binary file-transfer state machine ──────────────────────────────────
    // States mirror the official webrepl.js:
    //   0  = REPL mode (normal terminal)
    //   11 = PUT: waiting for first WB OK (ready to receive data)
    //   12 = PUT: waiting for second WB OK (done)
    //   21 = GET: waiting for first WB OK
    //   22 = GET: receiving data chunks (loop: send ack, receive chunk)
    //   23 = GET: waiting for final WB OK
    let binaryState = 0;
    let putName = '';
    let putData = null;   // Buffer
    let getName = '';
    let getAccum = [];     // accumulated bytes

    /** Send the 82-byte WebREPL PUT/GET header record */
    function sendWaHeader(type, name, fileSize = 0) {
        const rec = Buffer.alloc(2 + 1 + 1 + 8 + 4 + 2 + 64);
        rec.write('WA', 0, 'ascii');
        rec[2] = type;           // 1=PUT, 2=GET
        rec[3] = 0;              // reserved
        // File size (64‑bit little‑endian)
        rec.writeUInt32LE(fileSize & 0xffffffff, 4);
        rec.writeUInt32LE(Math.floor(fileSize / 0x100000000), 8);
        // Reserved 4 bytes at offset 12‑15
        rec.writeUInt32LE(0, 12);
        // Name length
        const nameBytes = Buffer.from(name, 'utf8');
        rec.writeUInt16LE(nameBytes.length, 16);
        // Name (maximum 64 UTF-8 bytes in WebREPL protocol)
        nameBytes.copy(rec, 18);
        client.send(rec);
    }
    function statusMsg(text) {
        panel.webview.postMessage({ type: 'fileStatus', text: String(text).slice(0, 512) });
    }

    client.onConnect = () => {
        panel.webview.postMessage({ type: 'status', state: 'connected', ip });
    };

    let incomingBuf = Buffer.alloc(0);

    /** Decode a WebREPL binary response frame from the front of incomingBuf; 
     * returns { code: number, len: number } or null if not enough data. */
    function peekResp() {
        if (incomingBuf.length < 4) return null;
        if (incomingBuf[0] === 0x57 && incomingBuf[1] === 0x42) {
            return { code: incomingBuf[2] | (incomingBuf[3] << 8), len: 4 };
        }
        return null;
    }

    async function processIncoming() {
        while (incomingBuf.length > 0) {
            if (binaryState === 0) {
                // Normal REPL output → forward to terminal
                panel.webview.postMessage({ type: 'output', data: Array.from(incomingBuf) });
                incomingBuf = Buffer.alloc(0);
                return;
            }

            // ── File transfer protocol handling ──────────────────────────────
            if (binaryState === 11) {
                const resp = peekResp();
                if (!resp) return;
                incomingBuf = incomingBuf.slice(resp.len);

                if (resp.code === 0) {
                    const CHUNK_SIZE = 128;          // smaller chunk
                    try {
                        for (let off = 0; off < putData.length; off += CHUNK_SIZE) {
                            const end = Math.min(off + CHUNK_SIZE, putData.length);
                            await client.sendAsync(putData.slice(off, end));
                            // Give the device time to process
                            await new Promise(r => setTimeout(r, 100));
                            statusMsg(`Sending ${putName}… ${end}/${putData.length} bytes`);
                        }
                        binaryState = 12;
                    } catch (err) {
                        statusMsg(`Upload error: ${err.message}`);
                        binaryState = 0;
                    }
                } else {
                    statusMsg(`Failed to start sending ${putName}`);
                    binaryState = 0;
                }

            } else if (binaryState === 12) {
                // PUT: board confirmed all data received
                const resp = peekResp();
                if (!resp) return;
                incomingBuf = incomingBuf.slice(resp.len);

                if (resp.code === 0) {
                    statusMsg(`Sent ${putName}, ${putData.length} bytes`);
                } else {
                    statusMsg(`Send failed: ${putName}`);
                }
                binaryState = 0;

            } else if (binaryState === 21) {
                // GET: board acknowledged header
                const resp = peekResp();
                if (!resp) return;
                incomingBuf = incomingBuf.slice(resp.len);

                if (resp.code === 0) {
                    binaryState = 22;
                    client.send(Buffer.from([0])); // ack: send next chunk
                } else {
                    statusMsg(`File not found: ${getName}`);
                    binaryState = 0;
                }

            } else if (binaryState === 22) {
                // GET: receive data chunk [sz_lo, sz_hi, ...data]
                if (incomingBuf.length < 2) return;
                const sz = incomingBuf[0] | (incomingBuf[1] << 8);

                if (sz === 0) {
                    incomingBuf = incomingBuf.slice(2);
                    binaryState = 23;
                } else {
                    if (incomingBuf.length < 2 + sz) return; // Wait for full chunk
                    if (getAccum.length + sz > MAX_WEBREPL_FILE_BYTES) {
                        statusMsg('Download stopped: file exceeds the safety limit.');
                        getAccum = [];
                        incomingBuf = Buffer.alloc(0);
                        binaryState = 0;
                        client.disconnect();
                        return;
                    }
                    const chunk = incomingBuf.slice(2, 2 + sz);
                    for (let i = 0; i < chunk.length; i++) getAccum.push(chunk[i]);
                    incomingBuf = incomingBuf.slice(2 + sz);

                    statusMsg(`Getting ${getName}… ${getAccum.length} bytes`);
                    client.send(Buffer.from([0])); // ack next chunk
                    // Loop to next chunk or final status
                }

            } else if (binaryState === 23) {
                // GET: final status
                const resp = peekResp();
                if (!resp) return;
                incomingBuf = incomingBuf.slice(resp.len);

                if (resp.code === 0) {
                    statusMsg(`Got ${getName}, ${getAccum.length} bytes`);
                    panel.webview.postMessage({
                        type: 'fileData',
                        name: getName,
                        bytes: getAccum
                    });
                } else {
                    statusMsg(`Get failed: ${getName}`);
                }
                binaryState = 0;
            }
        }
    }

    client.onData = (buf) => {
        if (incomingBuf.length + buf.length > MAX_WEBREPL_FILE_BYTES + 65536) {
            incomingBuf = Buffer.alloc(0);
            statusMsg('WebREPL transfer stopped: receive buffer exceeded safety limit.');
            client.disconnect();
            return;
        }
        incomingBuf = Buffer.concat([incomingBuf, buf]);
        processIncoming();
    };

    client.onDisconnect = (reason) => {
        binaryState = 0;
        panel.webview.postMessage({ type: 'status', state: 'disconnected', reason });
    };

    // Start only after the webview has installed its message listener;
    // otherwise fast TCP errors/auth status arrive before UI is ready.
    let uiReady = false;
    panel.webview.onDidReceiveMessage((msg) => {
        if (disposed) return;
        if (msg.type === 'ready') {
            if (uiReady) return;
            uiReady = true;
            panel.webview.postMessage({type:'status', state:'connecting', ip});
            if (!credentialCurrent()) {
                panel.webview.postMessage({type:'status',state:'disconnected',reason:'Wireless credential changed. Reopen WebREPL.'});
                return;
            }
            client.connect();
            return;
        }
        if (msg.type === 'reconnect') {
            if (!uiReady) return;
            binaryState = 0;
            incomingBuf = Buffer.alloc(0);
            panel.webview.postMessage({type:'status', state:'connecting', ip});
            if (!credentialCurrent()) {
                panel.webview.postMessage({type:'status',state:'disconnected',reason:'Wireless credential changed. Reopen WebREPL.'});
                return;
            }
            client.connect();
            return;
        }
        if (client.state !== 'connected') return;
        if (msg.type === 'input') {
            if (binaryState !== 0) return; // ignore keystrokes during file transfer
            if (!Array.isArray(msg.data) || msg.data.length > 8192) return;
            client.sendText(Buffer.from(msg.data));
        } else if (msg.type === 'putFile') {
            if (binaryState !== 0) return;
            if (!isSafeDeviceEntryName(msg.name) || Buffer.byteLength(msg.name, 'utf8') > 64 ||
                !Array.isArray(msg.bytes) || msg.bytes.length > MAX_WEBREPL_FILE_BYTES) {
                statusMsg('Upload rejected: invalid filename or file too large.');
                return;
            }
            putName = msg.name;
            putData = Buffer.from(msg.bytes);
            binaryState = 11;
            statusMsg(`Sending ${putName}…`);
            sendWaHeader(1, putName, putData.length);
        } else if (msg.type === 'getFile') {
            if (binaryState !== 0) return;
            if (!isSafeDeviceEntryName(msg.name) || Buffer.byteLength(msg.name, 'utf8') > 64) {
                statusMsg('Download rejected: invalid filename.');
                return;
            }
            getName = msg.name;
            getAccum = [];
            binaryState = 21;
            statusMsg(`Getting ${getName}…`);
            sendWaHeader(2, getName);
        }
    });

    activePanels.set(ip.toLowerCase(), panel);
    panel.onDidDispose(() => {
        disposed=true;
        if (activePanels.get(ip.toLowerCase()) === panel) activePanels.delete(ip.toLowerCase());
        unsubscribe();
        client.disconnect();
        client.password='';
    });

}

// ─── Webview HTML ─────────────────────────────────────────────────────────────

function getHtml(ip, csp, termJsUri, fileSaverUri, cssUri) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="${csp}">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>WebREPL — ${ip}</title>
    <link rel="stylesheet" href="${cssUri}">
</head>
<body>

<header class="header">
    <div class="device-info">
        <span style="font-weight: 600; font-size: 13px;">WebREPL Console</span>
        <div class="status-badge">
            <span id="status-dot"></span>
            <span id="status-text">Connecting...</span>
        </div>
        <span style="font-size: 11px; opacity: 0.7;">${ip}</span>
    </div>
    <div class="header-actions">
        <button onclick="vscodeApi.postMessage({type:'reconnect'})" title="Reconnect to WebREPL">Reconnect</button>
    </div>
</header>

<div id="main-area">
    <div id="term-wrap">
        <div id="term"></div>
    </div>
    
    <aside id="sidebar">
        <div>
            <span class="section-title">Transfer Controls</span>
            <div class="card">
                <div class="file-input-group">
                    <label style="font-size: 11px; opacity: 0.8;">Send to Device</label>
                    <input type="file" id="put-file-select" title="Choose file to upload">
                    <div id="put-file-list" style="color:var(--vscode-descriptionForeground); font-size:10px; margin-top:2px">No file selected</div>
                    <button id="put-file-button" class="btn" onclick="putFile()" disabled>
                        <span>↑</span> Upload File
                    </button>
                </div>
                
                <div class="file-input-group" style="margin-top: 16px; padding-top: 16px; border-top: 1px solid var(--border-color);">
                    <label style="font-size: 11px; opacity: 0.8;">Download from Device</label>
                    <input type="text" id="get_filename" placeholder="/main.py">
                    <button class="btn" onclick="getFile()">
                        <span>↓</span> Download File
                    </button>
                </div>
            </div>
        </div>

        <div>
            <span class="section-title">Transfer Status</span>
            <div class="card" id="file-status-container">
                <div id="file-status">Ready</div>
            </div>
        </div>

        <div style="margin-top: auto;">
            <div style="font-size: 10px; opacity: 0.5; text-align: center;">
                MicroPython Studio WebREPL v1.1
            </div>
        </div>
    </aside>
</div>

<script src="${termJsUri}"></script>
<script src="${fileSaverUri}"></script>
<script>
const vscodeApi = acquireVsCodeApi();

// --- Terminal setup ---
function calcSize() {
    const wrap = document.getElementById('term-wrap');
    return [
        Math.max(80, Math.min(220, (wrap.clientWidth - 24) / 7.2) | 0),
        Math.max(20, Math.min(100, (wrap.clientHeight - 24) / 14) | 0)
    ];
}

var term;
window.onload = function() {
    var [cols, rows] = calcSize();
    term = new Terminal({ 
        cols: cols, 
        rows: rows, 
        useStyle: true, 
        screenKeys: true, 
        cursorBlink: true,
        theme: {
            background: '#1e1e1e',
            foreground: '#cccccc',
            cursor: '#aeafad',
            selection: '#3a3d41'
        }
    });
    term.open(document.getElementById('term'));
    term.on('data', function(data) {
        var bytes = Array.from(new TextEncoder().encode(data));
        vscodeApi.postMessage({ type: 'input', data: bytes });
    });
    
    // Webview is now ready to receive connection/authentication status.
    vscodeApi.postMessage({ type: 'ready' });
    setTimeout(() => term.focus(), 100);
};

window.addEventListener('resize', function() {
    if (term) { var [c,r] = calcSize(); term.resize(c,r); }
});

// --- Message bridge ---
window.addEventListener('message', function(event) {
    const msg = event.data;
    if (msg.type === 'output') {
        const str = new TextDecoder().decode(new Uint8Array(msg.data));
        term.write(str);
    } else if (msg.type === 'status') {
        const dot = document.getElementById('status-dot');
        const txt = document.getElementById('status-text');
        if (msg.state === 'connecting') {
            dot.className = '';
            txt.textContent = 'CONNECTING';
            term.write('Connecting to WebREPL on ${ip}:8266...\\r\\n');
        } else if (msg.state === 'connected') {
            dot.className = 'ok';
            txt.textContent = 'CONNECTED';
            term.write('\\x1b[38;5;48m✔ WebREPL authenticated\\x1b[m\\r\\n');
        } else {
            dot.className = '';
            txt.textContent = 'DISCONNECTED';
            const reason = msg.reason || 'Server closed';
            term.write('\\x1b[38;5;203m✘ WebREPL: ' + reason + '\\x1b[m\\r\\n');
            if (/timed out|refused|unreach|cannot reach|handshake|server closed|connect/i.test(reason)) {
                term.write('Check that WebREPL is running on the board and this PC can reach its IP on TCP 8266. USB REPL/debugging do not need WebREPL.\\r\\n');
            }
        }
    } else if (msg.type === 'fileStatus') {
        document.getElementById('file-status').textContent = msg.text;
    } else if (msg.type === 'fileData') {
        saveAs(new Blob([new Uint8Array(msg.bytes)], {type:'application/octet-stream'}), msg.name);
    }
});

// --- File transfer ---
var _putName = null, _putData = null;

document.getElementById('put-file-select').addEventListener('change', function(evt) {
    var f = evt.target.files[0];
    if (!f) return;
    _putName = f.name;
    var reader = new FileReader();
    reader.onload = function(e) {
        _putData = new Uint8Array(e.target.result);
        document.getElementById('put-file-list').textContent = f.name + ' (' + (_putData.length/1024).toFixed(1) + ' KB)';
        document.getElementById('put-file-button').disabled = false;
    };
    reader.readAsArrayBuffer(f);
});

function putFile() {
    if (!_putName || !_putData) return;
    document.getElementById('file-status').innerHTML = '<span class="file-status-icon">⌛</span> Sending...';
    vscodeApi.postMessage({ type: 'putFile', name: _putName, bytes: Array.from(_putData) });
}

function getFile() {
    var name = document.getElementById('get_filename').value.trim();
    if (!name) return;
    document.getElementById('file-status').innerHTML = '<span class="file-status-icon">⌛</span> Requesting...';
    vscodeApi.postMessage({ type: 'getFile', name });
}
</script>
</body>
</html>`;
}

function hasWebReplConsole(port) {
    const match = typeof port === 'string' && /^wss?:([^,]+)(?:,|$)/i.exec(port);
    return Boolean(match && activePanels.has(match[1].toLowerCase()));
}

module.exports = { openWebReplTerminal, hasWebReplConsole, reserveNetworkOperation, resolveWebReplCredentials };