import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserBridge } from './bridge.js';
import { openBrowserPage } from '../tools/browser.js';
import { whileOnScreen } from '../remote/screenActivity.js';
import { randomUUID } from 'node:crypto';

/**
 * Acting on the web page in front.
 *
 * Two ways in, one vocabulary. When the Sakhi browser helper is connected,
 * ops run in the person's own Chrome through it. When Sakhi's own automated
 * browser has the page, the same driver (extensions/sakhi-youtube/page.js) is
 * evaluated there. Either way "click the first video" is decided by the same
 * code reading the same page.
 *
 * When neither is available this throws {@link NoPageDriver}, and the caller
 * falls back to looking at the screen.
 */

export type PageOp = 'snapshot' | 'form_capture' | 'form_snapshot' | 'form_scroll' | 'form_act' | 'click' | 'type' | 'search' | 'scroll' | 'media' | 'read' | 'back' | 'forward' | 'navigate';

export interface PageResult {
  ok?: boolean;
  error?: string;
  url?: string;
  title?: string;
  via?: 'helper' | 'sakhi-browser';
  [key: string]: unknown;
}

export class NoPageDriver extends Error {
  readonly code = 'no_driver';
  constructor() {
    super('No browser page Sakhi can work in is open.');
    this.name = 'NoPageDriver';
  }
}

let source: string | null = null;
function pageSource(): string {
  if (source) return source;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '../../../extensions/sakhi-youtube/page.js'),
    path.resolve(process.cwd(), '../extensions/sakhi-youtube/page.js'),
    path.resolve(process.cwd(), 'extensions/sakhi-youtube/page.js'),
  ];
  for (const c of candidates) {
    try { source = fs.readFileSync(c, 'utf8'); return source; } catch { /* next */ }
  }
  throw new Error('The page driver (extensions/sakhi-youtube/page.js) is missing.');
}

export function pageDriverAvailable(): 'helper' | 'sakhi-browser' | null {
  if (browserBridge.connected()) return 'helper';
  if (openBrowserPage()) return 'sakhi-browser';
  return null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits for the helper to report a tab on `host` — a page that was just opened. */
async function waitForHost(host: string, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const t = browserBridge.activeTab();
    try {
      if (t?.url && new URL(t.url).hostname.replace(/^www\./, '').endsWith(host) && !t.loading) return;
    } catch { /* not a URL yet */ }
    await sleep(250);
  }
}

export async function pageAct(
  op: PageOp,
  args: Record<string, unknown> = {},
  opts: { signal?: AbortSignal; expectHost?: string | null } = {},
): Promise<PageResult> {
  const reading = ['snapshot', 'form_capture', 'form_snapshot', 'read'].includes(op);
  return whileOnScreen(reading ? 'reading' : 'acting', reading ? 'reading' : op === 'scroll' || op === 'form_scroll' ? 'scrolling' : 'working', () => runPageAct(op, args, opts));
}

