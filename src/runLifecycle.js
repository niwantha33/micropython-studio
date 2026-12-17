'use strict';

// A single Studio window owns one Run start/handoff at a time. No deferred
// replay of Run clicks. Stop holds this reservation until REPL verification.
class RunLifecycle {
    constructor() { this.active = null; }

    begin(port, { stoppable = false, managedBackend = false } = {}) {
        if (this.active) throw new Error('Run or Stop already in progress. Wait for it to finish.');
        let resolve;
        const owner = {
            port, stoppable, managedBackend, cancelled: false,
            done: new Promise(r => { resolve = r; }),
            resolve, stopBackend: null, stopTask: null, stopSent: false,
            check() {
                if (this.cancelled) throw new Error('Run cancelled before execution.');
            },
            attachStop(callback) {
                this.stopBackend = callback;
                if (this.cancelled) this.signalBackend();
            },
            signalBackend() {
                if (this.stopBackend && !this.stopSent) {
                    this.stopSent = true;
                    this.stopBackend();
                }
            }
        };
        this.active = owner;
        return owner;
    }

    finish(owner) {
        owner.resolve();
        if (this.active === owner && !owner.stopTask) this.active = null;
    }

    assertQueueOwner(owner) {
        if (this.active && owner !== this.active)
            throw new Error('Run or Stop is in progress. Stop the program or wait for completion.');
    }

    stop(port, samePort, recover) {
        const existing = this.active;
        if (existing && !samePort(existing.port, port)) throw new Error('Run belongs to another board. Select its port first.');
        const owner = existing || this.begin(port, { stoppable: true });
        if (!existing) owner.resolve();
        if (!owner.stoppable) throw new Error('Stop is unavailable for this execution transport.');
        if (owner.stopTask) return owner.stopTask;
        owner.cancelled = true;
        // Publish the stop task before any async work can finish the Run.
        owner.stopTask = Promise.resolve().then(async () => {
            owner.signalBackend();
            await owner.done;
            await recover();
        }).finally(() => {
            if (this.active === owner) this.active = null;
        });
        return owner.stopTask;
    }
}

module.exports = new RunLifecycle();
module.exports.RunLifecycle = RunLifecycle;
