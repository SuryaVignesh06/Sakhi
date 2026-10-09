import { AsyncLocalStorage } from 'node:async_hooks';
import type { ProviderId } from './types.js';

type Selection = { provider?: ProviderId; model?: string };
const selections = new AsyncLocalStorage<Selection>();

export const currentSelection = () => selections.getStore();
export function withSelection<T>(selection: Selection, work: () => T): T {
  return selections.run({ ...selection }, work);
}
export function assertSelection(provider: ProviderId, model: string): void {
  const selected = currentSelection();
  if (selected && (selected.provider && selected.provider !== provider || selected.model && selected.model !== model)) {
    throw new Error(`This task is locked to ${selected.provider || 'the selected provider'} / ${selected.model || 'the selected model'}. Automatic model switching is disabled.`);
  }
}
export function pinSelection(provider: ProviderId, model: string): void {
  assertSelection(provider, model);
  const selected = currentSelection();
  if (selected) { selected.provider = provider; selected.model = model; }
}
