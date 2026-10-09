import { providers } from './manager.js';
import { completeText } from './complete.js';
import type { ProviderId, ChatMessage } from './types.js';

export type ReasoningTask = 'relevance_check' | 'link_follow_decision' | 'sufficiency_check' | 'synthesis' | 'intent_check';
export interface ReasoningRequest { task: ReasoningTask; prompt: string; context?: string }
export interface ReasoningResponse { provider: ProviderId; model_name: string; content: string; latency_ms: number }

export async function executeReasoningTask(request: ReasoningRequest): Promise<ReasoningResponse> {
  const start = Date.now();
  // resolve inherits the selection pinned to the current turn.
  const { provider, model } = await providers.resolve();
  const messages: ChatMessage[] = [];
  if (request.context) messages.push({ role: 'system', content: request.context });
  messages.push({ role: 'user', content: request.prompt });
  const content = await completeText(provider, { model, messages, temperature: 0.2, maxTokens: request.task === 'synthesis' ? 2000 : 600 });
  return { provider: provider.id, model_name: model, content, latency_ms: Date.now() - start };
}
