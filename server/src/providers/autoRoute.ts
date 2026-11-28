import { providers } from './manager.js';
import { isUnusable } from './unusable.js';
import { determineMode } from '../mode/connectivity.js';
import { db } from '../db/client.js';
import { asksToManipulateScreen, asksToPointOnScreen, asksToReadScreen } from '../agents/router.js';
import type { ModelInfo, Provider, ProviderId } from './types.js';

/**
 * Picking the right model for the job, by itself.
 *
 * The owner chooses a model, and for most turns that is the model that
 * answers. But a choice made for chatting is often the wrong one for the job
 * at hand: a small local model cannot see the screen, cannot call tools, and
 * reasons slowly on a CPU. When the turn needs something the chosen model
 * lacks, Sakhi switches — to a model that can see for screen and picture
 * work, one that can act for actions, a stronger one for heavy reasoning —
 * and says so in the chat. Owners who want the old "always exactly my model"
 * behaviour turn "Smart model switching" off (setting `models.autoSwitch`).
 *
 * Preference order: a fast cloud model when online (latency matters more
 * than anything else for an assistant), a capable local model when offline.
 * Models that have already refused (credits, auth) are never picked.
 */

export type Need = 'vision' | 'tools' | 'reasoning';
export interface ModelChoice { provider: Provider; model: string }
export interface Switch extends ModelChoice { need: Need; reason: string; from: { provider: string; model: string } }

/** Seams for tests. */
export const autoRouteSystem = { online: async () => (await determineMode().catch(() => ({ mode: 'offline' as const }))).mode === 'online' };

const SETTING = 'models.autoSwitch';
export async function autoSwitchEnabled(): Promise<boolean> {
  if (process.env.SAKHI_AUTO_MODEL === 'off') return false;
  const v = await db.getSetting(SETTING).catch(() => null);
  return v !== 'off';
}
export async function setAutoSwitch(on: boolean): Promise<void> {
  await db.setSetting(SETTING, on ? 'on' : 'off');
}

/* ── What a turn needs ────────────────────────────────────────────────── */
const ACTION = /^\s*(?:(?:hey\s+)?sakhi[, ]+)?(?:please\s+|can you\s+|could you\s+)?(?:open|launch|start|close|play|pause|click|type|write|send|create|make|save|delete|move|rename|copy|paste|search|find|set|turn|switch|install|download|book|fill|reply|message|email|schedule|remind|organi[sz]e|clean|lock|restart|shut)\b/i;
const HEAVY = /\b(?:explain\s+why|analy[sz]e|compare|evaluate|pros and cons|step[- ]by[- ]step|plan\b|strategy|debug|refactor|write (?:a|an|the) (?:program|script|function|essay|report|article|proposal)|prove|derive|calculate|solve)\b/i;

