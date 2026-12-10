'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const published = path.join(root, 'docs');
const publishedPages = [
    'index.html', 'getting-started.html', 'board-support.html',
    'troubleshooting.html', 'micropython-live-debugger.html',
    'board-tutorials.html', 'tutorial-pico.html', 'tutorial-pico-w.html', 'tutorial-pico-2.html', 'tutorial-pico-2-w.html', 'tutorial-esp32.html', 'tutorial-esp32-s3.html'
];
const translatedPages = {
    "getting-started-es.html": "es",
    "getting-started-de.html": "de",
    "getting-started-fr.html": "fr",
    "getting-started-pt-br.html": "pt-BR",
    "getting-started-zh-cn.html": "zh-CN",
    "getting-started-ja.html": "ja"
};
const allPublishedPages = [...publishedPages, ...Object.keys(translatedPages)];
const publishedAssets = [
    ...allPublishedPages, 'site-docs.css', 'robots.txt', 'sitemap.xml'
];
const content = (name) => fs.readFileSync(path.join(published, name), 'utf8');

suite('GitHub Pages public documentation', () => {
    test('every resource is present in the actual docs/ publishing directory', () => {
        for (const name of publishedAssets) {
            assert.ok(fs.existsSync(path.join(published, name)), name + ' missing from GitHub Pages source');
            assert.strictEqual(content(name), fs.readFileSync(path.join(root, name), 'utf8'), name + ' drifted from root copy');
        }
    });

    test('real debugger gallery is present in the published site and packaged README', () => {
        const home = content('index.html');
        const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
        for (const file of ['mps_v270_debugger_main.png', 'mps_v270_debugger_rta.png']) {
            const asset = 'resource/' + file;
            assert.ok(home.includes('./' + asset));
            assert.ok(readme.includes('(' + asset + ')'));
            const a = fs.readFileSync(path.join(root, asset));
            const b = fs.readFileSync(path.join(published, asset));
            assert.ok(a.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])));
            assert.ok(a.equals(b), file + ' differs from published copy');
        }
        assert.ok(home.includes('captured RTA statistics after tracing was switched off'));
    });

    test('all new landing pages have a title, canonical URL and accessible main content', () => {
        for (const name of publishedPages.filter(x => x !== 'index.html')) {
            const page = content(name);
            assert.match(page, /<html lang="en">/i, name);
            assert.match(page, /<title>[^<]+<\/title>/i, name);
            assert.match(page, /<link rel="canonical" href="https:\/\/niwantha33.github.io\/micropython-studio\//, name);
            assert.match(page, /<main(?:\s|>)/, name);
            assert.match(page, /href="#main"/, name);
        }
    });

    test('all relative HTML and stylesheet links resolve within the deployed site', () => {
        for (const name of allPublishedPages) {
            const page = content(name);
            for (const [, href] of page.matchAll(/href=["'](\.\/[^"'#?]*)["']/g)) {
                const resolved = path.resolve(published, href === './' ? 'index.html' : href);
                assert.ok(resolved.startsWith(published + path.sep),
                    'Link escapes published root: ' + name + ' -> ' + href);
                assert.ok(fs.existsSync(resolved),
                    'Broken relative link: ' + name + ' -> ' + href);
            }
        }
    });

    test('home page has a working Docs destination and does not claim all Pico debugger firmware is validated', () => {
        const home = content('index.html');
        assert.ok(home.includes('["Docs", "./getting-started.html"]'));
        assert.ok(home.includes('aria-label="Help and downloads"'));
        assert.ok(home.includes('Debugger firmware varies by board'));
        assert.ok(!home.includes('All Picos Supported'));
        assert.ok(!home.includes('The only debugger that shows actual bytecode position.'));
    });

    test('board page lists stable Pico W, preview S3 and unapproved candidates separately', () => {
        const page = content('board-support.html');
        assert.ok(page.includes('Stable hardware-tested v2.6.0'));
        assert.ok(page.includes('Existing live-debugger workflow hardware exercised'));
        assert.ok(page.includes('Preview, not stable'));
        assert.ok(page.includes('No released dual-transport debugger firmware'));
        assert.ok(page.includes('micropython-studio-picow-debugger-v2.6.0.uf2'));
        assert.ok(page.includes('releases/tag/v2.6.0-esp32s3-preview'));
    });

    test('troubleshooting avoids destructive boot.py advice and separates TCP reachability from login', () => {
        const help = content('troubleshooting.html');
        assert.ok(help.includes('Test-NetConnection'));
        assert.ok(help.includes('TCP connection'));
        assert.ok(help.includes('correct WebREPL password'));
        assert.ok(help.includes('Do not remove that safeguard'));
        assert.ok(help.includes('without touching flash'));
    });

    test('published sitemap contains public pages and translations with the correct base URL', () => {
        const xml = content('sitemap.xml');
        for (const name of allPublishedPages) {
            const expected = 'https://niwantha33.github.io/micropython-studio/' +
                (name === 'index.html' ? '' : name);
            assert.ok(xml.includes('<loc>' + expected + '</loc>'), name);
        }
        assert.ok(content('robots.txt').includes('/micropython-studio/sitemap.xml'));
    });

    test('search and social metadata is unique, canonical and points to published assets', () => {
        const titles = new Set();
        const descriptions = new Set();
        const base = 'https://niwantha33.github.io/micropython-studio/';
        for (const name of allPublishedPages) {
            const page = content(name);
            const title = /<title>([^<]+)<\/title>/.exec(page);
            const description = /<meta name="description" content="([^"]+)">/.exec(page);
            assert.ok(title && description, name);
            assert.ok(!titles.has(title[1]) && !descriptions.has(description[1]), name);
            titles.add(title[1]);
            descriptions.add(description[1]);
            const url = base + (name === 'index.html' ? '' : name);
            assert.ok(page.includes('rel="canonical" href="' + url + '"'), name);
            assert.ok(page.includes('property="og:url" content="' + url + '"'), name);
            assert.ok(page.includes('name="twitter:card" content="summary_large_image"'), name);
            const image = /<meta property="og:image" content="([^"]+)">/.exec(page);
            assert.ok(image && image[1].startsWith(base), name);
            assert.ok(fs.existsSync(path.join(published, image[1].slice(base.length))), name);
        }
    });

    test('home provides honest IDE positioning and a no-JavaScript installation path', () => {
        const home = content('index.html');
        assert.ok(home.includes('children:["MicroPython IDE"'));
        const fallback = /<noscript>([\s\S]*?)<\/noscript>/.exec(home);
        assert.ok(fallback && fallback[1].includes('itemName=niwantha33.micropython-studio'));
        assert.ok(fallback[1].includes('compatible board-specific firmware'));
        const json = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(home);
        const app = JSON.parse(json[1]);
        assert.strictEqual(app['@type'], 'SoftwareApplication');
        assert.strictEqual(app.name, 'MicroPython Studio');
        assert.strictEqual(app.offers.price, '0');
        assert.ok(!app.aggregateRating && !app.review);
    });

    test('board tutorials keep firmware and debugger support separate', () => {
        const boards = {
            'pico': 'RPI_PICO', 'pico-w': 'RPI_PICO_W',
            'pico-2': 'RPI_PICO2', 'pico-2-w': 'RPI_PICO2_W',
            'esp32': 'ESP32_GENERIC', 'esp32-s3': 'ESP32_GENERIC_S3'
        };
        for (const [slug, firmware] of Object.entries(boards)) {
            const name = 'tutorial-' + slug + '.html';
            const page = content(name);
            assert.ok(content('board-tutorials.html').includes('./' + name), name);
            assert.ok(page.includes('https://micropython.org/download/' + firmware + '/'), name);
            assert.ok(page.includes('MicroPython: Run Script on Device'), name);
            assert.ok(page.includes('expected result, not a recorded hardware pass'), name);
            assert.ok(page.includes('./board-support.html'), name);
            if (slug.startsWith('esp32')) assert.ok(!page.includes('Pin("LED"'), name);
        }
        assert.ok(content('tutorial-esp32-s3.html').includes('preview, not a stable release'));
    });

    test('localized quick starts have self-canonicals, reciprocal language links and registered commands', () => {
        const pages = { 'getting-started.html': 'en', ...translatedPages };
        const base = 'https://niwantha33.github.io/micropython-studio/';
        const commands = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
            .contributes.commands.map(command => command.title);
        const required = ['MicroPython: Setup Development Environment', 'MicroPython: Create New Project',
            'MicroPython: Open Device Shell', 'MicroPython: Run Script on Device', 'MicroPython: Refresh Device Files'];
        const sitemap = content('sitemap.xml');
        for (const [name, lang] of Object.entries(pages)) {
            const page = content(name);
            assert.ok(page.includes('<html lang="' + lang + '">'), name);
            assert.ok(page.includes('rel="canonical" href="' + base + name + '"'), name);
            assert.ok(page.includes('<main id="main">') && page.includes('href="#main"'), name);
            assert.ok(sitemap.includes('<loc>' + base + name + '</loc>'), name);
            assert.ok(page.includes('hreflang="x-default" href="' + base + 'getting-started.html"'), name);
            for (const [other, code] of Object.entries(pages)) {
                assert.ok(page.includes('hreflang="' + code + '" href="' + base + other + '"'), name + ' -> ' + other);
                assert.ok(page.includes('href="./' + other + '"'), name + ' missing language navigation');
            }
            for (const command of required) {
                assert.ok(commands.includes(command) && page.includes(command), name + ': ' + command);
            }
        }
    });

    test('help pages include readable links, keyboard focus and reduced-motion styling', () => {
        const css = content('site-docs.css');
        assert.ok(css.includes(':focus-visible'));
        assert.ok(css.includes('prefers-reduced-motion'));
        assert.ok(css.includes('@media(max-width:820px)'));
        assert.ok(content('getting-started.html').includes('Setup Development Environment'));
        assert.ok(content('getting-started.html').includes('first working REPL'));
    });
});
