'use strict';

const vscode = require('vscode');
const { getActiveLab } = require('./simulator');
const { parseAddress, validateBreakpoint, validateMemory, hex } = require('./qemuDebugLab');

const DEBUG_TYPE = 'micropython-studio-qemu';

// Separate from the physical CDC/MicroPython VM adapter. Only advertise
// capabilities supported by QEMU's instruction-level GDB stub.
class QemuCpuAdapter {
    constructor() {
        this.emitter = new vscode.EventEmitter();
        this.onDidSendMessage = this.emitter.event;
        this.seq = 1;
        this.tail = Promise.resolve();
        this.closed = false;
        this.lab = null;
        this.changed = () => {
            if (this.configured) this.event('stopped', { reason: this.stopReason || 'breakpoint', threadId: 1, allThreadsStopped: true });
            this.stopReason = null;
        };
        this.lost = () => this.terminate();
    }
    event(event, body = {}) {
        if (!this.closed || event === 'terminated') this.emitter.fire({ seq: this.seq++, type: 'event', event, body });
    }
    reply(request, body = {}, error) {
        this.emitter.fire({ seq: this.seq++, type: 'response', request_seq: request.seq, command: request.command,
            success: !error, body, ...(error ? { message: error.message } : {}) });
    }
    async ready() {
        if (this.closed || !this.lab || this.lab.closed) throw Error('QEMU debugger is disconnected');
        // Panel samples are short and disposable, but an adapter request must
        // not overlap a QMP request or CPU execution command.
        const deadline = Date.now() + 4000;
        while (this.lab.busy && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
        if (this.lab.closed || this.lab.busy) throw Error('QEMU debugger unavailable or busy');
        return this.lab;
    }
    handleMessage(request) {
        if (request?.type !== 'request') return;
        // Bound outstanding commands and preserve DAP request ordering.
        this.queued = (this.queued || 0) + 1;
        if (this.queued > 64) {
            this.queued--;
            this.reply(request, {}, Error('QEMU debugger request queue full'));
            return;
        }
        this.tail = this.tail.then(() => this.dispatch(request)).catch(error => this.reply(request, {}, error))
            .finally(() => { this.queued--; });
    }
    async dispatch(request) {
        const args = request.arguments || {};
        switch (request.command) {
            case 'initialize':
                this.reply(request, { supportsConfigurationDoneRequest: true, supportsInstructionBreakpoints: true,
                    supportsReadMemoryRequest: true, supportsSteppingGranularity: true, supportsSetVariable: false });
                this.event('initialized'); return;
            case 'attach':
            case 'launch': {
                if (this.lab) throw Error('Already attached');
                if (!getActiveLab()) await vscode.commands.executeCommand('micropython-ide.openVirtualHardwareLab');
                const lab = getActiveLab();
                if (this.closed || !lab || lab.closed || lab.debugOwner) throw Error('Start an approved Virtual Hardware Lab first; only one CPU debugger can attach');
                this.lab = lab;
                lab.debugOwner = this;
                lab.on('changed', this.changed);
                lab.on('lost', this.lost);
                try { if (lab.rsp.running) await (await this.ready()).control('pause'); }
                catch (error) { this.terminate(); throw error; }
                this.reply(request);
                // State delivery is deferred to configurationDone.
                return;
            }
            case 'configurationDone': {
                const lab = await this.ready();
                if (lab.rsp.running) await lab.control('pause');
                this.reply(request);
                this.configured = true; this.stopReason = 'entry'; this.changed(); return;
            }
            case 'setBreakpoints':
                this.reply(request, { breakpoints: (args.breakpoints || []).map(bp => ({
                    line: bp.line, verified: false, message: 'Python source breakpoints require qualified MicroPython VM debug firmware; this adapter is CPU-only.'
                })) }); return;
            case 'setExceptionBreakpoints': this.reply(request, { breakpoints: [] }); return;
            case 'setInstructionBreakpoints': {
                const lab = await this.ready();
                if (lab.rsp.running) throw Error('Pause before changing instruction breakpoints');
                const requested = args.breakpoints || [];
                if (!Array.isArray(requested) || requested.length > 32) throw Error('Maximum 32 instruction breakpoints');
                const desired = new Set();
                const parsed = requested.map(bp => {
                    try {
                        const base = parseAddress(bp.instructionReference);
                        const offset = bp.offset ?? 0;
                        if (!Number.isInteger(offset)) throw Error('Invalid address offset');
                        if (bp.condition || bp.hitCondition) throw Error('Conditional breakpoints are not supported');
                        const address = base + offset;
                        validateBreakpoint(address);
                        desired.add(address);
                        return { address };
                    } catch (error) { return { error: error.message }; }
                });
                for (const address of [...lab.breakpoints]) if (!desired.has(address)) await lab.control('removeBreakpoint', hex(address));
                const result = [];
                for (const item of parsed) {
                    if (item.error) { result.push({ verified: false, message: item.error }); continue; }
                    try {
                        await lab.control('addBreakpoint', hex(item.address));
                        result.push({ verified: true, instructionReference: hex(item.address) });
                    } catch (error) { result.push({ verified: false, message: error.message }); }
                }
                this.reply(request, { breakpoints: result }); return;
            }
            case 'threads': this.reply(request, { threads: [{ id: 1, name: 'Cortex-M3 CPU' }] }); return;
            case 'stackTrace': {
                const lab = await this.ready();
                const state = await lab.snapshot();
                const pc = state.registers.find(reg => reg.name === 'R15 / PC');
                this.reply(request, { stackFrames: pc ? [{ id: 1, name: 'CPU @ ' + pc.value, line: 0, column: 0,
                    instructionPointerReference: pc.value }] : [], totalFrames: pc ? 1 : 0 }); return;
            }
            case 'scopes': this.reply(request, { scopes: [{ name: 'CPU registers (read-only)', variablesReference: 1,
                expensive: false, presentationHint: 'registers' }] }); return;
            case 'variables': {
                const lab = await this.ready();
                const state = await lab.snapshot();
                this.reply(request, { variables: args.variablesReference === 1 ? state.registers.map(reg => ({
                    ...reg, variablesReference: 0, presentationHint: { attributes: ['readOnly'] }
                })) : [] }); return;
            }
            case 'readMemory': {
                const lab = await this.ready();
                const offset = args.offset ?? 0;
                if (!Number.isInteger(offset)) throw Error('Invalid memory offset');
                const address = parseAddress(args.memoryReference) + offset;
                validateMemory(address, args.count);
                const bytes = await lab.readMemory(address, args.count);
                this.reply(request, { address: hex(address), data: bytes.toString('base64') }); return;
            }
            case 'continue': {
                const lab = await this.ready();
                await lab.control('resume'); this.reply(request, { allThreadsContinued: true });
                if (lab.rsp.running) this.event('continued', { threadId: 1, allThreadsContinued: true });
                return;
            }
            case 'pause': {
                const lab = await this.ready(); this.stopReason = 'pause'; await lab.control('pause'); this.reply(request); return;
            }
            case 'next':
            case 'stepIn': {
                if (args.granularity && args.granularity !== 'instruction') throw Error('Only instruction stepping is supported');
                const lab = await this.ready(); this.stopReason = 'step'; await lab.control('step'); this.reply(request); return;
            }
            case 'disconnect': {
                // Detach leaves the guest in its current state. The simulator
                // retains its transport and the lab can continue controlling it.
                this.reply(request); this.terminate(); return;
            }
            default: throw Error('Unsupported QEMU CPU debug request: ' + request.command);
        }
    }
    terminate() {
        if (this.closed) return;
        this.closed = true;
        if (this.lab) {
            this.lab.removeListener('changed', this.changed);
            this.lab.removeListener('lost', this.lost);
            if (this.lab.debugOwner === this) this.lab.debugOwner = null;
        }
        this.event('terminated');
    }
    dispose() { this.terminate(); this.emitter.dispose(); }
}
function registerQemuDebugger(context) {
    context.subscriptions.push(vscode.debug.registerDebugAdapterDescriptorFactory(DEBUG_TYPE, {
        createDebugAdapterDescriptor() { return new vscode.DebugAdapterInlineImplementation(new QemuCpuAdapter()); }
    }));
}
module.exports = { registerQemuDebugger, QemuCpuAdapter };
