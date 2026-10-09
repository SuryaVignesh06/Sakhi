import crypto from 'node:crypto';
import fs from 'node:fs';
import { getPolicy } from '../gateway/policy.js';
import { canonicalise, restrictedMatcher } from '../gateway/scope.js';
import type { GuestScope } from '../gateway/types.js';
import { announce, contributeStatus, onLock, ownerOnlyVoice, spendProof, type Actor } from './session.js';
import { logTrust, readPlain, removeFile, writePlain } from './vault.js';

/**
 * Guest Voice Mode: someone else may talk to Sakhi for a while.
 *
 * This is a scope, not a switch that turns checks off. While it is on, a
 * spoken request from a voice that is not the owner's is still not the
 * owner's — it runs as a `guest` principal that holds only what the owner
 * chose when starting the session, and every action it leads to is judged by
 * the gateway against that scope.
 *
 * It starts only from a fresh owner verification (the PIN here, or the PIN
 * entered on a paired phone that is allowed to manage security). Asking for
 * it out loud does nothing: there is no tool, intent or phrase that reaches
 * `startGuest`. It ends on its clock, when the owner ends it, when Sakhi is
 * locked, and when Sakhi restarts.
 */

const FILE = 'guest-session.json';

export interface GuestSession {
  id: string;
  startedAt: number;
  expiresAt: number;
  startedBy: Actor;
  scope: GuestScope;
}

const isSession = (v: unknown): v is GuestSession => {
  const x = v as GuestSession;
  return !!x && typeof x.id === 'string' && Number.isFinite(x.startedAt) && Number.isFinite(x.expiresAt) && !!x.scope && !!x.startedBy;
};

/** The narrowest thing that is still a conversation: it can answer, and that is all. */
export const DEFAULT_GUEST_SCOPE: GuestScope = {
  tools: [], roots: [], apps: [], allowWrites: false, autoLowRisk: true, memory: false, schedule: false, external: 'deny',
};

/**
 * Tools a guest may never be given, whatever the owner ticks.
 *
 * Each one reaches something that is the owner's alone — a shell, the
 * connected accounts, the owner's memory of themselves — or changes how
 * Sakhi behaves afterwards. `memory` is governed by its own switch.
 */
export const GUEST_NEVER = new Set(['terminal', 'local', 'remote', 'demo', 'apps']);
export const GUEST_OFFERABLE = ['research', 'browser', 'media', 'files', 'filesystem', 'create_file', 'image', 'desktop', 'clipboard'];

const MAX_MINUTES = 8 * 60;

let session: GuestSession | null = null;
let timer: NodeJS.Timeout | null = null;

export class GuestRejected extends Error {
  constructor(message: string) { super(message); this.name = 'GuestRejected'; }
}

function cleanScope(raw: Partial<GuestScope> | undefined): GuestScope {
  const s = raw ?? {};
  const list = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()))] : []);
  const tools = list(s.tools);
  for (const t of tools) {
    if (GUEST_NEVER.has(t) || !GUEST_OFFERABLE.includes(t)) throw new GuestRejected(`A guest cannot be given "${t}".`);
  }

  /* The gateway's own fence — the owner's restricted folders and the
     built-in ones. A guest folder may not be one, be inside one, or have one
     inside it; sharing a folder is never a way around a restriction. */
  const fenced = restrictedMatcher(getPolicy().restrictedPaths);
  const roots: string[] = [];
  for (const raw of list(s.roots)) {
    const c = canonicalise(raw);
    if (!c.ok) throw new GuestRejected(`"${raw}" is not a usable folder.`);
    if (!fs.existsSync(c.path) || !fs.statSync(c.path).isDirectory()) throw new GuestRejected(`"${c.path}" is not an existing folder.`);
    if (fenced.is(c.path) || fenced.inside(c.path)) {
      throw new GuestRejected(`"${c.path}" is, or contains, a restricted location, so a guest cannot be given it.`);
    }
    const lower = c.path.toLowerCase();
    if (!roots.some((r) => r.toLowerCase() === lower)) roots.push(c.path);
  }
  if (roots.length && !tools.some((t) => t === 'files' || t === 'filesystem')) {
    throw new GuestRejected('Folders were chosen but no file tool. Add "files" or remove the folders.');
  }

  return {
    tools, roots, apps: list(s.apps).slice(0, 20),
    allowWrites: s.allowWrites === true,
    autoLowRisk: s.autoLowRisk !== false,
    memory: s.memory === true,
    schedule: s.schedule === true,
    external: s.external === 'confirm' ? 'confirm' : 'deny',
  };
}

function arm() {
  if (timer) clearTimeout(timer);
  timer = null;
  if (!session) return;
  timer = setTimeout(() => { if (session && session.expiresAt <= Date.now()) endGuest('expired'); }, Math.max(0, session.expiresAt - Date.now()) + 25);
  timer.unref?.();
}

export interface GuestStart { minutes?: number; scope?: Partial<GuestScope>; proof?: string }

/**
 * Starts a guest session. `proof` must have been minted for exactly this, by
 * a PIN verified in the last minute, for this actor.
 */
