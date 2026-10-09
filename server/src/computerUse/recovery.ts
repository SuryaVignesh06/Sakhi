import { createHash } from 'node:crypto';
import type { FormSnapshot } from '../tools/screenTask.js';

/** Stable semantic state: exclude plans/timestamps and volatile JPEG encoding. */
export function screenFingerprint(s: FormSnapshot): string {
  return createHash('sha256').update(JSON.stringify([s.window, s.url, s.documentId, s.title, s.text,
    s.controls.map(({ confidence: _confidence, ...c }) => c), s.scrollTargets, s.validationErrors, s.focusedControl])).digest('hex');
}
/** Changing observation backends alone is not evidence that input worked. */
export function screenChanged(before: FormSnapshot, after: FormSnapshot): boolean {
  const mode = (s: FormSnapshot) => s.controls.some(c => c.source === 'vision') || s.via === 'windows-visual';
  if (mode(before) !== mode(after)) return !!before.image?.data && !!after.image?.data
    && before.window === after.window && JSON.stringify(before.image.bounds) === JSON.stringify(after.image.bounds)
    && before.image.data !== after.image.data;
  return screenFingerprint(before) !== screenFingerprint(after);
}
export class RecoveryEngine {
  private counts = new Map<string, number>();
  private total = 0;
  diagnose(error: string): 'reobserve' | 'user' | 'stop' {
    if (/password|captcha|\botp\b|\bmfa\b|permission|credits|402|401|403|selected model.*image|does not support image/i.test(error)) return 'user';
    if (/stale|control_changed|control_covered|control_offscreen|not_selectable|not_checkable|ambiguous_or_missing_option|unavailable form control|invalid answer|low confidence|usable.*plan|invalid.*plan|invalid.*action|no usable action|JSON|malformed|unsupported computer action|unanswered visible questions|no.*progress|not.*verified|could not.*verify|not_found|screen.*changed|window.*moved|network|fetch failed|timed? ?out|temporar|HTTP 50[234]/i.test(error)) return 'reobserve';
    return 'stop';
  }
  retry(error: string): boolean {
    if (this.diagnose(error) !== 'reobserve' || ++this.total > 4) return false;
    const count = (this.counts.get(error) || 0) + 1; this.counts.set(error, count);
    return count <= 2;
  }
  progress() { this.counts.clear(); this.total = 0; }
}
export class LoopDetector {
  private attempts = new Map<string, number>();
  check(action: unknown, screen: FormSnapshot) {
    const stable = action && typeof action === 'object'
      ? Object.fromEntries(Object.entries(action).filter(([key]) => !['actionId', 'confidence', 'reason', 'requiresConfirmation'].includes(key))) : action;
    const key = JSON.stringify(stable) + screenFingerprint(screen);
    const n = (this.attempts.get(key) || 0) + 1; this.attempts.set(key, n);
    if (n > 2) throw new Error("I couldn't safely determine the next action: the same target and screen repeated without progress.");
  }
}
