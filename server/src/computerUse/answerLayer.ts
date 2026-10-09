import type { FormAction, FormControl, FormPlan, FormSnapshot } from '../tools/screenTask.js';
import { choiceOptions } from '../tools/choiceGroups.js';
import { extractJsonFromModelText } from '../tools/nativeFormJson.js';

const CHOICE = new Set(['radio', 'radiobutton', 'checkbox', 'switch']);
const TEXT = new Set(['text', 'edit', 'email', 'tel', 'url', 'number', 'date', 'time', 'textarea', 'textbox', 'contenteditable', 'slider', 'spinner']);
const SELECT = new Set(['select', 'select-one', 'select-multiple', 'combobox', 'list', 'listbox']);
const key = (value: string) => value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
const available = (c: FormControl) => !c.disabled && !c.readOnly && !c.password && c.type !== 'password';
export interface AnswerQuestion {
  id: string; question: string; kind: 'text' | 'single' | 'multiple' | 'boolean' | 'select';
  controls: FormControl[]; group?: FormControl;
}

/** Models receive question references and answer labels. Only this layer owns
 * the binding to the current DOM/UIA/vision controls. No tool calling required. */
export function answerCatalog(snapshot: FormSnapshot): AnswerQuestion[] {
  const questions: AnswerQuestion[] = [], used = new Set<string>();
  const all = [...new Map([...(snapshot.allControls || []), ...snapshot.controls].map(c => [c.id, c])).values()];
  const add = (q: Omit<AnswerQuestion, 'id'>) => {
    q.controls.forEach(c => used.add(c.id));
    if (q.group) used.add(q.group.id);
    questions.push({ ...q, id: `q${questions.length + 1}` });
  };
  for (const c of snapshot.controls) {
    if (used.has(c.id) || !available(c) || c.visible === false) continue;
    const children = choiceOptions(c, snapshot);
    if (children.length) {
      const rows = new Map<string, FormControl[]>();
      for (const child of children) { const context = child.context || c.label; rows.set(context, [...(rows.get(context) || []), child]); }
      if (rows.size > 1 && new Set(children.map(o => o.label)).size < children.length) {
        // A matrix is one question per row, not one radio group for the table.
        for (const [question, controls] of rows) add({ question, kind: controls.some(o => ['radio', 'radiobutton'].includes(o.type)) ? 'single' : 'multiple', controls });
        used.add(c.id);
      } else add({ question: c.label, kind: children.some(o => ['radio', 'radiobutton'].includes(o.type)) ? 'single' : 'multiple', controls: children, group: c });
    } else if (CHOICE.has(c.type)) {
      const options = c.context ? all.filter(o => CHOICE.has(o.type) && o.context === c.context
        && (['radio', 'radiobutton'].includes(c.type) ? ['radio', 'radiobutton'].includes(o.type) : o.type === c.type)) : [c];
      add({ question: c.context || c.label, kind: ['radio', 'radiobutton'].includes(c.type) ? 'single'
        : options.length > 1 ? 'multiple' : 'boolean', controls: options });
    } else if (TEXT.has(c.type)) add({ question: c.context || c.label, kind: 'text', controls: [c] });
    else if (SELECT.has(c.type)) add({ question: c.context || c.label, kind: 'select', controls: [c] });
  }
  return questions;
}

export function modelQuestions(catalog: AnswerQuestion[]) {
  return catalog.map(q => ({ id: q.id, question: q.question, field: q.controls.length === 1 ? q.controls[0].label : undefined,
    kind: q.kind, options: ['single', 'multiple'].includes(q.kind)
      ? q.controls.map(c => ({ label: c.label, selected: c.checked, disabled: !available(c) }))
      : q.controls[0].options?.map(o => ({ label: o.label, selected: o.selected, disabled: o.disabled })),
    current: q.kind === 'boolean' ? q.controls[0].checked : q.kind === 'text' || q.kind === 'select' ? q.controls[0].value : undefined }));
}

function resolveQuestion(reference: unknown, catalog: AnswerQuestion[]): AnswerQuestion {
  if (typeof reference !== 'string') throw new Error('Invalid answer target: provide an observed question reference.');
  const exact = catalog.find(q => q.id === reference);
  if (exact) return exact;
  const matches = catalog.filter(q => key(q.question) === key(reference)
    || q.controls.length === 1 && !CHOICE.has(q.controls[0].type) && key(q.controls[0].label) === key(reference));
  if (matches.length !== 1) throw new Error('Invalid answer target: the question is unavailable or ambiguous. Re-read the observed questions.');
  return matches[0];
}

