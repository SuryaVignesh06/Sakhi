import fs from 'node:fs';
import { tools, type ToolDefinition } from '../tools/registry.js';
import { answerPermission, listPending } from '../tools/permissions.js';
import { trustFile, setTrustProtector } from '../trust/vault.js';
import { _resetPinMemory } from '../trust/pin.js';
import { _resetSessions } from '../trust/session.js';
import { _resetSupervisor } from '../trust/supervisor.js';
import { _resetGuest } from '../trust/guest.js';
import { _resetVoice, setSpeakerEngine, type SpeakerEngine } from '../trust/voice.js';
import { fakeSeal } from './trust-env.js';
import { updatePolicy } from '../gateway/policy.js';
import { canLoosen } from '../gateway/catalog.js';
import { setPin } from '../trust/pin.js';

/** The owner's switch, as Settings would set it. */
export const voiceOnly = (enabled: boolean) => { updatePolicy({ trust: { ownerOnlyVoice: enabled } }, canLoosen); };

/** A PIN, and Owner-only voice switched on: the fully protected setup. */
export async function protectFully(pin: string) {
  const out = await setPin(pin, { firstTime: true });
  if (!out.ok) throw new Error('could not set the test PIN');
  voiceOnly(true);
}

/* Shared by the trust, learning and autonomy tests. Every executor is a
   recorder: the question each test asks is whether the code that would have
   touched the machine was reached. */

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const parse = (s: string) => JSON.parse(s);

/** Replaces a tool's body with a recorder. The gateway still sees the real tool name. */
export function spy(name: string, extra: Partial<ToolDefinition> = {}, respond: (args: any) => unknown = () => ({ success: true, content: 'ok' })) {
  const calls: any[] = [];
  tools.register({
    name, title: name, description: 'recorder', requiresPermission: true,
    schema: { type: 'object', properties: {} },
    run: async (args: any) => { calls.push(args); const out = respond(args); return typeof out === 'string' ? out : JSON.stringify(out); },
    ...extra,
  } as ToolDefinition);
  return calls;
}

export async function card(tool: string): Promise<{ id: string; tool: string }> {
  for (let i = 0; i < 400; i++) {
    const p = listPending().find((x) => x.tool === tool);
    if (p) return p;
    await sleep(5);
  }
  throw new Error(`no approval card appeared for ${tool}`);
}

export function clearCards() {
  for (const p of listPending()) answerPermission(p.id, false);
}

/** Back to "nothing was ever set up". */
export function resetTrust() {
  clearCards();
  voiceOnly(false);
  _resetGuest();
  _resetSupervisor();
  _resetSessions();
  _resetPinMemory();
  _resetVoice();
  setTrustProtector(fakeSeal);
  for (const f of ['owner-auth.vault', 'owner-enrolled.vault', 'trust-state.json', 'protection.json', 'standing-approvals.json', 'access-grant.json', 'voice-profile.vault', 'guest-session.json', 'rules.json', 'observations.jsonl']) {
    try { fs.unlinkSync(trustFile(f)); } catch { /* not there */ }
  }
}

/* ─── A SPEAKER MODEL THAT IS NOT ONE ──────────────────────────────────
   Synthetic "voices": the first sample of a clip says who is speaking, and
   the engine returns that speaker's direction with a little of the clip
   mixed in. It exercises every branch of the matching code; it says nothing
   about how well a real model tells real voices apart. */

const DIM = 16;
const direction = (speaker: number) => {
  const v = new Float32Array(DIM);
  /* Each synthetic speaker points along its own axis, with a little shared
     tilt — so two different speakers are clearly apart, and a blend of two
     passes through "can't tell" on the way from one to the other. */
  for (let i = 0; i < DIM; i++) v[i] = i === speaker % DIM ? 1 : 0.02;
  return v;
};

export const OWNER_VOICE = 1;
export const STRANGER_VOICE = 5;

/** `seconds` of synthetic "speech" by `speaker`. `mix` blends in another speaker (0..1). */
export function clip(speaker: number, seconds = 3, mix = 0): Float32Array {
  const pcm = new Float32Array(Math.floor(16000 * seconds));
  for (let i = 0; i < pcm.length; i++) pcm[i] = 0.05 * Math.sin(i / 7 + speaker);
  pcm[0] = speaker;
  pcm[1] = mix;
  return pcm;
}

export interface FakeEngine extends SpeakerEngine { calls: number; mode: 'ok' | 'throw' | 'missing' | 'nan' | 'wrong-dim' | 'empty' }

export function fakeEngine(): FakeEngine {
  const e: FakeEngine = {
    calls: 0, mode: 'ok',
    available: () => (e.mode === 'missing' ? { ok: false, reason: 'not installed (test)' } : { ok: true, model: 'fake' }),
    async embed(pcm) {
      e.calls += 1;
      if (e.mode === 'throw') throw new Error('engine crashed');
      if (e.mode === 'empty') return new Float32Array(0);
      if (e.mode === 'wrong-dim') return new Float32Array(DIM + 3).fill(1);
      if (e.mode === 'nan') return new Float32Array(DIM).fill(Number.NaN);
      const who = direction(pcm[0]);
      const other = direction(STRANGER_VOICE + 3);
      const mix = pcm[1];
      const out = new Float32Array(DIM);
      for (let i = 0; i < DIM; i++) out[i] = who[i] * (1 - mix) + other[i] * mix;
      return out;
    },
  };
  setSpeakerEngine(e);
  return e;
}
