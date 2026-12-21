'use strict';
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const { getActiveLab, stopSimulator } = require('./simulator');
const { PythonDebugTransport } = require('./qemuPythonDebugProtocol');
const runLifecycle = require('./runLifecycle');
const wsQueue = require('./wsQueue');
const TYPE = 'micropython-studio-qemu-python';
const PORT = 'tcp:127.0.0.1:4444';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

class QemuPythonAdapter {
    constructor() {
        this.emitter = new vscode.EventEmitter(); this.onDidSendMessage = this.emitter.event;
        this.sequence = 1; this.tail = Promise.resolve(); this.queued = 0;
        this.frames = []; this.breakpoints = []; this.closed = false;
        this.controller = new AbortController();
    }
    event(event, body = {}) {
        if (!this.closed || event === 'terminated') this.emitter.fire({ seq: this.sequence++, type: 'event', event, body });
    }
    reply(r, body = {}, error) {
        this.emitter.fire({ seq: this.sequence++, type: 'response', request_seq: r.seq, command: r.command,
            success: !error, body, ...(error ? { message: error.message } : {}) });
    }
    handleMessage(r) {
        if (r?.type !== 'request') return;
        if (this.queued >= 64) return this.reply(r, {}, Error('Python debugger request queue full'));
        this.queued++;
        this.tail = this.tail.then(() => this.dispatch(r)).catch(error => this.reply(r, {}, error))
            .finally(() => this.queued--);
    }
    sourceMatches(source) { return typeof source?.path === 'string' && path.resolve(source.path) === this.program; }
    async attach(args) {
        if (this.lab || this.closed) throw Error('Python debugger unavailable');
        if (typeof args.program !== 'string' || !path.isAbsolute(args.program) || !args.program.endsWith('.py'))
            throw Error('Select a saved Python file');
        this.program = path.resolve(args.program);
        const doc = vscode.workspace.textDocuments.find(d => d.uri.fsPath === this.program);
        if (doc?.isDirty) throw Error('Save the Python file before debugging');
        const stat = fs.statSync(this.program);
        if (!stat.isFile() || stat.size < 1 || stat.size > 32768) throw Error('Python source must be a file of 1–32768 bytes');
        this.source = fs.readFileSync(this.program, 'utf8'); this.stopOnEntry = args.stopOnEntry !== false;
        if (!getActiveLab()) await vscode.commands.executeCommand('micropython-ide.openVirtualHardwareLab');
        const lab = getActiveLab();
        if (this.closed || !lab || lab.closed || !lab.sourcePort || lab.debugOwner)
            throw Error('Qualified Python source-debug firmware is unavailable or the lab is already owned');
        if (lab.breakpoints.size) throw Error('Remove CPU instruction breakpoints before Python debugging');
        const deadline = Date.now() + 5000;
        while ((wsQueue.pending || lab.busy) && Date.now() < deadline) await sleep(20);
        if (this.closed || lab.closed || lab.debugOwner || lab.busy || wsQueue.pending)
            throw Error('Lab or device is busy');
        this.owner = runLifecycle.begin(PORT);
        this.lab = lab; lab.debugOwner = this;
        this.labLost = () => { void this.shutdown(false); };
        lab.once('lost', this.labLost);
        this.owner.attachStop(() => { void this.shutdown(false); });
        let ready, failed;
        const started = new Promise((resolve, reject) => { ready = resolve; failed = reject; });
        this.hold = new Promise(resolve => { this.releaseHold = resolve; });
        // Keep the existing serial queue reservation until both guest
        // termination and raw REPL recovery (or confirmed process stop).
        this.queue = wsQueue.run(async () => {
            try {
                if (this.closed) throw Error('Python debugger cancelled');
                if (!lab.rsp.running) await lab.control('resume');
                this.transport = await PythonDebugTransport.connect(lab.sourcePort, this.controller.signal);
                if (this.closed) { this.transport.close(); throw Error('Python debugger cancelled'); }
                const t = this.transport;
                t.on('output', output => this.event('output', { category: 'stdout', output }));
                t.on('stopped', message => {
                    if (!Array.isArray(message.frames) || message.frames.length > 8 ||
                        message.frames.some(f => !Number.isInteger(f.line) || f.line < 1 || typeof f.name !== 'string' ||
                            ![f.locals, f.globals].every(v => Array.isArray(v) && v.length <= 12 &&
                                v.every(x => typeof x.name === 'string' && typeof x.value === 'string')))) {
                        void this.shutdown(true); return;
                    }
                    this.frames = message.frames;
                    this.event('stopped', { reason: this.entry ? 'entry' : message.reason, threadId: 1, allThreadsStopped: true });
                    this.entry = false;
                });
                t.on('terminated', message => {
                    if (message.reason === 'error') this.event('output', { category: 'stderr', output: 'Guest Python error: ' + String(message.error) + '\n' });
                    void this.finishGuest();
                });
                t.on('lost', error => {
                    if (!this.closing) {
                        this.event('output', { category: 'stderr', output: error.message + '\n' });
                        void this.shutdown(true);
                    }
                });
                ready();
                await this.hold;
            } catch (error) { failed(error); throw error; }
        }, 'QEMU Python debug', false, PORT, this.owner);
        this.queue.catch(error => { failed(error); if (!this.closing) void this.shutdown(true); });
        await started;
    }
    async finishGuest() {
        const deadline = Date.now() + 5000;
        while (!(this.transport?.ended && this.transport?.rawDone) && !this.closing && Date.now() < deadline) await sleep(20);
        if (this.closing) return this.closing;
        return this.shutdown(!(this.transport?.ended && this.transport?.rawDone));
    }
    shutdown(kill) {
        if (this.closing) return this.closing;
        this.closing = Promise.resolve().then(() => this.closeSession(kill));
        return this.closing;
    }
    async closeSession(kill) {
        this.closed = true; this.controller.abort();
        this.transport?.close();
        // Never stop a successor simulator or a physical device.
        if (kill && this.lab && getActiveLab() === this.lab) {
            try { await stopSimulator(); }
            catch (error) { vscode.window.showErrorMessage('QEMU stop failed: ' + error.message); }
        }
        this.releaseHold?.();
        try { await this.queue; } catch (_) {}
        if (this.lab) {
            this.lab.removeListener('lost', this.labLost);
            if (this.lab.debugOwner === this) this.lab.debugOwner = null;
        }
        if (this.owner) runLifecycle.finish(this.owner);
        this.event('terminated');
    }
    async dispatch(r) {
        const a = r.arguments || {};
        switch (r.command) {
            case 'initialize':
                this.reply(r, { supportsConfigurationDoneRequest: true, supportsSetVariable: false,
                    supportsConditionalBreakpoints: false, supportsEvaluateForHovers: false });
                return;
            case 'launch':
                try { await this.attach(a); }
                catch (error) { await this.shutdown(Boolean(this.lab)); throw error; }
                this.reply(r); this.event('initialized'); return;
            case 'setBreakpoints': {
                const items = a.breakpoints || [];
                if (!Array.isArray(items) || items.length > 64) throw Error('Maximum 64 Python breakpoints');
                const eligible = items.map(bp => this.sourceMatches(a.source) && Number.isInteger(bp.line) &&
                    bp.line >= 1 && bp.line <= 32768 && !bp.condition && !bp.hitCondition && !bp.logMessage);
                const valid = items.filter((_, i) => eligible[i]).map(bp => bp.line);
                if (this.sourceMatches(a.source)) this.breakpoints = valid;
                let verified = [];
                if (this.launched && this.sourceMatches(a.source))
                    verified = (await this.transport.request('breakpoints', { lines: valid })).breakpoints;
                let n = 0;
                this.reply(r, { breakpoints: items.map((bp, i) => eligible[i] ?
                    { id: bp.line, line: bp.line, verified: verified[n++]?.verified === true } :
                    { line: bp.line, verified: false, message: 'Only unconditional breakpoints in the launched source are supported' }) });
                return;
            }
            case 'setExceptionBreakpoints': this.reply(r, { breakpoints: [] }); return;
            case 'configurationDone': {
                if (!this.transport || this.launched) throw Error('No pending Python launch');
                this.entry = this.stopOnEntry;
                const result = await this.transport.request('launch', { source: this.source, lines: this.breakpoints, stopOnEntry: this.stopOnEntry });
                this.launched = true; this.reply(r);
                for (const bp of result.breakpoints) this.event('breakpoint', { reason: 'changed', breakpoint: { id: bp.line, ...bp } });
                return;
            }
            case 'threads': this.reply(r, { threads: [{ id: 1, name: 'MicroPython VM' }] }); return;
            case 'stackTrace':
                this.reply(r, { stackFrames: this.frames.map((f, i) => ({ id: i + 1, name: f.name, line: f.line, column: 1,
                    source: { name: path.basename(this.program), path: this.program } })), totalFrames: this.frames.length }); return;
            case 'scopes':
                this.reply(r, { scopes: this.frames[a.frameId - 1] ? [
                    { name: 'Locals', variablesReference: a.frameId * 2, expensive: false },
                    { name: 'Globals', variablesReference: a.frameId * 2 + 1, expensive: false }
                ] : [] }); return;
            case 'variables': {
                const frame = this.frames[Math.floor(a.variablesReference / 2) - 1];
                const values = frame?.[a.variablesReference % 2 ? 'globals' : 'locals'] || [];
                this.reply(r, { variables: values.map(v => ({ ...v, variablesReference: 0, presentationHint: { attributes: ['readOnly'] } })) }); return;
            }
            case 'continue': case 'next': case 'stepIn': case 'stepOut': {
                if (!this.frames.length || !this.transport) throw Error('Pause Python before stepping');
                if (a.granularity && a.granularity !== 'line' && a.granularity !== 'statement') throw Error('Python source only');
                const previous = this.frames; this.frames = [];
                try { await this.transport.request(r.command); }
                catch (error) { if (!this.closed) this.frames = previous; throw error; }
                this.reply(r, r.command === 'continue' ? { allThreadsContinued: true } : {}); return;
            }
            case 'pause': await this.transport.request('pause'); this.reply(r); return;
            case 'disconnect': case 'terminate': {
                if (!this.transport?.ended && !this.closed) {
                    try { await this.transport?.request('stop'); await this.finishGuest(); }
                    catch (_) { await this.shutdown(true); }
                } else if (this.transport?.ended) await this.finishGuest();
                else await this.shutdown(false);
                this.reply(r); return;
            }
            default: throw Error('Unsupported Python QEMU request: ' + r.command);
        }
    }
    dispose() { void this.shutdown(true); this.emitter.dispose(); }
}
function registerQemuPythonDebugger(context) {
    context.subscriptions.push(vscode.debug.registerDebugAdapterDescriptorFactory(TYPE, {
        createDebugAdapterDescriptor() { return new vscode.DebugAdapterInlineImplementation(new QemuPythonAdapter()); }
    }));
}
module.exports = { QemuPythonAdapter, registerQemuPythonDebugger };
