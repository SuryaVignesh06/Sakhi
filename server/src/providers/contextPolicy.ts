import type { ChatMessage } from './types.js';
const STOP = new Set(['this', 'that', 'with', 'from', 'have', 'what', 'please', 'about', 'your', 'would', 'could', 'hello', 'thanks']);
export function relevantText(query: string, text: string): boolean {
  const words = [...new Set(query.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [])].filter(w => !STOP.has(w));
  return words.length > 0 && words.some(w => text.toLowerCase().includes(w));
}
export function boundedHistory(messages: ChatMessage[]): ChatMessage[] {
  let remaining = 12_000;
  const result: ChatMessage[] = [];
  for (const m of messages.slice(-6).reverse()) {
    if (!remaining) break;
    const content = m.content.slice(0, Math.min(4000, remaining));
    remaining -= content.length;
    result.unshift({ role: m.role, content });
  }
  return result;
}
