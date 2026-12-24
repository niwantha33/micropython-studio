'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'news.html'), 'utf8');
const script = fs.readFileSync(path.join(root, 'news-feed.js'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'publish/announcements/manifest.json'), 'utf8'));
const flush = () => new Promise(resolve => setTimeout(resolve, 20));
suite('News website', () => {
  test('renders active posts safely, gates sponsors, and handles offline refresh', async () => {
    const feed = structuredClone(manifest);
    feed.announcements[2].enabled = true;
    feed.announcements[0].title = '<img src=x onerror=alert(1)>';
    feed.announcements[0].link.url = 'javascript:alert(1)';
    const dom = new JSDOM(html, {url:'https://example.com/news.html', runScripts:'outside-only'});
    const w = dom.window;
    try {
      w.Date.now = () => Date.parse('2026-12-23T12:00:00Z');
      w.fetch = async () => ({ok:true, text:async () => JSON.stringify(feed)});
      w.eval(script); await flush();
      assert.equal(w.document.querySelectorAll('article').length, 2);
      assert.match(w.document.querySelector('article h2').textContent, /<img/);
      assert.equal(w.document.querySelector('article').querySelector('a.cta'), null);
      assert.equal(w.document.querySelectorAll('article img').length, 1);
      assert.equal(w.document.querySelector('#sponsor-example-disabled'), null);
      const toggle = w.document.querySelector('#sponsor-toggle');
      toggle.checked = true; toggle.dispatchEvent(new w.Event('change'));
      assert.match(w.document.querySelector('#sponsor-example-disabled').textContent, /Sponsored/);
      toggle.checked = false; toggle.dispatchEvent(new w.Event('change'));
      assert.equal(w.document.querySelector('#sponsor-example-disabled'), null);
      w.fetch = async () => { throw Error('offline'); };
      w.document.querySelector('#refresh-news').click(); await flush();
      assert.match(w.document.querySelector('#news-status').textContent, /temporarily unavailable/);
    } finally { w.close(); }
  });
});
