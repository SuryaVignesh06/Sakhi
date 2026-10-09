import { setTimeout as pause } from 'node:timers/promises';
import { nativeFormOperation, type FormAction, type FormDriver } from '../tools/screenTask.js';
import { vkFor } from '../remote/agent.js';
import type { ComputerAction, ScreenObservation } from './protocol.js';
import type { ToolContext } from '../tools/registry.js';
import { runClipboard } from '../tools/clipboard.js';
import { pageAct } from '../browser/pageDriver.js';

/** Adapts normalized actions to the existing DOM/UIA/native input code. */
export class ActionExecutor {
  constructor(private driver: FormDriver, private ctx: ToolContext) {}
  async execute(action: ComputerAction, before: ScreenObservation, confirmed = false) {
    this.ctx.signal.throwIfAborted();
    const id = action.target?.id;
    if (action.type === 'COPY') {
      const value = before.semanticElements.find(c => c.id === id)?.value || '';
      const written = JSON.parse(await runClipboard({ action: 'write', text: value }, this.ctx));
      if (!written.success) throw new Error('Clipboard write failed.');
      const read = JSON.parse(await runClipboard({ action: 'read' }, this.ctx));
      return { ok: true, verified: read.success && read.text === value };
    }
    if (action.type === 'PASTE') {
      const read = JSON.parse(await runClipboard({ action: 'read' }, this.ctx));
      if (!read.success || read.truncated || typeof read.text !== 'string') throw new Error('The clipboard cannot be safely read in full.');
      action.value = read.text;
      return this.driver.act({ action: 'fill', id: id!, value: read.text, confidence: action.confidence }, before.snapshot, this.ctx.signal, false);
    }
    if (['BACK', 'FORWARD', 'OPEN_URL'].includes(action.type) && !before.activeWindow) return pageAct(action.type === 'OPEN_URL' ? 'navigate' : action.type === 'BACK' ? 'back' : 'forward', { url: action.value }, { signal: this.ctx.signal });
    if (['FOCUS_WINDOW', 'SWITCH_WINDOW'].includes(action.type)) {
      const window = before.windows!.find(w => w.id === id)!;
      const result = await nativeFormOperation('focus_window', { window: window.id, expectedTitle: window.title }, this.ctx.signal);
      return { ...result, nextWindow: result.ok !== false ? window.id : undefined };
    }
    const type = ({ CLICK: 'click', SUBMIT: 'click', TYPE: 'fill', SELECT: 'select', CHECK: 'check', UNCHECK: 'check', SCROLL: 'scroll', UPLOAD: 'upload' } as Partial<Record<ComputerAction['type'], FormAction['action']>>)[action.type];
    if (type && id) {
      const result = await this.driver.act({ action: type, id, value: action.value,
        checked: action.type === 'CHECK', direction: action.direction, amount: action.amount ?? 0.75,
        fileIds: action.fileIds, confidence: action.confidence, reason: action.reason }, before.snapshot, this.ctx.signal, confirmed);
      this.ctx.signal.throwIfAborted(); return result;
    }
    if (action.type === 'WAIT') { await pause(action.durationMs ?? 700, undefined, { signal: this.ctx.signal }); return { ok: true, verified: true }; }
    if (action.type === 'SCREENSHOT') return { ok: true, verified: true };
    if (!before.activeWindow) throw new Error('This gesture is unavailable in the current browser control session. Use an observed semantic control.');
    if (['KEY_PRESS', 'HOTKEY'].includes(action.type) && action.keys?.some(k => vkFor(k) === null)) throw new Error('Unsupported keyboard key. No input was sent.');
    const control = before.semanticElements.find(c => c.id === id);
    const viewport = before.viewport;
    const target = control?.bounds ? { x: control.bounds.x + control.bounds.w / 2, y: control.bounds.y + control.bounds.h / 2 }
      : { x: action.target?.x, y: action.target?.y };
    return nativeFormOperation('computer_act', { type: action.type, window: before.activeWindow, viewport,
      anchor: { url: before.snapshot.url, documentId: before.snapshot.documentId }, target, destination: action.destination,
      value: action.value,
      keys: action.keys?.map(k => vkFor(k)), expectedFocus: before.snapshot.focusedControl,
      expected: control ? { id: control.id, type: control.type, label: control.label } : undefined }, this.ctx.signal);
  }
}
