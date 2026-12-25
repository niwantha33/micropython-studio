const { EventEmitter } = require('events');
const { spawn, assertAvailable } = require('./environmentUse');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { randomUUID } = require('crypto');
const { getVenvPythonPathFolder, getVenvPythonPath } = require('./commonFxn');

function getOutputChannel() {
    return require('./studioOutput').getStudioOutputChannel();
}

function logToFile() {
    // Disabled debug file logging
}

function logMsg(msg) {
    console.log(msg);
    logToFile(msg);
    try {
        getOutputChannel().appendLine(msg);
    } catch (_) {}
}

function getLockFilePath(port) {
    if (!port) return null;
    const lockName = `mps_lock_${port.replace(/\//g, '_').replace(/\\/g, '_').replace(/:/g, '_')}.lock`;
    return path.join(os.tmpdir(), lockName);
}

function isPidRunning(pid) {
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        return e.code === 'EPERM';
    }
}

function isPortLocked(port, daemonPid) {
    const lockPath = getLockFilePath(port);
    if (!lockPath || !fs.existsSync(lockPath)) {
        return false;
    }
    try {
        const content = fs.readFileSync(lockPath, 'utf8').trim();
        const parts = content.split(':');
        const pid = parseInt(parts[0], 10);
        if (isNaN(pid)) {
            return false;
        }
        if (daemonPid && pid === daemonPid) {
            return false;
        }
        
        // A live reservation remains owned regardless of its age.
        
        return isPidRunning(pid);
    } catch (err) {
        return false;
    }
}

class ConnectionManager extends EventEmitter {
    constructor() {
        super();
        this.portName = null;
        this.sharedSerial = false;
        this._sharedResetRequired = new Set();
        this.isReconnecting = false;
        this.isConnected = false;
        
        this.daemonProcess = null;
        this.daemonOwnerPid = null;
        this.suspendedReservation = null;
        this.isLocked = false;
        this.isSuspended = false;
        this.isScriptRunning = false;
        this._foregroundPending = null;

        // Promises for run_code requests
        this._runCodeRequests = new Map();
        this._nextReqId = 1;
        
        // Promises for suspend/resume
        this._suspendPending = null;
        this._resumePending = null;
        this._autoResumeTimer = null;
        this._connectPromise = null;
        this._disconnectPromise = null;
        this._connectingPort = null;
    }

    async connect(portName, baudRate = 115200, options = {}) {
        if (require('./firmwareOperation').isSerialReservedForFirmware()) throw new Error('Wait for ESP firmware operation to finish.');
        assertAvailable();
        if (/^tcp:/i.test(String(portName || '').trim()) && !require('./devicePortSelection').isSimulatorPort(portName))
            throw new Error('Only the Studio simulator loopback port is supported.');
        if (/^wss?:/i.test(String(portName || '').trim())) {
            throw new Error('WebREPL is not a serial port. Open the WebREPL console instead.');
        }
        if (options.sharedSerial === true && options.confirmIdle !== true) throw new Error('Confirm idle friendly REPL before shared serial activation.');
        if (this.sharedSerial && this.isConnected && require('./devicePortSelection').samePort(this.portName, portName)) return;
        if (this.sharedSerial && this.isConnected) throw new Error('Disconnect shared serial before changing ports.');
        if (this.requiresSharedReset(portName)) throw new Error('Shared serial session ended. Press RESET on the board, then open Shell and confirm the reset.');
        // Reopen only after the previous daemon has actually released the port.
        if (this._disconnectPromise) {
            await this._disconnectPromise;
            if (this._connectPromise) {
                try { await this._connectPromise; } catch (_) { /* cancelled startup */ }
            }
        }
        if (this._connectPromise) {
            if (require('./devicePortSelection').samePort(this._connectingPort, portName)) {
                if (options.sharedSerial === true) throw new Error('Wait for the existing connection attempt before changing transport.');
                return this._connectPromise;
            }
            try { await this._connectPromise; } catch (_) { /* retry the requested port */ }
        }
        if (require('./firmwareOperation').isSerialReservedForFirmware()) throw new Error('Wait for ESP firmware operation to finish.');
        this._connectingPort = portName;
        const task = this._connectInternal(portName, baudRate, options);
        this._connectPromise = task;
        try { return await task; }
        finally {
            if (this._connectPromise === task) {
                this._connectPromise = null;
                this._connectingPort = null;
            }
        }
    }

