import fs from 'node:fs';
import path from 'node:path';

/**
 * "Can you open Spotify and play my Feel playlist?" — what to play, where.
 *
 * Voice requests arrive wrapped in politeness ("can you", "hey Sakhi",
 * "please") that the older rules read as a QUESTION, so the request skipped
 * the fast path and went to a model that searched Spotify for the whole
 * sentence. This pulls out the three things that matter — the app, the kind of
 * thing (playlist, song, album, artist) and its name — before anything runs.
 */

export type MusicKind = 'playlist' | 'track' | 'album' | 'artist' | 'any';
export interface MusicRequest {
  app: 'spotify' | 'youtube' | null;
  kind: MusicKind;
  /** The name as said: "feel", "perfect by ed sheeran". */
  query: string;
  /** "my" / "our" — the user's own playlist or library. */
  mine: boolean;
  /** Describes rather than names ("some rage song from the DC movie"). */
  vague: boolean;
  said: string;
}

/** Courtesy and address in front of a request; never part of it. */
const LEAD = /^(?:(?:hey|hi|ok(?:ay)?|so|now|just|please|kindly|sakhi|can\s+you|could\s+you|would\s+you|will\s+you|can\s+u|could\s+u|i\s+want\s+you\s+to|i(?:'d|\s+would)\s+like\s+you\s+to|i\s+want\s+to|i\s+wanna|let(?:'s|\s+us)|go\s+ahead\s+and|quickly)[\s,]+)+/i;
const TAIL = /[\s,]*(?:please|for\s+me|right\s+now|now|thanks|thank\s+you)?[\s.?!]*$/i;

export function stripCourtesy(text: string): string {
  return text.trim().replace(LEAD, '').replace(TAIL, '').trim();
}

const PLAY = /\b(?:play|put\s+on|listen\s+to|stream|start)\b/i;
const NOT_MUSIC = /\bplay(?:ing)?\s+(?:a\s+|the\s+)?(?:game|games|chess|cards|with|around|it\s+safe|along)\b/i;

export function parseMusic(raw: string): MusicRequest | null {
  const t = stripCourtesy(raw);
  if (!t || t.length > 200 || !PLAY.test(t) || NOT_MUSIC.test(t)) return null;
  /* A question about music is not a request to play it. */
  if (/^(?:what|who|which|why|how|when|where|is|are|does|do|did)\b/i.test(t)) return null;

  /* Something to watch is YouTube's, not Spotify's. */
  const watch = /\b(?:video|trailer|teaser|clip|episode|scene|live\s+stream)\b/i.test(t);
  const app: MusicRequest['app'] = watch ? 'youtube' : /\bspotify\b/i.test(t) ? 'spotify' : /\b(?:youtube|yt|you\s+tube)\b/i.test(t) ? 'youtube' : null;

  let q = t
    .replace(/\b(?:open|launch|start|go\s+to|run)\s+(?:the\s+|my\s+)?(?:spotify|youtube|yt|you\s+tube)(?:\s+app)?\b/gi, ' ')
    .replace(/\b(?:on|in|from|using|via|with)\s+(?:the\s+)?(?:spotify|youtube|yt|you\s+tube)(?:\s+app)?\b/gi, ' ')
    .replace(/^\W*(?:and\s+(?:then\s+)?|then\s+)/i, ' ')
    .replace(/\b(?:and\s+then|and|then)\s+(?=play|put|listen|stream|start)/gi, ' ');
  /* The LAST verb: a garbled "play open spot fan play three" still ends on what was wanted. */
  const verbs = [...q.matchAll(/\b(?:play|put\s+on|listen\s+to|stream)\b/gi)];
  const verb = verbs[verbs.length - 1];
  if (verb) q = q.slice((verb.index ?? 0) + verb[0].length);
  q = q.replace(/[.?!,]+/g, ' ').replace(/\s+/g, ' ').trim();

  let kind: MusicKind = 'any';
  const mine = /\b(?:my|our)\b/i.test(q);
  q = q.replace(/^(?:me\s+)?(?:the|a|an|some|my|our|that|this)\s+/i, '').replace(/^(?:me\s+)?(?:the|a|an|some|my|our)\s+/i, '');
  const KIND: [RegExp, MusicKind][] = [
    [/\bplaylists?\b/i, 'playlist'], [/\balbums?\b/i, 'album'], [/\b(?:artist|singer)\b/i, 'artist'],
    [/\b(?:songs?|tracks?|music)\b/i, 'track'],
  ];
  for (const [re, k] of KIND) {
    if (re.test(q)) { kind = k; break; }
  }
  /* "feel playlist", "playlist called feel", "the song perfect" → the name. */
  const name = q
    .replace(/\b(?:playlist|album|song|track)\s+(?:called|named|titled)\s+/i, '')
    .replace(/^(?:playlist|album|song|track|music)\s+/i, '')
    .replace(/\s+(?:playlist|album)s?$/i, '')
    .replace(/^(?:my|our|the)\s+/i, '')
    .trim();
  const vague = /\b(?:from|movie|film|latest|new|old|some|any|that|by|of|sung|featuring|ft|soundtrack|bgm|mood|vibe|like)\b/i.test(name) || /\bsongs?\b/i.test(name);
  if (name.length < 2) return null;
  return { app, kind, query: name, mine, vague, said: t };
}

/* ─── What Spotify names the user has seen ────────────────────────────
   Names read off the Spotify window (playlists, liked items) are kept, so a
   misheard "field playlist" can be matched to the "Feel" playlist next time,
   and so speech recognition can be told to expect these words. */
const CACHE = () => path.resolve(process.cwd(), '.data', 'spotify-names.json');
let names: string[] | null = null;

export function knownSpotifyNames(): string[] {
  if (names) return names;
  try { names = JSON.parse(fs.readFileSync(CACHE(), 'utf8')); } catch { names = []; }
  return names!;
}

export function rememberSpotifyNames(found: string[]): void {
  const cur = new Set(knownSpotifyNames());
  let added = 0;
  for (const n of found) {
    const v = n.trim();
    if (v.length >= 2 && v.length <= 60 && !cur.has(v)) { cur.add(v); added++; }
  }
  if (!added) return;
  names = [...cur].slice(-400);
  try {
    fs.mkdirSync(path.dirname(CACHE()), { recursive: true });
    fs.writeFileSync(CACHE(), JSON.stringify(names));
  } catch { /* best effort */ }
}

/** 0..1 — how alike two names sound written down (edit distance, prefix-weighted). */
export function similarity(a: string, b: string): number {
  const x = a.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
  const y = b.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
  if (!x || !y) return 0;
  if (x === y) return 1;
  const d: number[] = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= y.length; j++) {
      const tmp = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (x[i - 1] === y[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  const s = 1 - d[y.length] / Math.max(x.length, y.length);
  return x[0] === y[0] ? Math.min(1, s + 0.1) : s;
}

/** The known name a heard one most likely meant ("field" → "Feel"), if any is close. */
export function closestKnown(heard: string, min = 0.55): string | null {
  let best: string | null = null;
  let score = min;
  for (const n of knownSpotifyNames()) {
    const s = similarity(heard, n);
    if (s > score) { score = s; best = n; }
  }
  return best;
}