export function needsOf(message: string, opts: { images?: boolean; deep?: boolean } = {}): Need[] {
  const needs: Need[] = [];
  const t = message.trim();
  if (opts.images || asksToReadScreen(t) || asksToPointOnScreen(t) || asksToManipulateScreen(t)
    || /\b(?:on|from|in)\s+(?:my|the|this)\s+screen\b|\bscreenshot\b|\bwhat(?:'s| is) (?:this|that) (?:on|in)\b/i.test(t)) needs.push('vision');
  if (ACTION.test(t)) needs.push('tools');
  if (opts.deep || HEAVY.test(t) || t.length > 600) needs.push('reasoning');
  return needs;
}

/* ── What a model can do ──────────────────────────────────────────────── */
async function infoFor(p: Provider, model: string): Promise<ModelInfo | undefined> {
  const list = await p.listModels().catch(() => [] as ModelInfo[]);
  return list.find((m) => m.id === model);
}
async function canSee(p: Provider, model: string): Promise<boolean | undefined> {
  if (typeof p.modelSupportsVision === 'function') return p.modelSupportsVision(model).catch(() => undefined);
  return (await infoFor(p, model))?.supportsVision;
}
async function canAct(p: Provider, model: string): Promise<boolean | undefined> {
  if (!p.supportsTools) return false;
  if (typeof p.modelSupportsTools === 'function') return p.modelSupportsTools(model).catch(() => undefined);
  return (await infoFor(p, model))?.supportsTools;
}

/** The newest fast "flash"-class Gemini model (or a pro one for reasoning). */
function pickGemini(models: ModelInfo[], need: Need): string | undefined {
  const ok = models.filter((m) => /^(?:models\/)?gemini-\d/i.test(m.id) && !/(?:lite|tts|image|embedding|live|audio|thinking-exp|vision-exp)/i.test(m.id)
    && !isUnusable('gemini', m.id));
  const ver = (id: string) => Number(id.match(/gemini-(\d+(?:\.\d+)?)/i)?.[1] ?? 0);
  const stable = (id: string) => (/preview|exp/i.test(id) ? 0 : 1);
  const rank = (pattern: RegExp) => ok.filter((m) => pattern.test(m.id))
    .sort((a, b) => stable(b.id) - stable(a.id) || ver(b.id) - ver(a.id))[0]?.id;
  return (need === 'reasoning' ? rank(/-pro\b/i) : undefined) ?? rank(/-flash\b/i) ?? ok[0]?.id;
}

function pickOpenRouter(models: ModelInfo[], need: Need): string | undefined {
  const ok = models.filter((m) => !isUnusable('openrouter', m.id));
  const prefs = need === 'reasoning'
    ? [/^google\/gemini-[\d.]+-pro$/i, /^anthropic\/claude-.*sonnet/i, /^openai\/gpt-4o$/i, /^google\/gemini-[\d.]+-flash$/i]
    : [/^google\/gemini-[\d.]+-flash$/i, /^openai\/gpt-4o-mini$/i, /^anthropic\/claude-.*haiku/i];
  for (const re of prefs) {
    const hit = ok.filter((m) => re.test(m.id) && (need !== 'vision' || m.supportsVision !== false) && (need !== 'tools' || m.supportsTools !== false))
      .sort((a, b) => b.id.localeCompare(a.id))[0];
    if (hit) return hit.id;
  }
  return undefined;
}

/** The best model on this machine for one need, or null when nothing better is reachable. */
export async function bestFor(need: Need, online: boolean): Promise<ModelChoice | null> {
  if (online) {
    for (const id of ['gemini', 'openrouter'] as ProviderId[]) {
      const p = providers.get(id);
      if (!(await p.isConfigured().catch(() => false))) continue;
      const models = await p.listModels().catch(() => [] as ModelInfo[]);
      const model = id === 'gemini' ? pickGemini(models, need) : pickOpenRouter(models, need);
      if (model) return { provider: p, model };
    }
  }
  /* Offline, or no cloud key: the most capable local model that has what is needed. */
  for (const id of ['ollama', 'lmstudio'] as ProviderId[]) {
    const p = providers.get(id);
    if (!(await p.isConfigured().catch(() => false))) continue;
    const models = (await p.listModels().catch(() => [] as ModelInfo[])).filter((m) => !/[:@-]cloud\b/i.test(m.id) && !isUnusable(id, m.id));
    const fit = models.filter((m) => need === 'vision' ? m.supportsVision : need === 'tools' ? m.supportsTools : m.supportsTools);
    if (fit.length) return { provider: p, model: fit[0].id };
  }
  return null;
}

const WHY: Record<Need, string> = {
  vision: 'it can see the screen and pictures',
  tools: 'it can use tools to act on your computer',
  reasoning: 'it reasons better for a task like this',
};

/**
 * The model this turn should run on: the chosen one, or a better one for
 * what the turn needs. Null means "keep the chosen model".
 */
export async function routeModel(chosen: ModelChoice, needs: Need[]): Promise<Switch | null> {
  if (!needs.length || !(await autoSwitchEnabled())) return null;
  const online = await autoRouteSystem.online();
  const from = { provider: chosen.provider.id, model: chosen.model };
  for (const need of needs) {
    let lacking = false;
    if (need === 'vision') lacking = (await canSee(chosen.provider, chosen.model)) === false;
    else if (need === 'tools') lacking = (await canAct(chosen.provider, chosen.model)) === false;
    /* "Better reasoning" only upgrades a small on-device model, and only when a cloud model is reachable. */
    else lacking = chosen.provider.isLocal && online;
    if (!lacking) continue;
    const best = await bestFor(need, online);
    if (!best || (best.provider.id === chosen.provider.id && best.model === chosen.model)) continue;
    /* Whatever it switches to must still cover everything else this turn needs. */
    if (needs.includes('vision') && need !== 'vision' && (await canSee(best.provider, best.model)) === false) continue;
    if (needs.includes('tools') && need !== 'tools' && (await canAct(best.provider, best.model)) === false) continue;
    return { ...best, need, from, reason: `${chosen.model} can't do this as well, so Sakhi used ${best.model} — ${WHY[need]}.` };
  }
  return null;
}

/** A model that can see, for a look at the screen in the middle of a turn whose model cannot. */
export async function visionStandIn(): Promise<ModelChoice | null> {
  if (!(await autoSwitchEnabled())) return null;
  return bestFor('vision', await autoRouteSystem.online());
}