    async _connectInternal(portName, baudRate, options = {}) {
        logMsg(`[ConnectionManager] Connecting to port ${portName}...`);
        if (this.isConnected && require('./devicePortSelection').samePort(this.portName, portName) &&
            (options.sharedSerial !== true || this.sharedSerial)) {
            logMsg(`[ConnectionManager] Already connected to ${portName}`);
            return;
        }
        
        if (this.daemonProcess) {
            logMsg(`[ConnectionManager] Disconnecting from old port ${this.portName} first`);
            await this.disconnect();
        }

        this.portName = portName;
        this.sharedSerial = options.sharedSerial === true;

        // Never kill a live PID from a lock file. It may belong to another
        // Studio window or a legitimate serial owner.
        const lockPath = getLockFilePath(portName);
        if (lockPath && fs.existsSync(lockPath)) {
            try {
                const [pidText, type] = fs.readFileSync(lockPath, 'utf8').trim().split(':');
                const pid = Number.parseInt(pidText, 10);
                if (pid === process.pid && type === 'suspended_lock' && !this.daemonProcess) {
                    fs.unlinkSync(lockPath); // stale lock owned by this extension itself
                } else if (Number.isInteger(pid) && isPidRunning(pid)) {
                    throw new Error(`Port ${portName} is already owned by PID ${pid} (${type || 'unknown'}). Close the other connection first.`);
                }
                // A dead owner's lock is stale and safe to remove.
                if (Number.isInteger(pid) && pid > 0 && !isPidRunning(pid)) fs.unlinkSync(lockPath);
            } catch (err) {
                if (err.message.startsWith('Port ')) throw err;
                logMsg(`[ConnectionManager] Could not inspect lock: ${err.message}`);
            }
        }

        return new Promise((resolve, reject) => {
            const venvFolder = getVenvPythonPathFolder();
            const pythonPath = getVenvPythonPath(venvFolder);
            const daemonPath = path.join(__dirname, 'mpy_daemon.py');

            logMsg(`[ConnectionManager] Spawning daemon process: ${pythonPath} ${daemonPath}`);
            this.daemonProcess = spawn(pythonPath, [daemonPath]);
            const daemon = this.daemonProcess;
            this.daemonOwnerPid = null;

            let stdoutBuffer = '';
            let connected = false;
            let settled = false;
            const settle = (err, processClosed = false) => {
                if (settled) return;
                settled = true;
                clearTimeout(startTimeout);
                if (err) {
                    // Failed startup must not leave an untracked daemon
                    // holding COM when the user retries Shell or Run.
                    if (!processClosed && this.daemonProcess === daemon)
                        void this.disconnect().catch(() => {});
                    reject(err);
                } else resolve();
            };
            const startTimeout = setTimeout(() => {
                settle(new Error(`Timed out connecting to ${portName}. Shell could not confirm the REPL. Check the selected board and running code.`));
            }, 10000);

            daemon.stdout.on('data', (data) => {
                if (this.daemonProcess !== daemon || this._disconnectPromise) return;
                stdoutBuffer += data.toString();
                let newlineIndex;
                while ((newlineIndex = stdoutBuffer.indexOf('\n')) !== -1) {
                    const line = stdoutBuffer.slice(0, newlineIndex).trim();
                    stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
                    if (!line || this._disconnectPromise) continue;
                    
                    try {
                        const msg = JSON.parse(line);
                        this._handleDaemonMessage(msg, () => settle(), err => settle(err), connected);
                        if (msg.type === 'connected' && this.isConnected && this.daemonOwnerPid) connected = true;
                    } catch (e) {
                        console.error('Invalid JSON from daemon:', line, e);
                    }
                }
            });

            daemon.on('error', (err) => {
                logMsg(`[ConnectionManager] Daemon spawn error: ${err.message}`);
                settle(err);
            });
            daemon.stdin.on('error', err => {
                settle(err);
                if (this.daemonProcess !== daemon) return;
                this._daemonGone(err);
                void this.disconnect().catch(() => {});
                if (this.listenerCount('error')) this.emit('error', err);
            });

            daemon.stderr.on('data', (data) => {
                console.error(`mpy_daemon stderr: ${data}`);
            });

            daemon.on('close', (code) => {
                logMsg(`[ConnectionManager] Daemon closed with code: ${code}`);
                const error = new Error(`Serial daemon stopped (exit code ${code}).`);
                if (!connected) settle(error, true);
                if (this.daemonProcess === daemon) {
                    this._daemonGone(error);
                    this.daemonProcess = null;
                    this.emit('disconnected');
                }
            });

            // Send initialization config
            const vscode = require('vscode');
            const verbose = vscode.workspace.getConfiguration('micropython-studio').get('verboseLogging', false);
            const initConfig = { port: portName, baudrate: baudRate, verbose: verbose,
                ...(this.sharedSerial ? { shared_serial: true, confirm_idle_friendly_repl: true } : {}) };
            if (this.sharedSerial) this._sharedResetRequired.add(String(portName).trim().toUpperCase());
            logMsg(`[ConnectionManager] Sending initConfig: ${JSON.stringify(initConfig)}`);
            daemon.stdin.write(JSON.stringify(initConfig) + '\n', err => {
                if (err) settle(err);
            });
        });
    }

