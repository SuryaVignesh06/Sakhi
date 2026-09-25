import { getKey } from '../security/keystore.js';
import { screenAgent } from './agent.js';

/**
 * Looking at the screen.
 *
 * The fallback for everything the browser helper cannot reach: a native app,
 * a browser without the helper, a dialog. A screenshot goes to a vision model
 * with one question — where is this thing, or what is on the screen — and the
 * answer comes back as a point on the primary monitor, normalised 0..1, which
 * is exactly what the DPI-safe clicker in agent.ts takes.
 *
 * Gemini first: it is trained to point (it answers `[y, x]` on a 0–1000 grid)
 * and is fast. OpenAI is used to describe a screen when Gemini has no key; it
 * is not trusted to point.
 */

const GEMINI_MODEL = process.env.SAKHI_VISION_MODEL ?? 'gemini-2.5-flash';

export function visionAvailable(): boolean {
  return Boolean(getKey('gemini') || getKey('openai'));
}

async function grab(): Promise<string> {
  const f = await screenAgent.frame(1280, 72);
  return f.b64;
}

async function askGemini(prompt: string, b64: string, json: boolean, signal?: AbortSignal): Promise<string | null> {
  const key = getKey('gemini');
  if (!key) return null;
  const r = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(key)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ inline_data: { mime_type: 'image/jpeg', data: b64 } }, { text: prompt }] }],
        generationConfig: {
          temperature: 0,
          ...(json ? { responseMimeType: 'application/json' } : {}),
          thinkingConfig: { thinkingBudget: 0 },
        },
      }),
      signal: signal ?? AbortSignal.timeout(25_000),
    },
  );
  if (!r.ok) throw new Error(`Gemini vision ${r.status}: ${(await r.text()).slice(0, 160)}`);
  const j: any = await r.json();
  return (j.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? '').join('').trim() || null;
}

async function askOpenAI(prompt: string, b64: string, json: boolean, signal?: AbortSignal): Promise<string | null> {
  const key = getKey('openai');
  if (!key) return null;
  const r = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: process.env.SAKHI_OPENAI_VISION_MODEL ?? 'gpt-4.1-mini',
      temperature: 0,
      ...(json ? { response_format: { type: 'json_object' } } : {}),
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } },
        ],
      }],
    }),
    signal: signal ?? AbortSignal.timeout(25_000),
  });
  if (!r.ok) throw new Error(`OpenAI vision ${r.status}`);
  const j: any = await r.json();
  return String(j.choices?.[0]?.message?.content ?? '').trim() || null;
}

function firstJson(text: string): any {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

/** Where on the screen `target` is, as a 0..1 point on the primary monitor. */
export async function locateOnScreen(
  target: string,
  signal?: AbortSignal,
): Promise<{ nx: number; ny: number; label: string } | null> {
  if (!getKey('gemini')) return null;
  const b64 = await grab();
  const prompt =
    `This is a screenshot of a computer screen. Find: ${target}.\n` +
    'Reply with JSON only: {"found": true, "point": [y, x], "label": "its visible text, or a few words saying what it is"}. ' +
    '"point" is the centre of that element, y and x each normalised to 0-1000 over the whole image. ' +
    'Ignore adverts. If it is not on the screen, reply {"found": false}.';
  const text = await askGemini(prompt, b64, true, signal);
  const j = text ? firstJson(text) : null;
  if (!j?.found || !Array.isArray(j.point) || j.point.length < 2) return null;
  const [y, x] = j.point.map(Number);
  if (![x, y].every((v) => Number.isFinite(v) && v >= 0 && v <= 1000)) return null;
  return { nx: x / 1000, ny: y / 1000, label: String(j.label ?? target).slice(0, 120) };
}

/** A few sentences about what is on the screen, optionally answering a question. */
export async function describeScreen(question?: string, signal?: AbortSignal): Promise<string | null> {
  if (!visionAvailable()) return null;
  const b64 = await grab();
  const prompt =
    'Describe what is on this computer screen for someone who cannot see it, in 2 to 4 short sentences: ' +
    'the app in front, the page or document, and the main things visible — for a list of videos or results, ' +
    'name the first three in order. Plain text, no markdown.' +
    (question ? `\nThen answer this: ${question}` : '');
  try {
    const g = await askGemini(prompt, b64, false, signal);
    if (g) return g;
  } catch { /* try the next */ }
  return await askOpenAI(prompt, b64, false, signal).catch(() => null);
}
