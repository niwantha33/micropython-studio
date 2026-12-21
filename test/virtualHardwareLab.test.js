'use strict';
const assert = require('assert');
const { LED_SOURCE, parseTraceLine, createTraceDecoder, createLabModel } = require('../src/virtualHardwareLabCore');

suite('Virtual Hardware Lab LED', () => {
    const write = value => 'mps2_fpgaio_write MPS2 FPGAIO write: offset 0x0 data 0x' + value + ' size 4';
    const reset = 'mps2_fpgaio_reset MPS2 FPGAIO: reset';
    test('LED bit zero follows native FPGAIO writes and reset', () => {
        for (const [value, level] of [['0', false], ['1', true], ['2', false], ['3', true], ['ffffffff', true]]) {
            assert.deepStrictEqual(parseTraceLine(write(value)), { source: LED_SOURCE, level });
        }
        assert.strictEqual(parseTraceLine(reset).level, false);
        assert.strictEqual(parseTraceLine('12@123.456:' + write('1')).level, true);
    });
    test('unrelated, malformed and guest-like trace lines are ignored', () => {
        for (const line of [write('1').replace('offset 0x0', 'offset 0x4'), write('xyz'),
            'print ' + write('1'), write('100000000'), write('1') + ' extra',
            write('1').replace('size 4', 'size 8'), 'hello']) {
            assert.strictEqual(parseTraceLine(line), null);
        }
    });
    test('decoder handles split chunks, CRLF, multiple records and bounded invalid lines', () => {
        const events = [];
        const decoder = createTraceDecoder(event => events.push(event.level));
        const bytes = Buffer.from(write('1') + '\r\n' + reset + '\n');
        for (const byte of bytes) decoder.push(Buffer.from([byte]));
        decoder.push(Buffer.from('x'.repeat(1100) + write('1') + '\n' + write('1') + '\n'));
        decoder.close();
        decoder.push(Buffer.from(reset + '\n'));
        assert.deepStrictEqual(events, [true, false, true]);
    });
    test('preview is interactive and live state cannot be forged from preview', () => {
        const states = [];
        const model = createLabModel(state => states.push(state));
        assert.deepStrictEqual(model.snapshot(), { mode: 'preview', level: false, source: LED_SOURCE });
        assert.strictEqual(model.setPreview(true), true);
        assert.strictEqual(model.snapshot().level, true);
        const token = model.begin();
        assert.strictEqual(model.snapshot().level, null);
        assert.strictEqual(model.setPreview(true), false);
        assert.strictEqual(model.signal(token, { source: 'other', level: true }), false);
        assert.strictEqual(model.signal(token, { source: LED_SOURCE, level: '1' }), false);
        assert.strictEqual(model.signal(token, { source: LED_SOURCE, level: true }), true);
        assert.strictEqual(model.snapshot().level, true);
        assert.strictEqual(model.end(token), true);
        assert.deepStrictEqual(model.snapshot(), { mode: 'preview', level: false, source: LED_SOURCE });
        assert.strictEqual(states.length, 4);
    });
    test('late events cannot modify a replacement or ended session', () => {
        const model = createLabModel();
        const first = model.begin();
        const second = model.begin();
        const signal = { source: LED_SOURCE, level: true };
        assert.strictEqual(model.end(first), false);
        assert.strictEqual(model.signal(first, signal), false);
        assert.strictEqual(model.snapshot().level, null);
        assert.strictEqual(model.signal(second, signal), true);
        assert.strictEqual(model.end(second), true);
        assert.strictEqual(model.signal(second, signal), false);
        assert.strictEqual(model.end(null), false);
    });
    test('invalid preview data and duplicate updates cannot publish a state change', () => {
        const values = [];
        const model = createLabModel(value => values.push(value));
        assert.strictEqual(model.setPreview(1), false);
        model.setPreview(false);
        model.setPreview(true);
        model.setPreview(true);
        assert.strictEqual(values.length, 1);
    });
});

suite('Virtual Hardware Lab browser controls', () => {
    test('preview control requests and actual model state render; live controls are disabled', () => {
        const fs = require('fs');
        const path = require('path');
        const vm = require('vm');
        const makeElement = () => ({
            dataset: {}, attrs: {}, textContent: '', disabled: false,
            setAttribute(key, value) { this.attrs[key] = value; },
            addEventListener(key, fn) { this[key] = fn; }
        });
        const elements = Object.fromEntries(['mode', 'notice', 'led', 'signal', 'value', 'low', 'high', 'hint'].map(id => [id, makeElement()]));
        const requests = [];
        let receive;
        const environment = {
            acquireVsCodeApi: () => ({ postMessage: message => requests.push(JSON.stringify(message)) }),
            document: { getElementById: id => elements[id] },
            window: { addEventListener(name, fn) { assert.strictEqual(name, 'message'); receive = fn; } }
        };
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../resource/virtual-hardware-lab/lab.js'), 'utf8'), environment);
        assert.deepStrictEqual(JSON.parse(requests.shift()), { type: 'ready' });
        elements.high.click();
        assert.deepStrictEqual(JSON.parse(requests.shift()), { type: 'preview', level: true });
        receive({ data: { type: 'state', state: { mode: 'preview', level: true } } });
        assert.strictEqual(elements.led.dataset.level, 'on');
        assert.strictEqual(elements.high.attrs['aria-pressed'], 'true');
        assert.strictEqual(elements.value.textContent, '1');
        elements.low.click();
        assert.deepStrictEqual(JSON.parse(requests.shift()), { type: 'preview', level: false });
        receive({ data: { type: 'state', state: { mode: 'live', level: null } } });
        assert.strictEqual(elements.led.dataset.level, 'unknown');
        assert.strictEqual(elements.low.disabled, true);
        assert.strictEqual(elements.high.disabled, true);
        receive({ data: { type: 'state', state: { mode: 'live', level: false } } });
        assert.strictEqual(elements.led.dataset.level, 'off');
    });
});
