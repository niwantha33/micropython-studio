'use strict';

const https = require('node:https');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const BASE = 'https://raw.githubusercontent.com/niwantha33/micropython-studio/announcement-publish/publish/announcements/';
const MANIFEST_LIMIT = 48 * 1024;
const IMAGE_LIMIT = 512 * 1024;
const TIMEOUT_MS = 5000;
const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const IMAGE_PATH = /^images\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\.(png|jpe?g)$/;
const SHA256 = /^[a-f0-9]{64}$/;
const TYPES = new Set(['message', 'board', 'sponsor']);

function record(value, fields) {
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        Object.keys(value).some(key => !fields.includes(key))) throw Error('Invalid announcement fields');
    return value;
}
function plain(value, max, multiline = false) {
    if (typeof value !== 'string' || !value.trim() || value.length > max ||
        (multiline ? /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/ : /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/).test(value))
        throw Error('Invalid announcement text');
    return value.trim();
}
function httpsLink(value) {
    const url = new URL(plain(value, 512));
    // Explicit clicks only; never allow credentials, arbitrary protocols or local endpoints.
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/i.test(url.hostname) ||
        /\.(?:local|localhost|internal|test|invalid|onion)$/i.test(url.hostname))
        throw Error('Unapproved announcement link');
    return url.href;
}
function instant(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value))
        throw Error('Announcement dates must be UTC ISO timestamps');
    const parsed = new Date(value);
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().replace('.000Z', 'Z') !== value)
        throw Error('Invalid announcement date');
    return parsed.getTime();
}

