'use strict';
const fs = require('fs');
const { setTimeout: delay } = require('node:timers/promises');

const TRANSIENT = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY', 'EMFILE', 'ENFILE']);

// Electron's helpers and Windows file scanners can keep the disposable
// profile locked briefly even after the main VS Code process has exited.
// Retry only transient failures, never ignore a failed cleanup.
async function cleanupFixture(root, { remove = fs.promises.rm, wait = delay } = {}) {
    const attempts = 81;
    for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
            await remove(root, { recursive: true, force: true });
            return;
        } catch (error) {
            if (attempt === attempts || !TRANSIENT.has(error.code)) throw error;
            await wait(250);
        }
    }
}

module.exports = { cleanupFixture };
