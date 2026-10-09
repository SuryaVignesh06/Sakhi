import words from './wake-word.json' with { type: 'json' };

/**
 * The name, and only the name.
 *
 * One list — wake-word.json — says how recognisers write "Sakhi". The server
 * uses it to spell the name right in every transcript (fixName); the desktop
 * wake word uses it to decide whether Sakhi was called (matchesWake). No other
 * module keeps its own list, so a spelling added there works everywhere.
 *
 * Pure: no Node imports, so the desktop bundle imports this file directly.
 */

interface WakeWords {
  name: string;
  accept: string[];
  acceptPhrases: string[];
  reject: string[];
  greetings: string[];
  maxWordsBeforeName: number;
  maxWordsWithoutGreeting: number;
}

const W = words as WakeWords;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const rejected = new Set(W.reject.map((r) => r.toLowerCase()));
const accepted = W.accept.map((a) => a.toLowerCase()).filter((a) => !rejected.has(a));
const phrases = W.acceptPhrases.map((p) => p.toLowerCase().trim().split(/\s+/).map(esc).join('\\s+'));

/** Every accepted spelling, longest first so "sakhee" wins over "sakhe". */
const alternatives = [...accepted.map(esc), ...phrases].sort((a, b) => b.length - a.length).join('|');
const NAME_FORMS = new RegExp(`\\b(?:${alternatives})\\b`, 'gi');
// Short local transcripts can fuse the greeting and name (observed: Heisaki).
// Whole-token matching preserves other names and ordinary words.
const JOINED_CALL = new RegExp(`\\b(${W.greetings.map(esc).sort((a, b) => b.length - a.length).join('|')})(?:${alternatives})\\b`, 'gi');

/** Maps every way the name comes back from a recogniser to "Sakhi". */
export function fixName(text: string): string {
  return text.replace(JOINED_CALL, `$1 ${W.name}`).replace(NAME_FORMS, W.name);
}

const tokens = (text: string) =>
  text.toLowerCase().replace(/[^a-z\s']/g, ' ').split(/\s+/).filter(Boolean);

/**
 * Was Sakhi called?
 *
 * The transcript must hold the name as its own word — not a longer word
 * ("Sakshi", "Sakura") and not a rejected name — AND it must be a call: the
 * name first, or right after a greeting ("hey Sakhi"), or said nearly on its
 * own. "I had sake with Saki yesterday" in a film does not wake her; "Sakhi"
 * and "hey Sakhi, open YouTube" do.
 */
export function matchesWake(transcript: string): boolean {
  const fixed = fixName(transcript);
  const t = tokens(fixed);
  const name = W.name.toLowerCase();
  const at = t.indexOf(name);
  if (at < 0) return false;
  const before = t.slice(0, at);
  if (before.some((w) => rejected.has(w))) return false;
  if (at === 0) return true;
  if (before.length <= W.maxWordsBeforeName + 1 && before.every((w) => W.greetings.includes(w))) return true;
  return t.length <= W.maxWordsWithoutGreeting;
}

/**
 * The request with the call taken off the front.
 *
 * "Hey Sakhi, open YouTube" → "open YouTube"; "Sakhi" alone → "". Said in one
 * breath, the call and the request arrive as one utterance, and the name must
 * not reach the planner as part of the instruction. Only a call near the start
 * is removed — "send this to Sakhi's folder" keeps every word.
 */
export function stripWake(transcript: string): string {
  const fixed = fixName(transcript);
  const m = new RegExp(`\\b${esc(W.name)}\\b`, 'i').exec(fixed);
  if (!m) return transcript.trim();
  const after = fixed.slice(m.index + m[0].length);
  if (/^['’]s\b/i.test(after)) return fixed.trim();
  if (tokens(fixed.slice(0, m.index)).length > W.maxWordsBeforeName + 2) return fixed.trim();
  return after.replace(/^[\s,.:;!?'’"-]+/, '').trim();
}

export const WAKE_WORDS = W;
