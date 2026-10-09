import type { FormSnapshot } from './screenTask.js';
import type { FormAttachment } from './formInputs.js';

type Pending = { goal: string; anchor: Pick<FormSnapshot, 'url' | 'documentId' | 'window'>; at: number; files?: FormAttachment[]; readyToSubmit?: boolean };
const pending = new Map<string, Pending>();

export function rememberForm(id: string | undefined, goal: string, screen: FormSnapshot, files?: FormAttachment[], readyToSubmit = false) {
  if (!id) return;
  if (pending.size >= 100) pending.delete(pending.keys().next().value!);
  pending.set(id, { goal, anchor: { url: screen.url, documentId: screen.documentId, window: screen.window }, files, at: Date.now(), readyToSubmit });
}
export function clearForm(id: string | undefined) { if (id) pending.delete(id); }
export function pendingForm(id: string | undefined) {
  const entry = id ? pending.get(id) : undefined;
  if (entry && Date.now() - entry.at > 10 * 60 * 1000) { clearForm(id); return undefined; }
  return entry;
}

/** A field answer continues only the form waiting in this conversation. */
export function formFollowup(id: string, message: string): string | null {
  const entry = pendingForm(id);
  if (!entry) return null;
  const text = message.trim();
  if (/^(?:stop|cancel|never\s*mind|forget\s+(?:it|that))\b/i.test(text)) { clearForm(id); return null; }
  if (entry.readyToSubmit) {
    if (/^(?:yes|submit|yes[, ]+submit|submit (?:it|the form)|confirm)[.!\s]*$/i.test(text)) {
      return `${entry.goal.replace(/\b(?:do\s+not|don't|never|without|no)\s+(?:click\s+)?(?:submit|send|finish|publish)\b/ig, 'Previously stop before final review')}\nThe user now confirms: submit this filled and verified form once. Recheck it before clicking Submit.`;
    }
    if (/^(?:no|not yet|leave it|do not submit)[.!\s]*$/i.test(text)) { clearForm(id); return null; }
  }
  if (/^(?:(?:please|can you|could you|hey sakhi)[,\s]+)*(?:open|launch|play|search|find|create|build|write|fill|complete|answer|solve|describe|explain|what|why|how|read|show|schedule|remind|set\s+(?:the\s+)?volume)\b/i.test(text)) {
    clearForm(id); return null;
  }
  if (!text || /^(?:thanks?|thank you|hello|hi|okay|ok)[.!\s]*$/i.test(text)) return null;
  return `${entry.goal}\nAdditional details supplied by the user for the waiting form: ${text}`;
}
