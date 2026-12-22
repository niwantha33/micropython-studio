'use strict';

const crypto = require('node:crypto');
const feed = require('./announcementFeed');
const VIEW = 'micropython-ide-announcement-center';
const OPEN = 'micropython-ide.openAnnouncementCenter';
const DISMISS = 'micropython-ide.dismissAnnouncementCenter';
const VISIBLE = 'micropythonStudio.announcementVisible';
const DISPLAY_MS = 10000;
const START_DELAY = 1800;

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}
function statusText(item) {
    const title = item.title.replace(/\$\(/g, '(');
    return '$(megaphone) ' + (item.kind === 'sponsor' ? 'Sponsored: ' : 'Studio: ') + title.slice(0,58);
}
function renderHtml(model, token, nonce = crypto.randomBytes(18).toString('hex')) {
    const e = escapeHtml;
    const item = model.item;
    const button = (action, label, extra = '') => '<button type="button" data-action="' + action + '" ' + extra + '>' + e(label) + '</button>';
    let body;
    if (item) {
        const label = item.kind === 'sponsor' ? 'Sponsored · ' + item.sponsorName : item.kind === 'board' ? 'Board spotlight' : 'Studio news';
        body = '<article><div class="category">' + e(label) + '</div>' +
            '<h2>' + e(item.title) + '</h2>' +
            (model.image ? '<img src="' + e(model.image) + '" alt="' + e(item.image.alt) + '">' :
                item.image ? '<p class="muted">' + (model.loadingImage ? 'Loading photograph…' : 'Photograph unavailable.') + '</p>' : '') +
            (model.image && item.image.credit ? '<p class="credit">' + e(item.image.credit) + '</p>' : '') +
            (model.image && (item.image.sourceUrl || item.image.licenseUrl)
                ? '<div class="credit-actions">' +
                    (item.image.sourceUrl ? button('source','Photo source','class="link"') : '') +
                    (item.image.licenseUrl ? button('license','Photo license','class="link"') : '') + '</div>' : '') +
            '<p class="body">' + e(item.body) + '</p>' +
            (item.link ? button('learn', item.link.label + ' ↗', 'class="primary"') +
                '<p class="muted destination">' + e(new URL(item.link.url).hostname) + '</p>' : '') +
            '</article>';
    } else {
        body = '<p role="status">' + e(model.message || 'No announcements available.') + '</p>';
    }
    const nav = model.mode === 'manual' && model.count > 1
        ? '<nav aria-label="Browse announcements">' +
            button('previous','Previous',model.index === 0 ? 'disabled' : '') +
            '<span aria-live="polite">' + (model.index+1) + ' / ' + model.count + '</span>' +
            button('next','Next',model.index === model.count-1 ? 'disabled' : '') + '</nav>' : '';
    const actions = '<footer>' + (model.mode === 'auto' ? '<span class="muted">Hides after 10 seconds</span>' :
        button('refresh','Refresh','class="link"')) + button('settings','Settings','class="link"') +
        button('dismiss','Dismiss','class="link"') + '</footer>';
    return '<!doctype html><html lang="en"><head><meta charset="UTF-8">' +
        '<meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'nonce-' + nonce +
        '\'; script-src \'nonce-' + nonce + '\'; base-uri \'none\'; form-action \'none\'">' +
        '<style nonce="' + nonce + '">:root{color-scheme:light dark}body{padding:0 12px 12px;margin:0;color:var(--vscode-foreground);font:var(--vscode-font-size) var(--vscode-font-family)}' +
        'article{border:1px solid var(--vscode-widget-border,var(--vscode-panel-border));padding:12px;border-radius:6px;overflow-wrap:anywhere}h2{font-size:1.1rem;line-height:1.35;margin:6px 0 10px}' +
        '.category{font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:var(--vscode-descriptionForeground)}' +
        'img{display:block;width:100%;max-height:180px;object-fit:contain;border-radius:4px;margin:6px 0;background:var(--vscode-editor-background)}' +
        'p{line-height:1.5;margin:8px 0}.body{white-space:pre-wrap}.muted,.credit{font-size:11px;color:var(--vscode-descriptionForeground)}' +
        'button{font:inherit;cursor:pointer;border:1px solid transparent;padding:5px 8px;border-radius:3px;background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground)}' +
        'button:hover{background:var(--vscode-button-secondaryHoverBackground)}button:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:2px}' +
        'button:disabled{opacity:.5;cursor:default}.primary{width:100%;background:var(--vscode-button-background);color:var(--vscode-button-foreground)}.primary:hover{background:var(--vscode-button-hoverBackground)}' +
        '.link{background:transparent;color:var(--vscode-textLink-foreground);padding:4px 2px}.link:hover{text-decoration:underline;background:transparent}' +
        'footer,nav,.credit-actions{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-top:10px}.destination{text-align:center;margin-top:3px}</style></head><body>' +
        body + nav + actions + '<script nonce="' + nonce + '">const api=acquireVsCodeApi();document.addEventListener("click",event=>{const button=event.target.closest("button[data-action]");if(button&&!button.disabled){api.postMessage({token:' +
        JSON.stringify(token) + ',action:button.dataset.action});}});</script></body></html>';
}

function registerAnnouncementCenter(context, options = {}) {
    const vscode = options.vscode || require('vscode');
    const now = options.now || Date.now;
    const timers = options.timers || {setTimeout, clearTimeout, setInterval, clearInterval};
    const loadFeed = options.fetchFeed || feed.fetchFeed;
    const loadImage = options.fetchImage || feed.fetchImage;
    const seen = options.seen || ((id, time) => feed.seenDay(context.globalStorageUri?.fsPath, id, time));
    const claim = options.claim || ((id, time) => feed.claimDay(context.globalStorageUri?.fsPath, id, time));
    const isBusy = options.isBusy || (() => false);
    const config = () => vscode.workspace.getConfiguration('micropython-ide');
    const automatic = () => config().get('announcements.enabled', true);
    const sponsors = () => config().get('announcements.showSponsors', false);
    const safeToShow = () => vscode.window.state?.focused !== false && !vscode.debug.activeDebugSession && !isBusy();
    const active = items => feed.activeItems(items, sponsors(), now());
    const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 5);
    status.name = 'MicroPython Studio Announcement';
    status.command = OPEN;
    let view, token, model = null, items = [], generation = 0, request;
    let startTimer, hideTimer, guardTimer, disposed = false;
    const imageCache = new Map();

    const visibility = show => Promise.resolve(vscode.commands.executeCommand('setContext', VISIBLE, show)).catch(() => {});
    function clearDisplayTimers() {
        if (hideTimer !== undefined) timers.clearTimeout(hideTimer);
        if (guardTimer !== undefined) timers.clearInterval(guardTimer);
        hideTimer = guardTimer = undefined;
    }
    function cancelRequest() {
        generation++;
        request?.abort();
        request = undefined;
    }
    function cancelStartup() {
        if (startTimer !== undefined) timers.clearTimeout(startTimer);
        startTimer = undefined;
    }
    function render() {
        if (!view) return;
        token = crypto.randomBytes(18).toString('hex');
        view.webview.html = model ? renderHtml(model, token) : renderHtml({message:'No announcement selected.'}, token);
    }
    function close() {
        cancelRequest();
        clearDisplayTimers();
        model = null;
        items = [];
        status.hide();
        render();
        void visibility(false);
    }
    function begin() {
        cancelRequest();
        request = new AbortController();
        return { id:generation, signal:request.signal };
    }
    const current = task => !disposed && generation === task.id && !task.signal.aborted;
    async function photo(item, task) {
        if (!item.image) return undefined;
        const key = item.image.file + ':' + item.image.sha256;
        if (imageCache.has(key)) return imageCache.get(key);
        try {
            const result = await loadImage(item.image, task.signal);
            if (current(task) && typeof result === 'string' && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(result)) {
                if (imageCache.size >= 3) imageCache.clear();
                imageCache.set(key,result);
                return result;
            }
        } catch { /* verified image unavailable: keep safe text */ }
        return undefined;
    }
    function showAuto(item, image, available, task) {
        if (!current(task) || !automatic() || !safeToShow() || !active([item]).length) return;
        items = available;
        model = {mode:'auto',item,image,index:available.indexOf(item),count:available.length};
        status.text = statusText(item);
        status.tooltip = (item.kind === 'sponsor' ? 'Sponsored by ' + item.sponsorName + '\n' : '') + item.title + '\nOpen Announcement Center';
        status.show();
        render();
        void visibility(true); // never reveal/focus a sidebar on startup
        hideTimer = timers.setTimeout(close, DISPLAY_MS);
        guardTimer = timers.setInterval(() => {
            if (!automatic() || !safeToShow() || !active([item]).length) close();
        }, 250);
    }
    async function startAuto() {
        if (disposed || model || !automatic() || !safeToShow() || vscode.workspace.isTrusted === false) return;
        const task = begin();
        try {
            const available = active(await loadFeed(task.signal));
            if (!current(task) || !automatic() || !safeToShow()) return;
            for (const item of available) {
                if (!current(task) || !automatic() || !safeToShow() || !active([item]).length) return;
                if (seen(item.id, now())) continue;
                const image = await photo(item,task);
                if (!current(task) || !automatic() || !safeToShow() || !active([item]).length) return;
                // Claim only when ready to display: a cancelled or busy
                // image download must not consume today's announcement.
                if (!claim(item.id, now())) continue;
                showAuto(item,image,available,task);
                return; // at most one automatic announcement per activation
            }
        } catch { /* offline, malformed or cancelled feed: silent */ }
    }
    async function select(index) {
        const item = items[index];
        if (disposed || model?.mode !== 'manual' || !item || !active([item]).length) return;
        const task = begin();
        model = {mode:'manual',item,index,count:items.length,loadingImage:!!item.image};
        render();
        const image = await photo(item,task);
        if (current(task) && model?.mode === 'manual' && active([item]).length) {
            model.image = image; model.loadingImage = false; render();
        }
    }
    async function manualRefresh() {
        if (disposed) return;
        clearDisplayTimers();
        status.hide();
        const task = begin();
        items = [];
        model = {mode:'manual',message:'Loading Studio announcements…'};
        render();
        try {
            const available = active(await loadFeed(task.signal));
            if (!current(task)) return;
            items = available;
            if (items.length) await select(0);
            else { model = {mode:'manual',message:'No current announcements.'}; render(); }
        } catch {
            if (current(task)) { model = {mode:'manual',message:'Announcements unavailable. Try Refresh.'}; render(); }
        }
    }
    async function openManual() {
        if (disposed) return;
        cancelStartup();
        if (model?.mode === 'auto') {
            clearDisplayTimers();
            status.hide();
            model.mode = 'manual';
            render();
        } else {
            // Explicitly requested access is allowed even when automatic notices
            // are disabled. Opening the center never enables sponsors.
            void manualRefresh();
        }
        await visibility(true);
        if (!disposed && model?.mode === 'manual') {
            try { await vscode.commands.executeCommand(VIEW + '.focus'); } catch { /* UI may close meanwhile */ }
        }
    }
    async function action(message) {
        if (disposed || !model || !message || message.token !== token || typeof message.action !== 'string') return;
        const item = model.item;
        switch (message.action) {
            case 'dismiss': close(); return;
            case 'settings':
                await vscode.commands.executeCommand('workbench.action.openSettings', 'micropython-ide.announcements'); return;
            case 'refresh': if (model.mode === 'manual') await manualRefresh(); return;
            case 'previous': if (model.mode === 'manual') await select(model.index - 1); return;
            case 'next': if (model.mode === 'manual') await select(model.index + 1); return;
            case 'learn':
            case 'source':
            case 'license': {
                if (!item || !active([item]).length) return;
                const target = message.action === 'learn' ? item.link?.url :
                    model.image ? (message.action === 'source' ? item.image?.sourceUrl : item.image?.licenseUrl) : null;
                if (target) await vscode.env.openExternal(vscode.Uri.parse(feed.httpsLink(target)));
                return;
            }
        }
    }
    const provider = {
        resolveWebviewView(webviewView) {
            if (disposed) return;
            view = webviewView;
            view.webview.options = {enableScripts:true, localResourceRoots:[]};
            const listener = view.webview.onDidReceiveMessage(message => {
                if (view === webviewView) void action(message).catch(() => {});
            });
            view.onDidDispose(() => { listener.dispose(); if (view === webviewView) { view = undefined; token = undefined; } });
            render();
        }
    };
    const commands = vscode.commands.registerCommand(OPEN, openManual);
    const dismissCommand = vscode.commands.registerCommand(DISMISS, () => { cancelStartup(); close(); });
    const viewRegistration = vscode.window.registerWebviewViewProvider(VIEW, provider);
    const configWatcher = vscode.workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration('micropython-ide.announcements.enabled') ||
            event.affectsConfiguration('micropython-ide.announcements.showSponsors')) {
            cancelStartup();
            close(); // cancel pending async responses as well as visible notices
        }
    });
    const debugWatcher = vscode.debug.onDidStartDebugSession(() => { if (model?.mode === 'auto') close(); });
    const focusWatcher = vscode.window.onDidChangeWindowState(state => { if (!state.focused && model?.mode === 'auto') close(); });
    const disposable = {dispose() {
        if (disposed) return;
        disposed = true;
        cancelStartup();
        close();
        imageCache.clear();
        for (const sub of [commands,dismissCommand,viewRegistration,configWatcher,debugWatcher,focusWatcher,status]) sub.dispose();
    }};
    context.subscriptions.push(disposable);
    void visibility(false);
    if (automatic()) startTimer = timers.setTimeout(() => { startTimer = undefined; void startAuto(); }, START_DELAY);
    return disposable;
}

module.exports = { registerAnnouncementCenter, renderHtml, statusText, DISPLAY_MS, START_DELAY, VIEW, OPEN, DISMISS, VISIBLE };