async function runPageAct(
  op: PageOp,
  args: Record<string, unknown> = {},
  opts: { signal?: AbortSignal; expectHost?: string | null } = {},
): Promise<PageResult> {
  opts.signal?.throwIfAborted();
  if (browserBridge.connected()) {
    if (opts.expectHost) await waitForHost(opts.expectHost, 9_000);
    let r: PageResult;
    try {
      if (op === 'back' || op === 'forward') r = await browserBridge.call(op, {}, 20_000, opts.signal);
      else if (op === 'navigate') r = await browserBridge.call('navigate', args, 25_000, opts.signal);
      else r = await browserBridge.call('page', { op, args }, 30_000, opts.signal);
    } catch (e) {
      /* The tab in front is a new-tab or settings page: nothing to drive. */
      if ((e as Error).message === 'not_scriptable') throw new NoPageDriver();
      throw e;
    }
    return { ...(r ?? { ok: false, error: 'no_result' }), via: 'helper' };
  }

  const p = openBrowserPage();
  if (!p) throw new NoPageDriver();

  const finish = async (r: PageResult): Promise<PageResult> => ({
    ...r, url: p.url(), title: await p.title().catch(() => ''), via: 'sakhi-browser',
  });

  if (op === 'back' || op === 'forward') {
    await (op === 'back' ? p.goBack({ timeout: 15_000 }) : p.goForward({ timeout: 15_000 })).catch(() => null);
    await p.waitForTimeout(600);
    return finish({ ok: true });
  }
  if (op === 'navigate') {
    await p.goto(String(args.url), { waitUntil: 'domcontentloaded', timeout: 60_000 });
    return finish({ ok: true });
  }

  const src = pageSource();
  if (op === 'form_capture') {
    const state = await runPageAct('form_snapshot', {}, opts);
    if (state.url !== args.url || state.documentId !== args.documentId) return finish({ ok: false, error: 'The page changed before capture.' });
    const viewport = await p.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    opts.signal?.throwIfAborted();
    const data = await p.screenshot({ type: 'jpeg', quality: 75, scale: 'css', timeout: 10000 });
    opts.signal?.throwIfAborted();
    return finish({ ok: true, image: { mimeType: 'image/jpeg', data: data.toString('base64'), width: viewport.width, height: viewport.height,
      bounds: { x: 0, y: 0, w: viewport.width, h: viewport.height }, coordinateSpace: 'viewport-css' } });
  }
  if (op === 'form_snapshot') {
    const frames = await Promise.all(p.frames().map(async (frame, index) => {
      try {
        const result = await frame.evaluate(`${src}\n;globalThis.__sakhiPage.run('form_snapshot', ${JSON.stringify(args)})`) as PageResult;
        let offset = { x: 0, y: 0 };
        if (frame !== p.mainFrame()) {
          const element = await frame.frameElement();
          try {
            const bounds = await element.boundingBox();
            if (!bounds) throw new Error('Frame has no visible viewport.');
            offset = bounds;
          } finally { await element.dispose(); }
        }
        const prefix = (items: unknown) => (Array.isArray(items) ? items : []).map(c => ({ ...c, id: `frame-${index}:${c.id}`,
          ...(c.bounds ? { bounds: { ...c.bounds, x: c.bounds.x + offset.x, y: c.bounds.y + offset.y } } : {}) }));
        return { ...result, viewport: result.viewport, frame: index, failed: false, pending: result.pending === true, controls: prefix(result.controls), allControls: prefix(result.allControls), scrollTargets: prefix(result.scrollTargets),
          focusedControl: result.focusedControl ? prefix([result.focusedControl])[0] : undefined,
          validationErrors: (Array.isArray(result.validationErrors) ? result.validationErrors : []).map(e => ({ ...e, id: `frame-${index}:${e.id}` })) };
      } catch { return { frame: index, failed: true, pending: false, controls: [], allControls: [], scrollTargets: [], text: '', documentId: '', viewport: undefined, validationErrors: [], focusedControl: undefined }; }
    }));
    opts.signal?.throwIfAborted();
    return finish({ ok: true, controls: frames.flatMap(frame => frame.controls), allControls: frames.flatMap(frame => frame.allControls), scrollTargets: frames.flatMap(frame => frame.scrollTargets), text: frames.map(frame => frame.text || '').join('\n').slice(0, 22000),
      documentId: frames.map(frame => frame.documentId || '').join('|'), pending: frames.some(frame => frame.pending === true),
      inaccessibleFrames: frames.filter(frame => frame.failed).length, viewport: frames[0]?.viewport,
      validationErrors: frames.flatMap(frame => frame.validationErrors), focusedControl: frames.find(frame => frame.focusedControl)?.focusedControl });
  }
  if (op === 'form_act' || op === 'form_scroll') {
    const id = String(args.id || '').match(/^frame-(\d+):(.+)$/);
    const frame = id && p.frames()[Number(id[1])];
    if (!frame) return finish({ ok: false, error: 'stale_frame' });
    const requestId = randomUUID();
    const cancel = () => { void frame.evaluate(request => (globalThis as any).__sakhiPage?.cancel?.(request), requestId).catch(() => {}); };
    opts.signal?.throwIfAborted();
    opts.signal?.addEventListener('abort', cancel, { once: true });
    let result: PageResult;
    try {
      result = await frame.evaluate(`${src}\n;globalThis.__sakhiPage.run(${JSON.stringify(op)}, ${JSON.stringify({ ...args, id: id![2], _requestId: requestId })})`) as PageResult;
    } catch (error) {
      opts.signal?.throwIfAborted();
      if (!/context was destroyed|navigation/i.test((error as Error).message)) throw error;
      // The following observation, not this transport result, proves navigation.
      result = { ok: true, verified: false };
    } finally { opts.signal?.removeEventListener('abort', cancel); }
    opts.signal?.throwIfAborted();
    if (op === 'form_act') {
      const prefix = (control: unknown) => control && typeof control === 'object' && 'id' in control ? { ...control, id: `frame-${id![1]}:${control.id}` } : control;
      return finish({ ...result, before: prefix(result.before), after: prefix(result.after) });
    }
    return finish(result);
  }
  const expr = `${src}\n;globalThis.__sakhiPage.run(${JSON.stringify(op)}, ${JSON.stringify(args)})`;
  const retryFor = op === 'click' || op === 'type' ? 7_000 : 0;
  const end = Date.now() + retryFor;
  let r: PageResult;
  for (;;) {
    opts.signal?.throwIfAborted();
    try {
      r = (await p.evaluate(expr)) as PageResult;
    } catch (e) {
      /* The click navigated before the answer came back — that is success. */
      if (/context was destroyed|navigation/i.test((e as Error).message)) r = { ok: true };
      else throw e;
    }
    const missing = r?.ok === false && /^(not_found|no_field)$/.test(String(r.error));
    if (!missing || Date.now() >= end) break;
    await sleep(500);
  }
  if (r.ok !== false && (op === 'click' || op === 'search' || (op === 'type' && args.submit))) {
    await p.waitForLoadState('domcontentloaded', { timeout: 8_000 }).catch(() => null);
    await p.waitForTimeout(900);
  }
  return finish(r);
}
