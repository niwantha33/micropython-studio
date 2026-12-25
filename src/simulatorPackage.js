'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const virtualFiles = require('./simulatorFileSession');
const { execFile } = require('./environmentUse');
const { collectUploads } = require('./protectedFileMutation');

/** Stage the official package on the host and use the same verified
 * backup/upload transaction as the IDE's file manager. No guest networking. */
async function installSimulatorPackage({ python, extensionPath, packageName, port, disk, protect }) {
    if (typeof protect !== 'function') throw new Error('Verified backup gate unavailable; package installation blocked.');
    const assertSession = () => {
        if (!disk || virtualFiles.diskFor(port) !== disk || !virtualFiles.transferPort(port))
            throw new Error('Simulator changed. Open Package Manager again.');
    };
    assertSession();
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-sim-package-'));
    try {
        await new Promise((resolve, reject) => execFile(python, [
            path.join(extensionPath, 'src', 'simulatorPackageStage.py'), stage, packageName
        ], { timeout:180000, maxBuffer:1024*1024, windowsHide:true },
        error => error ? reject(new Error('Host package download failed')) : resolve()));
        assertSession();
        const sources = [];
        function walk(dir) {
            for (const entry of fs.readdirSync(dir, { withFileTypes:true })) {
                const local = path.join(dir, entry.name);
                if (entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile()))
                    throw new Error('Unsafe staged library file');
                if (entry.isDirectory()) walk(local);
                else sources.push({ local, remote:'/' + path.relative(stage, local).split(path.sep).join('/') });
            }
        }
        walk(stage);
        const entries = collectUploads(sources);
        assertSession();
        return await protect(port, { kind:'upload', entries, virtualSession:disk.sessionId });
    } finally { fs.rmSync(stage, { recursive:true, force:true }); }
}
module.exports = { installSimulatorPackage };