function answerActions(q: AnswerQuestion, value: unknown): FormAction[] {
  const base = { confidence: 1, reason: 'Execution layer matched the model answer to the observed question' };
  const literal = (v: unknown): string => {
    if (typeof v === 'string' || typeof v === 'number') return String(v);
    throw new Error('Invalid answer: this question requires a literal answer.');
  };
  const c = q.controls[0];
  if (q.kind === 'text') return [{ ...base, action: 'fill', id: c.id, value: literal(value) }];
  if (q.kind === 'boolean') {
    const checked = typeof value === 'boolean' ? value : /^(true|yes|checked)$/i.test(String(value)) ? true
      : /^(false|no|unchecked)$/i.test(String(value)) ? false : key(String(value)) === key(c.label) ? true : undefined;
    if (checked === undefined) throw new Error('Invalid answer: this checkbox requires a boolean or its exact label.');
    return [{ ...base, action: 'check', id: c.id, checked }];
  }
  const values = (Array.isArray(value) ? value : [value]).map(literal);
  if (q.kind === 'select') {
    if (values.length > 1 && !c.multiple && c.type !== 'select-multiple') throw new Error('Invalid answer: this dropdown accepts one option.');
    const chosen = values.map(v => {
      const matches = c.options?.filter(o => key(o.label) === key(v) || key(o.value) === key(v));
      if (!matches?.length && !c.options?.length && (c.type === 'combobox' || c.type === 'listbox' || c.type === 'list')) return v;
      if (matches?.length !== 1 || matches[0].disabled) throw new Error('Invalid answer: the dropdown option is unavailable or ambiguous.');
      // Keep the displayed answer for provenance; each driver resolves its
      // native value when applying the observed dropdown option.
      return matches[0].label;
    });
    return [{ ...base, action: 'select', id: c.id, value: c.multiple || c.type === 'select-multiple' ? chosen : chosen[0] }];
  }
  if (q.kind === 'single' && values.length !== 1) throw new Error('Invalid answer: choose one option for this question.');
  const selected = new Set(values.map(v => {
    const matches = q.controls.filter(o => key(o.label) === key(v));
    if (matches.length !== 1 || !available(matches[0])) throw new Error('Invalid answer: the option is unavailable or ambiguous within this question.');
    return matches[0].id;
  }));
  return q.controls.filter(o => available(o) && (q.kind === 'multiple' || selected.has(o.id)))
    .map(o => ({ ...base, action: 'check' as const, id: o.id, checked: selected.has(o.id) }));
}

/** Tolerates common answer-only JSON shapes. The model cannot enable this
 * execution mode by setting an internal flag on a legacy action plan. */
export function compileAnswers(raw: any, catalog: AnswerQuestion[]): (FormPlan & { answerQuestion?: string }) | undefined {
  const body = raw?.plan || raw?.response || raw?.result || raw?.data || raw;
  if (!body || typeof body !== 'object') return undefined;
  let answers = body.answers;
  if (answers === undefined && Array.isArray(body) && body.every(a => a && typeof a === 'object' && (a.questionId || a.question) && ('answer' in a || 'value' in a))) answers = body;
  if (answers === undefined && !Array.isArray(body)) {
    const keys = Object.keys(body);
    if (keys.length && keys.every(ref => catalog.some(q => q.id === ref || key(q.question) === key(ref)))) answers = body;
    else if (catalog.length === 1 && ('answer' in body || 'value' in body) && !body.action && !body.actions)
      answers = [{ questionId: catalog[0].id, answer: body.answer ?? body.value }];
  }
  if (answers === undefined && (body.questionId || body.question) && ('answer' in body || 'value' in body)) answers = [body];
  if (answers === undefined) return undefined;
  if (!Array.isArray(answers) && answers && typeof answers === 'object') answers = Object.entries(answers).map(([questionId, answer]) => ({ questionId, answer }));
  if (!Array.isArray(answers) || answers.length > 100) throw new Error('Invalid answer plan: provide answers keyed by observed question references.');
  if (!answers.length) return undefined;
  // Validate all answers before input, then apply each through fresh observed
  // bindings. These are desired states, never an unverified gesture batch.
  const actions: FormAction[] = [], missing: string[] = [], seen = new Set<string>();
  for (const answer of answers) {
    const q = resolveQuestion(answer?.questionId ?? answer?.question ?? answer?.id, catalog);
    if (seen.has(q.id)) throw new Error('Invalid answer plan: the same question was answered more than once.');
    seen.add(q.id);
    const value = answer.answer ?? answer.value ?? answer.selectedOptions;
    if (value === null || value === undefined) { missing.push(q.question); continue; }
    const confidence = answer.confidence;
    if (confidence !== undefined && (typeof confidence !== 'number' || confidence < 0.7 || confidence > 1)) throw new Error('Low confidence: inspect the question again before acting.');
    actions.push(...answerActions(q, value));
  }
  if (!actions.length) return { status: 'need_input', actions: [], message: `What answer should I enter for ${missing.join(', ')}?`, missingFields: missing };
  if (actions.length > 200) throw new Error('Invalid answer plan: too many controls in this view.');
  return { status: 'continue', actions, answerQuestion: 'Validated model answers' };
}

