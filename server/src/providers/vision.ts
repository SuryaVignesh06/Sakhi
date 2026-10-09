import type { Provider } from './types.js';
import { providers } from './manager.js';
import { assertSelection, currentSelection } from './selection.js';

export type VisionModel = { provider: Provider; model: string };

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
  if (supported === false) throw new Error(`${preferred.model} does not support image input, so it cannot read screenshots. Select an image-capable model to operate the screen. Sakhi will not switch models automatically.`);
  // Unknown metadata is not permission to select another model.
  return preferred;
}
