'use strict';

// Exercise the same Python daemon used by Studio's Shell and Run buttons.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

async function withDaemonSession(root, python, action) {
    const child = spawn(python, [path.join(root, 'src', 'mpy_daemon.py')], {
        stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true
    });
    const events = [];
    let output = '', stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk.toString(); });
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
        try {
            const event = JSON.parse(line);
            events.push(event);
            if (event.type === 'terminal_data') output += Buffer.from(event.data, 'base64').toString('utf8');
        } catch (_) { stderr += '\nInvalid daemon output'; }
    });
    const closed = once(child, 'close');
    const send = value => child.stdin.write(JSON.stringify(value) + '\n');
    const wait = async (predicate, timeout = 20000) => {
        const deadline = Date.now() + timeout;
        while (!predicate() && Date.now() < deadline && child.exitCode === null) await delay(20);
        assert.ok(predicate(), 'Simulator Shell timeout: ' + JSON.stringify(events.slice(-4)) + ' ' + stderr);
    };
    try {
        send({ port: 'tcp:127.0.0.1:4444' });
        await wait(() => events.some(e => e.type === 'connected'));
        await wait(() => output.includes('>>> '));
        await action({ send, wait, events, output: () => output });
    } finally {
        child.stdin.end();
        await Promise.race([closed, delay(3000, null, { ref: false })]);
        if (child.exitCode === null) { child.kill(); await closed; }
        lines.close();
    }
}

async function qualifyShell(root, python) {
    const session = action => withDaemonSession(root, python, action);
    await session(async ({ send, wait, events, output }) => {
        const input = data => send({ action: 'terminal_input', data: Buffer.from(data).toString('base64') });
        input("print('MPS_'+'SHELL_OK')\r");
        await wait(() => output().includes('MPS_SHELL_OK'));
        send({ action: 'run_in_terminal', code: 'import time\nwhile True:\n print("MPS_SHELL_LOOP")\n time.sleep_ms(100)\n' });
        await wait(() => events.some(e => e.type === 'terminal_run_started'));
        await wait(() => output().includes('MPS_SHELL_LOOP'));
        send({ action: 'interrupt', id: 1, ensure_prompt: true });
        await wait(() => events.some(e => e.type === 'terminal_run_finished'));
        const result = events.find(e => e.type === 'terminal_run_finished');
        assert.equal(result.prompt_confirmed, true, 'Shell did not return to friendly REPL');
        input("print('MPS_'+'AFTER_STOP')\r");
        await wait(() => output().includes('MPS_AFTER_STOP'));
        let completed = events.filter(e => e.type === 'terminal_run_finished').length;
        send({ action: 'run_in_terminal', code: 'value = input("MPS_INPUT_READY")\nprint("MPS_INPUT_RESULT=" + value)\n' });
        await wait(() => output().includes('MPS_INPUT_READY'));
        input('hello\r');
        await wait(() => output().includes('MPS_INPUT_RESULT=hello'));
        await wait(() => events.filter(e => e.type === 'terminal_run_finished').length > completed);
        const finished = events.filter(e => e.type === 'terminal_run_finished').length;
        send({ action: 'run_in_terminal', code: 'import time\nprint("MPS_SLEEP_READY")\ntime.sleep_ms(30000)\n' });
        await wait(() => output().includes('MPS_SLEEP_READY'));
        const interruptedAt = Date.now();
        send({ action: 'interrupt', id: 2, ensure_prompt: true });
        await wait(() => events.filter(e => e.type === 'terminal_run_finished').length > finished);
        assert.ok(Date.now() - interruptedAt < 5000, 'Sleep did not respond promptly to Ctrl+C');
    });
    await delay(400);
    await session(async ({ send, wait, output }) => {
        send({ action: 'terminal_input', data: Buffer.from("print('MPS_'+'REOPENED')\r").toString('base64') });
        await wait(() => output().includes('MPS_REOPENED'));
    });
    await delay(400);
    console.log('PASS: production Shell daemon, interactive REPL, Run, interrupt and reconnect');
}
module.exports = { qualifyShell, withDaemonSession };