function parseFeed(bytes) {
    if (!Buffer.isBuffer(bytes) || bytes.length > MANIFEST_LIMIT) throw Error('Announcement feed too large');
    const root = record(JSON.parse(bytes.toString('utf8')), ['schemaVersion', 'announcements']);
    if (root.schemaVersion !== 1 || !Array.isArray(root.announcements) || root.announcements.length > 20)
        throw Error('Unsupported announcement feed');
    const ids = new Set();
    return root.announcements.map(raw => {
        record(raw, ['id','kind','enabled','title','body','priority','startsAt','endsAt','image','link','sponsorName']);
        if (typeof raw.id !== 'string' || !ID.test(raw.id) || ids.has(raw.id) || !TYPES.has(raw.kind) ||
            (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') ||
            (raw.priority !== undefined && (!Number.isInteger(raw.priority) || raw.priority < 0 || raw.priority > 100)))
            throw Error('Invalid or duplicate announcement ID/type');
        ids.add(raw.id);
        const item = {
            id: raw.id, kind: raw.kind, enabled: raw.enabled !== false,
            title: plain(raw.title, 90), body: plain(raw.body, 650, true),
            priority: raw.priority ?? 0,
            startsAt: raw.startsAt === undefined ? null : instant(raw.startsAt),
            endsAt: raw.endsAt === undefined ? null : instant(raw.endsAt)
        };
        if (item.startsAt !== null && item.endsAt !== null && item.startsAt >= item.endsAt)
            throw Error('Announcement ends before it starts');
        if (raw.kind === 'sponsor') {
            item.sponsorName = plain(raw.sponsorName, 65);
            if (item.endsAt === null) throw Error('Sponsored announcement requires an expiry date');
        } else if (raw.sponsorName !== undefined) throw Error('Sponsor label requires sponsor kind');
        if (raw.link !== undefined) {
            record(raw.link, ['label','url']);
            item.link = { label: plain(raw.link.label, 36), url: httpsLink(raw.link.url) };
        }
        if (raw.image !== undefined) {
            record(raw.image, ['file','sha256','alt','credit','sourceUrl','licenseUrl']);
            if (typeof raw.image.file !== 'string' || !IMAGE_PATH.test(raw.image.file) ||
                typeof raw.image.sha256 !== 'string' || !SHA256.test(raw.image.sha256))
                throw Error('Invalid announcement image');
            item.image = { file: raw.image.file, sha256: raw.image.sha256, alt: plain(raw.image.alt, 150) };
            if (raw.image.credit !== undefined) item.image.credit = plain(raw.image.credit, 160);
            if (raw.image.sourceUrl !== undefined) item.image.sourceUrl = httpsLink(raw.image.sourceUrl);
            if (raw.image.licenseUrl !== undefined) item.image.licenseUrl = httpsLink(raw.image.licenseUrl);
        }
        if (raw.kind === 'board' && !item.image) throw Error('Board announcement requires a photograph');
        return item;
    });
}

function activeItems(items, allowSponsors, now = Date.now()) {
    return items.filter(item => item.enabled && (item.kind !== 'sponsor' || allowSponsors) &&
        (item.startsAt === null || now >= item.startsAt) && (item.endsAt === null || now < item.endsAt))
        .sort((a,b) => Number(a.kind === 'sponsor') - Number(b.kind === 'sponsor') ||
            b.priority - a.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// Fixed repository, branch and path: neither workspace settings nor remote feed
// text can select a different request origin. No redirects/cookies/auth/query.
function download(relative, { signal, get = https.get, timeout = TIMEOUT_MS } = {}) {
    if (relative !== 'manifest.json' && !IMAGE_PATH.test(relative)) return Promise.reject(Error('Invalid feed path'));
    const limit = relative === 'manifest.json' ? MANIFEST_LIMIT : IMAGE_LIMIT;
    return new Promise((resolve, reject) => {
        if (signal?.aborted) { reject(Error('Announcement request cancelled')); return; }
        let req, response, settled = false;
        const finish = (error, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
            if (error) {
                response?.destroy();
                req?.destroy();
                reject(error);
            } else resolve(value);
        };
        const abort = () => finish(Error('Announcement request cancelled'));
        const timer = setTimeout(() => finish(Error('Announcement request timed out')), timeout);
        signal?.addEventListener('abort', abort, { once: true });
        try {
            req = get(BASE + relative, {
                headers: { 'User-Agent': 'MicroPython-Studio-Announcements', 'Cache-Control': 'no-cache', Accept: '*/*' }
            }, res => {
                response = res;
                if (settled) { res.destroy(); return; }
                res.on('error', error => finish(error));
                res.on('aborted', () => finish(Error('Announcement response truncated')));
                if (res.statusCode !== 200 || Number(res.headers['content-length']) > limit ||
                    (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity')) {
                    finish(Error('Announcement response rejected')); return;
                }
                const declaredLength = res.headers['content-length'] === undefined ? null : Number(res.headers['content-length']);
                if (declaredLength !== null && (!Number.isSafeInteger(declaredLength) || declaredLength < 0)) {
                    finish(Error('Announcement response rejected')); return;
                }
                let size = 0;
                const chunks = [];
                res.on('data', chunk => {
                    size += chunk.length;
                    if (size > limit) finish(Error('Announcement response too large'));
                    else chunks.push(chunk);
                });
                res.on('end', () => {
                    if (declaredLength !== null && size !== declaredLength) finish(Error('Announcement response truncated'));
                    else finish(null, Buffer.concat(chunks));
                });
            });
            req.on('error', error => finish(error));
            if (settled) req.destroy();
        } catch (error) { finish(error); }
    });
}

function dimensions(bytes, mime) {
    if (mime === 'image/png') {
        if (bytes.length < 45 || !bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ||
            bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii',12,16) !== 'IHDR' ||
            bytes.toString('ascii', bytes.length-8, bytes.length-4) !== 'IEND')
            throw Error('Invalid PNG');
        return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
    }
    if (bytes.length < 16 || bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length-2) !== 0xffd9)
        throw Error('Invalid JPEG');
    const sof = new Set([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf]);
    let i = 2;
    while (i < bytes.length - 4 && bytes[i] === 0xff) {
        while (bytes[i] === 0xff) i++;
        const marker = bytes[i++];
        if (marker === 0xda || marker === 0xd9 || i + 2 > bytes.length) break;
        const size = bytes.readUInt16BE(i);
        if (size < 2 || i + size > bytes.length) break;
        if (sof.has(marker) && size >= 8) return [bytes.readUInt16BE(i+5), bytes.readUInt16BE(i+3)];
        i += size;
    }
    throw Error('JPEG dimensions unavailable');
}
function imageData(image, bytes) {
    if (!Buffer.isBuffer(bytes) || bytes.length > IMAGE_LIMIT ||
        crypto.createHash('sha256').update(bytes).digest('hex') !== image.sha256) throw Error('Announcement image checksum mismatch');
    const mime = image.file.endsWith('.png') ? 'image/png' : 'image/jpeg';
    const [width,height] = dimensions(bytes,mime);
    if (!width || !height || width > 2048 || height > 2048 || width * height > 4_000_000)
        throw Error('Announcement image dimensions exceed limits');
    return 'data:' + mime + ';base64,' + bytes.toString('base64');
}
async function fetchFeed(signal) { return parseFeed(await download('manifest.json', { signal })); }
async function fetchImage(image, signal) { return imageData(image, await download(image.file, { signal })); }

// A profile-local, atomic daily claim prevents simultaneous VS Code windows
// from showing the same announcement. Files contain no user/board information.
function seenDay(storage, id, now = Date.now()) {
    if (!storage || !ID.test(id)) return false;
    try {
        return fs.existsSync(path.join(storage, 'announcement-days', new Date(now).toISOString().slice(0,10), id));
    } catch { return false; }
}
function claimDay(storage, id, now = Date.now()) {
    if (!storage || !ID.test(id)) return false;
    const day = new Date(now).toISOString().slice(0,10);
    const root = path.join(storage, 'announcement-days');
    try {
        fs.mkdirSync(root, { recursive: true, mode: 0o700 });
        for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
            if (entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name) &&
                Date.parse(entry.name) < now - 7 * 86400_000) {
                try { fs.rmSync(path.join(root, entry.name), { recursive: true }); } catch { /* optional cleanup */ }
            }
        }
        const folder = path.join(root, day);
        fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
        const fd = fs.openSync(path.join(folder, id), 'wx', 0o600);
        fs.closeSync(fd);
        return true;
    } catch { return false; }
}
module.exports = { BASE, MANIFEST_LIMIT, IMAGE_LIMIT, parseFeed, activeItems, httpsLink, download, imageData, fetchFeed, fetchImage, seenDay, claimDay };
