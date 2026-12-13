'use strict';
const https = require('https');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { verifyUf2 } = require('./firmwareBinary');
const MAX_BYTES = 16 * 1024 * 1024;
const HOSTS = new Set(['github.com', 'release-assets.githubusercontent.com',
    'objects.githubusercontent.com', 'github-releases.githubusercontent.com']);
const RELEASE_ROOT = 'https://github.com/niwantha33/micropython_live_dbg_firmware/releases/download/';

function approvedArtifact(board) {
    if (!board || board.ready_for_release !== true || board.id !== 'picow' ||
        board.board_id !== 'RPI_PICO_W' || board.channel !== 'debug-release' ||
        !/^v\d+\.\d+\.\d+$/.test(board.version || '') ||
        !/^[a-f0-9]{64}$/.test(board.sha256 || '') ||
        !/^[a-f0-9]{40}$/.test(board.source_commit || '')) throw new Error('No approved pinned debugger image for this board');
    // Enforce the same reviewed pin even when called outside the picker.
    require('./firmwareRoutes').firmwareRoutes([board, ...require('./debug_firmware.json').boards.filter(item => item.id !== board.id)], 'debug');
    const filename = 'micropython-studio-picow-debugger-' + board.version + '.uf2';
    if (board.download_url !== RELEASE_ROOT + board.version + '/' + filename) throw new Error('Unexpected firmware release URL');
    return { filename, url: board.download_url, sha256: board.sha256 };
}

function verifyBytes(bytes, expected) {
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_BYTES ||
        !/^[a-f0-9]{64}$/.test(expected || '') ||
        crypto.createHash('sha256').update(bytes).digest('hex') !== expected) {
        throw new Error('Firmware SHA-256 verification failed');
    }
    return bytes;
}

function downloadBytes(url, redirects = 5) {
    return new Promise((resolve, reject) => {
        let target;
        try { target = new URL(url); } catch (error) { reject(error); return; }
        if (target.protocol !== 'https:' || target.username || target.password || target.port ||
            !HOSTS.has(target.hostname)) {
            reject(new Error('Unapproved firmware download host')); return;
        }
        const req = https.get(target, res => {
            if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
                res.resume();
                if (!res.headers.location || redirects <= 0) {
                    reject(new Error('Firmware redirect limit exceeded')); return;
                }
                try { resolve(downloadBytes(new URL(res.headers.location, target).href, redirects - 1)); }
                catch (error) { reject(error); }
                return;
            }
            if (res.statusCode !== 200 || Number(res.headers['content-length'] || 0) > MAX_BYTES) {
                res.destroy(); reject(new Error('Firmware download rejected (HTTP or size)')); return;
            }
            const chunks = [];
            let size = 0;
            res.on('data', chunk => {
                size += chunk.length;
                if (size > MAX_BYTES) {
                    res.destroy(new Error('Firmware download exceeds size limit'));
                } else chunks.push(chunk);
            });
            res.on('error', reject);
            res.on('aborted', () => reject(new Error('Firmware download interrupted')));
            res.on('end', () => resolve(Buffer.concat(chunks)));
        });
        const deadline = setTimeout(() => req.destroy(new Error('Firmware download timed out')), 60000);
        req.on('close', () => clearTimeout(deadline));
        req.on('error', reject);
    });
}

async function saveVerifiedArtifact(board, destination) {
    const artifact = approvedArtifact(board);
    if (path.basename(destination) !== artifact.filename) throw new Error('Use the exact board/version firmware filename');
    const bytes = verifyBytes(await downloadBytes(artifact.url), artifact.sha256);
    verifyUf2(bytes, board.board_id);
    // Do not overwrite existing files or expose unverified download bytes.
    const handle = await fs.promises.open(destination, 'wx', 0o600);
    try {
        await handle.writeFile(bytes);
        await handle.sync();
        await handle.close();
    } catch (error) {
        await handle.close().catch(() => {});
        await fs.promises.unlink(destination).catch(() => {});
        throw error;
    }
    return artifact;
}
module.exports = { approvedArtifact, verifyBytes, saveVerifiedArtifact, downloadBytes };
