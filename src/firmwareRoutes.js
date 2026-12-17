'use strict';
// Single exact-board allowlist for debugger download navigation. The source
// repository and normal MicroPython downloads are never debugger sources.
const ROOT = 'https://github.com/niwantha33/micropython_live_dbg_firmware';
const C3 = Object.freeze({
    board: 'ESP32_GENERIC_C3',
    commit: 'd98314db75a8d5f2554f9ee4bc438d6dfa1691a1',
    source: '412b1099add6ea06bdfbf396974379d33069520a',
    sha256: 'ba2cf2d17a46be9e0fb83cee79ef478830a932743d8eeba1fb4aa00efdc215d4',
    binary: 'firmware_esp32c3-serial-debugger.bin'
});
const C3_PAGE = ROOT + '/tree/' + C3.commit + '/ESP32C3';
const ARCHIVE_COMMIT = '3c02a52717a84528d2ecd9af9c312f6212a9e77c';
const ARCHIVES = Object.freeze({
    picow: Object.freeze({folder:'Picow/v2.6.0',binary:'micropython-studio-picow-debugger-v2.6.0.uf2',source:'fa76d1d54fa6dfcfd390c43e363d1a343d5e6825',sha256:'f60599ccbb1e5ede74a87349b21e10a013d80e7b869aa1ee3072b7cdfa072630'}),
    pico2w: Object.freeze({folder:'Pico2w/QA-04-20261211',binary:'firmware_pico2_w.uf2',source:'38552fcc38bef790249eea64eca23f354c9cc783',sha256:'986ff70882fd42643892387d3b31ada68a199923d6161e1a6ac1dd8cd7d21172'}),
    'esp32-s3': Object.freeze({folder:'ESP32S3/v2.6.0-preview',binary:'micropython-studio-esp32s3-debugger-v2.6.0-preview.bin',source:'bafa3c5aac7fa9a83bafdfa9f7c53f997292c0f4',sha256:'2dcf6b4a9d063a479e5a833b9831ea689d4ce81ac960395eaba2f741ca251da2'})
});
const archivePage = id => ROOT + '/tree/' + ARCHIVE_COMMIT + '/' + ARCHIVES[id].folder;
const profiles = Object.freeze({
    pico: ['RPI_PICO','Pico'],
    picow: ['RPI_PICO_W','Picow'],
    pico2: ['RPI_PICO2','Pico2'],
    pico2w: ['RPI_PICO2_W','Pico2w'],
    'esp32-s3': ['ESP32_GENERIC_S3','ESP32S3']
});
const unavailableProfiles = Object.freeze({
    esp32: 'ESP32_GENERIC',
    'esp32-s2': 'ESP32_GENERIC_S2'
});
function firmwareRoutes(boards, request) {
    if (!Array.isArray(boards)) throw new Error('Missing firmware catalog');
    const channel = typeof request === 'string' ? request : request?.channel;
    if (channel !== undefined && !['debug','experimental'].includes(channel)) throw new Error('Unknown firmware channel');
    const seen = new Set();
    const routes = [];
    for (const board of boards) {
        if (!board || typeof board.id !== 'string' || seen.has(board.id)) throw new Error('Duplicate or invalid firmware board');
        seen.add(board.id);
        if (board.id === 'esp32-c3') {
            if (board.board_id !== C3.board || board.channel !== 'test-only' ||
                board.ready_for_release !== false || board.download_url !== null ||
                board.download_page !== C3_PAGE || board.distribution_commit !== C3.commit ||
                board.source_commit !== C3.source || board.sha256 !== C3.sha256 ||
                board.artifact_name !== 'weekly-candidate-esp32c3-UNVALIDATED') {
                throw new Error('Invalid pinned ESP32-C3 test candidate');
            }
            if (channel !== 'debug') routes.push({board,kind:'preview',
                label:board.label+' — pinned shared-serial preview',
                description:'TEST ONLY — exact 4 MB C3 image; hardware qualification pending',
                page:C3_PAGE});
            continue;
        }
        if (Object.hasOwn(unavailableProfiles, board.id)) {
            if (board.board_id !== unavailableProfiles[board.id] ||
                board.ready_for_release !== false || board.download_url !== null ||
                board.download_page !== ROOT || board.artifact_name !== null ||
                board.experimental_page != null) {
                throw new Error('Invalid unavailable debugger board '+board.id);
            }
            if (channel !== 'debug') routes.push({board,kind:'unavailable',
                label:board.label+' — debugger firmware unavailable',
                description:'Standard MicroPython available separately — no debugger image',
                page:ROOT+'/blob/main/README.md'});
            continue;
        }
        if (!Object.hasOwn(profiles, board.id)) {
            if (board.ready_for_release || board.download_url) throw new Error('Unsupported board has a binary link');
            continue;
        }
        const [boardId, directory] = profiles[board.id];
        const candidate = ROOT + '/tree/main/TestBuilds/' + directory;
        const binary = ROOT + '/releases/download/v2.6.0/micropython-studio-picow-debugger-v2.6.0.uf2';
        const archived = Object.hasOwn(ARCHIVES, board.id) ? ARCHIVES[board.id] : null;
        const expectedPage = archived ? archivePage(board.id) : candidate;
        if (archived && (board.distribution_commit !== ARCHIVE_COMMIT ||
            board.source_commit !== archived.source || board.sha256 !== archived.sha256)) {
            throw new Error(board.id === 'picow' ? 'Invalid approved Pico W release' : 'Invalid pinned board archive for ' + board.id);
        }
        if (board.board_id !== boardId || board.experimental_page !== candidate || board.download_page !== expectedPage) {
            throw new Error('Wrong firmware destination for ' + board.id);
        }
        if (board.id === 'picow') {
            if (board.ready_for_release !== true || board.channel !== 'debug-release' ||
                board.version !== 'v2.6.0' || board.download_url !== binary ||
                board.sha256 !== 'f60599ccbb1e5ede74a87349b21e10a013d80e7b869aa1ee3072b7cdfa072630' ||
                board.source_commit !== 'fa76d1d54fa6dfcfd390c43e363d1a343d5e6825') throw new Error('Invalid approved Pico W release');
            if (channel !== 'experimental') routes.push({board,kind:'approved',label:board.label,description:'Approved v2.6.0 — pinned UF2',page:expectedPage});
        } else if (board.ready_for_release !== false || board.download_url !== null) {
            throw new Error('Unvalidated board has a release link');
        }
        if (channel !== 'debug') {
            if (board.id === 'esp32-s3') routes.push({board,kind:'preview',label:board.label+' — pinned preview',description:'TEST ONLY — historical preview, not Octal QA-08',page:expectedPage});
            if (board.id === 'pico2w') routes.push({board,kind:'preview',label:board.label+' — QA-04 archived candidate',description:'TEST ONLY — 32/32 reported checks; flashed hash not recorded',page:expectedPage});
            routes.push({board,kind:'experimental',label:board.label+' — weekly test build',description:'UNVALIDATED — browse exact board folder',page:candidate});
        }
    }
    for (const id of [...Object.keys(profiles), ...Object.keys(unavailableProfiles), 'esp32-c3'])
        if (!seen.has(id)) throw new Error('Missing debugger board '+id);
    return routes;
}
module.exports = { ROOT, C3, C3_PAGE, ARCHIVE_COMMIT, ARCHIVES, archivePage, firmwareRoutes };
