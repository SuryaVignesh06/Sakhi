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
  const VERSION = 15;
  if (globalThis.__sakhiPage && globalThis.__sakhiPage.version === VERSION) return;
  const cancelled = new Set();
  const checkCancelled = args => { if (args?._requestId && cancelled.has(args._requestId)) throw new Error('Cancelled'); };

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
    const labelled = (el.getAttribute('aria-labelledby') || '').split(/\s+/)
      .map(id => (el.getRootNode().getElementById?.(id) || el.ownerDocument.getElementById(id))?.textContent || '').join(' ');
    const labels = el.labels ? [...el.labels].map(label => {
      const copy = label.cloneNode(true);
      copy.querySelectorAll('input, textarea, select, button, [contenteditable]').forEach(control => control.remove());
      return copy.textContent;
    }).join(' ') : '';
    return clean(
      el.getAttribute('aria-label') || labelled.trim() || labels || el.getAttribute('title') ||
      el.getAttribute('placeholder') || el.getAttribute('alt') || el.getAttribute('name') ||
      el.innerText || el.textContent || el.value || ''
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

  const FIELD = 'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"]), textarea, select, [contenteditable="true"], [contenteditable=""], [role="textbox"], [role="searchbox"], [role="combobox"]';
  const SEARCH_FIELD = 'input[type="search"], input[name="search_query"], input[name="q"], textarea[name="q"], input[name="k"], input[name="search"], input[aria-label*="Search" i], input[placeholder*="Search" i], [role="searchbox"], [role="combobox"] input';

  function fields() {
    return [...document.querySelectorAll(FIELD)].filter(el => shown(el) && !el.disabled && !el.readOnly).slice(0, 20)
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
    if (el.tagName === 'SELECT') {
      const wanted = clean(text).toLowerCase();
      const options = [...el.options].filter(option => !option.disabled &&
        (clean(option.textContent).toLowerCase() === wanted || option.value.toLowerCase() === wanted));
      if (options.length !== 1) throw new Error(options.length ? 'ambiguous_option' : 'option_not_found');
      el.focus(); el.value = options[0].value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    if (el.isContentEditable) {
      el.focus();
      const range = document.createRange(); range.selectNodeContents(el);
      const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
      if (!document.execCommand('insertText', false, text)) {
        el.textContent = text;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      }
      return;
    }
    if (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA') throw new Error('not_editable');
    el.focus();
    const realm = el.ownerDocument.defaultView;
    const proto = el.tagName === 'TEXTAREA' ? realm.HTMLTextAreaElement.prototype : realm.HTMLInputElement.prototype;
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
      return el?.matches(FIELD) && shown(el) && !el.disabled && !el.readOnly ? el : null;
    }
    if (args.field) {
      let best = null;
      let bestScore = 0;
      let tied = false;
      for (const el of document.querySelectorAll(FIELD)) {
        if (!shown(el) || el.disabled || el.readOnly) continue;
        const s = score(labelOf(el), args.field);
        if (s > bestScore) { best = el; bestScore = s; tied = false; }
        else if (s === bestScore && s >= 40) tied = true;
      }
      if (tied) throw new Error('ambiguous_field');
      return best && bestScore >= 40 ? best : null;
    }
    const active = document.activeElement;
    if (active && active !== document.body && active.matches?.(FIELD) && !active.disabled && !active.readOnly) return active;
    const search = [...document.querySelectorAll(SEARCH_FIELD)].find(el => shown(el) && !el.disabled && !el.readOnly);
    if (search) return search;
    const available = fields();
    if (available.length > 1) throw new Error('ambiguous_field');
    return available[0]?.el || null;
  }

  function type(args) {
    const el = findField(args || {});
    if (!el) return { ok: false, error: 'no_field' };
    el.scrollIntoView({ block: 'center' });
    const text = String(args.text ?? '');
    setValue(el, args.append && el.tagName !== 'SELECT' ? String(el.isContentEditable ? el.textContent : el.value || '') + text : text);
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
    if (!['up', 'down', 'top', 'bottom'].includes(dir)) return { ok: false, error: 'invalid_direction' };
    const amount = Math.max(0.1, Math.min(10, Number(args?.amount) || 1));
    const canScroll = el => shown(el) && el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY);
    const panes = [...document.querySelectorAll('body *')].filter(canScroll);
    let pane = null;
    if (args?.target) {
      let bestScore = 39;
      for (const candidate of panes) {
        const match = score(labelOf(candidate) || candidate.id, args.target);
        if (match > bestScore) { pane = candidate; bestScore = match; }
      }
      if (!pane) return { ok: false, error: 'scroll_target_not_found' };
    } else {
      for (let el = document.activeElement; el && el !== document.body; el = el.parentElement) {
        if (canScroll(el)) { pane = el; break; }
      }
      const root = document.scrollingElement || document.documentElement;
      if (!pane && root.scrollHeight > innerHeight + 4) pane = root;
      if (!pane) pane = panes.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0] || root;
    }
    const height = pane === document.scrollingElement ? innerHeight : pane.clientHeight;
    const top = dir === 'top' ? 0 : dir === 'bottom' ? pane.scrollHeight :
      pane.scrollTop + (dir === 'up' ? -1 : 1) * height * .8 * amount;
    pane.scrollTo({ top, behavior: 'smooth' });
    return { ok: true, scrolled: dir, container: labelOf(pane) || pane.id || 'page' };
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

  /* Structured form controls: stable handles, state, question context and
     explicit verified actions. Used without requiring a vision model. */
  const formIds = new WeakMap();
  const formDocumentId = crypto.randomUUID();
  const formHandles = new Map();
  const scrollHandles = new Map();
  let formSequence = 0;
  function formRoots() {
    const roots = [];
    function visit(root) {
      roots.push(root);
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) visit(el.shadowRoot);
      }
    }
    visit(document);
    return roots;
  }
  const FORM_CONTROLS = 'input:not([type="hidden"]), textarea, select, button, [contenteditable="true"], [contenteditable=""], [role="textbox"], [role="combobox"], [role="listbox"], [role="checkbox"], [role="radio"], [role="switch"], [role="option"], [role="button"]';
  const formShown = el => shown(el) || (el.labels && [...el.labels].some(shown));
  const visualControl = el => shown(el) ? el : [...(el.labels || [])].find(shown) || el;
  function visibleRect(el) {
    const r = el.getBoundingClientRect();
    let left = Math.max(0, r.left), top = Math.max(0, r.top), right = Math.min(innerWidth, r.right), bottom = Math.min(innerHeight, r.bottom);
    for (let p = el.parentElement; p; p = p.parentElement) {
      const style = getComputedStyle(p), box = p.getBoundingClientRect();
      if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) { left = Math.max(left, box.left); right = Math.min(right, box.right); }
      if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) { top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom); }
    }
    // Same-origin frame controls also need to be visible in the parent page.
    // Keep coordinates local to the frame, where its elementFromPoint runs.
    let view = window, dx = 0, dy = 0;
    try {
      while (view.frameElement) {
        const box = view.frameElement.getBoundingClientRect();
        dx += box.left + view.frameElement.clientLeft; dy += box.top + view.frameElement.clientTop;
        view = view.parent;
        left = Math.max(left, -dx); right = Math.min(right, view.innerWidth - dx);
        top = Math.max(top, -dy); bottom = Math.min(bottom, view.innerHeight - dy);
      }
    } catch { /* Cross-origin frames keep their own viewport coordinates. */ }
    return { x: left, y: top, w: Math.max(0, right - left), h: Math.max(0, bottom - top) };
  }
  const inViewport = el => { const r = visibleRect(visualControl(el)); return formShown(el) && r.w > 1 && r.h > 1; };
  function scrollTarget(el) {
    let id = formIds.get(el);
    if (!id) { id = `scroll-${formDocumentId}-${++formSequence}`; formIds.set(el, id); }
    scrollHandles.set(id, el);
    return { id, label: el === document.scrollingElement ? 'Page' : labelOf(el) || el.id || 'Scrollable questions',
      page: el === document.scrollingElement, viewportHeight: innerHeight,
      bounds: { x: el.getBoundingClientRect().left, y: el.getBoundingClientRect().top, w: el.clientWidth, h: el.clientHeight },
      top: el.scrollTop, height: el.clientHeight, total: el.scrollHeight,
      canScrollUp: el.scrollTop > 1, canScrollDown: el.scrollTop + el.clientHeight < el.scrollHeight - 2 };
  }
  function formScrollTargets(roots) {
    for (const [id, el] of scrollHandles) if (!el.isConnected) scrollHandles.delete(id);
    const panes = roots.flatMap(root => [...root.querySelectorAll('*')]).filter(el =>
      el !== document.scrollingElement && inViewport(el) && el.clientHeight > 40 && el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY));
    // Nested panels first: finish the question panel before moving the page.
    const root = document.scrollingElement;
    if (root && root.scrollHeight > root.clientHeight + 4) panes.push(root);
    return [...new Set(panes)].slice(0, 30).map(scrollTarget);
  }
  function formControl(el) {
    let id = formIds.get(el);
    if (!id) { id = `form-${formDocumentId}-${++formSequence}`; formIds.set(el, id); }
    formHandles.set(id, el);
    const type = el.type || el.getAttribute('role') || el.tagName.toLowerCase();
    const group = el.closest('fieldset, [role="radiogroup"], [role="group"], .question, [data-question]');
    const heading = group?.querySelector('legend, [role="heading"], h1, h2, h3, h4, label');
    const row = el.closest('[role="row"]');
    const rowHeader = row?.querySelector('[role="rowheader"]');
    const contextStr = (rowHeader?.textContent ? rowHeader.textContent + ' - ' : '') + (heading?.textContent || group?.getAttribute('aria-label') || el.parentElement?.innerText || '');
    const context = clean(contextStr).slice(0, 700);
    const value = el.type === 'password' ? undefined : el.isContentEditable ? el.textContent : el.value;
    const checked = ['checkbox', 'radio', 'switch'].includes(type) ? (typeof el.checked === 'boolean' ? el.checked : el.getAttribute('aria-checked') === 'true') : undefined;
    const rect = visualControl(el).getBoundingClientRect();
    return { id, type, label: labelOf(el), context, value, checked, visible: inViewport(el), coordinateSpace: 'viewport-css',
      bounds: { x: rect.left, y: rect.top, w: rect.width, h: rect.height },
      disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true',
      readOnly: !!el.readOnly, required: !!el.required || el.getAttribute('aria-required') === 'true',
      ...(type === 'file' ? { accept: el.accept, multiple: el.multiple, files: [...el.files].map(file => ({ name: file.name, size: file.size, type: file.type })) } : {}),
      selected: el.getAttribute('aria-selected') === 'true',
      options: el.tagName === 'SELECT' ? [...el.options].map(o => ({ label: clean(o.textContent), value: o.value, selected: o.selected, disabled: o.disabled })) : (['listbox', 'combobox'].includes(type) ? [...el.querySelectorAll('[role="option"]')].map(o => ({ label: clean(o.textContent || o.getAttribute('data-value')), value: o.getAttribute('data-value') || clean(o.textContent), selected: o.getAttribute('aria-selected') === 'true', disabled: o.getAttribute('aria-disabled') === 'true' })) : undefined) };
  }
  function form_snapshot(args = {}) {
    // Drop detached handles while retaining IDs for controls that still exist.
    for (const [id, el] of formHandles) if (!el.isConnected) formHandles.delete(id);
    const roots = formRoots();
    const allControls = [...new Set(roots.flatMap(root => [...root.querySelectorAll(FORM_CONTROLS)]))]
      .filter(formShown).slice(0, 2000).map(formControl);
    const viewportOnly = args.viewportOnly !== false;
    const controls = (viewportOnly ? allControls.filter(c => c.visible) : allControls).slice(0, 250);
    const visibleText = roots.flatMap(root => [...root.querySelectorAll('h1,h2,h3,h4,p,legend,label,[role="heading"],[data-question],.question')])
      .filter(el => inViewport(el) && !el.closest('[data-sakhi-target]')).map(el => clean(el.innerText || el.textContent)).join('\n');
    let frameOffset = { x: 0, y: 0 };
    try {
      let view = window;
      while (view !== view.top) {
        const frame = view.frameElement;
        if (!frame) { frameOffset = null; break; }
        const rect = frame.getBoundingClientRect();
        frameOffset.x += rect.left + frame.clientLeft; frameOffset.y += rect.top + frame.clientTop;
        view = view.parent;
      }
    } catch { frameOffset = null; }
    return { ok: true, url: location.href, title: document.title, documentId: formDocumentId, frameOffset, controls,
      allControls, scrollTargets: formScrollTargets(roots), viewport: { x: 0, y: 0, w: innerWidth, h: innerHeight },
      focusedControl: allControls.find(c => formHandles.get(c.id) === document.activeElement),
      validationErrors: allControls.flatMap(c => {
        const el = formHandles.get(c.id);
        return el?.getAttribute('aria-invalid') === 'true' || el?.validity && !el.validity.valid && el.value
          ? [{ id: c.id, message: el.validationMessage || `Invalid value in ${c.label}` }] : [];
      }),
      pending: roots.some(root => [...root.querySelectorAll('[aria-busy="true"],[role="progressbar"]')].some(inViewport)),
      text: visibleText.slice(0, 18000),
      inaccessibleFrames: [...document.querySelectorAll('iframe')].filter(frame => { try { return !frame.contentDocument; } catch { return true; } }).length };
  }
  async function settleForm(args, position) {
    // Fast pages continue after a quiet rendering interval. Lazy pages get
    // a bounded wait, and cancellation remains responsive throughout.
    let changed = performance.now(), last = position();
    const observer = new MutationObserver(() => { changed = performance.now(); });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    const deadline = performance.now() + 3000;
    try {
      while (performance.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 32));
        checkCancelled(args);
        const next = position();
        if (next !== last) { last = next; changed = performance.now(); }
        const busy = [...document.querySelectorAll('[aria-busy="true"],[role="progressbar"]')].some(inViewport);
        if (!busy && performance.now() - changed >= 64) break;
      }
    } finally { observer.disconnect(); }
  }
  async function form_scroll(args) {
    checkCancelled(args);
    const el = scrollHandles.get(String(args.id));
    if (!el?.isConnected) return { ok: false, error: 'stale_scroll_target' };
    const direction = args.direction || 'down';
    if (!['up', 'down', 'top', 'reveal'].includes(direction)) return { ok: false, error: 'invalid_direction' };
    if (direction === 'reveal') {
      const before = el.getBoundingClientRect();
      el.scrollIntoView({ behavior: 'instant', block: 'start', inline: 'nearest' });
      await settleForm(args, () => `${el.getBoundingClientRect().top}:${el.getBoundingClientRect().left}`);
      const after = el.getBoundingClientRect();
      return { ok: true, verified: Math.abs(after.top - before.top) > 1 || Math.abs(after.left - before.left) > 1, target: scrollTarget(el) };
    }
    const before = el.scrollTop;
    const amount = Math.max(0.25, Math.min(1, Number(args.amount) || 0.75));
    const top = direction === 'top' ? 0 : before + (direction === 'up' ? -1 : 1) * el.clientHeight * amount;
    el.scrollTo({ top, behavior: 'instant' });
    await settleForm(args, () => `${el.scrollTop}:${el.scrollHeight}:${el.clientHeight}`);
    return { ok: true, verified: Math.abs(el.scrollTop - before) > 1, moved: Math.abs(el.scrollTop - before) > 1,
      before, after: el.scrollTop, target: scrollTarget(el) };
  }
  let targetTimer;
  function showFormTarget(rect) {
    document.querySelector('[data-sakhi-target]')?.remove();
    clearTimeout(targetTimer);
    const mark = document.createElement('div');
    mark.setAttribute('data-sakhi-target', ''); mark.setAttribute('aria-hidden', 'true');
    mark.style.cssText = `position:fixed;pointer-events:none;z-index:2147483647;left:${rect.x - 4}px;top:${rect.y - 4}px;width:${rect.w + 8}px;height:${rect.h + 8}px;border:2px solid #8273ff;border-radius:8px;box-shadow:0 0 0 2px #ffffffb0,0 0 18px #7567ffa0;box-sizing:border-box;`;
    const dot = document.createElement('i');
    dot.style.cssText = 'position:absolute;left:50%;top:50%;width:8px;height:8px;border-radius:50%;background:#7567ff;box-shadow:0 0 0 3px white;transform:translate(-50%,-50%);';
    mark.append(dot); document.documentElement.append(mark);
    targetTimer = setTimeout(() => mark.remove(), 700);
  }
  async function form_act(args) {
    checkCancelled(args);
    const el = formHandles.get(String(args.id));
    if (!el?.isConnected || !formShown(el)) return { ok: false, error: 'stale_control' };
    if (el.disabled || el.readOnly || el.getAttribute('aria-disabled') === 'true') return { ok: false, error: 'control_disabled' };
    const before = formControl(el);
    if (args.expected && (before.type !== args.expected.type || before.label !== args.expected.label)) return { ok: false, error: 'control_changed' };
    const visual = visualControl(el);
    const visible = visibleRect(visual), full = visual.getBoundingClientRect();
    if (visible.w < full.width - 1 || visible.h < full.height - 1) {
      visual.scrollIntoView({ behavior: 'instant', block: 'nearest', inline: 'nearest' });
      await settleForm(args, () => `${visual.getBoundingClientRect().top}:${visual.getBoundingClientRect().left}`);
    }
    checkCancelled(args);
    const bounds = visibleRect(visual);
    const point = { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 };
    const hit = (visual.getRootNode().elementFromPoint?.(point.x, point.y) || document.elementFromPoint(point.x, point.y));
    if (bounds.w < 1 || bounds.h < 1 || !(hit === el || el.contains(hit) || hit === visual || visual.contains(hit))) return { ok: false, error: 'control_obscured', point, bounds };
    try {
      let view = window, x = point.x, y = point.y;
      while (view.frameElement) {
        const frame = view.frameElement, box = frame.getBoundingClientRect();
        x += box.left + frame.clientLeft; y += box.top + frame.clientTop;
        const parentHit = view.parent.document.elementFromPoint(x, y);
        if (parentHit !== frame) return { ok: false, error: 'control_obscured', point, bounds };
        view = view.parent;
      }
    } catch { /* The local DOM target is still checked in cross-origin frames. */ }
    showFormTarget(bounds);
    const kind = args.action;
    if (kind === 'upload') {
      if (before.type !== 'file' || !Array.isArray(args.files) || !args.files.length || args.files.length > 8 || (!el.multiple && args.files.length > 1)) return { ok: false, error: 'invalid_file_attachment' };
      const transfer = new DataTransfer();
      let total = 0;
      for (const item of args.files) {
        if (typeof item.name !== 'string' || typeof item.base64 !== 'string') return { ok: false, error: 'invalid_file_attachment' };
        const bytes = Uint8Array.from(atob(item.base64), c => c.charCodeAt(0));
        if ((total += bytes.length) > 8 * 1024 * 1024) return { ok: false, error: 'attachment_too_large' };
        const file = new File([bytes], item.name, { type: item.type || 'application/octet-stream' });
        const accepted = el.accept.split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
        if (accepted.length && !accepted.some(t => t.startsWith('.') ? file.name.toLowerCase().endsWith(t) : t.endsWith('/*') ? file.type.startsWith(t.slice(0, -1)) : file.type === t)) return { ok: false, error: 'file_type_not_accepted' };
        transfer.items.add(file);
      }
      el.files = transfer.files;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (kind === 'fill') {
      if (['password', 'file', 'checkbox', 'radio', 'submit', 'button', 'reset', 'select-one', 'select-multiple'].includes(before.type)) return { ok: false, error: 'not_text_input' };
      setValue(el, String(args.value ?? ''));
    } else if (kind === 'select') {
      if (el.tagName !== 'SELECT' && before.type !== 'listbox' && before.type !== 'combobox') return { ok: false, error: 'not_native_select' };
      const values = Array.isArray(args.value) ? args.value : [args.value];
      if (el.tagName === 'SELECT') {
        const options = values.map(value => [...el.options].filter(o => !o.disabled && (o.value === String(value) || clean(o.textContent) === clean(value))));
        if (options.some(matches => matches.length !== 1) || (!el.multiple && options.length !== 1)) return { ok: false, error: 'ambiguous_or_missing_option' };
        const chosen = new Set(options.map(matches => matches[0]));
        for (const option of el.options) option.selected = chosen.has(option);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        el.click();
        await new Promise(resolve => setTimeout(resolve, 300));
        let clicked = false;
        const options = [...document.querySelectorAll('[role="option"]')].filter(shown);
        for (const value of values) {
          const opt = options.find(o => clean(o.textContent) === clean(value) || o.getAttribute('data-value') === String(value));
          if (opt && opt.getAttribute('aria-disabled') !== 'true') {
            opt.click();
            clicked = true;
            await new Promise(resolve => setTimeout(resolve, 100));
          }
        }
        if (!clicked) {
           document.body.click();
           return { ok: false, error: 'ambiguous_or_missing_option' };
        }
      }
    } else if (kind === 'check') {
      if (!['checkbox', 'radio', 'switch'].includes(before.type) || typeof args.checked !== 'boolean') return { ok: false, error: 'not_checkable' };
      if (before.type === 'radio' && !args.checked) return { ok: false, error: 'radio_cannot_uncheck' };
      if (before.checked !== args.checked) el.click();
    } else if (kind === 'click') {
      if (el.type === 'submit' || el.type === 'reset' || (el.tagName === 'BUTTON' && (el.type || 'submit') === 'submit')) {
        const navigation = /^(?:next|continue|back|previous|review|save draft)(?:\s+(?:section|page|step))?$/i.test(labelOf(el));
        if (!args.allowSubmit && !navigation) return { ok: false, error: 'submission_not_requested' };
      }
      el.click();
    } else return { ok: false, error: 'unsupported_form_action' };
    await new Promise(resolve => setTimeout(resolve, 80));
    const after = el.isConnected ? formControl(el) : null;
    let verified = false;
    if (kind === 'upload') verified = !!after?.files && after.files.length === args.files.length && args.files.every(file => after.files.some(actual => actual.name === file.name && actual.size === Math.floor(file.base64.replace(/=+$/, '').length * 3 / 4)));
    else if (kind === 'fill') verified = !!after && String(after.value ?? '') === String(args.value ?? '');
    else if (kind === 'check') verified = !!after && after.checked === args.checked;
    else if (kind === 'select') {
      const actual = after?.options?.filter(o => o.selected) || [];
      const wanted = Array.isArray(args.value) ? args.value : [args.value];
      verified = actual.length === wanted.length && wanted.every(v => actual.some(o => o.value === String(v) || o.label === clean(v)));
    } else verified = !!after && after.selected || !el.isConnected || before.checked !== after?.checked || before.value !== after?.value;
    return { ok: kind === 'click' || verified, verified, before, after, point, bounds,
      error: kind !== 'click' && !verified ? 'value_did_not_stick' : undefined,
      observation: kind === 'click' && !verified ? 'Click dispatched; inspect the next snapshot to verify its effect.' : undefined };
  }

  const OPS = { snapshot, form_snapshot, form_scroll, form_act, click, type, search, scroll, media, read };

  globalThis.__sakhiPage = {
    version: VERSION,
    cancel(id) { cancelled.add(id); if (cancelled.size > 200) cancelled.delete(cancelled.values().next().value); },
    run(op, args) {
      const fn = OPS[op];
      if (!fn) return { ok: false, error: `unknown_op:${op}` };
      try {
        checkCancelled(args);
        const finish = r => ({ ...r, url: r.url || location.href, title: r.title || document.title });
        const fail = e => ({ ok: false, error: String((e && e.message) || e) });
        const r = fn(args || {});
        return r && typeof r.then === 'function' ? r.then(finish, fail) : finish(r);
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) };
      }
    },
  };
})();
