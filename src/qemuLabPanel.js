'use strict';

const vscode = require('vscode');
const crypto = require('crypto');
let current = null;

// The view is a read-only representation of actual sampled QEMU state. It
// never executes monitor commands supplied by webview messages.
function panelHtml(nonce) {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<title>Virtual Hardware Lab</title><style nonce="${nonce}">
*{box-sizing:border-box}body{margin:0;padding:24px;color:var(--vscode-foreground);font:13px var(--vscode-font-family);background:var(--vscode-editor-background)}
h1{font-size:25px;margin:0 0 5px}h2{font-size:15px;margin:0 0 12px}p{line-height:1.5;margin:0 0 10px}.muted{color:var(--vscode-descriptionForeground)}
.header{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:20px;flex-wrap:wrap}.status{border:1px solid var(--vscode-panel-border);padding:8px 12px;border-radius:8px;font-weight:600}
.layout{display:grid;grid-template-columns:minmax(240px,1fr) minmax(240px,1fr);gap:14px}.card{border:1px solid var(--vscode-panel-border);border-radius:12px;padding:16px;min-width:0}.wide{grid-column:1/-1}
.board{background:linear-gradient(145deg,#0e3e35,#08251e);border:2px solid #41665c;border-radius:14px;padding:22px;color:#d7e6db;box-shadow:inset 0 0 15px #00180f;position:relative}
.boardname{font:600 12px monospace;letter-spacing:1px}.chip{margin:20px auto 15px;width:104px;text-align:center;padding:14px 8px;background:#1d2327;border:3px ridge #656e70;border-radius:4px;color:#c8d5d6;font:12px monospace}
.lamps{display:flex;gap:30px;justify-content:center;margin:14px 0}.lamp{text-align:center}.led{margin:0 auto 8px;width:40px;height:40px;border-radius:24px 24px 12px 12px;background:radial-gradient(circle at 32% 22%,#ffffff50,transparent 28%),linear-gradient(145deg,#254536,#0c1a13);border:1px solid #587865;box-shadow:inset 0 -6px 4px #0006}
.led.on{background:radial-gradient(circle at 32% 22%,#d4ffcf,#39df7b 38%,#158c45 76%);box-shadow:0 0 22px #36eb78,inset 0 -5px 5px #147b3a}.led.unknown{filter:grayscale(1);opacity:.55}
.trace{height:35px;width:100%;border-left:1px solid #7caa8b;border-bottom:1px solid #7caa8b;color:#83f3b7;display:block}
.row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:10px 0}.row label{font-weight:600}button,input{font:inherit;padding:7px 10px;border-radius:4px;border:1px solid var(--vscode-input-border,transparent)}button{background:var(--vscode-button-background);color:var(--vscode-button-foreground);cursor:pointer}button:hover{background:var(--vscode-button-hoverBackground)}button:disabled{opacity:.45;cursor:default}button:focus-visible,input:focus-visible{outline:2px solid var(--vscode-focusBorder)}input{background:var(--vscode-input-background);color:var(--vscode-input-foreground);width:136px}
table{border-collapse:collapse;width:100%;font-family:var(--vscode-editor-font-family,monospace)}td,th{padding:6px 4px;border-bottom:1px solid var(--vscode-panel-border);text-align:left}td:last-child{text-align:right}.reggrid{display:grid;grid-template-columns:1fr 1fr;gap:12px}.memory{white-space:pre-wrap;overflow-wrap:anywhere;font-family:monospace}.msg{color:var(--vscode-errorForeground);min-height:20px;margin:8px 0}code{font-family:monospace}
@media(max-width:690px){.layout{grid-template-columns:1fr}.reggrid{grid-template-columns:1fr}.wide{grid-column:auto}}
</style></head><body>
<div class="header"><div><h1>Virtual Hardware Lab</h1><p class="muted">QEMU MPS2-AN385 · Cortex-M3</p></div><div id="state" class="status" role="status">Connecting…</div></div>
<div class="layout">
<section class="card"><h2>Virtual board</h2><div class="board"><div class="boardname">MPS2 · FPGAIO</div><div class="chip">ARM<br>Cortex-M3</div><div class="lamps"><div class="lamp"><div id="led0" class="led unknown"></div><strong>LED 0</strong><div id="label0">Unknown</div></div><div class="lamp"><div id="led1" class="led unknown"></div><strong>LED 1</strong><div id="label1">Unknown</div></div></div><svg class="trace" viewBox="0 0 200 35" preserveAspectRatio="none" aria-label="Sampled LED 0 history"><polyline id="trace" fill="none" stroke="currentColor" stroke-width="1.5" points=""/></svg></div>
<div class="row"><code>FPGAIO.LED0 @ 0x40028000</code><strong id="raw">Unavailable</strong></div><p id="stamp" class="muted">Waiting for first sample.</p><p class="muted">Read-only · 32-bit register · 4 samples/s maximum. Fast transitions may be missed.</p><table aria-label="FPGAIO register fields"><tbody><tr><td>LED0 [0]</td><td id="bit0">—</td></tr><tr><td>LED1 [1]</td><td id="bit1">—</td></tr><tr><td>Reserved [31:2]</td><td>Not decoded</td></tr></tbody></table></section>
<section class="card"><h2>CPU execution</h2><div class="row"><button id="pause" data-action="pause" disabled>Pause</button><button id="resume" data-action="resume" disabled>Continue</button><button id="step" data-action="step" disabled>Step instruction</button></div><p class="muted">Instruction-level debugging of the emulated CPU, not Python source stepping.</p>
<h2>Instruction breakpoints</h2><div class="row"><label for="bp">Address</label><input id="bp" placeholder="0x00000100" maxlength="10"><button id="addBreakpoint" data-action="addBreakpoint" disabled>Add</button><button id="removeBreakpoint" data-action="removeBreakpoint" disabled>Remove</button></div><p id="bps" class="memory muted">None</p><p class="muted">Pause before changing breakpoints. Use even Thumb addresses in modelled RAM.</p></section>
<section class="card wide"><h2>CPU registers</h2><p id="regstatus" class="muted">Pause the CPU to inspect registers.</p><div class="reggrid"><table><tbody id="regs1"></tbody></table><table><tbody id="regs2"></tbody></table></div></section>
<section class="card wide"><h2>Memory inspector</h2><div class="row"><label for="address">RAM address</label><input id="address" placeholder="0x20000000" maxlength="10"><button id="memory" data-action="memory" disabled>Read 32 bytes</button></div><div id="memoryResult" class="memory muted">No memory sample.</div></section></div>
<p id="message" class="msg" role="alert"></p>
<script nonce="${nonce}">
const vscode=acquireVsCodeApi();const by=id=>document.getElementById(id);const history=[];let online=false,running=false,busy=false,controlled=false;
const ids=['pause','resume','step','addBreakpoint','removeBreakpoint','memory'];
function controls(){for(const id of ids){by(id).disabled=!online||busy||controlled||(id==='pause'?!running:id==='resume'?running:running)}}
function clearRegs(){by('regs1').replaceChildren();by('regs2').replaceChildren()}
function stale(){online=false;busy=false;by('state').textContent='Disconnected';for(let i=0;i<2;i++){by('led'+i).className='led unknown';by('label'+i).textContent='Stale';by('bit'+i).textContent='—'}by('raw').textContent='Unavailable';by('trace').setAttribute('points','');history.length=0;clearRegs();by('regstatus').textContent='CPU registers unavailable';by('memoryResult').textContent='Memory sample unavailable';controls()}
for(const id of ids){by(id).addEventListener('click',()=>{if(by(id).disabled)return;busy=true;controls();by('message').textContent='';vscode.postMessage({action:id,value:id==='memory'?by('address').value:by('bp').value})})}
window.addEventListener('message',({data:m})=>{
if(m.kind==='snapshot'){
 online=true;running=m.running;controlled=Boolean(m.controlled);by('state').textContent=controlled?'VS Code debugger attached':running?'Running':'Halted';by('raw').textContent=m.sample.word;
 for(let i=0;i<2;i++){by('led'+i).className='led'+(m.sample.leds[i]?' on':'');by('label'+i).textContent=m.sample.leds[i]?'ON':'OFF';by('bit'+i).textContent=m.sample.leds[i]?'1':'0'}
 by('stamp').textContent='Sampled '+new Date(m.sample.timestamp).toLocaleTimeString();
 history.push(m.sample.leds[0]);if(history.length>40)history.shift();
 const points=[];for(let i=0;i<history.length;i++){const x=i*5,y=history[i]?5:30;if(i)points.push(x+','+(history[i-1]?5:30));points.push(x+','+y)}by('trace').setAttribute('points',points.join(' '));
 clearRegs();by('regstatus').textContent=running?'Pause the CPU to inspect registers.':'Halted CPU context';
 for(const [i,r] of m.registers.entries()){const tr=document.createElement('tr');const a=document.createElement('td');a.textContent=r.name;const b=document.createElement('td');b.textContent=r.value;tr.append(a,b);by(i<9?'regs1':'regs2').append(tr)}
 by('bps').textContent=m.breakpoints.length?m.breakpoints.join(' · '):'None';
 if(running)by('memoryResult').textContent='Memory sample invalidated on resume';controls();
}else if(m.kind==='result'){busy=false;by('message').textContent=m.error||'';if(m.memory)by('memoryResult').textContent=m.memory.address+'  '+m.memory.bytes.join(' ');controls()}
else if(m.kind==='lost'){stale();by('message').textContent=m.message}
});vscode.postMessage({action:'ready'});
</script></body></html>`;
}
function showQemuLab(lab) {
    if (current?.lab === lab) { current.panel.reveal(); return; }
    current?.panel.dispose();
    const panel = vscode.window.createWebviewPanel('mpsVirtualHardwareLab', 'MicroPython Studio Virtual Hardware Lab',
        vscode.ViewColumn.Beside, { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] });
    current = { panel, lab };
    panel.webview.html = panelHtml(crypto.randomBytes(16).toString('hex'));
    let disposed = false, sampling = false, commanding = false;
    const post = msg => { if (!disposed) void panel.webview.postMessage(msg); };
    async function sample() {
        if (disposed || !panel.visible || sampling || commanding || lab.busy || lab.closed || lab.debugOwner?.queued) return;
        sampling = true;
        try {
            const state = await lab.snapshot();
            if (!lab.closed) post({ kind: 'snapshot', ...state, controlled: Boolean(lab.debugOwner) });
        } catch (error) {
            post({ kind: 'lost', message: 'Sample unavailable: ' + error.message });
        } finally { sampling = false; }
    }
    const lost = error => post({ kind: 'lost', message: error.message });
    const timer = setInterval(() => void sample(), 250);
    lab.on('lost', lost);
    const messages = panel.webview.onDidReceiveMessage(async message => {
        if (message?.action === 'ready') { await sample(); return; }
        if (!message || !['pause','resume','step','addBreakpoint','removeBreakpoint','memory'].includes(message.action)) return;
        if (commanding || lab.busy || lab.closed || lab.debugOwner) {
            post({ kind: 'result', error: 'Debugger busy or disconnected; try again.' }); return;
        }
        commanding = true;
        try {
            const memory = await lab.control(message.action, message.value);
            post({ kind: 'result', memory });
        } catch (error) { post({ kind: 'result', error: error.message }); }
        finally { commanding = false; await sample(); }
    });
    panel.onDidDispose(() => {
        disposed = true;
        clearInterval(timer);
        messages.dispose();
        lab.removeListener('lost', lost);
        if (current?.panel === panel) current = null;
    });
    void sample();
}
module.exports = { showQemuLab, panelHtml };
