'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { findPythonCommand } = require('../../src/pythonCommand');

async function main() {
    const studioVenv = path.join(os.homedir(), '.micropython-studio', '.venv',
        process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    const pythonPath = process.env.MPS_QUALIFY_PYTHON || (fs.existsSync(studioVenv) ? studioVenv : '');
    const python = await findPythonCommand({ pythonPath });
    const child = spawn(python.command, [...python.args, path.join(__dirname, 'sandbox_gui.py')],
        { stdio: 'inherit', shell: false });
    child.on('error', error => { console.error(error.message); process.exitCode = 1; });
    child.on('close', code => { process.exitCode = code ?? 1; });
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
