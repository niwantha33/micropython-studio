const assert = require('assert');
const fs = require('fs');
const path = require('path');

suite('RTA on/off regression', () => {
    test('trace pump bounds draining so RTA OFF cannot be starved', () => {
        const source = fs.readFileSync(
            path.resolve(__dirname, '..', 'src', 'debugger_files', 'trace_pump.py'),
            'utf8'
        );

        assert.match(source, /chunks\s*=\s*0[\s\S]*while chunks < 8:[\s\S]*chunks \+= 1/);
        assert.ok(source.includes('elif cmd_type == 0x1B:'), 'RTA ON command handler is missing');
        assert.ok(source.includes('elif cmd_type == 0x1C:'), 'RTA OFF command handler is missing');
        assert.ok(source.includes('RTA unsupported by firmware: flash an RTA-capable debug firmware'));
    });

    test('bridge closes RTA before dropping the CDC connection', () => {
        const bridge = fs.readFileSync(
            path.resolve(__dirname, '..', 'src', 'dbg_bridge.py'),
            'utf8'
        );
        // Open-failure cleanup also closes the serial handle; only normal
        // shutdown sends cleanup frames, never on an uncertain transport.
        const shutdown = bridge.slice(bridge.indexOf('# Transport cleanup must not execute/resume'));
        assert.ok(shutdown.startsWith('# Transport cleanup'));
        assert.match(shutdown, /if not stop_evt\.is_set\(\):\s*for command in \(0x1C, 0x1D\):/);
        assert.ok(shutdown.indexOf('write_frame(ser, bytes([0xAA, command, 0x00]))') < shutdown.indexOf('ser.close()'));
        assert.ok(shutdown.includes('release_debug_port(claim)'));
        assert.ok(!shutdown.includes('ser.flush()'));
    });

    test('host waits for device confirmation before changing RTA state', () => {
        const source = fs.readFileSync(
            path.resolve(__dirname, '..', 'src', 'mpyDebugger.js'),
            'utf8'
        );

        assert.ok(source.includes("msg.text === 'RTA trace enabled'"));
        assert.ok(source.includes("msg.text === 'RTA trace disabled'"));
        assert.ok(!source.includes("msg.evt === 'sent' && msg.op === 'rta_off'"));
        assert.ok(!source.includes("msg.evt === 'sent' && msg.op === 'rta_on'"));
    });
    test('trace pump resync avoids unsupported bytearray pop', () => {
        const source = fs.readFileSync(
            path.resolve(__dirname, '..', 'src', 'debugger_files', 'trace_pump.py'),
            'utf8'
        );
        assert.ok(!source.includes('cmd_buf.pop(0)'));
        assert.ok(source.includes('cmd_buf[:] = cmd_buf[1:]'));
    });

    test('frozen pump protocol is documented, but Studio never writes debugger files', () => {
        const pump = fs.readFileSync(
            path.resolve(__dirname, '..', 'src', 'debugger_files', 'trace_pump.py'), 'utf8'
        );
        const host = fs.readFileSync(
            path.resolve(__dirname, '..', 'src', 'mpyDebugger.js'), 'utf8'
        );
        assert.ok(pump.includes('PUMP_PROTOCOL = 5'));
        assert.ok(pump.includes('PUMP_BUILD = "2026-10-07-rta-viewer-v5"'));
        assert.ok(!host.includes('uploadDebuggerFiles('));
        assert.ok(!host.includes('verifyUploadedPumpFile('));
        assert.ok(host.includes('Enter the other USB port for debugging.'));
        assert.ok(host.includes('op: \'debug CDC open; synchronizing breakpoint table\''));
        assert.ok(!host.includes("JSON.stringify({ op: 'pump_info' })"));
        assert.ok(host.includes("msg.text.startsWith('cleared all bp slots')"));
        assert.ok(host.includes("evt: 'pump_capability'"));
        assert.ok(host.includes('installCurrentBreakpoints();'));
    });

    test('debug CDC endpoint IO waits for Windows host-open DTR', () => {
        const pump = fs.readFileSync(
            path.resolve(__dirname, '..', 'src', 'debugger_files', 'trace_pump.py'),
            'utf8'
        );
        const bridge = fs.readFileSync(
            path.resolve(__dirname, '..', 'src', 'dbg_bridge.py'),
            'utf8'
        );

        assert.ok(pump.includes('host_connected = bool(cdc.is_open() and cdc.dtr)'));
        assert.ok(pump.includes('if not host_connected:'));
        assert.ok(pump.includes('cmd_buf[:] = b\'\''));
        assert.ok(bridge.includes('ser.dtr = True'));
        assert.ok(bridge.includes('ser.rts = False'));
        assert.ok(bridge.includes('time.sleep(0.20)'));
    });

    test('connect handshake is legacy-safe and v5 piggybacks capability metadata', () => {
        const pump = fs.readFileSync(
            path.resolve(__dirname, '..', 'src', 'debugger_files', 'trace_pump.py'),
            'utf8'
        );
        const host = fs.readFileSync(
            path.resolve(__dirname, '..', 'src', 'mpyDebugger.js'),
            'utf8'
        );
        assert.ok(host.includes("JSON.stringify({ op: 'clear_all_bp' })"));
        assert.ok(!host.includes("JSON.stringify({ op: 'pump_info' })"));
        assert.ok(pump.includes('pump=%d build=%s rta=%d'));
        assert.ok(host.includes("msg.text.match(/\\spump=(\\d+)\\s+build=([^\\s]+)\\s+rta=(\\d+)/)"));
        assert.ok(host.includes('legacy compatibility mode'));
        assert.ok(host.includes('supportsListBp = false'));
    });

    test('transport loss stops repeated writes to a dead COM handle', () => {
        const bridge = fs.readFileSync(
            path.resolve(__dirname, '..', 'src', 'dbg_bridge.py'),
            'utf8'
        );
        const host = fs.readFileSync(
            path.resolve(__dirname, '..', 'src', 'mpyDebugger.js'),
            'utf8'
        );
        assert.ok(bridge.includes('evt="transport_lost"'));
        assert.ok(host.includes("msg.evt === 'transport_lost'"));
        assert.ok(host.includes('DEBUG CDC LOST'));
    });

    test('RTA symbol refresh is quiet and does not truncate fixed-size chunks', () => {
        const pump = fs.readFileSync(
            path.resolve(__dirname, '..', 'src', 'debugger_files', 'trace_pump.py'),
            'utf8'
        );
        const host = fs.readFileSync(
            path.resolve(__dirname, '..', 'src', 'mpyDebugger.js'),
            'utf8'
        );

        assert.ok(!pump.includes('get_symmap populated _sym_list'));
        assert.ok(!pump.includes('get_symmap_chunk called'));
        assert.ok(!pump.includes('returning chunk:'));
        assert.ok(pump.includes('if chunk and (used + add) > 170:'));
        assert.ok(host.includes('rtaSymRefreshActive = true'));
        assert.ok(host.includes("msg.text.startsWith('poked global __rta_sym_')"));
        assert.ok(host.includes('internalRtaSymbolSend'));
    });

});
