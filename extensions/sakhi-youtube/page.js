/**
 * Sakhi — page driver.
 *
 * What lets Sakhi see and use the page that is open in your browser: list the
 * videos, results, buttons and fields on it, click "the first video", type
 * into the search box, scroll, go back, pause the video, read the article.
 *
 * One file, two hosts:
 *   - the browser helper extension injects it into the active tab of your own
 *     Chrome / Edge / Brave (background.js), and
 *   - the Sakhi server evaluates the same source in Sakhi's own automated
 *     browser.
 * So "open the second result" means the same thing in both.
 *
 * It only acts when asked, only on the tab in front, and sends nothing
 * anywhere: results go back to whoever injected it.
 */
(() => {
  const VERSION = 8;
  if (globalThis.__sakhiPage && globalThis.__sakhiPage.version === VERSION) return;

  const ATTR = 'data-sakhi-i';
  const clean = (t) => String(t == null ? '' : t).replace(/\s+/g, ' ').trim();
  const host = () => location.hostname.replace(/^www\.|^m\./, '');
  const isYouTube = () => /(^|\.)youtube\.com$/.test(host());

  function shown(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
  }

  function labelOf(el) {
    return clean(
      el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText || el.textContent ||
      el.value || el.getAttribute('placeholder') || el.getAttribute('alt') || el.getAttribute('name') || ''
    ).slice(0, 160);
  }

  /** Reading order: row by row, left to right, as a person scans a page. */
  function readingOrder(els) {
    const pos = els.map((el) => {
      const r = el.getBoundingClientRect();
      return { el, top: r.top + scrollY, left: r.left + scrollX };
    });
    pos.sort((a, b) => (Math.abs(a.top - b.top) < 24 ? a.left - b.left : a.top - b.top));
    return pos.map((p) => p.el);
  }

  const inChrome = (el) =>
    !!el.closest('nav, header, footer, [role="navigation"], [role="banner"], [role="contentinfo"], #masthead, #guide, tp-yt-app-drawer');

  /* ── lists ─────────────────────────────────────────────────────── */

  const AD = 'ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-promoted-sparkles-web-renderer, ytd-promoted-video-renderer, ytd-search-pyv-renderer, ytd-display-ad-renderer, ytd-banner-promo-renderer, [is-ad], .ytd-ad-slot-renderer';
  const ITEM = 'yt-lockup-view-model, ytd-video-renderer, ytd-rich-item-renderer, ytd-compact-video-renderer, ytd-grid-video-renderer, ytd-playlist-panel-video-renderer, ytd-reel-item-renderer';

  const adCache = new WeakMap();
  /** An item marked as an advert — by a badge, or by the word on it. */
  function sponsored(item) {
    if (adCache.has(item)) return adCache.get(item);
    const is = !!item.querySelector('ad-badge-view-model, feed-ad-metadata-view-model, [class*="ad-badge" i], .badge-style-type-ad') ||
      /(^|\n)\s*Sponsored\s*(\n|$)|\bSponsored\s*·/.test(item.innerText || '');
    adCache.set(item, is);
    return is;
  }

  /** The title a YouTube link shows, without the duration or a repeated copy. */
  function ytTitle(a) {
    const t = a.getAttribute('title') ||
      clean((a.querySelector('#video-title, .yt-lockup-metadata-view-model__title, h3') || {}).textContent) ||
      clean(a.innerText) ||
      clean(a.getAttribute('aria-label')).replace(/\s+by\s+.+$/, '');
    let text = clean(t).replace(/^(\d+:)?\d+:\d+\s+/, '').replace(/\s+(\d+:)?\d+:\d+$/, '').replace(/\s*·\s*$/, '');
    const half = text.slice(0, Math.floor(text.length / 2)).trim();
    if (half && text === `${half} ${half}`) text = half;
    return text;
  }

  /**
   * Videos on a YouTube page, one per video id, in reading order. Left out:
   * ads, the video already playing, and Mixes / playlists — "the first video"
   * is a video, not a radio station that starts with one.
   */
  function youtubeVideos() {
    const current = new URLSearchParams(location.search).get('v');
    const byId = new Map();
    for (const a of document.querySelectorAll('a[href*="/watch?v="], a[href^="/shorts/"]')) {
      if (a.closest(AD) || a.closest('#masthead, #guide, ytd-miniplayer')) continue;
      const href = a.getAttribute('href') || '';
      const m = href.match(/[?&]v=([\w-]{11})/) || href.match(/\/shorts\/([\w-]{11})/);
      if (!m || m[1] === current) continue;
      /* Not by the link: YouTube now adds `list=RD…&start_radio=1` to plain
         video results too. A playlist or Mix is told apart by its stacked
         "collection" thumbnail, or by the old renderer names. */
      if (a.closest('ytd-playlist-renderer, ytd-radio-renderer, ytd-mix-renderer')) continue;
      const item = a.closest(ITEM);
      if (item && (item.querySelector('yt-collection-thumbnail-view-model, yt-collections-stack') || sponsored(item))) continue;
      const id = m[1];
      const text = ytTitle(a);
      const entry = byId.get(id) || { id, anchor: null, text: '', short: href.includes('/shorts/') };
      /* The thumbnail anchor positions the item; the title anchor names it. */
      if (!entry.anchor || (shown(a) && !shown(entry.anchor))) entry.anchor = a;
      if (text.length > entry.text.length) entry.text = text;
      byId.set(id, entry);
    }
    const all = [...byId.values()].filter((v) => v.anchor && shown(v.anchor) && v.text);
    const longForm = all.filter((v) => !v.short);
    const pick = longForm.length ? longForm : all;
    const order = readingOrder(pick.map((v) => v.anchor));
    return order.map((a) => {
      const v = pick.find((x) => x.anchor === a);
      return { el: a, text: v.text.slice(0, 140), href: a.href };
    });
  }

  function searchResults() {
    const h = host();
    let anchors = [];
    if (/google\./.test(h)) anchors = [...document.querySelectorAll('#search a:has(h3), #rso a:has(h3)')];
    else if (/bing\.com$/.test(h)) anchors = [...document.querySelectorAll('#b_results li.b_algo h2 a')];
    else if (/duckduckgo\.com$/.test(h)) anchors = [...document.querySelectorAll('a[data-testid="result-title-a"]')];
    else if (/amazon\./.test(h)) anchors = [...document.querySelectorAll('[data-component-type="s-search-result"] h2 a, [data-component-type="s-search-result"] a:has(h2)')];
    else if (/flipkart\.com$/.test(h)) anchors = [...document.querySelectorAll('a[href*="/p/"]')];
    else if (/reddit\.com$/.test(h)) anchors = [...document.querySelectorAll('a[slot="full-post-link"], a[data-testid="post-title"]')];
    else if (/github\.com$/.test(h)) anchors = [...document.querySelectorAll('[data-testid="results-list"] a, .search-title a')];
    else if (/wikipedia\.org$/.test(h)) anchors = [...document.querySelectorAll('.mw-search-result-heading a')];
    const seen = new Set();
    return readingOrder(anchors.filter((a) => shown(a) && !seen.has(a.href) && seen.add(a.href)))
      .map((a) => ({ el: a, text: labelOf(a.querySelector('h3, h2') || a), href: a.href }));
  }

  function links() {
    const seen = new Set();
    const out = [];
    for (const a of document.querySelectorAll('a[href]')) {
      if (out.length >= 120) break;
      if (!shown(a) || inChrome(a)) continue;
      const text = labelOf(a);
      if (text.length < 3 || seen.has(a.href)) continue;
      seen.add(a.href);
      out.push(a);
    }
    return readingOrder(out).map((a) => ({ el: a, text: labelOf(a), href: a.href }));
  }

  const CLICKABLE = 'a[href], button, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="option"], [role="checkbox"], [role="switch"], input[type="submit"], input[type="button"], input[type="checkbox"], input[type="radio"], summary, label[for], [onclick], ytd-button-renderer, yt-button-shape button';

  function buttons() {
    const out = [];
    for (const el of document.querySelectorAll('button, [role="button"], input[type="submit"], input[type="button"]')) {
      if (out.length >= 60) break;
      if (!shown(el)) continue;
      const text = labelOf(el);
      if (text) out.push({ el, text });
    }
    return out;
  }

  const FIELD = 'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"]), textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"], [role="searchbox"], [role="combobox"]';
  const SEARCH_FIELD = 'input[type="search"], input[name="search_query"], input[name="q"], textarea[name="q"], input[name="k"], input[name="search"], input[aria-label*="Search" i], input[placeholder*="Search" i], [role="searchbox"], [role="combobox"] input';

  function fields() {
    return [...document.querySelectorAll(FIELD)].filter(shown).slice(0, 20)
      .map((el) => ({ el, text: labelOf(el) || el.getAttribute('type') || el.tagName.toLowerCase() }));
  }

  function listFor(kind) {
    const k = String(kind || 'any').toLowerCase();
    if (k === 'button') return buttons();
    if (k === 'link') return links();
    if (k === 'field' || k === 'input') return fields();
    const vids = isYouTube() ? youtubeVideos() : [];
    const results = searchResults();
    if (k === 'video') return vids.length ? vids : results.length ? results : links();
    if (k === 'result') return results.length ? results : vids.length ? vids : links();
    return vids.length ? vids : results.length ? results : links();
  }

  /* ── snapshot ──────────────────────────────────────────────────── */

  /** The page's own content: the first of these that exists, in this order. */
  function mainText(limit) {
    const picks = isYouTube()
      ? ['ytd-watch-metadata', '#primary', 'ytd-two-column-search-results-renderer #primary', 'ytd-browse #primary']
      : ['article', 'main', '[role="main"]', '#content', '#main', '.content'];
    let root = null;
    for (const sel of picks) {
      root = [...document.querySelectorAll(sel)].find(shown);
      if (root) break;
    }
    return clean((root || document.body || {}).innerText || '').slice(0, limit);
  }

  /** A one-paragraph account of what the page is, for reading out. */
  function summaryOf() {
    if (isYouTube()) {
      if (location.pathname.startsWith('/watch')) {
        /* Not the player's title bar: during a pre-roll it names the advert. */
        /* The visible heading: YouTube keeps the previous video's metadata
           block in the page, hidden, for a moment after switching. */
        const heading = [...document.querySelectorAll('ytd-watch-metadata h1, h1.title')].find((h) => shown(h) && clean(h.textContent));
        const title = clean(heading && heading.textContent) ||
          document.title.replace(/^\(\d+\)\s*/, '').replace(/ - YouTube$/, '');
        /* Straight after a click the page still says "YouTube", or still
           describes the video before: not ready. */
        const flexy = document.querySelector('ytd-watch-flexy');
        const showing = flexy && flexy.getAttribute('video-id');
        const wanted = new URLSearchParams(location.search).get('v');
        if (!title || title === 'YouTube' || (showing && wanted && showing !== wanted)) return { pending: true };
        const channelEl = [...document.querySelectorAll('ytd-watch-metadata #channel-name a, #owner #channel-name')].find(shown);
        const channel = clean(channelEl && channelEl.textContent);
        const v = mediaState();
        const player = document.querySelector('#movie_player');
        const ad = !!player && player.classList.contains('ad-showing');
        return `Playing “${title}”${channel ? ` by ${channel.replace(/^(.+)\s\1$/, '$1')}` : ''}` +
          (ad ? ' — an ad is playing first'
            : v ? ` — ${v.paused ? 'paused' : 'playing'} at ${Math.floor(v.time / 60)}:${String(v.time % 60).padStart(2, '0')}` : '') + '.';
      }
      const q = new URLSearchParams(location.search).get('search_query');
      const heading = q ? `YouTube results for “${q}”` : document.title;
      const vids = youtubeVideos().slice(0, 5);
      if (vids.length) return `${heading}: ${vids.map((v, i) => `${i + 1}. ${v.text}`).join('  ')}`;
    }
    const results = searchResults().slice(0, 5);
    if (results.length) return `${document.title}: ${results.map((r, i) => `${i + 1}. ${r.text}`).join('  ')}`;
    return null;
  }

  function snapshot(args) {
    for (const el of document.querySelectorAll(`[${ATTR}]`)) el.removeAttribute(ATTR);
    let n = 0;
    const tag = (items, max) => items.slice(0, max).map((it) => {
      n += 1;
      it.el.setAttribute(ATTR, String(n));
      return { i: n, text: it.text, ...(it.href ? { href: it.href } : {}) };
    });
    const vids = isYouTube() ? youtubeVideos() : [];
    return {
      ok: true,
      url: location.href,
      title: document.title,
      site: host(),
      videos: tag(vids, 15),
      results: tag(searchResults(), 12),
      buttons: tag(buttons(), 25),
      fields: tag(fields(), 10),
      links: tag(links(), (args && args.links) || 30),
      text: mainText((args && args.textLimit) || 1500),
      playing: mediaState(),
    };
  }

  /* ── finding one thing ─────────────────────────────────────────── */

  function score(label, want) {
    const a = label.toLowerCase();
    const b = want.toLowerCase();
    if (!a || !b) return 0;
    if (a === b) return 100;
    if (a.startsWith(b)) return 85;
    if (a.includes(b)) return 70;
    const words = b.split(/\W+/).filter((w) => w.length > 1);
    if (!words.length) return 0;
    const hit = words.filter((w) => a.includes(w)).length;
    return Math.round((hit / words.length) * 60);
  }

  function byText(text) {
    let best = null;
    let bestScore = 0;
    for (const el of document.querySelectorAll(CLICKABLE)) {
      if (!shown(el)) continue;
      const s = score(labelOf(el), text) - (inChrome(el) ? 5 : 0);
      if (s > bestScore) { best = el; bestScore = s; }
    }
    return bestScore >= 40 ? best : null;
  }

  function resolve(args) {
    if (args.i) {
      const el = document.querySelector(`[${ATTR}="${Number(args.i)}"]`);
      if (el) return { el, text: labelOf(el) };
    }
    const nth = Number(args.nth || 0);
    if (nth) {
      const list = listFor(args.kind);
      if (!list.length) return null;
      const item = nth < 0 ? list[list.length + nth] : list[nth - 1];
      return item || null;
    }
    if (args.text) {
      /* A title said aloud ("play the lofi one") is matched against the
         videos and results first, then anything clickable. */
      const lists = [...listFor('video'), ...searchResults()];
      let best = null;
      let bestScore = 0;
      for (const it of lists) {
        const s = score(it.text, args.text);
        if (s > bestScore) { best = it; bestScore = s; }
      }
      if (best && bestScore >= 55) return best;
      const el = byText(args.text);
      return el ? { el, text: labelOf(el) } : null;
    }
    return null;
  }

  /* ── actions ───────────────────────────────────────────────────── */

  function click(args) {
    const hit = resolve(args || {});
    if (!hit) return { ok: false, error: 'not_found', what: args && (args.text || `${args.nth} ${args.kind || 'item'}`) };
    const el = hit.el;
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    const href = el.tagName === 'A' ? el.href : (el.closest('a') ? el.closest('a').href : undefined);
    /* A link that would open a new tab opens here instead: the person is
       watching this tab, and a click that "did nothing" visible is a failure. */
    if (el.tagName === 'A' && el.target === '_blank' && href) {
      location.href = href;
    } else {
      el.focus && el.focus({ preventScroll: true });
      el.click();
    }
    return { ok: true, clicked: clean(hit.text).slice(0, 140), href };
  }

  function setValue(el, text) {
    if (el.isContentEditable || el.getAttribute('role') === 'textbox') {
      el.focus();
      document.execCommand('selectAll', false);
      document.execCommand('insertText', false, text);
      return;
    }
    el.focus();
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function submitFrom(el) {
    const form = el.closest('form');
    const key = (type) => el.dispatchEvent(new KeyboardEvent(type, {
      key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true,
    }));
    key('keydown'); key('keypress'); key('keyup');
    if (form) {
      if (form.requestSubmit) form.requestSubmit(); else form.submit();
    }
  }

  function findField(args) {
    if (args.i) {
      const el = document.querySelector(`[${ATTR}="${Number(args.i)}"]`);
      if (el) return el;
    }
    if (args.field) {
      let best = null;
      let bestScore = 0;
      for (const el of document.querySelectorAll(FIELD)) {
        if (!shown(el)) continue;
        const s = score(labelOf(el), args.field);
        if (s > bestScore) { best = el; bestScore = s; }
      }
      if (best && bestScore >= 40) return best;
    }
    const active = document.activeElement;
    if (active && active !== document.body && active.matches && active.matches(FIELD)) return active;
    return [...document.querySelectorAll(SEARCH_FIELD)].find(shown) || [...document.querySelectorAll(FIELD)].find(shown) || null;
  }

  function type(args) {
    const el = findField(args || {});
    if (!el) return { ok: false, error: 'no_field' };
    el.scrollIntoView({ block: 'center' });
    setValue(el, String(args.text || ''));
    if (args.submit) submitFrom(el);
    return { ok: true, typed: String(args.text || ''), field: labelOf(el), submitted: !!args.submit };
  }

  const SITE_SEARCH = {
    'youtube.com': (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`,
    'music.youtube.com': (q) => `https://music.youtube.com/search?q=${encodeURIComponent(q)}`,
    'google.com': (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}`,
    'bing.com': (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
    'duckduckgo.com': (q) => `https://duckduckgo.com/?q=${encodeURIComponent(q)}`,
    'amazon.in': (q) => `https://www.amazon.in/s?k=${encodeURIComponent(q)}`,
    'amazon.com': (q) => `https://www.amazon.com/s?k=${encodeURIComponent(q)}`,
    'flipkart.com': (q) => `https://www.flipkart.com/search?q=${encodeURIComponent(q)}`,
    'github.com': (q) => `https://github.com/search?q=${encodeURIComponent(q)}`,
    'reddit.com': (q) => `https://www.reddit.com/search/?q=${encodeURIComponent(q)}`,
    'wikipedia.org': (q) => `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(q)}`,
    'en.wikipedia.org': (q) => `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(q)}`,
    'open.spotify.com': (q) => `https://open.spotify.com/search/${encodeURIComponent(q)}`,
    'netflix.com': (q) => `https://www.netflix.com/search?q=${encodeURIComponent(q)}`,
  };

  function search(args) {
    const q = clean(args && args.query);
    if (!q) return { ok: false, error: 'no_query' };
    const url = SITE_SEARCH[host()] || SITE_SEARCH[location.hostname];
    if (url) {
      location.href = url(q);
      return { ok: true, searched: q, how: 'site' };
    }
    const el = [...document.querySelectorAll(SEARCH_FIELD)].find(shown);
    if (!el) return { ok: false, error: 'no_search_box' };
    setValue(el, q);
    submitFrom(el);
    return { ok: true, searched: q, how: 'box' };
  }

  function scroll(args) {
    const dir = String((args && args.direction) || 'down');
    const amount = Math.max(1, Math.min(10, Number((args && args.amount) || 1)));
    if (dir === 'top') window.scrollTo({ top: 0, behavior: 'smooth' });
    else if (dir === 'bottom') window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
    else window.scrollBy({ top: (dir === 'up' ? -1 : 1) * innerHeight * 0.8 * amount, behavior: 'smooth' });
    return { ok: true, scrolled: dir };
  }

  function video() {
    return document.querySelector('#movie_player video, video.html5-main-video') ||
      [...document.querySelectorAll('video')].find((v) => shown(v)) || document.querySelector('video');
  }

  function mediaState() {
    const v = video();
    if (!v) return null;
    return { paused: v.paused, muted: v.muted, time: Math.round(v.currentTime || 0), duration: Math.round(v.duration || 0) };
  }

  function media(args) {
    const cmd = String((args && args.command) || 'toggle');
    const v = video();
    if (cmd === 'next') {
      const next = document.querySelector('.ytp-next-button, [aria-label^="Next" i]');
      if (next) { next.click(); return { ok: true, media: 'next' }; }
      return { ok: false, error: 'no_next' };
    }
    if (cmd === 'previous') {
      const prev = document.querySelector('.ytp-prev-button, [aria-label^="Previous" i]');
      if (prev && shown(prev)) { prev.click(); return { ok: true, media: 'previous' }; }
      if (v) { v.currentTime = 0; return { ok: true, media: 'restart' }; }
      return { ok: false, error: 'no_media' };
    }
    if (!v) return { ok: false, error: 'no_media' };
    if (cmd === 'play' || (cmd === 'toggle' && v.paused)) {
      v.play().catch(() => { const b = document.querySelector('.ytp-play-button'); if (b) b.click(); });
      return { ok: true, media: 'play' };
    }
    if (cmd === 'pause' || cmd === 'toggle') { v.pause(); return { ok: true, media: 'pause' }; }
    if (cmd === 'mute') { v.muted = true; return { ok: true, media: 'mute' }; }
    if (cmd === 'unmute') { v.muted = false; return { ok: true, media: 'unmute' }; }
    if (cmd === 'forward') { v.currentTime += Number(args.seconds || 10); return { ok: true, media: 'forward' }; }
    if (cmd === 'rewind') { v.currentTime -= Number(args.seconds || 10); return { ok: true, media: 'rewind' }; }
    return { ok: false, error: 'unknown_media_command' };
  }

  function read(args) {
    const heads = [...document.querySelectorAll('h1, h2, h3')].filter(shown).slice(0, 15).map((h) => clean(h.innerText)).filter(Boolean);
    const summary = summaryOf();
    if (summary && summary.pending) return { ok: true, pending: true };
    return {
      ok: true,
      url: location.href,
      title: document.title,
      summary,
      headings: heads,
      text: mainText((args && args.limit) || 8000),
    };
  }

  const OPS = { snapshot, click, type, search, scroll, media, read };

  globalThis.__sakhiPage = {
    version: VERSION,
    run(op, args) {
      const fn = OPS[op];
      if (!fn) return { ok: false, error: `unknown_op:${op}` };
      try {
        const r = fn(args || {});
        return { ...r, url: r.url || location.href, title: r.title || document.title };
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) };
      }
    },
  };
})();
