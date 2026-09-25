import { browserBridge } from '../browser/bridge.js';
import { openBrowserPage } from '../tools/browser.js';
import { foregroundWindow } from './os.js';

/**
 * What the desktop is doing, in the few words a follow-up needs.
 *
 * "Open YouTube" and then "open the first video" are one conversation to the
 * person and two unrelated sentences to a planner that forgets. This module is
 * the memory in between: the last few desktop actions and how they ended, the
 * browser profile that was just chosen (so it is not asked again a minute
 * later), and the page that is in front right now — as reported by the
 * browser helper, or Sakhi's own browser, or failing both the page last
 * opened.
 *
 * In process and short-lived on purpose: it describes the screen as it is
 * now, and a restart is a new screen.
 */

export interface DesktopEvent {
  action: string;
  params: Record<string, unknown>;
  ok: boolean;
  summary: string;
  url?: string;
  at: number;
}

const events: DesktopEvent[] = [];
let profile: { id: string; at: number } | null = null;
let lastUrl: { url: string; at: number } | null = null;

const PROFILE_TTL = 30 * 60_000;
const URL_TTL = 20 * 60_000;

export function recordDesktop(
  action: string,
  params: Record<string, unknown>,
  outcome: { ok: boolean; summary: string; data?: Record<string, unknown> },
): void {
  const data = outcome.data ?? {};
  const url = [data.url, data.fallbackUrl, params.url].find((u): u is string => typeof u === 'string' && /^https?:/i.test(u));
  events.unshift({ action, params, ok: outcome.ok, summary: outcome.summary, url, at: Date.now() });
  events.length = Math.min(events.length, 12);
  if (outcome.ok && typeof params.profile === 'string' && params.profile) profile = { id: params.profile, at: Date.now() };
  if (outcome.ok && url) lastUrl = { url, at: Date.now() };
}

/** The browser profile chosen in this session, if recent enough to assume again. */
export function rememberedProfile(): string | null {
  return profile && Date.now() - profile.at < PROFILE_TTL ? profile.id : null;
}

export function recentDesktop(n = 5): DesktopEvent[] {
  return events.slice(0, n);
}

/** The host of a page opened in the last few seconds — still loading, probably. */
export function justOpenedHost(withinMs = 20_000): string | null {
  const e = events.find((x) => x.ok && x.url && Date.now() - x.at < withinMs);
  if (!e?.url) return null;
  try { return new URL(e.url).hostname.replace(/^www\./, ''); } catch { return null; }
}

export interface CurrentPage {
  url: string;
  title?: string;
  browser?: string;
  via: 'helper' | 'sakhi-browser' | 'remembered';
}

/** The web page in front: the helper's report, else Sakhi's browser, else the page last opened. */
export function currentPage(): CurrentPage | null {
  const t = browserBridge.activeTab();
  if (t?.url && /^https?:/i.test(t.url)) return { url: t.url, title: t.title, browser: t.browser, via: 'helper' };
  const p = openBrowserPage();
  if (p) {
    const url = p.url();
    if (/^https?:/i.test(url)) return { url, via: 'sakhi-browser' };
  }
  if (lastUrl && Date.now() - lastUrl.at < URL_TTL) return { url: lastUrl.url, via: 'remembered' };
  return null;
}

/** `youtube.com`, `google.com`… for the page in front, or null. */
export function currentSite(): string | null {
  const page = currentPage();
  if (!page) return null;
  try { return new URL(page.url).hostname.replace(/^(www|m)\./, ''); } catch { return null; }
}

/** The YouTube search on screen, if the page in front is one. */
export function youtubeQueryOnScreen(): string | null {
  const page = currentPage();
  if (!page) return null;
  try {
    const u = new URL(page.url);
    if (!/youtube\.com$/.test(u.hostname)) return null;
    return u.searchParams.get('search_query');
  } catch { return null; }
}

let fg: { at: number; title: string | null } | null = null;
async function focusedWindow(): Promise<string | null> {
  if (fg && Date.now() - fg.at < 3_000) return fg.title;
  const title = await foregroundWindow().catch(() => null);
  fg = { at: Date.now(), title };
  return title;
}

function ago(at: number): string {
  const s = Math.round((Date.now() - at) / 1000);
  return s < 60 ? `${s}s ago` : `${Math.round(s / 60)} min ago`;
}

/** The screen, as a few lines for the planner's prompt. */
export async function screenSummary(): Promise<string> {
  const lines: string[] = [];
  const page = currentPage();
  if (page) {
    const where = page.via === 'helper' ? ` in ${page.browser ?? 'the browser'}` : page.via === 'sakhi-browser' ? " in Sakhi's browser" : ' (last opened)';
    lines.push(`Web page in front${where}: ${page.title ? `"${page.title}" — ` : ''}${page.url}`);
  }
  const win = await focusedWindow();
  if (win) lines.push(`Focused window: ${win}`);
  lines.push(
    browserBridge.connected()
      ? 'Browser helper: connected — page.* actions act directly on the page in front.'
      : 'Browser helper: not connected — page.* actions fall back to looking at the screen.',
  );
  const recent = recentDesktop(4);
  if (recent.length) {
    lines.push('Recent desktop actions, newest first:');
    for (const e of recent) {
      lines.push(`- ${e.action}${e.url ? ` (${e.url})` : ''} — ${e.ok ? 'done' : 'failed'}: ${e.summary} (${ago(e.at)})`);
    }
  }
  return lines.join('\n');
}
