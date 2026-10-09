import { setTimeout as pause } from 'node:timers/promises';
import type { FormDriver, FormSnapshot, FormControl, FormScrollTarget } from './screenTask.js';
import type { ToolContext } from './registry.js';
import { whileOnScreen } from '../remote/screenActivity.js';

/** Read the entire accessible page, including lazy questions and scrollable
 * panels, before allowing a value-changing action. Restore the start for
 * filling. Page navigation is left to the execution phase. */
export async function reviewForm(driver: FormDriver, ctx: ToolContext, wholePage: boolean,
  anchor?: Pick<FormSnapshot, 'url' | 'documentId' | 'window'>): Promise<FormSnapshot> {
  let first: FormSnapshot | undefined;
  const controls = new Map<string, FormControl>(), texts = new Set<string>();
  const views: FormSnapshot[] = [];
  let moves = 0, loads = 0;
  const finished = new Set<string>();
  const aligned = new Set<string>(), started = new Set<string>();
  const ordered = (snapshot: FormSnapshot) => [...(snapshot.scrollTargets || [])]
    .sort((a, b) => (a.height ?? Infinity) - (b.height ?? Infinity));
  const read = async () => {
    ctx.signal.throwIfAborted();
    const snapshot = await whileOnScreen('reading', 'reading', () => driver.snapshot(ctx.signal));
    if (snapshot.ok === false || !Array.isArray(snapshot.controls)) throw new Error(snapshot.error || 'No form controls are accessible.');
    const expected = anchor || first;
    if (expected && ['url', 'documentId', 'window'].some(key => snapshot[key as keyof FormSnapshot] !== expected[key as keyof typeof expected])) {
      throw new Error('The waiting form changed. Ask me to fill the current form again. No controls were changed.');
    }
    first ||= snapshot;
    return snapshot;
  };
  const scroll = async (target: FormScrollTarget, snapshot: FormSnapshot, direction: 'top' | 'down' | 'reveal') => {
    if (++moves > 150) throw new Error('The form is too long to review completely in one pass. No fields were changed.');
    ctx.progress(8, direction === 'top' ? 'Returning to the start of the form' : `Reading more questions in ${target.label || 'the form'}`);
    const result = await whileOnScreen('acting', 'scrolling', () => driver.act({ action: 'scroll', id: target.id, direction, amount: 0.75 }, snapshot, ctx.signal, false));
    if (result.ok === false || !result.verified) throw new Error(`Scrolling ${target.label || 'the form'} made no progress. No fields were changed.`);
  };
  let snapshot = await read();
  if (wholePage) {
    for (;;) {
      const above = ordered(snapshot).find(t => t.canScrollUp);
      if (!above) break;
      await scroll(above, snapshot, 'top'); snapshot = await read();
    }
  }
  for (;;) {
    ctx.signal.throwIfAborted();
    if (snapshot.pending) {
      if (++loads > 40) throw new Error('The page is still loading its questions. No fields were changed.');
      await whileOnScreen('reading', 'reading', () => pause(250, undefined, { signal: ctx.signal }));
      snapshot = await read(); continue;
    }
    loads = 0;
    if (wholePage) {
      const newPanel = ordered(snapshot).find(t => t.page === false && !started.has(t.id));
      if (newPanel) {
        started.add(newPanel.id);
        if (newPanel.canScrollUp) { await scroll(newPanel, snapshot, 'top'); snapshot = await read(); continue; }
      }
      const clipped = ordered(snapshot).find(t => t.page === false && t.bounds && t.viewportHeight
        && (t.bounds.y < -1 || t.bounds.y + t.bounds.h > t.viewportHeight) && !aligned.has(t.id));
      if (clipped) { aligned.add(clipped.id); await scroll(clipped, snapshot, 'reveal'); snapshot = await read(); continue; }
    }
    for (const control of snapshot.controls) controls.set(control.id, control);
    if (controls.size > 2000) throw new Error('Too many form controls to review completely. No fields were changed.');
    if (snapshot.text) texts.add(snapshot.text);
    if (snapshot.image) {
      if (views.length >= 60) throw new Error('The form has too many screen views to review completely in one task. No fields were changed.');
      views.push({ ...snapshot, allControls: undefined, reviewViews: undefined });
    }
    ctx.progress(10, `Reading all questions first (${controls.size} controls reviewed)`);
    if (!wholePage) break;
    for (const target of ordered(snapshot)) if (!target.canScrollDown) finished.add(target.id);
    const below = ordered(snapshot).find(t => t.canScrollDown && !finished.has(t.id));
    if (!below) break;
    await scroll(below, snapshot, 'down'); snapshot = await read();
  }
  // Reset visible panels first, then the containing page. Reinspect after
  // every reset because it can reveal another panel that also needs a reset.
  if (wholePage) {
    for (;;) {
      const above = ordered(snapshot).find(t => t.canScrollUp);
      if (!above) break;
      await scroll(above, snapshot, 'top'); snapshot = await read();
    }
  }
  return { ...first!, controls: [...controls.values()], allControls: undefined,
    image: undefined, reviewViews: views, scrollTargets: [], text: [...texts].join('\n').slice(0, 40000), pending: false };
}
