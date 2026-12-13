'use strict';
// Single exact-board allowlist for debugger download navigation. The source
// repository and normal MicroPython downloads are never debugger sources.
const ROOT = 'https://github.com/niwantha33/micropython_live_dbg_firmware';
const profiles = Object.freeze({
    pico: ['RPI_PICO','Pico'],
    picow: ['RPI_PICO_W','Picow'],
    pico2: ['RPI_PICO2','Pico2'],
    pico2w: ['RPI_PICO2_W','Pico2w'],
    'esp32-s3': ['ESP32_GENERIC_S3','ESP32S3']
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
        if (!Object.prototype.hasOwnProperty.call(profiles,board.id)) {
            if (board.ready_for_release || board.download_url) throw new Error('Unsupported board has a binary link');
            if (['esp32-c3','esp32-s2'].includes(board.id) && channel !== 'debug') {
                routes.push({board,kind:'unavailable',label:board.label+' — debugger firmware unavailable',
                    description:'No published board-specific image — documentation only',page:ROOT+'/blob/main/README.md'});
            }
            continue;
        }
        const [boardId, directory] = profiles[board.id];
        const candidate = ROOT + '/tree/main/TestBuilds/' + directory;
        const preview = ROOT + '/releases/tag/v2.6.0-esp32s3-preview';
        const release = ROOT + '/releases/tag/v2.6.0';
        const binary = ROOT + '/releases/download/v2.6.0/micropython-studio-picow-debugger-v2.6.0.uf2';
        const expectedPage = board.id === 'picow' ? release : board.id === 'esp32-s3' ? preview : candidate;
        if (board.board_id !== boardId || board.experimental_page !== candidate || board.download_page !== expectedPage) {
            throw new Error('Wrong firmware destination for ' + board.id);
        }
        if (board.id === 'picow') {
            if (board.ready_for_release !== true || board.channel !== 'debug-release' ||
                board.version !== 'v2.6.0' || board.download_url !== binary ||
                board.sha256 !== 'f60599ccbb1e5ede74a87349b21e10a013d80e7b869aa1ee3072b7cdfa072630' ||
                board.source_commit !== 'fa76d1d54fa6dfcfd390c43e363d1a343d5e6825') throw new Error('Invalid approved Pico W release');
            if (channel !== 'experimental') routes.push({board,kind:'approved',label:board.label,description:'Approved v2.6.0 — pinned UF2',page:release});
        } else if (board.ready_for_release !== false || board.download_url !== null) {
            throw new Error('Unvalidated board has a release link');
        }
        if (channel !== 'debug') {
            if (board.id === 'esp32-s3') routes.push({board,kind:'preview',label:board.label+' — pinned preview',description:'TEST ONLY — read flashing instructions',page:preview});
            routes.push({board,kind:'experimental',label:board.label+' — weekly test build',description:'UNVALIDATED — browse exact board folder',page:candidate});
        }
    }
    for (const id of Object.keys(profiles)) if (!seen.has(id)) throw new Error('Missing debugger board '+id);
    return routes;
}
module.exports = { ROOT, firmwareRoutes };
