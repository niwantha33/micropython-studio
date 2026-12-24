/* The website and Studio read the same owner-managed public feed. */
(() => {
  'use strict';
  const BASE = 'https://raw.githubusercontent.com/niwantha33/micropython-studio/announcement-publish/publish/announcements/';
  const list = document.getElementById('news-list');
  const status = document.getElementById('news-status');
  const toggle = document.getElementById('sponsor-toggle');
  const refresh = document.getElementById('refresh-news');
  let items = [], requestNumber = 0, available = false;
  try { toggle.checked = localStorage.getItem('mps-show-sponsored-news') === 'yes'; } catch (_) { /* optional preference */ }
  const text = (value, max) => typeof value === 'string' && value.trim() && value.length <= max && !/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(value) ? value.trim() : null;
  function link(value) {
    try {
      const u = new URL(value);
      if (typeof value !== 'string' || value.length > 512 || u.protocol !== 'https:' || u.username || u.password || u.port || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/i.test(u.hostname) || /\.(local|localhost|internal|test|invalid|onion)$/i.test(u.hostname)) return null;
      return u.href;
    } catch (_) { return null; }
  }
  function instant(value) {
    if (value === undefined) return null;
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) return NaN;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) && date.toISOString().replace('.000Z','Z') === value ? date.getTime() : NaN;
  }
  function valid(raw) {
    if (!raw || typeof raw !== 'object' || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(raw.id) || !['message','board','sponsor'].includes(raw.kind) || !text(raw.title,90) || !text(raw.body,650) || (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') || (raw.priority !== undefined && (!Number.isInteger(raw.priority) || raw.priority < 0 || raw.priority > 100))) return false;
    const start = instant(raw.startsAt), end = instant(raw.endsAt);
    return !Number.isNaN(start) && !Number.isNaN(end) && (start === null || end === null || start < end) && (raw.kind !== 'sponsor' || (text(raw.sponsorName,65) && end !== null));
  }
  function element(tag, className, content) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (content) el.textContent = content;
    return el;
  }
  function addLink(parent, href, label, className) {
    const safe = link(href), caption = text(label,160);
    if (!safe || !caption) return;
    const a = element('a', className, caption); a.href = safe; a.target = '_blank'; a.rel = 'noopener noreferrer'; parent.appendChild(a);
  }
  function card(item) {
    const article = element('article','news-card'); article.id = item.id;
    const label = item.kind === 'sponsor' ? 'Sponsored · ' + item.sponsorName : item.kind === 'board' ? 'Board spotlight' : 'Studio news';
    const category = element('p','eyebrow' + (item.kind === 'sponsor' ? ' sponsor-label' : ''),label);
    if (item.startsAt) { const date = element('time', '', new Date(item.startsAt).toLocaleDateString(undefined,{year:'numeric',month:'long',day:'numeric',timeZone:'UTC'})); date.dateTime = item.startsAt; category.append(' · ',date); }
    article.append(category,element('h2','',item.title));
    const image = item.image;
    if (image && typeof image.file === 'string' && /^images\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\.(png|jpe?g)$/.test(image.file) && text(image.alt,150)) {
      const img = document.createElement('img'); img.src = BASE + image.file; img.alt = image.alt; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer';
      img.addEventListener('error',() => img.remove()); article.appendChild(img);
      if (text(image.credit,160)) article.appendChild(element('p','credit',image.credit));
      const attribution = element('p','credit'); addLink(attribution,image.sourceUrl,'Photo source'); if (attribution.childNodes.length && link(image.licenseUrl)) attribution.append(' · '); addLink(attribution,image.licenseUrl,'Photo license'); if (attribution.childNodes.length) article.appendChild(attribution);
    }
    article.appendChild(element('p','body',item.body));
    if (item.link) { const p = element('p'); addLink(p,item.link.url,item.link.label,'cta'); if (p.childNodes.length) article.appendChild(p); }
    return article;
  }
  function render() {
    if (!available) return;
    const now = Date.now();
    const visible = items.filter(item => item.enabled !== false && (item.kind !== 'sponsor' || toggle.checked) && (instant(item.startsAt) === null || instant(item.startsAt) <= now) && (instant(item.endsAt) === null || now < instant(item.endsAt))).sort((a,b) => Number(a.kind === 'sponsor')-Number(b.kind === 'sponsor') || (b.priority || 0)-(a.priority || 0) || a.id.localeCompare(b.id));
    list.replaceChildren(...visible.map(card));
    status.textContent = visible.length ? '' : 'No current announcements. Please check back later.';
  }
  async function load() {
    const id = ++requestNumber; refresh.disabled = true; status.textContent = 'Loading news…';
    try {
      const response = await fetch(BASE + 'manifest.json',{cache:'no-cache',credentials:'omit',redirect:'error'});
      if (!response.ok) throw Error('Feed unavailable');
      const data = await response.text(); if (data.length > 49152) throw Error('Feed too large');
      const feed = JSON.parse(data);
      if (feed.schemaVersion !== 1 || !Array.isArray(feed.announcements) || feed.announcements.length > 20) throw Error('Invalid feed');
      const ids = new Set();
      const loaded = feed.announcements.filter(item => { if (!valid(item) || ids.has(item.id)) return false; ids.add(item.id); return true; });
      if (id === requestNumber) { items = loaded; available = true; render(); }
    } catch (_) {
      if (id === requestNumber) { items = []; available = false; list.replaceChildren(); status.textContent = 'News is temporarily unavailable. Please try Refresh news.'; }
    } finally { if (id === requestNumber) refresh.disabled = false; }
  }
  toggle.addEventListener('change',() => { try { localStorage.setItem('mps-show-sponsored-news',toggle.checked ? 'yes' : 'no'); } catch (_) {} render(); });
  refresh.addEventListener('click',load);
  void load();
})();
