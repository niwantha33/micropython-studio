/**
 * Resolve a host CPython executable without invoking a command shell.
 * @license MIT
 */
'use strict';

const { execFile } = require('child_process');
const path = require('path');

const MARKER = 'MPS_PYTHON_OK';
const PROBE = 'import sys, venv; assert sys.version_info >= (3, 10) and sys.implementation.name == "cpython"; print("' + MARKER + '")';

function probePython(candidate, execute) {
    return new Promise(resolve => {
        execute(candidate.command, [...candidate.args, '-I', '-c', PROBE], {
            timeout: 5000,
            maxBuffer: 64 * 1024,
            windowsHide: true,
            shell: false
        }, (error, stdout) => {
            resolve(!error && String(stdout).trim() === MARKER);
        });
    });
}

/** Return both executable and prefix arguments (e.g. py -3 on Windows). */
async function findPythonCommand({ platform = process.platform, pythonPath = '', execute = execFile } = {}) {
    const configured = pythonPath.trim();
    const pathImpl = platform === 'win32' ? path.win32 : path.posix;
    let candidates;
    if (configured) {
        if (!pathImpl.isAbsolute(configured)) {
            throw new Error('MicroPython Studio: Python Path must be an absolute path to the Python executable.');
        }
        candidates = [{ command: configured, args: [] }];
    } else if (platform === 'win32') {
        candidates = [
            { command: 'python', args: [] },
            { command: 'py', args: ['-3'] },
            { command: 'python3', args: [] }
        ];
    } else {
        candidates = [
            { command: 'python3', args: [] },
            { command: 'python', args: [] }
        ];
    }

    for (const candidate of candidates) {
        if (await probePython(candidate, execute)) return candidate;
    }
    if (configured) {
        throw new Error('Configured Python Path cannot run CPython 3.10+ with venv. Check the executable in MicroPython Studio settings.');
    }
    throw new Error('CPython 3.10+ with venv was not found. Install Python from python.org, add it to PATH and restart VS Code, or set MicroPython Studio: Python Path.');
}

module.exports = { findPythonCommand };
