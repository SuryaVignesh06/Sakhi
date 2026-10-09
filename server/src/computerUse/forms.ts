import type { FormAction, FormControl, FormSnapshot } from '../tools/screenTask.js';
import type { FormSource } from '../tools/formInputs.js';
import type { ChatMessage } from '../providers/types.js';
import { choiceOptions } from '../tools/choiceGroups.js';

export type AnswerSource = 'USER' | 'PROFILE' | 'MEMORY' | 'UPLOADED_FILE' | 'REASONING_MODEL' | 'WEB_RESEARCH' | 'APPLICATION_CONTEXT';
export interface FormQuestion {
  questionId: string; question: string; type: string; options: string[]; required: boolean;
  answer?: string | string[] | boolean; answerSource?: AnswerSource; confidence?: number; section?: string;
}
export interface FormSchema { title?: string; fields: FormQuestion[] }
const ALIASES: Record<string, string[]> = {
  name: ['name', 'full name', 'applicant name', 'candidate name', 'your name'],
  email: ['email', 'email address', 'contact email', 'your email'],
  phone: ['phone', 'phone number', 'mobile', 'mobile number', 'contact number'],
  location: ['location', 'current location'], city: ['city', 'town'], address: ['address', 'street address'],
  country: ['country', 'country of residence', 'nationality'],
  education: ['education', 'qualification', 'educational qualification'],
  skills: ['skills', 'technical skills'], experience: ['experience', 'work experience'],
  links: ['links', 'portfolio', 'linkedin', 'website'], projects: ['projects', 'project experience'],
};
export function profileKey(label: string): string | undefined {
  const normalized = label.toLowerCase().replace(/[*:]/g, '').replace(/\s+/g, ' ').trim();
  return Object.entries(ALIASES).find(([, labels]) => labels.includes(normalized))?.[0];
}
export function explicitProfile(knownData?: string): Record<string, unknown> {
  try { const data = JSON.parse(knownData || '{}'); return data.profile && typeof data.profile === 'object' ? data.profile : {}; }
  catch { return {}; }
}
/** Structured schema/provenance around the existing form executor, never another mouse backend. */
export class FormFillingEngine {
  readonly schema: FormSchema = { fields: [] };
  private controls = new Map<string, FormControl>();
  observe(snapshot: FormSnapshot) {
    this.schema.title = snapshot.title;
    for (const control of snapshot.allControls || snapshot.controls) {
      this.controls.set(control.id, control);
      const existing = this.schema.fields.find(f => f.questionId === control.id);
      const question = { questionId: control.id, question: control.context || control.label, type: control.type,
        options: control.options?.map(o => o.label) || [], required: control.required === true };
      if (existing) Object.assign(existing, question);
      else this.schema.fields.push(question);
    }
  }
  securityChallenge(snapshot: FormSnapshot): boolean {
    return snapshot.controls.some(c => c.visible !== false && (c.password || c.type === 'password'
      || /^(?:one[- ]time (?:password|code)|otp|verification code|security code|captcha|biometric)$/i.test(c.label.trim())))
      || /verify (?:that )?you(?:'re| are) human|complete (?:the |this )?captcha|enter (?:the |your )?(?:one[- ]time|verification) code|multi[- ]factor authentication/i.test(snapshot.text || '');
  }
  nextKnownAction(snapshot: FormSnapshot, goal: string, knownData?: string): FormAction | undefined {
    const profile = explicitProfile(knownData);
    for (const c of snapshot.controls) {
      const key = profileKey(c.label);
      if (!key || c.value || c.disabled || c.readOnly || c.password || !['text', 'edit', 'email', 'tel', 'textarea', 'textbox'].includes(c.type)) continue;
      // Explicit field details in this request take priority over stored data.
      if (new RegExp(`\\b${key}\\b`, 'i').test(goal)) continue;
      const value = profile[key];
      if (typeof value === 'string' && value.trim()) return { action: 'fill', id: c.id, value, confidence: 1, reason: 'Explicit stored profile field matches the observed label' };
    }
    return undefined;
  }
  private source(action: FormAction, control: FormControl, goal: string, knownData?: string, sources: FormSource[] = [], history: ChatMessage[] = []): AnswerSource | undefined {
    if (action.action === 'upload') return 'UPLOADED_FILE';
    const literal = typeof action.value === 'string' ? action.value : undefined;
    if (!literal) return undefined;
    if (goal.includes(literal) || history.some(m => m.role === 'user' && m.content.includes(literal))) return 'USER';
    const profile = explicitProfile(knownData), key = profileKey(control.label);
    if (key && String(profile[key] ?? '') === literal) return 'PROFILE';
    if (sources.some(s => s.text.includes(literal))) return 'UPLOADED_FILE';
    try { const data = JSON.parse(knownData || '{}'); if (JSON.stringify([data.memories, data.notes]).includes(literal)) return 'MEMORY'; } catch {}
    if (control.value === literal) return 'APPLICATION_CONTEXT';
    return undefined;
  }
  missingPersonalFact(action: FormAction, control: FormControl, goal: string, knownData?: string, sources: FormSource[] = [], history: ChatMessage[] = []): boolean {
    return !!profileKey(control.label) && ['fill', 'select'].includes(action.action) && !this.source(action, control, goal, knownData, sources, history);
  }
  record(action: FormAction, snapshot: FormSnapshot, knownData?: string, sources: FormSource[] = [], goal = '', history: ChatMessage[] = [], confirmedByUser = false) {
    if (['click', 'scroll'].includes(action.action)) return;
    const control = snapshot.controls.find(c => c.id === action.id);
    const field = this.schema.fields.find(f => f.questionId === action.id);
    if (!control || !field) return;
    const answer = action.action === 'check' ? action.checked : action.action === 'upload' ? action.fileIds : action.value;
    // Only certify explicit sources whose data is actually present here.
    const source = confirmedByUser ? 'USER' : this.source(action, control, goal, knownData, sources, history) || 'REASONING_MODEL';
    Object.assign(field, { answer, answerSource: source, confidence: action.confidence });
  }
  /** Completion and forward scrolling cannot leave an observed question blank.
   * Consent and uploads still follow their separate user-information gates. */
  unansweredVisible(snapshot: FormSnapshot): { id: string; question: string }[] {
    const unresolved = new Map<string, { id: string; question: string }>();
    const all = snapshot.allControls || snapshot.controls;
    for (const c of snapshot.controls) {
      if (c.visible === false || c.disabled || c.readOnly || c.password) continue;
      let blank = false, group = c.id;
      const choices = choiceOptions(c, snapshot);
      if (choices.length) {
        blank = !choices.some(option => option.checked) && !choices.every(option => typeof this.schema.fields.find(f => f.questionId === option.id)?.answer === 'boolean');
        if (blank) unresolved.set(group, { id: c.id, question: c.label });
        continue;
      }
      if (['text', 'edit', 'email', 'tel', 'url', 'number', 'date', 'time', 'textarea', 'textbox', 'contenteditable'].includes(c.type)) blank = !c.value?.trim();
      if (['select', 'combobox', 'list'].includes(c.type)) {
        blank = !c.value?.trim() && !c.options?.some(o => o.selected && o.value);
        if (/^(?:choose|select|pick)(?:\s+(?:an?|the))?\s*(?:option|answer|country|item)?[.\u2026]*$/i.test(c.value?.trim() || '')) blank = true;
      }
      if (['radio', 'radiobutton'].includes(c.type)) {
        group = `radio:${c.context || c.id}`;
        blank = !all.some(other => ['radio', 'radiobutton'].includes(other.type)
          && (c.context ? other.context === c.context : other.id === c.id) && other.checked);
      }
      if (c.type === 'checkbox' && c.context && !/\b(?:consent|agree|terms|privacy|authori[sz]e|certify)\b/i.test(`${c.label} ${c.context}`)) {
        const options = all.filter(other => other.type === 'checkbox' && other.context === c.context);
        if (options.length > 1) {
          group = `checkbox:${c.context}`;
          blank = !options.some(other => other.checked) && !options.every(other => typeof this.schema.fields.find(f => f.questionId === other.id)?.answer === 'boolean');
        }
      }
      if (blank) unresolved.set(group, { id: c.id, question: c.context || c.label });
    }
    return [...unresolved.values()];
  }
  missing(snapshot: FormSnapshot): string[] {
    for (const c of snapshot.allControls || snapshot.controls) this.controls.set(c.id, c);
    const missing = new Set<string>();
    for (const c of this.controls.values()) {
      if (!c.required || c.disabled || c.readOnly || c.type === 'submit' || c.type === 'button') continue;
      if (['radio', 'radiobutton'].includes(c.type)) {
        const group = [...this.controls.values()].filter(other => other.type === c.type && (other.context || other.label) === (c.context || c.label));
        if (!group.some(other => other.checked)) missing.add(c.context || c.label);
      } else if (['checkbox', 'switch'].includes(c.type)) { if (!c.checked) missing.add(c.label); }
      else if (c.type === 'file') { if (!c.files?.length) missing.add(c.label); }
      else if (!c.value && !c.options?.some(o => o.selected && o.value)) missing.add(c.label);
    }
    for (const error of snapshot.validationErrors || []) missing.add(error.message);
    return [...missing].slice(0, 30);
  }
  submissionConfirmed(before: FormSnapshot, after: FormSnapshot): boolean {
    if (after.validationErrors?.length) return false;
    const receipt = /thank(?:s| you)(?: for (?:your )?(?:submission|response|applying))?|(?:form|response|application) (?:has been |was )?(?:submitted|recorded|received)|successfully submitted|submission (?:complete|confirmed)|confirmation (?:number|code)/ig;
    const old = new Set((before.text || '').match(receipt)?.map(s => s.toLowerCase()) || []);
    return ((after.text || '').match(receipt) || []).some(s => !old.has(s.toLowerCase()));
  }
}
