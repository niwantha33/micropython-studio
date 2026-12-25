'use strict';

// When both guest cores are waiting (WFI, e.g. time.sleep), stepping the
// emulator cycle by cycle at 125 MHz makes a 2 s guest sleep take tens of
// seconds of wall time: the simulator looks stopped, IDE execution timeouts
// fire, and the console disconnects mid-run (NeoPixel test, 22 Dec 2026).
// Fast-forward the simulation clock to the next alarm instead, in bounded
// slices so an idle REPL clock cannot race to a far-future timer alarm.
//
// Never skip while a PIO state machine is actively shifting (it may be
// draining a NeoPixel FIFO) or a DMA channel is transferring: those need
// cycle stepping to preserve guest-visible timing and FIFO progress. A PIO
// machine stalled waiting for TX/RX FIFO data is idle and safe to skip.
const MAX_FAST_FORWARD_NANOS = 100_000_000; // 100 ms of guest time per slice

function pioBusy(chip) {
    return chip.pio.some(pio => pio.machines.some(machine =>
        machine.enabled && (!machine.waiting || !machine.txFIFO.empty)));
}

function dmaBusy(chip) {
    return chip.dma.channels.some(channel => channel.active);
}

function coresWaiting(chip) {
    return chip.core[0].waiting && chip.core[1].waiting;
}

// Returns true when guest time was advanced without cycle stepping.
function fastForwardIdle(chip) {
    if (!coresWaiting(chip) || pioBusy(chip) || dmaBusy(chip)) return false;
    const deltaNanos = Math.min(chip.clock.nanosToNextAlarm, MAX_FAST_FORWARD_NANOS);
    if (!(deltaNanos > 0)) return false;
    const cycles = Math.floor(deltaNanos * chip.clkSys / 1e9);
    chip.core[0].cycles += cycles;
    chip.core[1].cycles += cycles;
    // Fires timer/USB alarms; interrupt delivery clears core waiting.
    chip.clock.tick(deltaNanos);
    return true;
}

// Host CPU cap: the bridge used to run 50k guest steps then setImmediate,
// i.e. 100% of one host core forever while the simulator was open, even at
// an idle REPL that busy-polls USB instead of WFI (fan/heat, 25 Dec 2026).
// Yield at least as long as the slice took (<=~50% of one core), and much
// longer when the guest has produced/consumed nothing recently (idle REPL).
function hostYieldMs(sliceMs, idleMs) {
    if (idleMs >= 1000) return 50;
    return Math.min(16, Math.max(1, Math.round(sliceMs)));
}

module.exports = { fastForwardIdle, coresWaiting, hostYieldMs, MAX_FAST_FORWARD_NANOS };
