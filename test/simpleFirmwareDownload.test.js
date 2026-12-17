const assert = require('assert');
const path = require('path');
const fs = require('fs');

suite('Simple board-specific firmware downloads', () => {
    const root = path.resolve(__dirname, '..');
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'src', 'debug_firmware.json'), 'utf8'));
    const source = fs.readFileSync(path.join(root, 'src', 'extension.js'), 'utf8');
    const dbg = fs.readFileSync(path.join(root, 'src', 'mpyDebugger.js'), 'utf8');

    test('the distribution repository is the only source of firmware downloads', () => {
        const repo = 'https://github.com/niwantha33/micropython_live_dbg_firmware';
        for (const id of ['pico', 'picow', 'pico2', 'pico2w', 'esp32-s3']) {
            const board = cfg.boards.find(x => x.id === id);
            assert.ok(board, id);
            assert.ok(board.download_page.startsWith(repo + '/'), id);
            if (board.download_url) {
                assert.ok(board.download_url.startsWith(repo + '/releases/download/'), id);
                assert.ok(!board.download_url.includes('/raw/refs/heads/'), id);
            }
        }
        for (const id of ['pico', 'pico2', 'pico2w', 'esp32-s3']) {
            const board = cfg.boards.find(x => x.id === id);
            assert.strictEqual(board.ready_for_release, false, id);
            assert.ok(!board.download_url, id);
        }
        const picow = cfg.boards.find(x => x.id === 'picow');
        assert.strictEqual(picow.ready_for_release, true);
        assert.ok(picow.download_url.endsWith('/micropython-studio-picow-debugger-v2.6.0.uf2'));
        for (const id of ['esp32', 'esp32-s2', 'esp32-c3']) {
            assert.ok(!cfg.boards.find(x => x.id === id).download_url);
        }
    });

    test('board picker distinguishes approved pinned releases from test pages without flashing', () => {
        assert.ok(source.includes("require('./firmwareRoutes').firmwareRoutes(boards, channel)"));
        assert.ok(source.includes("pick.kind === 'approved'"));
        assert.ok(source.includes('const url = pick.page;'));
        assert.ok(source.includes("Download firmware"));
        assert.ok(source.includes("Open instructions"));
        assert.ok(source.includes("vscode.env.openExternal(uri)"));
        assert.ok(!source.includes('Open the latest workflow run and download only'));
        assert.ok(source.includes('Experimental debugger firmware for debugging and testing your own code ONLY. NOT FOR PRODUCTION USE.'));
        assert.ok(source.includes('Studio never flashes debugger firmware automatically.'));
        assert.ok(source.includes('await saveVerifiedArtifact(board, destination)'));
        assert.ok(source.includes('Back up device files before any manual flashing.'));
    });

    test('exact board/channel routes reject wrong-board and wrong-repository links', () => {
        const { ROOT, C3, C3_PAGE, ARCHIVE_COMMIT, ARCHIVES, archivePage, firmwareRoutes } = require('../src/firmwareRoutes');
        const approved = firmwareRoutes(cfg.boards, 'debug');
        assert.strictEqual(approved.length, 1);
        assert.strictEqual(approved[0].board.id, 'picow');
        assert.strictEqual(approved[0].page, archivePage('picow'));
        const candidates = firmwareRoutes(cfg.boards, 'experimental');
        const expected = {pico:'Pico',picow:'Picow',pico2:'Pico2',pico2w:'Pico2w','esp32-s3':'ESP32S3'};
        assert.strictEqual(candidates.length, 10);
        for (const id of ['esp32', 'esp32-s2']) {
            const route = candidates.find(r => r.board.id === id);
            assert.strictEqual(route.kind, 'unavailable');
            assert.strictEqual(route.page, ROOT + '/blob/main/README.md');
            assert.strictEqual(route.board.download_url, null);
        }
        const c3 = candidates.find(r => r.board.id === 'esp32-c3');
        assert.strictEqual(c3.kind, 'preview');
        assert.strictEqual(c3.page, C3_PAGE);
        assert.strictEqual(c3.page, ROOT + '/tree/' + C3.commit + '/ESP32C3');
        assert.strictEqual(c3.board.sha256, C3.sha256);
        assert.strictEqual(c3.board.ready_for_release, false);
        assert.strictEqual(c3.board.download_url, null);
        assert.ok(firmwareRoutes(cfg.boards, {source:'debugger'}).some(r=>r.board.id==='esp32-c3'&&r.kind==='preview'));
        assert.ok(!approved.some(r=>r.board.id==='esp32-c3'));
        for (const [id,dir] of Object.entries(expected)) {
            const route = candidates.find(r => r.board.id === id && r.kind === 'experimental');
            assert.strictEqual(route.page, ROOT + '/tree/main/TestBuilds/' + dir);
        }
        for (const id of ['pico2w','esp32-s3']) {
            const route = candidates.find(r=>r.kind==='preview'&&r.board.id===id);
            assert.strictEqual(route.page, ROOT+'/tree/'+ARCHIVE_COMMIT+'/'+ARCHIVES[id].folder);
            assert.strictEqual(route.board.sha256,ARCHIVES[id].sha256);
            assert.strictEqual(route.board.ready_for_release,false);
            assert.strictEqual(route.board.download_url,null);
            assert.ok(firmwareRoutes(cfg.boards,{source:'debugger'}).some(r=>r.page===route.page));
        }
        assert.deepStrictEqual(firmwareRoutes(cfg.boards, {source:'debugger'}), firmwareRoutes(cfg.boards));
        assert.strictEqual(firmwareRoutes(cfg.boards).length, 11);
        const mutate = (id, changes) => cfg.boards.map(b=>b.id===id?{...b,...changes}:b);
        for (const boards of [
            mutate('pico2w',{experimental_page:ROOT+'/tree/main/TestBuilds/Pico2'}),
            mutate('pico2w',{download_page:archivePage('picow')}),
            mutate('pico2w',{sha256:'a'.repeat(64)}),
            mutate('esp32-s3',{distribution_commit:'a'.repeat(40)}),
            mutate('esp32-s3',{download_page:ROOT+'/tree/main/ESP32S3'}),
            mutate('picow',{download_page:archivePage('pico2w')}),
            mutate('picow',{download_url:ROOT+'/releases/download/v2.6.0/wrong.uf2'}),
            mutate('pico',{download_page:'https://github.com/niwantha33/micropython_live_debugger'}),
            mutate('picow',{sha256:'a'.repeat(64)}),
            mutate('esp32-c3',{download_url:ROOT+'/wrong.bin'}),
            mutate('esp32-c3',{download_page:ROOT+'/tree/main/ESP32C3'}),
            mutate('esp32-c3',{download_page:ROOT+'/tree/'+C3.commit+'/ESP32S3'}),
            mutate('esp32-c3',{sha256:'a'.repeat(64)}),
            mutate('esp32-c3',{ready_for_release:true}),
            mutate('esp32-c3',{board_id:'ESP32_GENERIC_S3'}),
            cfg.boards.filter(b=>b.id!=='esp32-c3'),
            mutate('pico2',{board_id:'RPI_PICO2_W'}),
            mutate('esp32',{board_id:'ESP32_GENERIC_C3'}),
            mutate('esp32',{download_url:ROOT+'/wrong.bin'}),
            mutate('esp32',{ready_for_release:true}),
            mutate('esp32',{download_page:ROOT+'/tree/main/ESP32C3'}),
            mutate('esp32-s2',{experimental_page:ROOT+'/tree/main/ESP32C3'}),
            cfg.boards.filter(b=>b.id!=='esp32'),
            [...cfg.boards,cfg.boards[0]],
            cfg.boards.filter(b=>b.id!=='pico')
        ]) assert.throws(()=>firmwareRoutes(boards));
        assert.throws(()=>firmwareRoutes(cfg.boards,'unknown'));
    });


    test('Firmware Manager uses simple board names, then exact firmware choices', async () => {
        const vm = require('vm');
        const { firmwareRoutes, C3_PAGE, archivePage } = require('../src/firmwareRoutes');
        const flash = fs.readFileSync(path.join(root, 'src', 'flashFirmware.js'), 'utf8');
        const standard = vm.runInNewContext(flash.slice(flash.indexOf('const STANDARD_BOARDS'),
            flash.indexOf('async function inspectDebugFirmware')) + '\n({standardBoardItems, downloadFirmware})', {
            vscode: {}
        });
        const extract = name => {
            const prefix = "vscode.commands.registerCommand('micropython-ide." + name + "', ";
            const start = source.indexOf(prefix);
            const end = source.indexOf('\n        })', start);
            assert.ok(start >= 0 && end > start);
            return source.slice(start + prefix.length, end) + '\n        }';
        };
        const cases = [
            { board: 'ESP32_GENERIC_C3', kind: 'preview', page: C3_PAGE },
            { board: 'ESP32_GENERIC_S3', kind: 'preview', page: archivePage('esp32-s3') },
            { board: 'RPI_PICO2_W', kind: 'preview', page: archivePage('pico2w') },
            { board: 'RPI_PICO2_W', kind: 'experimental', page: 'https://github.com/niwantha33/micropython_live_dbg_firmware/tree/main/TestBuilds/Pico2w' },
            { board: 'RPI_PICO', kind: 'experimental', page: 'https://github.com/niwantha33/micropython_live_dbg_firmware/tree/main/TestBuilds/Pico' },
            { board: 'RPI_PICO2', kind: 'experimental', page: 'https://github.com/niwantha33/micropython_live_dbg_firmware/tree/main/TestBuilds/Pico2' },
            { board: 'RPI_PICO_W', kind: 'approved', page: archivePage('picow') },
            { board: 'RPI_PICO_W', kind: 'experimental', page: 'https://github.com/niwantha33/micropython_live_dbg_firmware/tree/main/TestBuilds/Picow' },
            { board: 'ESP32_GENERIC', kind: 'unavailable', page: 'https://github.com/niwantha33/micropython_live_dbg_firmware/blob/main/README.md' },
            { board: 'ESP32_GENERIC_S2', kind: 'unavailable', cancelWarning: true },
            { board: 'ESP32_GENERIC_C6', kind: 'unavailable-extra' },
            { board: 'ARDUINO_NANO_RP2040_CONNECT', kind: 'standard' },
            { board: 'ESP32_GENERIC_C3', kind: 'standard' },
            { board: null, kind: 'standard' },
            { board: 'ESP32_GENERIC_C3', cancelAt: 2 },
            { board: 'ESP32_GENERIC_C3', cancelAt: 3 },
            { board: 'ESP32_GENERIC_C3', kind: 'preview', cancelWarning: true }
        ];
        for (const scenario of cases) {
            let pickerCount = 0;
            const opened = [], warnings = [], standardCalls = [], notices = [];
            let handler;
            const sandbox = {
                loadDebugFirmwareConfig: () => cfg.boards,
                downloadFirmware: async (_output, board) => { standardCalls.push(board); },
                outputChannel: {},
                require(name) {
                    if (name === './firmwareRoutes') return { firmwareRoutes };
                    if (name === './flashFirmware') return standard;
                    throw Error('Unexpected module ' + name);
                },
                vscode: {
                    commands: { async executeCommand(id, ...args) {
                        assert.strictEqual(id, 'micropython-ide.flashDebugFirmware');
                        assert.strictEqual(args.length, 0);
                        await handler(...args);
                    } },
                    window: {
                        async showQuickPick(items, options) {
                            pickerCount++;
                            if (pickerCount === 1) {
                                assert.strictEqual(items.filter(i => i.type === 'debug').length, 1);
                                return items.find(i => i.type === 'debug');
                            }
                            if (pickerCount === 2) {
                                assert.match(options.title, /^Step 1/);
                                assert.strictEqual(items.length, 11);
                                assert.strictEqual(new Set(Array.from(items, i => i.board)).size, items.length);
                                assert.ok(items.some(i => i.label === 'ESP32-C3'));
                                assert.ok(items.some(i => i.label === 'Raspberry Pi Pico 2 W'));
                                assert.ok(items.every(i => !/QA-04|pinned|preview|candidate|UF2|weekly|UNVALIDATED/.test(i.label)));
                                return scenario.cancelAt === 2 ? undefined : items.find(i => i.board === scenario.board);
                            }
                            assert.strictEqual(pickerCount, 3);
                            assert.match(options.title, /^Step 2/);
                            assert.strictEqual(items[0].label, 'Standard MicroPython');
                            assert.ok(items.every(i => !/QA-04|pinned|preview|candidate|UF2|weekly|UNVALIDATED/.test(i.label)));
                            assert.ok(items.every(i => !i.route || i.route.board.board_id === scenario.board));
                            if (scenario.cancelAt === 3) return undefined;
                            if (scenario.kind === 'standard') return items.find(i => i.standard);
                            if (scenario.kind === 'unavailable-extra') return items.find(i => !i.standard);
                            return items.find(i => i.route?.kind === scenario.kind);
                        },
                        async showWarningMessage(message, options, ...actions) {
                            warnings.push(message);
                            assert.strictEqual(options.modal, true);
                            assert.ok(options.detail.includes('[1]'));
                            if (scenario.cancelWarning) return undefined;
                            if (scenario.kind === 'unavailable') return 'More information';
                            if (scenario.kind !== 'approved') assert.match(options.detail, /NOT FOR PRODUCTION USE/);
                            assert.ok(actions.includes('Open instructions'));
                            return 'Open instructions';
                        },
                        showInformationMessage(message) { notices.push(message); },
                        showErrorMessage(message) { throw new Error(message); }
                    },
                    Uri: { parse(value) { const url = new URL(value); return {
                        scheme: url.protocol.slice(0, -1), authority: url.host, path: url.pathname, value
                    }; } },
                    env: { async openExternal(uri) { opened.push(uri.value); return true; } }
                }
            };
            handler = vm.runInNewContext('(' + extract('flashDebugFirmware') + ')', sandbox);
            const manager = vm.runInNewContext('(' + extract('flashFirmware') + ')', sandbox);
            await manager();
            assert.strictEqual(pickerCount, scenario.cancelAt === 2 ? 2 : 3);
            assert.deepStrictEqual(opened, scenario.page && !scenario.cancelWarning ? [scenario.page] : []);
            assert.deepStrictEqual(standardCalls, scenario.kind === 'standard' ? [scenario.board] : []);
            assert.strictEqual(notices.length, scenario.kind === 'unavailable-extra' ? 1 : 0);
            assert.strictEqual(warnings.length, scenario.cancelAt || scenario.kind === 'standard' ||
                scenario.kind === 'unavailable-extra' ? 0 : 1);
        }
    });

    test('standard firmware accepts only known board IDs and never repeats the board picker', async () => {
        const vm = require('vm');
        const flash = fs.readFileSync(path.join(root, 'src', 'flashFirmware.js'), 'utf8');
        const opened = [], errors = [], warnings = [];
        let consent = true;
        const standard = vm.runInNewContext(flash.slice(flash.indexOf('const STANDARD_BOARDS'),
            flash.indexOf('async function inspectDebugFirmware')) + '\n({standardBoardItems, downloadFirmware})', {
            vscode: {
                window: {
                    showQuickPick() { throw Error('Board already selected'); },
                    showErrorMessage(message) { errors.push(message); },
                    async showWarningMessage(message) { warnings.push(message); return consent ? 'Open Official Firmware Page' : undefined; }
                },
                Uri: { parse: value => value },
                env: { async openExternal(url) { opened.push(url); return true; } }
            }
        });
        const output = {appendLine() {}};
        for (const item of standard.standardBoardItems()) {
            await standard.downloadFirmware(output, item.board);
            assert.strictEqual(opened.at(-1), 'https://micropython.org/download/' + (item.board ? item.board + '/' : ''));
        }
        const count = opened.length;
        for (const invalid of ['../../wrong', 'ESP32_GENERIC_C3/../ESP32_GENERIC_S3', 'constructor', '__proto__']) {
            await standard.downloadFirmware(output, invalid);
        }
        assert.strictEqual(errors.length, 4);
        consent = false;
        await standard.downloadFirmware(output, 'ESP32_GENERIC_C3');
        assert.strictEqual(opened.length, count);
        assert.strictEqual(warnings.length, count + 1);
    });

    test('Start Debug menu only offers Connect and Download firmware', () => {
        assert.ok(dbg.includes("label: '$(plug) Connect'"));
        assert.ok(dbg.includes("label: '$(cloud-download) Download firmware'"));
        assert.ok(!dbg.includes("description: 'Requires debugger-enabled firmware"));
        assert.ok(!dbg.includes('uploadDebuggerFiles('));
    });
});
