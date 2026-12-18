'use strict';
const fs = require('fs');
const path = require('path');

const STAGES = new Set(['PREPARE_FIXTURE', 'PREPARE_PYTHON', 'DOWNLOAD_VSCODE',
    'LAUNCH_VSCODE', 'LOAD_TESTS', 'RUN_TESTS', 'COMPLETE', 'TEST_FAILURES', 'HOST_EXITED', 'FIXTURE_CLEANUP_FAILED', 'HOST_CLEANED']);
function atomicJson(file, value) {
    if (!file) return;
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(value), 'utf8');
    fs.renameSync(tmp, file);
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