    _handleDaemonMessage(msg, resolve, reject, connected) {
        switch (msg.type) {
            case 'usb_recovery_started':
                if (connected && !this.sharedSerial) {
                    this.isReconnecting = true;
                    this.emit('reconnecting');
                }
                break;
            case 'connected':
                // Windows venv redirectors can have a different PID from the
                // actual Python interpreter that owns the serial lock.
                if (!require('./devicePortSelection').samePort(msg.port, this.portName) ||
                    !Number.isSafeInteger(msg.daemon_pid) || msg.daemon_pid <= 0 || msg.daemon_pid > 0x7fffffff) {
                    const error = new Error('Invalid serial daemon ownership handshake. Reconnect using the current Studio version.');
                    if (!connected) reject(error);
                    else { this._daemonGone(error); void this.disconnect().catch(() => {}); }
                    return;
                }
                this.daemonOwnerPid = msg.daemon_pid;
                logMsg(`[ConnectionManager] Received 'connected' event from daemon`);
                this.isReconnecting = false;
                this.isConnected = true;
                this.isSuspended = false;
                this.emit('connected', msg.port);
                if (!connected) resolve();
                break;
            case 'error':
                logMsg(`[ConnectionManager] Received 'error' from daemon: ${msg.message}`);
                if (!connected) reject(new Error(msg.message));
                else {
                    const error = new Error(msg.message);
                    this._rejectPendingTransitions(error);
                    if (this.listenerCount('error')) this.emit('error', error);
                }
                break;
            case 'debug_event':
                if (this.sharedSerial && msg.event && typeof msg.event.evt === 'string') this.emit('debug-event', msg.event);
                break;
            case 'transport_lost': {
                const error = new Error(msg.message || 'Shared serial transport lost. Hardware reset required.');
                this.emit('debug-event', { evt: 'transport_lost', msg: error.message });
                this._daemonGone(error);
                if (!connected) reject(error);
                if (this.listenerCount('error')) this.emit('error', error);
                void this.disconnect().catch(() => {});
                break;
            }
            case 'terminal_data':
                if (msg.data) {
                    const buf = Buffer.from(msg.data, 'base64');
                    this.emit('data', buf);
                }
                break;
            case 'terminal_run_started':
                this.isScriptRunning = true;
                this._resolveForegroundStart();
                this.emit('run-started');
                break;
            case 'terminal_run_finished':
                this.isScriptRunning = false;
                if (msg.success) {
                    this._resolveForegroundStart();
                } else {
                    this._rejectForegroundStart(new Error(msg.error || 'MCU execution failed.'));
                }
                this.emit('run-finished', {
                    success: Boolean(msg.success), error: msg.error || '', promptConfirmed: msg.prompt_confirmed === true
                });
                if (!msg.success && msg.error && this.listenerCount('error')) {
                    this.emit('error', new Error(msg.error));
                }
                break;
            case 'transition_error':
                if (['suspend', 'resume'].includes(msg.action)) {
                    this._rejectTransition(msg.action, new Error(msg.message || 'Serial transfer denied.'));
                }
                break;
            case 'disconnected':
                logMsg(`[ConnectionManager] Received 'disconnected' event from daemon`);
                this.isSuspended = false;
                void this.disconnect().catch(() => {});
                break;
            case 'run_result':
                const req = this._runCodeRequests.get(msg.id);
                if (req) {
                    this._runCodeRequests.delete(msg.id);
                    clearTimeout(req.timer);
                    if (msg.success) {
                        req.resolve({ stdout: msg.stdout, stderr: msg.stderr });
                    } else {
                        req.reject(new Error(msg.error));
                    }
                }
                break;
            case 'suspended':
                logMsg('[ConnectionManager] Daemon acknowledged suspension');
                this.isSuspended = true;
                // Do not claim the port on behalf of another active process.
                this.suspendedReservation = null;
                if (this.portName) {
                    try {
                        const reservation = process.pid + ':suspended_lock:' + randomUUID();
                        fs.writeFileSync(getLockFilePath(this.portName), reservation, { flag: 'wx', mode: 0o600 });
                        this.suspendedReservation = reservation;
                    } catch (err) {
                        // Another process may have legitimately acquired its lock.
                        if (err.code !== 'EEXIST') logMsg(`[ConnectionManager] Suspension lock: ${err.message}`);
                    }
                }
                this._resolveTransition('suspend');
                this.emit('suspended', this.portName);
                break;
            case 'resumed':
                logMsg('[ConnectionManager] Daemon acknowledged resume');
                this.isSuspended = false;
                this._resolveTransition('resume');
                this.emit('resumed', this.portName);
                break;
        }
    }

