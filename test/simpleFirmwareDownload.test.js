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
        assert.ok(source.includes("Download pinned release"));
        assert.ok(source.includes("View firmware repository"));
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


    test('Firmware Manager opens the complete board catalog, not just the approved channel', async () => {
        const vm = require('vm');
        const { firmwareRoutes } = require('../src/firmwareRoutes');
        const extract = name => {
            const prefix = "vscode.commands.registerCommand('micropython-ide." + name + "', ";
            const start = source.indexOf(prefix);
            const end = source.indexOf('\n        })', start);
            assert.ok(start >= 0 && end > start);
            return source.slice(start + prefix.length, end) + '\n        }';
        };
        let pickerCount = 0;
        const opened = [], warnings = [];
        let handler;
        const sandbox = {
            loadDebugFirmwareConfig: () => cfg.boards,
            require(name) {
                assert.strictEqual(name, './firmwareRoutes');
                return { firmwareRoutes };
            },
            vscode: {
                commands: { async executeCommand(id, ...args) {
                    assert.strictEqual(id, 'micropython-ide.flashDebugFirmware');
                    assert.strictEqual(args.length, 0, 'Do not pass the approved-only channel');
                    await handler(...args);
                } },
                window: {
                    async showQuickPick(items) {
                        pickerCount++;
                        if (pickerCount === 1) {
                            assert.strictEqual(items.filter(i => i.type === 'debug').length, 1);
                            assert.ok(!items.some(i => i.type === 'experimental'));
                            return items.find(i => i.type === 'debug');
                        }
                        const ids = [...new Set(Array.from(items, i => i.board.id))].sort();
                        assert.deepStrictEqual(ids, ['esp32', 'esp32-c3', 'esp32-s2', 'esp32-s3',
                            'pico', 'pico2', 'pico2w', 'picow']);
                        assert.strictEqual(items.filter(i => i.kind === 'approved').length, 1);
                        return items.find(i => i.board.id === 'esp32-c3');
                    },
                    async showWarningMessage(message, options, action) {
                        warnings.push(message);
                        assert.strictEqual(options.modal, true);
                        assert.strictEqual(action, 'View firmware repository');
                        return action;
                    },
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
        assert.strictEqual(pickerCount, 2);
        assert.strictEqual(warnings.length, 1);
        assert.match(warnings[0], /NOT FOR PRODUCTION USE/);
        assert.deepStrictEqual(opened, [require('../src/firmwareRoutes').C3_PAGE]);
    });

    test('unavailable classic ESP32 never downloads or uses another board image', async () => {
        const vm = require('vm');
        const { firmwareRoutes, ROOT } = require('../src/firmwareRoutes');
        const start = source.indexOf("vscode.commands.registerCommand('micropython-ide.flashDebugFirmware', ");
        const prefix = "vscode.commands.registerCommand('micropython-ide.flashDebugFirmware', ";
        const end = source.indexOf('\n        })', start);
        assert.ok(start >= 0 && end > start);
        for (const scenario of ['cancel', 'documentation']) {
            const opened = [];
            const handler = vm.runInNewContext('(' + source.slice(start + prefix.length, end) + '\n        })', {
                loadDebugFirmwareConfig: () => cfg.boards,
                require(name) {
                    assert.strictEqual(name, './firmwareRoutes');
                    return { firmwareRoutes };
                },
                vscode: {
                    window: {
                        async showQuickPick(items) { return items.find(i => i.board.id === 'esp32'); },
                        async showWarningMessage(message, options, action) {
                            assert.match(message, /No published board-specific debugger firmware/);
                            assert.strictEqual(action, 'View firmware availability');
                            return scenario === 'documentation' ? action : undefined;
                        },
                        showErrorMessage(message) { throw new Error(message); }
                    },
                    Uri: { parse: value => value },
                    env: { async openExternal(uri) { opened.push(uri); } }
                }
            });
            await handler();
            assert.deepStrictEqual(opened, scenario === 'documentation' ? [ROOT + '/blob/main/README.md'] : []);
        }
    });

    test('Start Debug menu only offers Connect and Download firmware', () => {
        assert.ok(dbg.includes("label: '$(plug) Connect'"));
        assert.ok(dbg.includes("label: '$(cloud-download) Download firmware'"));
        assert.ok(!dbg.includes("description: 'Requires debugger-enabled firmware"));
        assert.ok(!dbg.includes('uploadDebuggerFiles('));
    });
});
