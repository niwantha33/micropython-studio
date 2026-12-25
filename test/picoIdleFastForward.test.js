'use strict';

const assert = require('assert');
const { fastForwardIdle, hostYieldMs, MAX_FAST_FORWARD_NANOS } = require('../src/picoIdleFastForward');

function fakeChip(overrides = {}) {
    const chip = {
        clkSys: 125_000_000,
        core: [{ waiting: true, cycles: 0 }, { waiting: true, cycles: 0 }],
        // NeoPixel state machine enabled but stalled on an empty TX FIFO.
        pio: [{ machines: [{ enabled: true, waiting: true, txFIFO: { empty: true } }] }],
        dma: { channels: [{ active: false }] },
        clock: {
            nanosToNextAlarm: 2_000_000_000,
            ticked: 0,
            tick(delta) { this.ticked += delta; }
        }
    };
    return Object.assign(chip, overrides);
}

suite('Pico simulator idle fast-forward', () => {
    test('sleeping guest advances in bounded slices, core cycles in step', () => {
        const chip = fakeChip();
        assert.equal(fastForwardIdle(chip), true);
        assert.equal(chip.clock.ticked, MAX_FAST_FORWARD_NANOS);
        assert.equal(chip.core[0].cycles, 12_500_000);
        assert.equal(chip.core[1].cycles, chip.core[0].cycles);
    });

    test('jumps exactly to a nearer alarm', () => {
        const chip = fakeChip();
        chip.clock.nanosToNextAlarm = 5_000_000;
        assert.equal(fastForwardIdle(chip), true);
        assert.equal(chip.clock.ticked, 5_000_000);
    });

    test('never skips while a core is executing', () => {
        const chip = fakeChip();
        chip.core[0].waiting = false;
        assert.equal(fastForwardIdle(chip), false);
        assert.equal(chip.clock.ticked, 0);
    });

    test('never skips while PIO is actively shifting NeoPixel data', () => {
        const chip = fakeChip();
        chip.pio[0].machines[0].waiting = false;
        assert.equal(fastForwardIdle(chip), false);
        const queued = fakeChip();
        queued.pio[0].machines[0].txFIFO.empty = false;
        assert.equal(fastForwardIdle(queued), false);
    });

    test('never skips while DMA is transferring', () => {
        const chip = fakeChip();
        chip.dma.channels[0].active = true;
        assert.equal(fastForwardIdle(chip), false);
    });

    test('no alarm means no jump', () => {
        const chip = fakeChip();
        chip.clock.nanosToNextAlarm = 0;
        assert.equal(fastForwardIdle(chip), false);
    });
});

suite('Pico simulator host CPU cap', () => {
    test('active guest yields about as long as it ran, bounded', () => {
        assert.equal(hostYieldMs(0, 0), 1);
        assert.equal(hostYieldMs(8, 0), 8);
        assert.equal(hostYieldMs(500, 0), 16);
    });
    test('idle REPL yields long instead of spinning a host core', () => {
        assert.equal(hostYieldMs(8, 1000), 50);
        assert.equal(hostYieldMs(8, 60000), 50);
    });
});