    _resolveForegroundStart() {
        const pending = this._foregroundPending;
        if (!pending) return;
        this._foregroundPending = null;
        clearTimeout(pending.timer);
        pending.resolve();
    }

    _rejectForegroundStart(error) {
        const pending = this._foregroundPending;
        if (!pending) return;
        this._foregroundPending = null;
        clearTimeout(pending.timer);
        pending.reject(error);
    }

    _rejectTransition(action, error) {
        const key = this._transitionField(action);
        const pending = this[key];
        if (!pending) return;
        this[key] = null;
        clearTimeout(pending.timer);
        pending.reject(error);
    }

    _transitionField(action) {
        return action === 'suspend' ? '_suspendPending' : '_resumePending';
    }

    _resolveTransition(action) {
        const key = this._transitionField(action);
        const pending = this[key];
        if (!pending) return;
        this[key] = null;
        clearTimeout(pending.timer);
        pending.resolve();
    }

    _rejectPendingTransitions(error) {
        for (const key of ['_suspendPending', '_resumePending']) {
            const pending = this[key];
            if (!pending) continue;
            this[key] = null;
            clearTimeout(pending.timer);
            pending.reject(error);
        }
    }

    _requestTransition(action) {
        if (!this.daemonProcess || !this.isConnected)
            return Promise.reject(new Error('Cannot change REPL state: daemon is disconnected.'));
        const key = this._transitionField(action);
        if (this[key]) return this[key].promise;
        let resolvePending, rejectPending;
        const promise = new Promise((resolve, reject) => {
            resolvePending = resolve;
            rejectPending = reject;
        });
        const pending = {
            promise,
            resolve: resolvePending,
            reject: rejectPending,
            timer: null,
        };
        this[key] = pending;
        pending.timer = setTimeout(() => {
            if (this[key] !== pending) return;
            this[key] = null;
            rejectPending(new Error(`REPL ${action} timed out waiting for the serial daemon; no success acknowledged.`));
        }, 7000);
        try {
            this.daemonProcess.stdin.write(JSON.stringify({ action }) + '\n', err => {
                if (err && this[key] === pending) {
                    this[key] = null;
                    clearTimeout(pending.timer);
                    rejectPending(err);
                }
            });
        } catch (err) {
            if (this[key] === pending) {
                this[key] = null;
                clearTimeout(pending.timer);
                rejectPending(err);
            }
        }
        return promise;
    }

    async suspend() {
        if (this.sharedSerial) throw new Error('Shared serial does not allow external port handoff. Use Device Files.');
        if (!this.isConnected) return;
        if (this.isSuspended) return;
        await this._requestTransition('suspend');
        // No background auto-resume. The owner of the transfer must
        // explicitly resume after its process has closed.
    }

    _removeOurSuspendedLock() {
        const reservation = this.suspendedReservation;
        this.suspendedReservation = null;
        if (!this.portName || !reservation) return;
        const lock = getLockFilePath(this.portName);
        try {
            const value = fs.readFileSync(lock, 'utf8').trim();
            if (value === reservation) fs.unlinkSync(lock);
        } catch (err) {
            if (err.code !== 'ENOENT') logMsg(`[ConnectionManager] Lock cleanup: ${err.message}`);
        }
    }

    async resume() {
        if (!this.isConnected) return;
        if (!this.isSuspended) return;
        this._removeOurSuspendedLock();
        await this._requestTransition('resume');
    }

    _daemonGone(error) {
        require('./simulatorFileSession').invalidate(this.portName);
        this.daemonOwnerPid = null;
        this.stopAutoResumeCheck();
        if (this.sharedSerial) {
            this.sharedSerial = false;
            this.emit('debug-event', { evt: 'closed', msg: error.message });
        }
        this.isScriptRunning = false;
        this.isLocked = false;
        this._rejectForegroundStart(error);
        this.isReconnecting = false;
        this.isConnected = false;
        this.isSuspended = false;
        this._rejectPendingTransitions(error);
        this._removeOurSuspendedLock();
        for (const [id, pending] of this._runCodeRequests) {
            this._runCodeRequests.delete(id);
            clearTimeout(pending.timer);
            pending.reject(error);
        }
    }

