'use strict';

const { Worker } = require('worker_threads');
const { EventEmitter } = require('events');
const path = require('path');

// Use the extension host's Node runtime. In desktop VS Code, execPath can
// point to the editor executable and may not support ELECTRON_RUN_AS_NODE.
function spawnPicoWorker(args) {
    const child = new EventEmitter();
    const worker = new Worker(path.join(__dirname, 'picoSimulatorBridge.js'), {
        argv: args, execArgv: [], stdout: true, stderr: true
    });
    child.stdout = worker.stdout;
    child.stderr = worker.stderr;
    let exited = false;
    let bound = false;
    worker.on('message', message => {
        if (message === 'listening') {
            bound = true;
            child.emit('listening');
        }
    });
    worker.on('error', error => child.emit('error', error));
    worker.on('exit', code => {
        exited = true;
        if (!bound && code === 0)
            child.emit('error', new Error('Pico worker exited before opening its console.'));
        child.emit('close', code);
    });
    child.kill = signal => {
        if (exited) return false;
        if (signal === 'SIGKILL') worker.terminate().catch(() => {});
        else worker.postMessage('stop');
        return true;
    };
    return child;
}

function waitForPicoListener(child, signal) {
    return new Promise((resolve, reject) => {
        let timer;
        const finish = error => {
            clearTimeout(timer);
            child.removeListener('listening', listening);
            child.removeListener('error', failed);
            child.removeListener('close', closed);
            signal.removeEventListener('abort', aborted);
            if (error) reject(error);
            else resolve();
        };
        const listening = () => finish();
        const failed = error => finish(error);
        const closed = code => finish(new Error('Pico worker exited before opening its console (code ' + code + ').'));
        const aborted = () => finish(new Error('Simulator startup cancelled.'));
        child.once('listening', listening);
        child.once('error', failed);
        child.once('close', closed);
        if (signal.aborted) return aborted();
        signal.addEventListener('abort', aborted, { once: true });
        timer = setTimeout(() => finish(new Error('Pico worker did not open its console within 15 seconds.')), 15000);
    });
}

module.exports = { spawnPicoWorker, waitForPicoListener };
