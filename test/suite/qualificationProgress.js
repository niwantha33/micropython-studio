'use strict';
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

const STAGES = new Set(['PREPARE_FIXTURE', 'PREPARE_PYTHON', 'DOWNLOAD_VSCODE',
    'LAUNCH_VSCODE', 'LOAD_TESTS', 'RUN_TESTS', 'COMPLETE', 'TEST_FAILURES', 'HOST_EXITED', 'FIXTURE_CLEANUP_FAILED', 'HOST_CLEANED']);
const TRANSIENT_RENAME = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RETRY_DELAYS = [25, 50, 100, 200, ...Array(19).fill(250)];
const sleeper = new Int32Array(new SharedArrayBuffer(4));

function atomicJson(file, value, {
    rename = fs.renameSync,
    wait = ms => Atomics.wait(sleeper, 0, 0, ms)
} = {}) {
    if (!file) return;
    const tmp = file + '.' + process.pid + '.' + randomUUID() + '.tmp';
    let created = false;
    try {
        // Exclusive creation avoids reusing a stale checkpoint after a failed run.
        const fd = fs.openSync(tmp, 'wx');
        created = true;
        try {
            fs.writeFileSync(fd, JSON.stringify(value), 'utf8');
        } finally {
            fs.closeSync(fd);
        }
        // The report is read by another process and may be briefly held open
        // by Windows file scanners. Keep the previous valid JSON intact while
        // retrying the atomic replacement. Never delete or truncate it.
        for (let attempt = 0; ; attempt++) {
            try {
                rename(tmp, file);
                return;
            } catch (error) {
                if (!TRANSIENT_RENAME.has(error.code) || attempt >= RETRY_DELAYS.length) throw error;
                wait(RETRY_DELAYS[attempt]);
            }
        }
    } catch (error) {
        if (created) {
            try {
                fs.unlinkSync(tmp);
            } catch (cleanupError) {
                if (cleanupError.code !== 'ENOENT') {
                    throw new AggregateError([error, cleanupError], 'Qualification progress checkpoint and temporary-file cleanup failed');
                }
            }
        }
        throw error;
    }
}
function recordStage(stage, file, ordinal) {
    if (!STAGES.has(stage)) throw new Error('Unknown qualification stage');
    const value = { stage };
    if (file) value.file = path.basename(file);
    if (Number.isSafeInteger(ordinal) && ordinal > 0) value.ordinal = ordinal;
    atomicJson(process.env.MPS_QUALIFY_JS_STAGE, value);
}
function recordResults(results) {
    atomicJson(process.env.MPS_QUALIFY_JS_RESULTS, results);
}
module.exports = { recordStage, recordResults, atomicJson };
