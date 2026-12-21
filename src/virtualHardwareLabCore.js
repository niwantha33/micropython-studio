'use strict';

const { StringDecoder } = require('string_decoder');

const LED_SOURCE = 'mps2-an385:fpgaio:led0:0';
const MAX_TRACE_LINE = 1024;

function parseTraceLine(line) {
    // The log trace backend may prefix events with PID@timestamp.
    const prefix = '^(?:[0-9]+@[0-9]+(?:\\.[0-9]+)?:\\s*)?';
    if (new RegExp(prefix + 'mps2_fpgaio_reset MPS2 FPGAIO: reset$').test(line)) {
        return { source: LED_SOURCE, level: false };
    }
    const match = new RegExp(prefix + 'mps2_fpgaio_write MPS2 FPGAIO write: offset 0x([0-9a-f]+) data 0x([0-9a-f]+) size ([124])$', 'i').exec(line);
    if (!match || !/^0+$/.test(match[1]) || match[2].length > 8) return null;
    return { source: LED_SOURCE, level: (parseInt(match[2], 16) & 1) === 1 };
}

// A bounded, per-child decoder. Never accept guest serial output as hardware telemetry.
function createTraceDecoder(onSignal) {
    const decoder = new StringDecoder('utf8');
    let pending = '';
    let dropping = false;
    let closed = false;
    return {
        push(chunk) {
            if (closed) return;
            for (const part of decoder.write(chunk).split(/(\n)/)) {
                if (part === '\n') {
                    if (!dropping) {
                        const signal = parseTraceLine(pending.replace(/\r$/, ''));
                        if (signal) onSignal(signal);
                    }
                    pending = '';
                    dropping = false;
                } else if (!dropping) {
                    if (pending.length + part.length > MAX_TRACE_LINE) {
                        pending = '';
                        dropping = true;
                    } else {
                        pending += part;
                    }
                }
            }
        },
        close() {
            closed = true;
            pending = '';
        }
    };
}

// Session identity belongs to the host; the webview can only manipulate preview.
function createLabModel(publish = () => {}) {
    let preview = false;
    let session = null;
    let level = null;
    const snapshot = () => ({
        mode: session === null ? 'preview' : 'live',
        level: session === null ? preview : level,
        source: LED_SOURCE
    });
    const changed = () => publish(snapshot());
    return {
        snapshot,
        setPreview(value) {
            if (session !== null || typeof value !== 'boolean') return false;
            if (preview !== value) { preview = value; changed(); }
            return true;
        },
        begin() {
            session = Symbol('qemu-session');
            level = null;
            preview = false;
            changed();
            return session;
        },
        signal(token, signal) {
            if (session === null || token !== session || !signal ||
                signal.source !== LED_SOURCE || typeof signal.level !== 'boolean') return false;
            if (level !== signal.level) { level = signal.level; changed(); }
            return true;
        },
        end(token) {
            if (session === null || token !== session) return false;
            session = null;
            level = null;
            preview = false;
            changed();
            return true;
        }
    };
}

module.exports = { LED_SOURCE, parseTraceLine, createTraceDecoder, createLabModel };
