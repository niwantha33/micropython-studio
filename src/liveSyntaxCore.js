'use strict';

const { execFile } = require('child_process');
const MAX_SOURCE = 256 * 1024;
const SCRIPT = [
    'import json, sys',
    'source = sys.stdin.buffer.read().decode("utf-8")',
    'try:',
    '    compile(source, "<studio-editor>", "exec", dont_inherit=True)',
    'except SyntaxError as e:',
    '    print(json.dumps({"kind":"syntax","message":e.msg,"line":e.lineno or 1,"column":e.offset or 1,"endLine":getattr(e,"end_lineno",None),"endColumn":getattr(e,"end_offset",None)}))',
    'else:',
    '    print(json.dumps({"kind":"ok"}))'
].join('\n');

function parseResult(stdout) {
    let result;
    try { result = JSON.parse(String(stdout).trim()); }
    catch (_) { throw new Error('Invalid host syntax checker response.'); }
    if (result?.kind === 'ok') return { kind: 'ok' };
    if (result?.kind !== 'syntax' || typeof result.message !== 'string' ||
        !Number.isInteger(result.line) || result.line < 1) throw new Error('Invalid host syntax checker response.');
    return result;
}

function checkSource(python, text, execute = execFile) {
    if (Buffer.byteLength(text, 'utf8') > MAX_SOURCE) return Promise.reject(new Error('Syntax check limited to 256 KiB.'));
    return new Promise((resolve, reject) => {
        // Isolated interpreter, no site imports, no bytecode output, no shell.
        // The editor buffer is stdin data only; never import or execute it.
        const child = execute(python, ['-I', '-S', '-B', '-W', 'ignore', '-c', SCRIPT], {
            timeout: 5000, maxBuffer: 64 * 1024, windowsHide: true, shell: false
        }, (error, stdout, stderr) => {
            if (error || String(stderr || '').trim()) {
                reject(new Error('Host Python syntax checker unavailable or failed. Run Setup Development Environment.'));
                return;
            }
            try { resolve(parseResult(stdout)); } catch (err) { reject(err); }
        });
        if (!child?.stdin) {
            reject(new Error('Host syntax checker input is unavailable.'));
            return;
        }
        child.stdin.on('error', () => reject(new Error('Host syntax checker input failed.')));
        child.stdin.end(Buffer.from(text, 'utf8'));
    });
}

function charOffset(line, oneBased) {
    const offset = Number.isInteger(oneBased) && oneBased > 0 ? oneBased - 1 : 0;
    return Array.from(line).slice(0, offset).join('').length;
}

function diagnosticSpan(lines, result) {
    const last = Math.max(0, lines.length - 1);
    const line = Math.min(last, Math.max(0, result.line - 1));
    const start = charOffset(lines[line] || '', result.column);
    const endLine = Number.isInteger(result.endLine) ? Math.min(last, Math.max(line, result.endLine - 1)) : line;
    let end = Number.isInteger(result.endColumn) && result.endColumn > 0 ?
        charOffset(lines[endLine] || '', result.endColumn) : start + 1;
    end = Math.min((lines[endLine] || '').length, end);
    if (endLine === line && end <= start) end = Math.min((lines[line] || '').length, start + 1);
    return { line, start, endLine, end };
}

module.exports = { MAX_SOURCE, SCRIPT, parseResult, checkSource, diagnosticSpan };
