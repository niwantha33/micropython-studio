'use strict';
const assert = require('assert');
const { EventEmitter } = require('events');
const { comparisonKind } = require('../src/fileCompare');
const { checkSource, parseResult, diagnosticSpan, MAX_SOURCE } = require('../src/liveSyntaxCore');

suite('FM05/FM06 comparison and syntax checks', () => {
    test('byte equality, missing and differing files are distinct', () => {
        assert.strictEqual(comparisonKind(Buffer.from(''), Buffer.from('')), 'identical');
        assert.strictEqual(comparisonKind(Buffer.from(''), null), 'missing');
        assert.strictEqual(comparisonKind(Buffer.from('a\n'), Buffer.from('a\r\n')), 'different');
        assert.strictEqual(comparisonKind(Buffer.from('a'), Buffer.from('b')), 'different');
    });
    test('syntax checker passes source only through stdin without a shell', async () => {
        const text = 'raise RuntimeError("must not execute")';
        const execute = (program, args, options, done) => {
            assert.strictEqual(program, '/studio/python');
            assert.deepStrictEqual(args.slice(0, 6), ['-I', '-S', '-B', '-W', 'ignore', '-c']);
            assert.ok(args[6].includes('compile(source,'));
            assert.ok(!args[6].includes(text));
            assert.strictEqual(options.shell, false);
            assert.strictEqual(options.timeout, 5000);
            const stdin = new EventEmitter();
            stdin.end = value => {
                assert.strictEqual(value.toString('utf8'), text);
                done(null, '{"kind":"ok"}', '');
            };
            return { stdin };
        };
        assert.deepStrictEqual(await checkSource('/studio/python', text, execute), { kind: 'ok' });
        await assert.rejects(checkSource('/studio/python', 'x'.repeat(MAX_SOURCE + 1), execute), /256 KiB/);
    });
    test('tool failures never masquerade as valid syntax', async () => {
        const execute = (_p, _a, _o, done) => {
            const stdin = new EventEmitter();
            stdin.end = () => done(Error('timeout'), '', '');
            return { stdin };
        };
        await assert.rejects(checkSource('/studio/python', 'pass', execute), /unavailable/);
        for (const invalid of ['garbage', '{}', '{"kind":"syntax","line":0,"message":"bad"}']) {
            assert.throws(() => parseResult(invalid));
        }
    });
    test('syntax ranges use bounded UTF-16 columns', () => {
        assert.deepStrictEqual(diagnosticSpan(['😀x='], { line: 1, column: 2, endLine: 1, endColumn: 3 }),
            { line: 0, start: 2, endLine: 0, end: 3 });
        assert.deepStrictEqual(diagnosticSpan(['a'], { line: 99, column: 99 }),
            { line: 0, start: 1, endLine: 0, end: 1 });
    });
});
