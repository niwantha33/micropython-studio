'use strict';

const fs = require('fs');
const path = require('path');
const { MAX_BYTES, validatePath, validateText } = require('./liveDeviceProtocol');
const { samePort } = require('./devicePortSelection');

function keyFor(file) {
    const resolved = path.resolve(file);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function inside(root, target) {
    const rel = path.relative(root, target);
    if (path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep)) {
        throw new Error('File must belong to the selected project code directory.');
    }
    return rel;
}

function noLinks(root, target) {
    const rel = inside(root, target);
    if (keyFor(fs.realpathSync(root)) !== keyFor(root)) throw new Error('Linked project directories are not supported.');
    let current = root;
    for (const part of rel.split(path.sep).filter(Boolean)) {
        current = path.join(current, part);
        if (fs.lstatSync(current).isSymbolicLink()) throw new Error('Linked project files are not supported.');
    }
}

function inspectLocal(selection, file) {
    if (!selection.configPath || !selection.codeDir) throw new Error('Select a configured MicroPython project first.');
    const project = path.dirname(path.resolve(selection.configPath));
    const root = path.resolve(selection.codeDir);
    const local = path.resolve(file);
    noLinks(project, root);
    noLinks(root, local);
    const relative = inside(root, local);
    if (!relative || keyFor(local) === keyFor(selection.configPath) ||
        relative.split(path.sep).some(part => part.startsWith('.'))) {
        throw new Error('Select a project source or data file, not configuration or hidden files.');
    }
    const stat = fs.lstatSync(local);
    if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('Select a regular text file up to 8 KiB.');
    const remote = validatePath((selection.deviceRoot === '/flash' ? '/flash/' : '/') + relative.split(path.sep).join('/'));
    return { local, key: keyFor(local), remote, bytes: validateText(fs.readFileSync(local)) };
}

function isBootFile(remote) {
    return /(?:^|\/)boot\.py$/i.test(remote);
}

function sameScope(a, b) {
    return Boolean(a && b && samePort(a.port, b.port) &&
        a.configPath === b.configPath && a.codeDir === b.codeDir &&
        a.firmware === b.firmware && a.deviceRoot === b.deviceRoot &&
        a.virtualSession === b.virtualSession && a.virtualDisk === b.virtualDisk);
}

// At most one worker per mapping. A save arriving during a write requests
// one more pass; that pass reads the latest persisted bytes, not stale events.
// Errors stop the worker; the caller must disarm and explicitly re-enrol.
class SavePump {
    constructor(work, failed) {
        this.work = work;
        this.failed = failed;
        this.pending = false;
        this.running = null;
        this.stopped = false;
    }
    request() {
        if (this.stopped) return Promise.resolve();
        this.pending = true;
        if (!this.running) {
            this.running = Promise.resolve().then(async () => {
                try {
                    while (this.pending && !this.stopped) {
                        this.pending = false;
                        await this.work();
                    }
                } catch (error) {
                    this.stop();
                    this.failed(error);
                } finally {
                    this.running = null;
                }
            });
        }
        return this.running;
    }
    stop() {
        this.stopped = true;
        this.pending = false;
    }
}

module.exports = { inspectLocal, keyFor, isBootFile, sameScope, SavePump };