    async disconnect() {
        this.stopAutoResumeCheck();
        if (this._disconnectPromise) return this._disconnectPromise;
        if (!this.daemonProcess) return;
        const daemon = this.daemonProcess;
        // Do not report a closing daemon as ready or accept a late connected event.
        this.isConnected = false;
        require('./simulatorFileSession').invalidate(this.portName);
        const task = this._closeDaemon(daemon);
        this._disconnectPromise = task;
        try { await task; }
        finally {
            if (this._disconnectPromise === task) this._disconnectPromise = null;
        }
    }

    async _closeDaemon(daemon) {
        // Even an exited child can have a pending close event. The close
        // handler releases our ownership state; do not return before it.
        // ChildProcess.killed only means a signal was sent. The Windows COM
        // handle is released on exit, so even a signalled child must be awaited.
        await new Promise((resolve, reject) => {
            let forcedDeadline;
            const closed = () => {
                clearTimeout(deadline);
                clearTimeout(forcedDeadline);
                resolve();
            };
            const deadline = setTimeout(() => {
                if (daemon.exitCode === null && daemon.signalCode == null) {
                    try { daemon.kill('SIGKILL'); } catch (_) {}
                }
                forcedDeadline = setTimeout(() => {
                    daemon.removeListener('close', closed);
                    reject(new Error('Serial daemon did not exit; its COM handle may still be open.'));
                }, 1000);
            }, this.sharedSerial ? 5500 : 2500);
            daemon.once('close', closed);
            try {
                if (daemon.exitCode === null && daemon.signalCode == null && !daemon.killed) {
                    // EOF lets the actual Python interpreter clean its lock and
                    // serial handle, including Windows venv redirectors. A
                    // signalled child only needs its close event; its stdin
                    // may already have been torn down.
                    if (daemon.stdin && !daemon.stdin.destroyed && !daemon.stdin.writableEnded) daemon.stdin.end();
                    else if (!daemon.stdin || daemon.stdin.destroyed) daemon.kill();
                }
            } catch (error) {
                clearTimeout(deadline);
                daemon.removeListener('close', closed);
                reject(error);
            }
        });
    }

    requiresSharedReset(port) {
        return this._sharedResetRequired.has(String(port || '').trim().toUpperCase());
    }

    confirmSharedReset(port) {
        if (this.daemonProcess || this.isConnected || this._connectPromise) throw new Error('Disconnect before confirming hardware reset.');
        this._sharedResetRequired.delete(String(port).trim().toUpperCase());
    }

    sendSharedDebug(command) {
        if (!this.sharedSerial || !this.isConnected || !this.daemonProcess) throw new Error('Shared debugger is disconnected.');
        this.daemonProcess.stdin.write(JSON.stringify({ action: 'mux_debug', command }) + '\n');
    }

    // Never auto-reconnect a suspended REPL behind the active upload owner.
    // This method remains for compatibility with legacy call sites.
    startAutoResumeCheck() {}

    stopAutoResumeCheck() {
        if (this._autoResumeTimer) {
            clearInterval(this._autoResumeTimer);
            clearTimeout(this._autoResumeTimer);
            this._autoResumeTimer = null;
        }
    }

    /**
     * Lists files and directories in a directory on the device.
     */
    async listDir(dirPath) {
        const code = `
import os
def l():
    try:
        for f in os.ilistdir(${JSON.stringify(dirPath)}):
            is_dir = (f[1] == 0x4000)
            print('{}|{}|{}'.format(f[0], is_dir, f[3] if len(f)>3 else 0))
    except Exception as e:
        print('LS_ERROR:' + str(e))
l()
        `.trim();
        const res = await this.runCodeSilently(code);
        if (res.stderr && res.stderr.trim()) {
            throw new Error(res.stderr.trim());
        }
        if (res.stdout.includes('LS_ERROR:')) {
            throw new Error(res.stdout.split('LS_ERROR:')[1].trim());
        }
        return res.stdout;
    }

