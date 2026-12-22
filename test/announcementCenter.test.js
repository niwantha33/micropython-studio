'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const feed = require('../src/announcementFeed');
const center = require('../src/announcementCenter');
const ROOT = path.join(__dirname, '..', 'publish', 'announcements');
const manifest = fs.readFileSync(path.join(ROOT, 'manifest.json'));
const TODAY = Date.parse('2026-12-23T12:00:00Z');
const rawItems = () => JSON.parse(manifest).announcements;
const parse = entries => feed.parseFeed(Buffer.from(JSON.stringify({schemaVersion:1,announcements:entries})));
const flush = () => new Promise(resolve => setImmediate(resolve));

function clock() {
    let time = TODAY, id = 0;
    const jobs = new Map();
    const add = (fn, delay, interval = 0) => { jobs.set(++id,{fn,at:time+delay,interval}); return id; };
    return {
        now: () => time,
        timers: {setTimeout:(fn,ms)=>add(fn,ms), clearTimeout:n=>jobs.delete(n),
            setInterval:(fn,ms)=>add(fn,ms,ms), clearInterval:n=>jobs.delete(n)},
        async advance(ms) {
            const end = time + ms;
            while (true) {
                const next = [...jobs].sort((a,b)=>a[1].at-b[1].at)[0];
                if (!next || next[1].at > end) break;
                const [n,job] = next;
                time = job.at;
                if (job.interval) job.at += job.interval; else jobs.delete(n);
                job.fn();
                await flush();
            }
            time = end; await flush();
        },
        pending:()=>jobs.size
    };
}

function fixture(overrides = {}) {
    const time = clock();
    const settings = { 'announcements.enabled':true, 'announcements.showSponsors':false, ...overrides.settings };
    let busy = false, shown = false, webview, provider;
    let fetched = 0, images = [], contexts = [], commands = [], links = [], claimed = new Set();
    let configChanged, debugStarted, focusChanged, invoke, receive;
    const sub = {dispose(){}};
    const status = { show(){shown=true;},hide(){shown=false;},dispose(){shown=false;} };
    const vscode = {
        StatusBarAlignment:{Right:1}, Uri:{parse:url=>url},
        workspace:{isTrusted:overrides.trusted !== false,
            getConfiguration(){return {get:(key,fallback)=>settings[key]??fallback};},
            onDidChangeConfiguration(fn){configChanged=fn;return sub;}},
        debug:{activeDebugSession:null,onDidStartDebugSession(fn){debugStarted=fn;return sub;}},
        window:{state:{focused:true},createStatusBarItem:()=>status,
            registerWebviewViewProvider(id,p){assert.equal(id,center.VIEW);provider=p;return sub;},
            onDidChangeWindowState(fn){focusChanged=fn;return sub;}},
        commands:{registerCommand(id,fn){assert.ok([center.OPEN,center.DISMISS].includes(id));if(id===center.OPEN)invoke=fn;return sub;},
            async executeCommand(id,...args){commands.push([id,...args]);if(id==='setContext') contexts.push(args[1]);}},
        env:{async openExternal(url){links.push(url);return true;}}
    };
    const owner = {subscriptions:[]};
    const disposable = center.registerAnnouncementCenter(owner, {
        vscode, now:time.now, timers:time.timers, isBusy:()=>busy,
        fetchFeed:async signal=>{fetched++;return overrides.fetchFeed ? overrides.fetchFeed(signal) : parse(overrides.entries || rawItems());},
        fetchImage:async (image,signal)=>{images.push(image.file);return overrides.fetchImage ? overrides.fetchImage(image,signal) : feed.imageData(image,fs.readFileSync(path.join(ROOT,image.file)));},
        claim:(id,when)=>{if(overrides.claim) return overrides.claim(id,when);if(claimed.has(id)) return false;claimed.add(id);return true;}
    });
    webview = {html:'',onDidReceiveMessage(fn){receive=fn;return sub;}};
    provider.resolveWebviewView({webview,onDidDispose(){return sub;}});
    return {
        time, status, settings, vscode, webview, commands, contexts, links, claimed, images,
        fetched:()=>fetched, shown:()=>shown,
        setBusy:value=>{busy=value;},
        async start(){await time.advance(center.START_DELAY);},
        async manual(){await invoke();await flush();},
        async message(action,extra={}) {
            const token = /token:"([a-f0-9]+)"/.exec(webview.html)?.[1];
            receive({token,action,...extra});await flush();
        },
        config(key,value){settings[key]=value;configChanged({affectsConfiguration:id=>id==='micropython-ide.'+key});},
        debug(){vscode.debug.activeDebugSession={};debugStarted();},
        blur(){vscode.window.state.focused=false;focusChanged({focused:false});},
        dispose:()=>disposable.dispose()
    };
}

