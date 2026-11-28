// src/shared/lyrics.js — Real Synced & Plain Lyrics Engine via LRCLIB (Zero fake/placeholder lyrics)

const lyricsCache = new Map();

const TELUGU_VOWELS = {
  'అ': 'a', 'ఆ': 'aa', 'ఇ': 'i', 'ఈ': 'ee', 'ఉ': 'u', 'ఊ': 'oo',
  'ఋ': 'ru', 'ౠ': 'roo', 'ఎ': 'e', 'ఏ': 'e', 'ఐ': 'ai',
  'ఒ': 'o', 'ఓ': 'o', 'ఔ': 'au', 'ఀ': 'm', 'ం': 'm', 'ః': 'h', 'ఁ': 'n'
};
const TELUGU_MATRAS = {
  'ా': 'aa', 'ి': 'i', 'ీ': 'ee', 'ు': 'u', 'ూ': 'oo',
  'ృ': 'ru', 'ౄ': 'roo', 'ె': 'e', 'ే': 'e', 'ై': 'ai',
  'ొ': 'o', 'ో': 'o', 'ౌ': 'au', '్': ''
};
const TELUGU_CONS = {
  'క': 'k', 'ఖ': 'kh', 'గ': 'g', 'ఘ': 'gh', 'ఙ': 'ng',
  'చ': 'ch', 'ఛ': 'chh', 'జ': 'j', 'ఝ': 'jh', 'ఞ': 'ny',
  'ట': 't', 'ఠ': 'th', 'డ': 'd', 'ఢ': 'dh', 'ణ': 'n',
  'త': 'th', 'థ': 'th', 'ద': 'd', 'ధ': 'dh', 'న': 'n',
  'ప': 'p', 'ఫ': 'ph', 'బ': 'b', 'భ': 'bh', 'మ': 'm',
  'య': 'y', 'ర': 'r', 'ఱ': 'r', 'ల': 'l', 'ళ': 'l', 'ఴ': 'zh',
  'వ': 'v', 'శ': 'sh', 'ష': 'sh', 'స': 's', 'హ': 'h'
};
const DEVA_VOWELS = {
  'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo',
  'ऋ': 'ri', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au',
  'ं': 'n', 'ः': 'h', 'ँ': 'n', 'ॐ': 'om'
};
const DEVA_MATRAS = {
  'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo',
  'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', '्': '', '़': ''
};
const DEVA_CONS = {
  'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'ng',
  'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'ny',
  'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n',
  'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
  'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm',
  'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v', 'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h',
  'ड़': 'r', 'ढ़': 'rh'
};
const TAMIL_VOWELS = {
  'அ': 'a', 'ஆ': 'aa', 'இ': 'i', 'ஈ': 'ee', 'உ': 'u', 'ஊ': 'oo',
  'எ': 'e', 'ஏ': 'e', 'ஐ': 'ai', 'ஒ': 'o', 'ஓ': 'o', 'ஔ': 'au', 'ஃ': 'h', 'ம்': 'm'
};
const TAMIL_MATRAS = {
  'ா': 'aa', 'ி': 'i', 'ீ': 'ee', 'ு': 'u', 'ூ': 'oo',
  'ெ': 'e', 'ே': 'e', 'ை': 'ai', 'ொ': 'o', 'ோ': 'o', 'ௌ': 'au', '்': ''
};
const TAMIL_CONS = {
  'க': 'k', 'ங': 'ng', 'ச': 'ch', 'ஞ': 'ny', 'ட': 't', 'ண': 'n',
  'த': 'th', 'ந': 'n', 'ப': 'p', 'ம': 'm', 'ய': 'y', 'ர': 'r', 'ல': 'l',
  'வ': 'v', 'ழ': 'zh', 'ள': 'l', 'ற': 'r', 'ன': 'n', 'ஜ': 'j', 'ஷ': 'sh', 'ஸ': 's', 'ஹ': 'h'
};

