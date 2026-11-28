import { visionStandIn } from './autoRoute.js';
import type { Provider } from './types.js';
import { providers } from './manager.js';
import { assertSelection, currentSelection } from './selection.js';

export type VisionModel = { provider: Provider; model: string };

/** What to say when the selected model cannot take a picture. One wording, wherever it is found out. */
export function cannotSeeImages(model: string): string {
  return `${model} does not support image input, so it cannot read the screen. Pick a model that accepts images in the model picker and ask again. Sakhi will not switch models automatically.`;
}

/**
 * A provider's own way of saying the same thing, after the request was sent.
 *
 * The check below reads the provider's model list, and that list is not
 * always to hand — a slow network, a model the list describes wrongly. The
 * request then goes out and the provider refuses it in its own words
 * (OpenRouter: `HTTP 404 — No endpoints found that support image input`),
 * which reads as a broken app rather than a model that cannot see.
 */
const NO_IMAGE = /support image input|image input is not|do(?:es)? not support (?:images?|vision)|(?:image_url|images?|vision|multimodal)[^.]{0,40}(?:not|un)\s*supported/i;
export function explainVisionError(model: string, error: unknown): Error {
  const message = String((error as Error)?.message ?? error);
  return NO_IMAGE.test(message) ? new Error(cannotSeeImages(model)) : error instanceof Error ? error : new Error(message);
}

/** Models of this provider that do accept images — for telling the user what to pick, never for picking. */
export async function modelsThatSee(provider: Provider, like: string, limit = 3): Promise<string[]> {
  const seeing = (await provider.listModels().catch(() => []))
    .filter(m => m.supportsVision === true && m.id !== like && !/safety|guard|moderation/i.test(m.id));
  /* Someone on a free model is shown free ones first. */
  const free = seeing.filter(m => m.id.endsWith(':free'));
  return (like.endsWith(':free') && free.length ? free : seeing).slice(0, limit).map(m => m.id);
}

/** Screen work must use exactly the user's selected provider and model. */
export async function resolveVision(preferred?: VisionModel, signal?: AbortSignal): Promise<VisionModel | undefined> {
  signal?.throwIfAborted();
  const selected = currentSelection();
  if (!preferred && selected?.provider && selected.model) preferred = { provider: providers.get(selected.provider), model: selected.model };
  if (!preferred) return undefined;
  assertSelection(preferred.provider.id, preferred.model);
  const supported = typeof preferred.provider.modelSupportsVision === 'function'
    ? await preferred.provider.modelSupportsVision(preferred.model).catch(() => undefined)
    : typeof preferred.provider.listModels === 'function'
      ? (await preferred.provider.listModels().catch(() => [])).find(model => model.id === preferred.model)?.supportsVision
      : undefined;
  signal?.throwIfAborted();
  if (supported === false) {
    /* Smart switching: a model that can see does the looking (providers/autoRoute.ts). */
    const standIn = await visionStandIn().catch(() => null);
    if (standIn) return standIn;
    throw new Error(cannotSeeImages(preferred.model));
  }
  // Unknown metadata is not permission to select another model.
  return preferred;
}
