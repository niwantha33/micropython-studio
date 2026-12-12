'use strict';

const assert = require('assert');
const { findPythonCommand } = require('../src/pythonCommand');

function fakeProbe(responses, calls) {
    return (command, args, options, callback) => {
        calls.push({ command, args, options });
        const response = responses[command] || [new Error('ENOENT'), ''];
        callback(...response);
    };
}

suite('Host Python discovery', () => {
    test('Windows prefers python and never probes a broken python3 alias when python works', async () => {
        const calls = [];
        const result = await findPythonCommand({ platform: 'win32',
            execute: fakeProbe({ python: [null, 'MPS_PYTHON_OK\r\n'] }, calls) });
        assert.deepStrictEqual(result, { command: 'python', args: [] });
        assert.deepStrictEqual(calls.map(call => call.command), ['python']);
        assert.deepStrictEqual(calls[0].args.slice(0, 2), ['-I', '-c']);
        assert.strictEqual(calls[0].options.shell, false);
        assert.ok(calls[0].args[2].includes('sys.version_info >= (3, 10)'));
    });

    test('Windows falls back to the Python launcher and preserves -3 for venv creation', async () => {
        const calls = [];
        const result = await findPythonCommand({ platform: 'win32',
            execute: fakeProbe({ python: [new Error('9009'), ''], py: [null, 'MPS_PYTHON_OK'] }, calls) });
        assert.deepStrictEqual(result, { command: 'py', args: ['-3'] });
        assert.deepStrictEqual(calls[1].args.slice(0, 3), ['-3', '-I', '-c']);
    });

    test('rejects a zero-exit alias that did not execute the Python probe', async () => {
        const calls = [];
        const result = await findPythonCommand({ platform: 'win32',
            execute: fakeProbe({ python: [null, 'Python 3.12'], python3: [null, 'MPS_PYTHON_OK'] }, calls) });
        assert.deepStrictEqual(result, { command: 'python3', args: [] });
        assert.deepStrictEqual(calls.map(call => call.command), ['python', 'py', 'python3']);
    });

    test('Linux and macOS retain python3 preference with fallback', async () => {
        for (const platform of ['linux', 'darwin']) {
            const calls = [];
            const result = await findPythonCommand({ platform,
                execute: fakeProbe({ python: [null, 'MPS_PYTHON_OK'] }, calls) });
            assert.deepStrictEqual(result, { command: 'python', args: [] });
            assert.deepStrictEqual(calls.map(call => call.command), ['python3', 'python']);
        }
    });

    test('missing Python fails explicitly rather than returning an unverified command', async () => {
        await assert.rejects(findPythonCommand({ platform: 'win32',
            execute: fakeProbe({}, []) }), /CPython 3.10\+ with venv was not found/);
    });

    test('explicit absolute path including spaces is used literally without fallback', async () => {
        const command = 'C:\\Program Files\\Python\\python.exe';
        const calls = [];
        const result = await findPythonCommand({ platform: 'win32', pythonPath: command,
            execute: fakeProbe({ [command]: [null, 'MPS_PYTHON_OK'] }, calls) });
        assert.deepStrictEqual(result, { command, args: [] });
        assert.strictEqual(calls.length, 1);
        await assert.rejects(findPythonCommand({ platform: 'win32', pythonPath: command,
            execute: fakeProbe({}, []) }), /Configured Python Path/);
        await assert.rejects(findPythonCommand({ platform: 'win32', pythonPath: 'python',
            execute: fakeProbe({}, []) }), /absolute path/);
    });
});
