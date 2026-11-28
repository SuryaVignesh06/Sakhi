import { randomUUID } from 'node:crypto';
import type { FormControl, FormSnapshot } from '../tools/screenTask.js';
import type { ComputerAction } from './protocol.js';

/**
 * "Click Save", "type hello in the search box": the thing is named, so it is
 * looked up by name in what Windows already reports about the window, rather
 * than asking a model to pick it. Exact, instant, and the same on every model;
 * a small local model in particular used to miss here or invent an id.
 *
 * Only a single clear winner is used. Anything ambiguous returns null and the
 * normal model-driven step takes over, exactly as before.
 */

export interface DirectRequest { kind: 'click' | 'type'; target?: string; text?: string }

const EDITABLE = new Set(['edit', 'document', 'text', 'textarea', 'email', 'number', 'search', 'url', 'tel', 'date', 'time', 'textbox', 'contenteditable']);
const PRESSABLE = /button|link|hyperlink|menuitem|tab|tabitem|listitem|treeitem|checkbox|radio|switch|splitbutton/i;
const GENERIC = /\s+(?:button|btn|link|tab|icon|menu|option|item|box|field|input|bar|area|textbox|text box)$/i;

const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();

/** "the Send button in WhatsApp" → ["the send button in whatsapp", "send button", "send"]. */
export function targetVariants(target: string): string[] {
  const out: string[] = [];
  let t = norm(target);
  const push = (v: string) => { v = v.trim(); if (v && !out.includes(v)) out.push(v); };
  push(t);
  t = t.replace(/^(?:the|a|an|on|at)\s+/, '');
  push(t);
  const scoped = t.replace(/\s+(?:in|on|of|inside|from)\s+(?:the\s+)?[\p{L}\p{N} ]{2,40}$/u, '');
  push(scoped);
  push(scoped.replace(GENERIC, ''));
  push(t.replace(GENERIC, ''));
  return out;
}

function fits(kind: DirectRequest['kind'], c: FormControl): boolean {
  if (c.disabled || c.password || c.visible === false) return false;
  if (kind === 'type') return EDITABLE.has(c.type) && !c.readOnly;
  return true;
}

function score(label: string, want: string): number {
  const l = norm(label);
  if (!l || !want) return 0;
  if (l === want) return 100;
  if (want.length >= 3 && (l.startsWith(`${want} `) || l.endsWith(` ${want}`))) return 75;
  if (want.length >= 4 && l.includes(want)) return 60;
  const words = want.split(' ');
  if (words.length > 1 && words.every((w) => l.split(' ').includes(w))) return 55;
  return 0;
}

/** The one control that `target` names, or null when none or several fit. */
export function matchControl(snapshot: FormSnapshot, req: DirectRequest): FormControl | null {
  const candidates = snapshot.controls.filter((c) => fits(req.kind, c));
  if (req.kind === 'type' && !req.target?.trim()) {
    const f = snapshot.focusedControl;
    return f ? candidates.find((c) => c.id === f.id) ?? null : null;
  }
  for (const want of targetVariants(req.target ?? '')) {
    const ranked = candidates
      .map((c) => ({ c, s: score(c.label, want) + (req.kind === 'click' && PRESSABLE.test(c.type) ? 3 : 0) }))
      .filter((r) => r.s >= 55)
      .sort((a, b) => b.s - a.s);
    if (!ranked.length) continue;
    if (ranked.length > 1 && ranked[1].s === ranked[0].s) return null;     // two equally good: do not guess
    return ranked[0].c;
  }
  return null;
}

/** The step for a matched control. */
export function directAction(req: DirectRequest, control: FormControl): ComputerAction {
  return {
    actionId: randomUUID(),
    type: req.kind === 'type' ? 'TYPE' : 'CLICK',
    target: { id: control.id, label: control.label },
    confidence: 0.95,
    reason: `The named ${req.kind === 'type' ? 'field' : 'control'} "${control.label}" was found by its accessible name`,
    requiresConfirmation: false,
    ...(req.kind === 'type' ? { value: req.text ?? '' } : {}),
  };
}

/** A click on plain text read off the screen, in desktop pixels. */
export function textClick(hit: { text: string; x: number; y: number }): ComputerAction {
  return {
    actionId: randomUUID(),
    type: 'CLICK',
    target: { x: Math.round(hit.x), y: Math.round(hit.y), label: hit.text },
    confidence: 0.9,
    reason: `"${hit.text}" was read at this spot by on-device OCR`,
    requiresConfirmation: false,
  };
}