    /**
     * Reads a file from the device using hex-encoding chunked transfer.
     */
    async catFile(deviceFilePath) {
        if (this.sharedSerial) return require('./sharedSerialFiles').read(this, deviceFilePath);
        const code = `
import binascii as _b, sys as _s, time as _t
try:
    _f = open(${JSON.stringify(deviceFilePath)}, 'rb')
    _d = _f.read()
    _f.close()
    print('<<HEXLEN:%d>>' % len(_d))
    print('<<HEXSTART>>')
    _h = _b.hexlify(_d).decode()
    for _i in range(0, len(_h), 128):
        _s.stdout.write(_h[_i:_i+128])
        _s.stdout.write('\\n')
        _t.sleep_ms(3)
    print('<<HEXEND>>')
except Exception as _e:
    print('CAT_ERR:'+str(_e))
        `.trim();
        const res = await this.runCodeSilently(code);
        if (res.stderr && res.stderr.trim()) {
            throw new Error(res.stderr.trim());
        }
        const text = res.stdout;
        if (text.includes('CAT_ERR:')) {
            throw new Error(text.split('CAT_ERR:')[1].trim());
        }
        const lm = text.match(/<<HEXLEN:(\d+)>>/);
        if (!lm) {
            throw new Error("No HEXLEN marker");
        }
        const expected = parseInt(lm[1], 10);
        const startIdx = text.indexOf('<<HEXSTART>>');
        if (startIdx < 0) {
            throw new Error("No HEXSTART marker");
        }
        const hexPart = text.substring(startIdx + '<<HEXSTART>>'.length);
        const hexChars = hexPart.replace(/[^0-9a-fA-F]/g, '');
        const finalHex = hexChars.substring(0, expected * 2);
        return Buffer.from(finalHex, 'hex');
    }

    /**
     * Writes a file to the device using hex-encoding chunked transfer.
     */
    async writeFile(deviceFilePath, buffer) {
        if (this.sharedSerial) return require('./sharedSerialFiles').write(this, deviceFilePath, buffer);
        const hexStr = buffer.toString('hex');
        const chunks = [];
        for (let i = 0; i < hexStr.length; i += 1024) {
            chunks.push(hexStr.substring(i, i + 1024));
        }
        const parts = deviceFilePath.split('/');
        parts.pop();
        const parentDir = parts.join('/') || '/';
        
        const code = [
            `import binascii as _b, os as _o`,
            `def _mkdir_p(p):`,
            `    parts = p.strip('/').split('/')`,
            `    acc = ''`,
            `    for part in parts:`,
            `        acc += '/' + part`,
            `        try: _o.mkdir(acc)`,
            `        except: pass`,
            `if ${JSON.stringify(parentDir)} != '/': _mkdir_p(${JSON.stringify(parentDir)})`,
            `try: _o.remove(${JSON.stringify(deviceFilePath)})`,
            `except: pass`,
            `_f=open(${JSON.stringify(deviceFilePath)},'wb')`,
            ...chunks.map(chunk => `_f.write(_b.unhexlify(${JSON.stringify(chunk)}))`),
            `_f.close()`,
            `if _o.stat(${JSON.stringify(deviceFilePath)})[6] != ${buffer.length}: raise OSError('Upload size mismatch')`,
            `print('OK_PUT:${buffer.length}')`
        ].join('\n');
        
        const res = await this.runCodeSilently(code);
        if (res.stderr && res.stderr.trim()) {
            throw new Error(res.stderr.trim());
        }
        const expected = 'OK_PUT:' + buffer.length;
        if (!res.stdout.split(/\r?\n/).some(line => line.trim() === expected)) {
            throw new Error('Device did not confirm uploaded byte count for ' +
                deviceFilePath + ': ' + res.stdout);
        }
    }

    /**
     * Deletes a file or folder on the device.
     */
    async deleteFile(deviceFilePath, recursive = false) {
        let code = '';
        if (recursive) {
            code = `
import os as _os
def _rm(p):
    try:
        for e in _os.listdir(p):
            _rm(p + '/' + e)
        _os.rmdir(p)
    except OSError:
        _os.remove(p)
try:
    _rm(${JSON.stringify(deviceFilePath)})
    print('OK_RM')
except Exception as e:
    print('RM_ERR:' + str(e))
            `.trim();
        } else {
            code = `
import os
try:
    os.remove(${JSON.stringify(deviceFilePath)})
    print('OK_RM')
except Exception as e:
    print('RM_ERR:' + str(e))
            `.trim();
        }
        const res = await this.runCodeSilently(code);
        if (res.stderr && res.stderr.trim()) {
            throw new Error(res.stderr.trim());
        }
        if (res.stdout.includes('RM_ERR:')) {
            throw new Error(res.stdout.split('RM_ERR:')[1].trim());
        }
        if (!res.stdout.includes('OK_RM')) {
            throw new Error("Delete failed: " + res.stdout);
        }
    }