suite('Announcement Center publish feed', () => {
    test('real published-folder message, board photograph and disabled sponsor sample validate', () => {
        const entries = feed.parseFeed(manifest);
        assert.equal(entries.length,3);
        assert.deepEqual(entries.map(x=>x.kind),['message','board','sponsor']);
        for(const item of entries.filter(x=>x.image)) {
            const bytes = fs.readFileSync(path.join(ROOT,item.image.file));
            assert.match(feed.imageData(item.image,bytes),/^data:image\/(jpeg|png);base64,/);
        }
        assert.deepEqual(feed.activeItems(entries,true,TODAY).map(item=>item.kind),['message','board']);
    });
    test('strict schema, date bounds, duplicate IDs and path/URL injection are rejected', () => {
        const m = rawItems()[0], b = rawItems()[1], s = rawItems()[2];
        const cases = [
            [{...m,id:'../oops'}],[m,m],[{...m,kind:'html'}],[{...m,enabled:'true'}],
            [{...m,title:'a\nline'}],[{...m,body:'a'.repeat(651)}],[{...m,priority:101}],
            [{...m,startsAt:'2026-02-30T00:00:00Z'}],[{...m,startsAt:'2028-01-01T00:00:00Z'}],
            [{...m,link:{label:'Click',url:'command:evil'}}],[{...m,link:{label:'Click',url:'https://admin@host.example/'}}],
            [{...m,link:{label:'Click',url:'https://127.0.0.1/'} }],
            [{...m,link:{label:'Click',url:'https://server.local/'}}],
            [{...b,image:{...b.image,file:'images/../../secret.png'}}],
            [{...b,image:{...b.image,file:'https://tracking.example/p.jpg'}}],
            [{...b,image:{...b.image,file:'images/script.svg'}}],
            [{...b,image:{...b.image,sha256:'bad'}}],
            [{...b,image:undefined}],[{...s,endsAt:undefined}],[{...s,sponsorName:undefined}],
            [{...m,html:'<script>evil()</script>'}]
        ];
        for(const entries of cases) assert.throws(()=>parse(entries));
        assert.throws(()=>feed.parseFeed(Buffer.alloc(feed.MANIFEST_LIMIT+1)),/large/);
        assert.throws(()=>feed.parseFeed(Buffer.from('{oops')));
        assert.throws(()=>feed.parseFeed(Buffer.from('{"schemaVersion":2,"announcements":[]}')));
    });
    test('start/end bounds, disabled entries, sponsor opt-in and deterministic priority', () => {
        const entries=rawItems(); entries[2].enabled=true; entries[2].priority=100;
        const parsed=parse(entries);
        assert.equal(feed.activeItems(parsed,false,TODAY).length,2);
        assert.deepEqual(feed.activeItems(parsed,true,TODAY).map(x=>x.kind),['message','board','sponsor']);
        assert.equal(feed.activeItems(parsed,true,Date.parse('2027-01-31T00:00:00Z')).length,0);
        assert.equal(feed.activeItems(parsed,true,Date.parse('2026-12-21T23:59:59Z')).length,0);
        assert.equal(feed.activeItems(parsed,true,Date.parse('2026-12-22T00:00:00Z')).length,3);
    });
    test('image digest, MIME, dimensions and size are enforced; arbitrary HTML cannot be an image', () => {
        const image = feed.parseFeed(manifest)[1].image;
        const bytes = fs.readFileSync(path.join(ROOT,image.file));
        const changed=Buffer.from(bytes);changed[100]^=1;
        assert.throws(()=>feed.imageData(image,changed),/checksum/);
        const html=Buffer.from('<svg onload="evil()">');
        assert.throws(()=>feed.imageData({...image,sha256:crypto.createHash('sha256').update(html).digest('hex')},html),/JPEG/);
        const pngEntry=feed.parseFeed(manifest)[2].image;
        const png = fs.readFileSync(path.join(ROOT,pngEntry.file));
        png.writeUInt32BE(99999,16);
        assert.throws(()=>feed.imageData({...pngEntry,sha256:crypto.createHash('sha256').update(png).digest('hex')},png),/dimensions/);
        assert.throws(()=>feed.imageData(image,Buffer.alloc(feed.IMAGE_LIMIT+1)));
    });
    test('daily claims are exclusive across windows, independent by ID/date and prune old dates', () => {
        const storage=fs.mkdtempSync(path.join(os.tmpdir(),'mps-announcements-'));
        try {
            assert.equal(feed.seenDay(storage,'example',TODAY),false);
            assert.equal(feed.claimDay(storage,'example',TODAY),true);
            assert.equal(feed.seenDay(storage,'example',TODAY),true);
            assert.equal(feed.claimDay(storage,'example',TODAY),false);
            assert.equal(feed.claimDay(storage,'another',TODAY),true);
            assert.equal(feed.claimDay(storage,'../invalid',TODAY),false);
            assert.equal(feed.claimDay(storage,'example',TODAY+86400_000),true);
            assert.equal(feed.claimDay(storage,'example',TODAY+9*86400_000),true);
            assert.equal(fs.existsSync(path.join(storage,'announcement-days','2026-12-23')),false);
        } finally {fs.rmSync(storage,{recursive:true,force:true});}
    });
    test('HTTPS downloader rejects redirects, oversized responses, timeouts, cancellation and unsafe paths', async () => {
        let seen = [];
        const get = (status,body,headers={}) => (url,opts,cb) => {
            seen.push({url,opts});
            const req = new EventEmitter();req.destroy=()=>{};
            setImmediate(()=>{
                const res = new PassThrough();res.statusCode=status;res.headers=headers;
                cb(res);res.end(body);
            });
            return req;
        };
        assert.deepEqual(await feed.download('manifest.json',{get:get(200,manifest)}),manifest);
        assert.equal(seen[0].url,feed.BASE+'manifest.json');
        assert.equal(seen[0].opts.headers.Cookie,undefined);
        assert.equal(seen[0].opts.headers.Authorization,undefined);
        await assert.rejects(feed.download('manifest.json',{get:get(302,Buffer.alloc(0),{location:'https://evil.example/'})}),/rejected/);
        await assert.rejects(feed.download('manifest.json',{get:get(200,Buffer.alloc(feed.MANIFEST_LIMIT+1))}),/large/);
        await assert.rejects(feed.download('manifest.json',{get:get(200,Buffer.alloc(0),{'content-length':String(feed.MANIFEST_LIMIT+1)})}),/rejected/);
        await assert.rejects(feed.download('manifest.json',{get:get(200,Buffer.alloc(0),{'content-encoding':'gzip'})}),/rejected/);
        await assert.rejects(feed.download('manifest.json',{get:get(200,Buffer.from('a'),{'content-length':'10'})}),/truncated/);
        const never=()=>{const req=new EventEmitter();req.destroy=()=>{};return req;};
        await assert.rejects(feed.download('manifest.json',{get:never,timeout:5}),/timed out/);
        const ac=new AbortController();const cancelled=feed.download('manifest.json',{get:never,signal:ac.signal});
        ac.abort();await assert.rejects(cancelled,/cancelled/);
        await assert.rejects(feed.download('../private',{get:never}),/path/);
    });
});

