import type { FormSnapshot, FormControl } from '../tools/screenTask.js';

const normalized = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
/** Shared provider-independent bindings. Short references reduce model copying
 * errors; semantic fallback requires one compatible observed control. */
export function screenBindings(snapshot: FormSnapshot) {
  const ids = new Map<string, string>();
  const bind = (id: string, prefix: string, n: number) => { const ref = `${prefix}${n + 1}`; ids.set(ref, id); return ref; };
  const controls = snapshot.controls.map((c, n) => ({ ...c, id: bind(c.id, 'c', n) }));
  const scrollTargets = snapshot.scrollTargets?.map((c, n) => ({ ...c, id: bind(c.id, 's', n) }));
  const windows = snapshot.windows?.map((c, n) => ({ ...c, id: bind(c.id, 'w', n) }));
  const refs = new Map([...ids].map(([ref, id]) => [id, ref]));
  for (const c of controls) {
    if (c.parentId) c.parentId = refs.get(c.parentId) || c.parentId;
    if (c.optionIds) c.optionIds = c.optionIds.map(id => refs.get(id) || id);
    if (c.options) c.options = c.options.map(o => ({ ...o, controlId: o.controlId ? refs.get(o.controlId) || o.controlId : undefined }));
  }
  return { controls, scrollTargets, windows, ids };
}

export function groundTarget(raw: any, snapshot: FormSnapshot, ids: Map<string, string>): any {
  if (!raw || typeof raw !== 'object') return raw;
  const action = { ...raw, target: raw.target ? { ...raw.target } : undefined };
  if (!action.target) return action;
  if (ids.has(action.target.id)) action.target.id = ids.get(action.target.id);
  const candidates = action.type === 'SCROLL' ? snapshot.scrollTargets || []
    : ['FOCUS_WINDOW', 'SWITCH_WINDOW'].includes(action.type) ? snapshot.windows || [] : snapshot.controls;
  const observed = candidates.find(c => c.id === action.target.id);
  if (observed && (!action.target.label || normalized('label' in observed ? observed.label : observed.title) === normalized(action.target.label))
    && (!action.target.context || 'context' in observed && normalized(observed.context || '') === normalized(action.target.context))) return action;
  const label = action.target.label;
  if (typeof label !== 'string' || !label.trim()) return action;
  const matches = candidates.filter(c => normalized('label' in c ? c.label : c.title) === normalized(label)
    && (!action.target.context || 'context' in c && normalized(c.context || '') === normalized(action.target.context))
    && compatible(action.type, c as FormControl));
  if (matches.length !== 1) throw new Error('Invalid computer action: the target label is unavailable or ambiguous. Reobserve before acting.');
  action.target.id = matches[0].id;
  return action;
}
function compatible(type: string, c: FormControl) {
  if (c.disabled || c.readOnly && ['TYPE', 'SELECT', 'CHECK', 'UNCHECK', 'PASTE'].includes(type) || c.password) return false;
  if (['TYPE', 'PASTE'].includes(type)) return ['text', 'edit', 'email', 'tel', 'url', 'number', 'date', 'time', 'textarea', 'textbox', 'contenteditable'].includes(c.type);
  if (['CHECK', 'UNCHECK'].includes(type)) return ['checkbox', 'radio', 'radiobutton', 'switch'].includes(c.type);
  if (type === 'SELECT') return ['select', 'select-one', 'select-multiple', 'combobox', 'list'].includes(c.type);
  return true;
}