    /**
     * Creates a directory recursively on the device.
     */
    async makeDir(deviceFolderPath) {
        const code = `
import os
def _mkdir_p(p):
    parts = p.strip('/').split('/')
    acc = ''
    for part in parts:
        acc += '/' + part
        try: os.mkdir(acc)
        except: pass
try:
    _mkdir_p(${JSON.stringify(deviceFolderPath)})
    print('OK_MKDIR')
except Exception as e:
    print('MKDIR_ERR:' + str(e))
        `.trim();
        const res = await this.runCodeSilently(code);
        if (res.stderr && res.stderr.trim()) {
            throw new Error(res.stderr.trim());
        }
        if (res.stdout.includes('MKDIR_ERR:')) {
            throw new Error(res.stdout.split('MKDIR_ERR:')[1].trim());
        }
        if (!res.stdout.includes('OK_MKDIR')) {
            throw new Error("Mkdir failed: " + res.stdout);
        }
    }

    /**
     * Renames/moves a file or folder on the device.
     */
    async renameFile(srcPath, destPath) {
        const code = `
import os
try:
    os.rename(${JSON.stringify(srcPath)}, ${JSON.stringify(destPath)})
    print('OK_RENAME')
except Exception as e:
    print('RENAME_ERR:' + str(e))
        `.trim();
        const res = await this.runCodeSilently(code);
        if (res.stderr && res.stderr.trim()) {
            throw new Error(res.stderr.trim());
        }
        if (res.stdout.includes('RENAME_ERR:')) {
            throw new Error(res.stdout.split('RENAME_ERR:')[1].trim());
        }
        if (!res.stdout.includes('OK_RENAME')) {
            throw new Error("Rename failed: " + res.stdout);
        }
    }

    /**
     * Writes user terminal input to the device
     */
    async write(data) {
        if (this.isReconnecting) throw new Error('USB reconnecting. Wait for Shell and try again.');
        const daemon = this.daemonProcess;
        if (!this.isConnected || !daemon) throw new Error('Shell disconnected before input was sent.');
        if (this.isSuspended || this.isLocked || this._suspendPending || this._resumePending ||
            this._foregroundPending || this._runCodeRequests.size)
            throw new Error('Device operation in progress; input was not sent.');
        const b64 = Buffer.isBuffer(data) ? data.toString('base64') : Buffer.from(data).toString('base64');
        const cmd = { action: 'terminal_input', data: b64 };
        await new Promise((resolve, reject) => {
            daemon.stdin.write(JSON.stringify(cmd) + '\n', error => {
                if (error) reject(error);
                else if (this.daemonProcess !== daemon || !this.isConnected)
                    reject(new Error('Serial connection changed while sending input.'));
                else resolve();
            });
        });
    }