suite('Announcement Center startup, rendering and lifecycle', () => {
    test('startup displays message for precisely 10 seconds without opening or focusing sidebar/editor', async () => {
        const f=fixture();
        try {
            await f.time.advance(center.START_DELAY-1);assert.equal(f.fetched(),0);
            await f.time.advance(1);assert.equal(f.fetched(),1);assert.equal(f.shown(),true);
            assert.match(f.webview.html,/Welcome to Studio Announcements/);
            assert.match(f.webview.html,/Hides after 10 seconds/);
            assert.equal(f.contexts.at(-1),true);
            assert.equal(f.commands.some(c=>c[0]===center.VIEW+'.focus'),false);
            await f.time.advance(9999);assert.equal(f.shown(),true);
            await f.time.advance(1);assert.equal(f.shown(),false);assert.equal(f.contexts.at(-1),false);
            await f.time.advance(86400_000);assert.equal(f.fetched(),1);assert.equal(f.time.pending(),0);
        } finally {f.dispose();}
    });
    test('board photograph appears as verified embedded bytes with source/attribution; manual dismissal works', async () => {
        const f=fixture({claim:id=>id !== 'studio-news-2026-12'});
        try {
            await f.start();assert.equal(f.shown(),true);assert.deepEqual(f.images,['images/pico2.jpg']);
            assert.match(f.webview.html,/<img src="data:image\/jpeg;base64,/);
            assert.match(f.webview.html,/Board spotlight/);assert.match(f.webview.html,/CC BY-SA 4.0/);
            await f.message('source');assert.match(f.links[0],/^https:\/\/commons.wikimedia.org\//);
            await f.message('license');assert.match(f.links[1],/^https:\/\/creativecommons.org\//);
            await f.message('dismiss');assert.equal(f.shown(),false);assert.equal(f.contexts.at(-1),false);
            assert.equal(f.time.pending(),0);
        } finally {f.dispose();}
    });
    test('sponsors disabled by default, explicit opt-in enables labelled sponsor with photo and explicit CTA', async () => {
        const sponsor=rawItems()[2];sponsor.enabled=true;
        const off=fixture({entries:[sponsor]});
        try {await off.start();assert.equal(off.shown(),false);assert.deepEqual(off.images,[]);}finally{off.dispose();}
        const on=fixture({entries:[sponsor],settings:{'announcements.showSponsors':true}});
        try {
            await on.start();assert.equal(on.shown(),true);
            assert.match(on.status.text,/Sponsored:/);assert.match(on.webview.html,/Sponsored · Example sponsor/);
            assert.match(on.webview.html,/<img src="data:image\/png;base64,/);
            assert.equal(on.links.length,0);await on.message('learn');
            assert.equal(on.links[0],'https://github.com/niwantha33/micropython-studio');
            on.config('announcements.showSponsors',false);assert.equal(on.shown(),false);
        }finally{on.dispose();}
    });
    test('global opt-out, untrusted window, busy development and background window never fetch automatically', async () => {
        for(const f of [fixture({settings:{'announcements.enabled':false}}),fixture({trusted:false}),fixture(),fixture()]) {
            try {
                if (f.vscode.workspace.isTrusted && f.settings['announcements.enabled']) {f.setBusy(true);f.blur();}
                await f.start();assert.equal(f.fetched(),0);assert.equal(f.shown(),false);
            }finally{f.dispose();}
        }
    });
    test('debug, running script or window focus change hide an automatic announcement immediately/bounded', async () => {
        for(const event of ['debug','blur','busy']) {
            const f=fixture();
            try {
                await f.start();assert.equal(f.shown(),true);
                if(event==='busy'){f.setBusy(true);await f.time.advance(250);}else f[event]();
                assert.equal(f.shown(),false);assert.equal(f.time.pending(),0);
            }finally{f.dispose();}
        }
    });
    test('manual opening keeps announcement visible, browse/refresh/dismiss work; opt-out still permits explicit access', async () => {
        const f=fixture();
        try {
            await f.start();await f.manual();assert.equal(f.shown(),false);assert.equal(f.contexts.at(-1),true);
            assert.ok(f.commands.some(c=>c[0]===center.VIEW+'.focus'));
            await f.time.advance(11000);assert.equal(f.contexts.at(-1),true);
            await f.message('next');assert.match(f.webview.html,/Raspberry Pi Pico 2/);
            await f.message('previous');assert.match(f.webview.html,/Welcome to Studio Announcements/);
            await f.message('refresh');assert.equal(f.fetched(),2);
            await f.message('settings');assert.ok(f.commands.some(c=>c[0]==='workbench.action.openSettings'));
            await f.message('dismiss');assert.equal(f.contexts.at(-1),false);
            f.config('announcements.enabled',false);
            await f.manual();assert.equal(f.fetched(),3);assert.equal(f.contexts.at(-1),true);assert.equal(f.shown(),false);
        }finally{f.dispose();}
    });
    test('offline/invalid feed is silent automatically and recoverable manually; missing image degrades to text', async () => {
        const f=fixture({fetchFeed:async()=>{throw Error('offline');}});
        try {await f.start();assert.equal(f.shown(),false);await f.manual();assert.match(f.webview.html,/Announcements unavailable/);}
        finally{f.dispose();}
        const b=fixture({entries:[rawItems()[1]],fetchImage:async()=>{throw Error('bad digest');}});
        try {await b.start();assert.equal(b.shown(),true);assert.match(b.webview.html,/Photograph unavailable/);assert.doesNotMatch(b.webview.html,/<img src=/);}
        finally{b.dispose();}
    });
    test('disable/dispose or a manual request racing delayed feed/image prevents stale automatic UI', async () => {
        let resolveFeed;
        const f=fixture({fetchFeed:()=>new Promise(resolve=>{resolveFeed=resolve;})});
        try {
            await f.start();f.config('announcements.enabled',false);resolveFeed(feed.parseFeed(manifest));await flush();
            assert.equal(f.shown(),false);assert.equal(f.contexts.at(-1),false);
        }finally{f.dispose();}
        let resolveImage;
        const g=fixture({entries:[rawItems()[1]],fetchImage:()=>new Promise(resolve=>{resolveImage=resolve;})});
        await g.start();g.dispose();resolveImage('data:image/jpeg;base64,AAAA');await flush();
        assert.equal(g.shown(),false);assert.equal(g.time.pending(),0);
    });
    test('busy or cancelled photo loading does not consume a daily display claim', async () => {
        let resolveImage;
        const f=fixture({entries:[rawItems()[1]],fetchImage:()=>new Promise(resolve=>{resolveImage=resolve;})});
        try {
            await f.start();assert.equal(f.claimed.size,0);
            f.setBusy(true);resolveImage('data:image/jpeg;base64,AAAA');await flush();
            assert.equal(f.shown(),false);assert.equal(f.claimed.size,0);
        } finally {f.dispose();}
    });
    test('escaped HTML, restrictive CSP, stale/unknown messages and supplied URLs cannot execute or navigate', async () => {
        const entry={...rawItems()[0],title:'$(error) <script>alert(1)</script>',body:'<img src=x onerror=alert(1)>'};
        const f=fixture({entries:[entry]});
        try {
            await f.start();
            assert.match(f.webview.html,/&lt;script&gt;/);assert.doesNotMatch(f.webview.html,/<img src=x/);
            assert.match(f.webview.html,/default-src 'none'; img-src data:/);
            assert.deepEqual(f.webview.options.localResourceRoots,[]);
            assert.doesNotMatch(f.status.text,/\$\(error\)/);
            await f.message('learn',{token:'old',url:'https://evil.example/'});
            await f.message('unknown',{url:'https://evil.example/'});
            assert.equal(f.links.length,0);
            await f.message('learn',{url:'https://evil.example/'});
            assert.equal(f.links[0],entry.link.url);
        }finally{f.dispose();}
    });
    test('rendered card has accessible photo, sponsorship label and working DOM button events', function () {
        this.timeout(15000);
        const {JSDOM}=require('jsdom');
        const sponsor=parse([{...rawItems()[2],enabled:true}])[0];
        const image=feed.imageData(sponsor.image,fs.readFileSync(path.join(ROOT,sponsor.image.file)));
        const sent=[];
        const dom=new JSDOM(center.renderHtml({mode:'manual',item:sponsor,image,index:0,count:1},'test-token'),{
            runScripts:'outside-only'
        });
        try {
            dom.window.acquireVsCodeApi=()=>({postMessage:msg=>sent.push(msg)});
            dom.window.eval(dom.window.document.querySelector('script').textContent);
            const photo=dom.window.document.querySelector('img');
            assert.equal(photo.alt,sponsor.image.alt);
            assert.match(photo.src,/^data:image\/png;base64,/);
            assert.match(dom.window.document.querySelector('.category').textContent,/Sponsored/);
            for(const action of ['learn','settings','dismiss']) dom.window.document.querySelector('button[data-action="'+action+'"]').click();
            assert.deepEqual(sent.map(msg=>msg.action),['learn','settings','dismiss']);
            assert.ok(sent.every(msg=>msg.token==='test-token'));
            assert.equal(dom.window.document.querySelectorAll('a[href],iframe,form').length,0);
        }finally{dom.window.close();}
    });
    test('manual open racing automatic feed cannot display a stale secondary card', async () => {
        const pending=[];
        const f=fixture({fetchFeed:()=>new Promise(resolve=>pending.push(resolve))});
        try {
            await f.start();assert.equal(pending.length,1);
            await f.manual();assert.equal(pending.length,2);
            pending[1](parse([rawItems()[1]]));await flush();await flush();
            pending[0](parse([rawItems()[0]]));await flush();
            assert.equal(f.shown(),false);assert.match(f.webview.html,/Board spotlight/);
            assert.doesNotMatch(f.webview.html,/Welcome to Studio Announcements/);
        }finally{f.dispose();}
    });
    test('contributed command, application-scoped settings, context-gated sidebar and no global activation event', () => {
        const pkg=require('../package.json');
        const props=pkg.contributes.configuration.properties;
        assert.equal(props['micropython-ide.announcements.enabled'].scope,'application');
        assert.equal(props['micropython-ide.announcements.showSponsors'].default,false);
        assert.ok(pkg.contributes.commands.some(c=>c.command===center.OPEN));
        assert.ok(pkg.contributes.views['micropython-ide-launch'].some(v=>v.id===center.VIEW&&v.when===center.VISIBLE));
        assert.ok(!pkg.activationEvents.includes('*')&&!pkg.activationEvents.includes('onStartupFinished'));
    });
});