export function startGuest(input: GuestStart, by: Actor): GuestSession {
  /* A guest is "a voice that is not the owner's". Until Owner-only voice is
     on, Sakhi does not tell voices apart, so there is nobody to be a guest. */
  if (!ownerOnlyVoice()) throw new GuestRejected('Turn on Owner-only voice first (Settings → Privacy & Security). Guest Voice Mode is for voices that are not yours.');
  if (spendProof(input.proof, 'guest.start', by.id) !== 'ok') {
    logTrust({
      operation: 'guest.start', decision: 'DENY', reasonCode: 'OWNER_AUTH_REQUIRED', principal: by,
      deviceId: by.kind === 'device' ? by.id : undefined,
      message: 'Guest Voice Mode was not started: the owner was not verified for it.',
    });
    throw new GuestRejected('Verify with your PIN to start Guest Voice Mode.');
  }
  const minutes = Math.round(Number(input.minutes ?? 30));
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > MAX_MINUTES) throw new GuestRejected('A guest session lasts between 1 minute and 8 hours.');
  const scope = cleanScope(input.scope);
  if (session) endGuest('replaced');

  const now = Date.now();
  session = { id: crypto.randomUUID(), startedAt: now, expiresAt: now + minutes * 60_000, startedBy: by, scope };
  try { writePlain(FILE, session); } catch { /* visibility only — the session lives in memory and dies with the process */ }
  arm();
  logTrust({
    operation: 'guest.start', risk: 'high', principal: by, deviceId: by.kind === 'device' ? by.id : undefined,
    args: {
      minutes: String(minutes), tools: scope.tools.join(', ') || 'none', folders: String(scope.roots.length),
      writes: String(scope.allowWrites), memory: String(scope.memory), external: scope.external,
    },
    message: `Guest Voice Mode started for ${minutes} minutes by ${by.label}.`,
  });
  announce();
  return session;
}

export type GuestEnd = 'expired' | 'revoked' | 'locked' | 'restart' | 'replaced' | 'device-disconnected';

export function endGuest(reason: GuestEnd, by?: Actor): boolean {
  if (!session) return false;
  const ended = session;
  session = null;
  if (timer) { clearTimeout(timer); timer = null; }
  removeFile(FILE);
  logTrust({
    operation: 'guest.end', principal: by, deviceId: by?.kind === 'device' ? by.id : undefined, args: { reason },
    message: `Guest Voice Mode ended (${reason}) after ${Math.max(1, Math.round((Date.now() - ended.startedAt) / 60_000))} minutes.`,
  });
  announce();
  return true;
}

/** The live session, or null. Expiry is checked here as well as on the timer. */
export function activeGuest(): GuestSession | null {
  if (session && session.expiresAt <= Date.now()) endGuest('expired');
  return session;
}

/**
 * Narrows the running session. Widening it means starting a new one, with a
 * new verification — a scope that could grow without the PIN would make the
 * PIN decorative.
 */
export function narrowGuest(patch: Partial<GuestScope>): GuestSession | null {
  const s = activeGuest();
  if (!s) return null;
  const next = cleanScope({ ...s.scope, ...patch });
  const within = (a: string[], b: string[]) => a.every((x) => b.some((y) => y.toLowerCase() === x.toLowerCase()));
  const wider = !within(next.tools, s.scope.tools) || !within(next.roots, s.scope.roots) || !within(next.apps, s.scope.apps)
    || (next.allowWrites && !s.scope.allowWrites) || (next.memory && !s.scope.memory) || (next.schedule && !s.scope.schedule)
    || (next.autoLowRisk && !s.scope.autoLowRisk) || (next.external === 'confirm' && s.scope.external === 'deny');
  if (wider) throw new GuestRejected('That would give the guest more than they have now. End this session and start a new one to widen it.');
  s.scope = next;
  try { writePlain(FILE, s); } catch { /* as above */ }
  logTrust({ operation: 'guest.narrow', message: 'The guest session was narrowed.' });
  announce();
  return s;
}

/* A device that started the session and is then disconnected takes the session with it. */
export function endGuestStartedBy(deviceId: string) {
  if (session?.startedBy.kind === 'device' && session.startedBy.id === deviceId) endGuest('device-disconnected');
}

/**
 * Called once at startup. A guest session never survives a restart: the
 * owner started it for the people in the room at the time, and Sakhi coming
 * back up is not the owner saying so again.
 */
export function closeStaleGuest() {
  const s = readPlain(FILE, isSession);
  if (s.state === 'missing') return;
  removeFile(FILE);
  logTrust({ operation: 'guest.end', args: { reason: 'restart' }, message: 'A guest session from before the restart was closed.' });
}

onLock(() => { endGuest('locked'); });

contributeStatus(() => {
  const s = activeGuest();
  return { guest: s ? { id: s.id, startedAt: s.startedAt, expiresAt: s.expiresAt, startedBy: s.startedBy.label, scope: s.scope } : null };
});

/** For tests. */
export function _resetGuest() {
  session = null;
  if (timer) { clearTimeout(timer); timer = null; }
  removeFile(FILE);
}
