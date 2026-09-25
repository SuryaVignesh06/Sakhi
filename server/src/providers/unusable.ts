/**
 * Models that answered, but only to say no.
 *
 * Ollama's /api/tags lists `:cloud` tags next to genuinely local ones with no
 * marker saying they are gated, and they are usually the only tags that
 * advertise tool support — so a box with one small local model and one cloud
 * tag picks the cloud tag as its fallback every single turn, and every single
 * turn it comes back `402 requires a subscription or usage credits`. The user
 * sees two failure toasts per message for a model they never chose.
 *
 * A payment or authorisation refusal is not a transient error: it will say the
 * same thing in ten seconds. So the pair is remembered and skipped, and the
 * memo is deliberately in-process only — restarting the server, or adding
 * credits and restarting, clears it without any state to clean up.
 */

const REFUSALS =
  /\b(401|402|403|payment required|requires a subscription|usage credits|upgrade for access|insufficient[_ ]quota|billing|not authorized|unauthorized|invalid api key)\b/i;

/** True when this error means "and it will keep saying no". */
export function isHardRefusal(error: string | undefined): boolean {
  return Boolean(error) && REFUSALS.test(error!);
}

const unusable = new Map<string, { reason: string; at: number }>();

const key = (providerId: string, model: string) => `${providerId}/${model}`;

/** Records a pair as unusable, but only for errors that will not clear. */
export function markUnusable(providerId: string, model: string, error?: string): boolean {
  if (!isHardRefusal(error)) return false;
  unusable.set(key(providerId, model), { reason: error!.slice(0, 200), at: Date.now() });
  return true;
}

export function isUnusable(providerId: string, model: string): boolean {
  return unusable.has(key(providerId, model));
}

export function whyUnusable(providerId: string, model: string): string | undefined {
  return unusable.get(key(providerId, model))?.reason;
}

/** Exposed so a settings change — a new key, a new subscription — can retry. */
export function clearUnusable(providerId?: string) {
  if (!providerId) {
    unusable.clear();
    return;
  }
  for (const k of unusable.keys()) {
    if (k.startsWith(`${providerId}/`)) unusable.delete(k);
  }
}

/** For diagnostics. */
export function listUnusable(): { provider: string; model: string; reason: string }[] {
  return [...unusable.entries()].map(([k, v]) => {
    const i = k.indexOf('/');
    return { provider: k.slice(0, i), model: k.slice(i + 1), reason: v.reason };
  });
}