/** An ordinary reasoning model may answer without any action/JSON support.
 * Scalar replies are bound only to the ONE question asked by the application. */
export function singleAnswerPlan(text: string, question: AnswerQuestion): FormPlan {
  let value: unknown;
  try { value = extractJsonFromModelText(text); } catch { value = text.trim(); }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const body = value as any;
    const compiled = compileAnswers(body, [question]);
    if (compiled) return compiled;
    if (body.status === 'need_input' && typeof body.message === 'string') return { status: 'need_input', message: body.message, actions: [] };
    if ('answer' in body || 'value' in body) value = body.answer ?? body.value;
    else throw new Error('Invalid answer: the model did not answer the requested question.');
  }
  if (typeof value === 'string') {
    value = value.trim().replace(/^(?:the\s+)?(?:correct\s+)?(?:answer|option|choice)(?:\s+(?:is|are))?\s*[:=\-]?\s*/i, '').trim();
    if (!value) throw new Error('Invalid answer: the selected model returned an empty answer.');
    if (question.kind !== 'text') {
      const exact = (candidate: string) => [...question.controls.map(c => c.label), ...(question.controls[0].options || []).flatMap(o => [o.label, o.value])]
        .some(label => key(label) === key(candidate));
      const plain = String(value).replace(/^["'`*]+|["'`*]+$/g, '').replace(/[.!]$/, '').trim();
      if (!exact(String(value)) && exact(plain)) value = plain;
      if (question.kind === 'multiple' && !exact(String(value))) value = String(value).split(/\s*(?:,|;|\n|\band\b)\s*/i).map(v => v.replace(/^[-*]\s*/, '').trim()).filter(Boolean);
      if (!exact(String(value)) && question.kind !== 'multiple') {
        const options = [...question.controls.map(c => c.label), ...(question.controls[0].options || []).flatMap(o => [o.label, o.value])].filter(Boolean);
        const valStr = String(value).toLowerCase();
        const contained = options.filter(o => valStr.includes(String(o).toLowerCase()));
        if (contained.length === 1) value = contained[0];
      }
    }
  }
  return compileAnswers({ answers: [{ questionId: question.id, answer: value }] }, [question])!;
}

export function questionAnswered(q: AnswerQuestion): boolean {
  if (q.kind === 'text') return !!q.controls[0].value?.trim();
  if (q.kind === 'select') return !!q.controls[0].value?.trim() || !!q.controls[0].options?.some(o => o.selected && o.value);
  return q.controls.some(c => c.checked === true);
}

/** Legacy action compatibility: resolve only unique observed semantics, never
 * globally redirect a choice based solely on a common answer label. */
export function resolveFormTarget(action: FormAction & { questionId?: string; question?: string; target?: { label?: string }; label?: string }, snapshot: FormSnapshot): FormControl | undefined {
  const all = [...new Map([...(snapshot.allControls || []), ...snapshot.controls].map(c => [c.id, c])).values()];
  const observed = all.find(c => c.id === action.id);
  if (observed) return observed;
  const semantic = action.target?.label || action.label || action.id;
  const matches = all.filter(c => typeof semantic === 'string' && key(c.label) === key(semantic)
    && (!action.question || key(c.context || c.label) === key(action.question)));
  if (matches.length === 1) { action.id = matches[0].id; return matches[0]; }
  const reference = action.questionId || action.question || action.id;
  const catalog = answerCatalog(snapshot);
  let q: AnswerQuestion;
  try { q = resolveQuestion(reference, catalog); } catch { return undefined; }
  if (q.controls.length === 1) { action.id = q.controls[0].id; return q.controls[0]; }
  if (typeof action.value !== 'string') return undefined;
  const options = q.controls.filter(c => key(c.label) === key(action.value as string));
  if (options.length !== 1) return undefined;
  action.id = options[0].id; return options[0];
}