    async interrupt() {
        if (this.isReconnecting) throw new Error('USB reconnecting. Wait for Shell and try again.');
        if (!this.isConnected || !this.daemonProcess || this.isSuspended)
            throw new Error('USB REPL is not available for Stop.');
        const id = this._nextReqId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this._runCodeRequests.delete(id);
                reject(new Error('Stop was not acknowledged by the serial daemon.'));
            }, 5500);
            this._runCodeRequests.set(id, { resolve, reject, timer });
            const fail = error => {
                if (!error || !this._runCodeRequests.has(id)) return;
                clearTimeout(timer);
                this._runCodeRequests.delete(id);
                reject(error);
            };
            try { this.daemonProcess.stdin.write(JSON.stringify({ action: 'interrupt', id, ensure_prompt: true }) + '\n', fail); }
            catch (error) { fail(error); }
        });
    }

    async verifyStopped() {
        // Terminal output is not a protocol acknowledgement. Confirm that
        // the interpreter actually executes a fresh harmless challenge and
        // that the daemon returns to friendly REPL after the raw operation.
        const token = 'MPS_' + randomUUID().replace(/-/g, '');
        const mid = Math.floor(token.length / 2);
        const code = 'print(' + JSON.stringify(token.slice(0, mid)) + '+' +
            JSON.stringify(token.slice(mid)) + ')';
        const result = await this.runCodeSilently(code);
        if (!result || String(result.stderr || '').trim() ||
            String(result.stdout || '').trim() !== token) {
            throw new Error('Stop could not verify the live REPL. Check running code or debugger pause.');
        }
    }

    observeStop(timeoutMs = 8000) {
        // Register BEFORE sending Ctrl+C: a fast MCU can return its prompt
        // before the daemon's write acknowledgement reaches this process.
        let finish;
        let text = '';
        let timer;
        const onData = data => {
            text = (text + data.toString('utf8')).slice(-256);
            // This is only a candidate prompt. verifyStopped() must run
            // before the Stop controller reports success.
            if (!this.isScriptRunning && /(?:^|[\r\n])>>> /.test(text)) finish();
        };
        const onFinished = result => finish(result.promptConfirmed === true ? null :
            new Error(result.error || 'MCU execution ended without confirming the REPL prompt.'));
        const onDisconnected = () => finish(new Error('REPL disconnected before Stop completed.'));
        const wait = new Promise((resolve, reject) => {
            finish = error => {
                clearTimeout(timer);
                this.off('data', onData);
                this.off('run-finished', onFinished);
                this.off('disconnected', onDisconnected);
                if (error) reject(error); else resolve();
            };
            this.on('data', onData);
            this.on('run-finished', onFinished);
            this.on('disconnected', onDisconnected);
            timer = setTimeout(() => finish(new Error(
                'Ctrl+C was sent, but the MCU has not returned to the REPL prompt. Check the debugger pause and device output.'
            )), timeoutMs);
        });
        // The caller first awaits the transport acknowledgement and may need
        // to release a debug pause before awaiting this independent result.
        wait.catch(() => {});
        return { wait, cancel: () => finish() };
    }

    /**
     * Executes code programmatically via raw paste in the background daemon.
     */
    async runCodeSilently(codeString, executionTimeout) {
        if (this.isReconnecting) throw new Error('USB reconnecting. Wait for Shell and try again.');
        if (!this.isConnected || !this.daemonProcess) throw new Error('Not connected');
        if (this.isSuspended || this._suspendPending || this._resumePending)
            throw new Error('Serial handoff in progress; raw REPL is unavailable.');
        if (this.isScriptRunning || this._foregroundPending) {
            throw new Error('MCU program is running. Press Ctrl+C in Shell before probing or transferring files.');
        }

        const reqId = this._nextReqId++;

        // Cortex-M simulator UART/LittleFS operations legitimately take
        // longer than the daemon's 5s physical-device default; every other
        // simulator file operation already budgets 45s.
        const timeout = executionTimeout === undefined &&
            require('./devicePortSelection').isSimulatorPort(this.portName)
            ? 45 : executionTimeout;
        const cmd = {
            action: 'run_code',
            id: reqId,
            code: codeString,
            ...(timeout === undefined ? {} : { execution_timeout: timeout })
        };

        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                if (!this._runCodeRequests.has(reqId)) return;
                this._runCodeRequests.delete(reqId);
                reject(new Error('Device operation timed out after 120 seconds. Check REPL/USB connection.'));
            }, 120000);
            this._runCodeRequests.set(reqId, { resolve, reject, timer });
            this.daemonProcess.stdin.write(JSON.stringify(cmd) + '\n', err => {
                if (err && this._runCodeRequests.has(reqId)) {
                    this._runCodeRequests.delete(reqId);
                    clearTimeout(timer);
                    reject(err);
                }
            });
        });
    }

    /**
     * Executes code in the foreground terminal (streams output, supports infinite loops).
     */
    async runInTerminal(codeString) {
        if (this.isReconnecting) throw new Error('USB reconnecting. Wait for Shell and try again.');
        if (!this.isConnected || !this.daemonProcess || this.isSuspended ||
            this._suspendPending || this._resumePending || this.isLocked || this._runCodeRequests.size)
            throw new Error('USB REPL is not connected or is busy.');
        if (this.isScriptRunning || this._foregroundPending)
            throw new Error('MCU script already running. Press Ctrl+C in Shell first.');

        const cmd = { action: 'run_in_terminal', code: codeString };
        // Only report success after the daemon accepts the foreground run.
        // Infinite loops return a start acknowledgement, NOT an EOF timeout.
        return new Promise((resolve, reject) => {
            const pending = { resolve, reject, timer: null };
            this._foregroundPending = pending;
            pending.timer = setTimeout(() => {
                this._rejectForegroundStart(new Error(
                    'MCU Run did not start within 15 seconds. Check USB and REPL output.'));
            }, 15000);
            this.daemonProcess.stdin.write(JSON.stringify(cmd) + '\n', error => {
                if (error) this._rejectForegroundStart(error);
            });
        });
    }
}

const connectionManager = new ConnectionManager();
module.exports = connectionManager;