function translitIndicWord(str, vowels, matras, cons, digitsBase) {
  let out = '';
  const chars = Array.from(str);
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const code = ch.charCodeAt(0);
    if (digitsBase && code >= digitsBase && code <= digitsBase + 9) {
      out += String(code - digitsBase);
      continue;
    }
    if (cons[ch]) {
      const next = chars[i + 1];
      if (next && Object.prototype.hasOwnProperty.call(matras, next)) {
        out += cons[ch] + matras[next];
        i++;
      } else {
        out += cons[ch] + 'a';
      }
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(matras, ch)) {
      out += matras[ch];
      continue;
    }
    if (vowels[ch]) {
      out += vowels[ch];
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * Ensures any lyric line (including Telugu, Hindi, or Tamil script) is displayed in clean readable English letters.
 */
export function toEnglishLyricText(input) {
  let text = String(input || '').trim();
  if (!text) return '';
  if (/[\u0C00-\u0C7F]/.test(text)) text = translitIndicWord(text, TELUGU_VOWELS, TELUGU_MATRAS, TELUGU_CONS, 0x0C66);
  if (/[\u0900-\u097F]/.test(text)) text = translitIndicWord(text, DEVA_VOWELS, DEVA_MATRAS, DEVA_CONS, 0x0966);
  if (/[\u0B80-\u0BFF]/.test(text)) text = translitIndicWord(text, TAMIL_VOWELS, TAMIL_MATRAS, TAMIL_CONS, 0x0BE6);
  // Strip any remaining non-ASCII combining/control noise except common punctuation & music note ♪
  return text.replace(/[^\x20-\x7E♪–—’‘“”•]/g, '').replace(/\s+/g, ' ').trim();
}

function hasLatinLetters(str) {
  return /[a-zA-Z]{2,}/.test(String(str || ''));
}

export function createLyricRow(el) {
  let lines = [];
  let idx = -1;

  const show = text => {
    const old = el.querySelector('.ly.on');
    const n = Object.assign(document.createElement('span'), { className: 'ly', textContent: text });
    el.append(n);
    requestAnimationFrame(() => {
      n.classList.add('on');
      if (old) {
        old.classList.remove('on');
        old.classList.add('out');
        setTimeout(() => old.remove(), 600);
      }
    });
  };

  return {
    set(l) {
      lines = Array.isArray(l) ? l : [];
      idx = -1;
      el.hidden = !lines.length;
    },
    tick(pos) {
      if (!lines.length) return;
      const k = findActiveLyricIndex(lines, pos);
      if (k !== idx) {
        idx = k;
        show(k >= 0 ? lines[k].s || '♪' : '');
      }
    },
    getLines() {
      return lines;
    },
    getCurrentIndex() {
      return idx;
    }
  };
}

export function findActiveLyricIndex(lines, pos) {
  if (!Array.isArray(lines) || !lines.length) return -1;
  const t = Number(pos || 0) + 0.15;
  let lo = 0, hi = lines.length - 1, k = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (lines[m].t <= t) {
      k = m;
      lo = m + 1;
    } else {
      hi = m - 1;
    }
  }
  return k >= 0 ? k : 0;
}

/**
 * Fetch real lyrics from LRCLIB. Never returns fabricated placeholder lyrics.
 */
export async function fetchLyrics({ title = '', artist = '', album = '', duration = 0, query = '' } = {}) {
  const cleanTitle = String(title || '').replace(/\s*\(.*?\)\s*/g, ' ').replace(/\s*\[.*?\]\s*/g, ' ').replace(/\s+/g, ' ').trim();
  const baseTitle = cleanTitle.replace(/\s*[–—-]\s*.+$/, '').trim();
  const cleanArtist = String(artist || '').split(',')[0].trim();
  const cacheKey = `${query}|${cleanTitle}|${cleanArtist}|${album}|${Math.round(duration || 0)}`;
  if (lyricsCache.has(cacheKey)) return lyricsCache.get(cacheKey);

  const tryDirect = async (tName) => {
    if (!tName || !cleanArtist) return null;
    try {
      const params = new URLSearchParams();
      params.set('artist_name', cleanArtist);
      params.set('track_name', tName);
      if (album) params.set('album_name', album);
      if (duration > 0) params.set('duration', String(Math.round(duration)));

      const res = await fetch(`https://lrclib.net/api/get?${params.toString()}`);
      if (res.ok) {
        const data = await res.json();
        const parsed = extractLrclibResult(data);
        if (parsed.found) return parsed;
      }
    } catch {}
    return null;
  };

  // 1. Direct LRCLIB lookup (full title, then base title if hyphenated suffix present)
  if (!query && cleanTitle && cleanArtist) {
    const direct = (await tryDirect(cleanTitle)) || (baseTitle && baseTitle !== cleanTitle ? await tryDirect(baseTitle) : null);
    if (direct) {
      lyricsCache.set(cacheKey, direct);
      return direct;
    }
  }

  // 2. Fallback LRCLIB search
  const queries = [];
  if (query) queries.push(query);
  else {
    if (cleanTitle || cleanArtist) queries.push([cleanTitle, cleanArtist].filter(Boolean).join(' '));
    if (baseTitle && baseTitle !== cleanTitle) queries.push([baseTitle, cleanArtist].filter(Boolean).join(' '));
  }
  for (const searchQuery of queries) {
    try {
      const res = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(searchQuery)}`);
      if (res.ok) {
        const list = await res.json();
        if (Array.isArray(list) && list.length > 0) {
          // Prefer synced lyrics closest in duration, and prefer English/Latin-script entries when available
          const withSynced = list.filter(x => x.syncedLyrics);
          const poolRaw = withSynced.length ? withSynced : list.filter(x => x.plainLyrics);
          const englishPool = poolRaw.filter(x => hasLatinLetters(x.syncedLyrics || x.plainLyrics));
          const pool = englishPool.length ? englishPool : poolRaw;
          if (pool.length) {
            pool.sort((a, b) => Math.abs((a.duration || 0) - (duration || 0)) - Math.abs((b.duration || 0) - (duration || 0)));
            const parsed = extractLrclibResult(pool[0]);
            if (parsed.found) {
              lyricsCache.set(cacheKey, parsed);
              return parsed;
            }
          }
        }
      }
    } catch {}
  }

  const empty = { found: false, synced: false, lines: [] };
  lyricsCache.set(cacheKey, empty);
  return empty;
}

function extractLrclibResult(data) {
  if (!data) return { found: false, synced: false, lines: [] };
  if (data.syncedLyrics) {
    const lines = parseLRC(data.syncedLyrics);
    if (lines.length) return { found: true, synced: true, lines };
  }
  if (data.plainLyrics) {
    const lines = String(data.plainLyrics)
      .split(/\r?\n/)
      .map(s => toEnglishLyricText(s))
      .filter(Boolean)
      .map((s, idx) => ({ t: idx * 4, s, unsynced: true }));
    if (lines.length) return { found: true, synced: false, lines };
  }
  return { found: false, synced: false, lines: [] };
}

export function parseLRC(lrcText) {
  const lines = [];
  const regex = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\](.*)/g;
  let match;
  while ((match = regex.exec(lrcText)) !== null) {
    const min = parseInt(match[1], 10);
    const sec = parseInt(match[2], 10);
    const ms = match[3] ? parseInt(match[3].padEnd(3, '0').slice(0, 3), 10) : 0;
    const t = min * 60 + sec + ms / 1000;
    const s = toEnglishLyricText(match[4]);
    if (s) lines.push({ t, s });
  }
  return lines.sort((a, b) => a.t - b.t);
}
