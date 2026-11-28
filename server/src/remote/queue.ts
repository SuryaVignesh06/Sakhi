import { db } from '../db/client.js';
import { WORKSPACE_ID, hostDevice } from '../workspace/identity.js';
import { audit } from '../workspace/audit.js';
import { getAction, validateParams, InvalidParams, NeedsInput, type ActionContext, type Risk } from './registry.js';
import { deviceBus, type RemoteActionView } from './bus.js';
import { recordDesktop } from './screenContext.js';
import { bindingOf, guard, precheck, type GuardInput } from '../gateway/gateway.js';
import { runInTurn } from '../gateway/context.js';
import { hub } from '../events/emitter.js';
import { devicePrincipal, LOCAL_USER } from '../gateway/principal.js';
import { getPolicy } from '../gateway/policy.js';
import { issueApproval } from '../tools/permissions.js';
import { toast } from '../notify/toast.js';
import type { Principal } from '../gateway/types.js';

/**
 * The life of a remote action.
 *
 *   queued → planning → waiting_for_permission → executing → completed
 *                                                    ↑     ↘ failed
 *                                    waiting_for_input     ↘ cancelled
 *
 * `waiting_for_input` is the executor stopping to ask a question it cannot
 * answer itself — which browser profile, say. The answer lands in the params
 * and the action starts again from the top; see `answerAction`.
 *
 * Every transition is written to the database and pushed to every device, so
 * the phone's execution card is showing state that actually exists rather than
 * an animation timed to look plausible.
 *
 * Actions queue rather than fail when the desktop is offline. That is the
 * behaviour section 31 asks for and it is also the honest one: "I will do this
 * when your computer is back" is true, and "I cannot do that" is not.
 */

export type ActionState =
  | 'queued' | 'planning' | 'waiting_for_permission' | 'waiting_for_input'
  | 'executing' | 'completed' | 'failed' | 'cancelled';

export interface EnqueueInput {
  action: string;
  params: Record<string, unknown>;
  originDeviceId?: string | null;
  originDeviceName?: string | null;
  conversationId?: string | null;
  /**
   * The person at the computer pressed the confirmation there, in the same
   * request. Honoured for the desktop only: a phone that could send this with
   * its own request would be approving what it asked for.
   */
  confirmed?: boolean;
  /**
   * An action that must finish first. "Open YouTube and play the first
   * video" is two actions, and the second is meaningless until the first
   * has put YouTube on the screen.
   */
  after?: string | null;
}

/** Actions waiting on another: id → the id they follow. In memory; a restart ends the chain. */
const follows = new Map<string, string>();

/**
 * Holds an action until the one before it is done. Resolves true to go ahead,
 * false when the one before failed or was cancelled — acting on a screen that
 * never appeared would only do something wrong.
 */
async function waitForPrevious(id: string, signal: AbortSignal): Promise<boolean> {
  const prev = follows.get(id);
  if (!prev) return true;
  const end = Date.now() + 10 * 60_000;
  let announced = false;
  while (Date.now() < end && !signal.aborted) {
    const row = await db.raw.remoteAction.findUnique({ where: { id: prev }, select: { state: true } });
    if (!row || row.state === 'completed') { follows.delete(id); return true; }
    if (row.state === 'failed' || row.state === 'cancelled') { follows.delete(id); return false; }
    if (!announced) {
      announced = true;
      await transition(id, { statusText: 'Waiting for the step before' });
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  follows.delete(id);
  return !signal.aborted;
}

/**
 * Who an action is being run for.
 *
 * Taken from the stored row — the device that was authenticated when the
 * action was queued — and resolved to its grants as they are NOW. A phone
 * whose permission was switched off after it queued something does not get
 * to run it.
 */
async function principalOf(originDeviceId: string | null | undefined): Promise<Principal> {
  if (!originDeviceId || originDeviceId === await hostDevice()) return LOCAL_USER;
  return devicePrincipal(originDeviceId);
}

/** The request the security gateway judges for one queued action. */
async function gatewayInput(
  def: { name: string; title: string; permission: string; risk: Risk },
  params: Record<string, unknown>,
  originDeviceId: string | null | undefined,
  signal: AbortSignal,
  correlationId?: string,
): Promise<GuardInput> {
  return {
    tool: 'remote', args: params, origin: 'remote-queue', channel: 'remote',
    remote: { name: def.name, title: def.title, permission: def.permission, risk: def.risk },
    principal: await principalOf(originDeviceId),
    /* The queue runs a named entry of the action table; no agent's grant
       applies to it, whichever turn happened to enqueue it. */
    agent: null,
    signal, correlationId, noPrompt: true, title: def.title,
  };
}

const inFlight = new Map<string, AbortController>();

/* ─── WHOSE ACTION IT IS ──────────────────────────────────────────────
   An action belongs to the device that asked for it. That device, and the
   computer it acts on, may see it, stop it and answer its questions. Another
   paired phone may not — it does not learn that the action exists — unless
   it was given the "manage security" permission on the desktop, which is the
   one permission that is about overseeing what others do.

   The caller is always the device a route resolved from its token. Nothing
   here reads a device id, a role or an "approved" flag out of a request. */

/** The device a route authenticated. */
export interface Viewer { id: string; kind: string }

async function oversees(deviceId: string): Promise<boolean> {
  const p = await devicePrincipal(deviceId);
  return p.kind === 'device' && p.scopes?.security === true;
}

async function mayAccess(row: { originDeviceId?: string | null }, by?: Viewer): Promise<boolean> {
  if (!by) return true;                                   // server code, not a caller
  if (by.kind === 'desktop') return true;
  if (row.originDeviceId && row.originDeviceId === by.id) return true;
  return oversees(by.id);
}

/**
 * Tells the devices an action concerns that it changed: the computer, the
 * device that asked, and any phone allowed to oversee. It used to go to every
 * connected device, which handed each phone the others' requests and results.
 */
async function announceAction(view: RemoteActionView): Promise<void> {
  try {
    const targets = new Set<string>([await hostDevice()]);
    if (view.originDeviceId) targets.add(view.originDeviceId);
    for (const id of deviceBus.onlineDeviceIds()) {
      if (!targets.has(id) && await oversees(id)) targets.add(id);
    }
    for (const id of targets) deviceBus.send(id, { type: 'action', action: view });
  } catch { /* a notice that cannot be sent does not change the action */ }
}

/**
 * A phone's request is waiting for the owner: tell the phones that may answer
 * it — the ones allowed to manage security — wherever they are. The phone
 * that asked already has the card in front of it, and a phone that may not
 * oversee is not told another device's request exists.
 */
async function tellOverseers(actionId: string, asking: string, originDeviceId: string | null): Promise<void> {
  try {
    const rows = await db.raw.device.findMany({ where: { workspaceId: WORKSPACE_ID, revokedAt: null, kind: { not: 'desktop' } }, select: { id: true } });
    for (const { id } of rows) {
      if (id === originDeviceId || !(await oversees(id))) continue;
      deviceBus.notify(id, { type: 'device.control', deviceId: id, command: 'alert', payload: {
        kind: 'approval', id: actionId, actionId, canApprove: true, at: new Date().toISOString(),
        title: 'Sakhi is waiting for your approval', message: asking,
      } }, getPolicy().approvalTtlSeconds * 1000);
    }
  } catch { /* the action waits either way */ }
}

/** The question was answered, withdrawn or ran out: the notice on each phone goes with it. */
function approvalSettled(id: string) {
  const mine = (e: { type: string; payload?: unknown }) =>
    e.type === 'device.control' && (e.payload as { kind?: string; id?: string } | undefined)?.kind === 'approval' && (e.payload as { id?: string }).id === id;
  deviceBus.forget(mine);
  deviceBus.broadcast({ type: 'device.control', deviceId: '', command: 'alert', payload: { kind: 'approval-resolved', id } });
}

function toView(row: any): RemoteActionView {
  const def = getAction(row.action);
  return {
    id: row.id,
    action: row.action,
    title: def?.title ?? row.action,
    state: row.state,
    statusText: row.statusText ?? null,
    steps: safeArray(row.steps),
    params: safeObject(row.params),
    result: row.result ? safeObject(row.result) : null,
    prompt: row.prompt ? (safeObject(row.prompt) as RemoteActionView['prompt']) : null,
    error: row.error ?? null,
    originDeviceId: row.originDeviceId ?? null,
    targetDeviceId: row.targetDeviceId ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function safeArray(s: string | null): { at: string; text: string }[] {
  if (!s) return [];
  try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch { return []; }
}
function safeObject(s: string | null): Record<string, unknown> {
  if (!s) return {};
  try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}

const TERMINAL: ActionState[] = ['completed', 'failed', 'cancelled'];

/**
 * Writes state and tells every device about it, in that order.
 *
 * A terminal state is final. Without that guard, pressing Stop while the
 * action was still being set up did nothing visible: `cancelAction` wrote
 * `cancelled`, and `run` — already past that point and unaware — wrote
 * `executing` straight over the top a moment later. The card went back to
 * working and the user watched something they had just stopped carry on.
 *
 * Expressed as a conditional update so the check and the write are one
 * statement, rather than a read the next write can race.
 */
async function transition(
  id: string,
  patch: Record<string, unknown>,
  opts: { force?: boolean } = {}
): Promise<RemoteActionView | null> {
  try {
    if (!opts.force) {
      const { count } = await db.raw.remoteAction.updateMany({
        where: { id, state: { notIn: TERMINAL } },
        data: patch,
      });
      if (count === 0) return null;
    } else {
      await db.raw.remoteAction.update({ where: { id }, data: patch });
    }
    const row = await db.raw.remoteAction.findUnique({ where: { id } });
    if (!row) return null;
    const view = toView(row);
    void announceAction(view);
    return view;
  } catch {
    return null;
  }
}

export class ActionRejected extends Error {
  constructor(message: string, readonly reason: 'unknown' | 'permission' | 'params' | 'owner') {
    super(message);
    this.name = 'ActionRejected';
  }
}

/**
 * Accepts an action, checks it is allowed, and starts it if the desktop is here.
 *
 * Rejection happens before anything is written: a device that lacks the
 * permission does not get a queued action it will never be allowed to run.
 */
export async function enqueue(input: EnqueueInput): Promise<RemoteActionView> {
  const def = getAction(input.action);
  if (!def) throw new ActionRejected(`I do not know how to do “${input.action}”.`, 'unknown');

  let params: Record<string, unknown>;
  try {
    params = validateParams(def, input.params ?? {});
  } catch (e) {
    if (e instanceof InvalidParams) throw new ActionRejected(e.message, 'params');
    throw e;
  }

  /* Permission is checked against the device that ASKED. The phone is the one
     being trusted with the capability; the desktop is the thing it acts on.

     This is the gateway's early answer, so a device that lacks the scope — or
     has been disconnected, or is aiming at a protected location — never gets
     a queued action it could not run. It is not the authorisation: `run`
     asks again at the moment of execution. */
  const early = await precheck(
    await gatewayInput(def, params, input.originDeviceId, new AbortController().signal)
  );
  if (early.decision === 'DENY') throw new ActionRejected(early.message, 'permission');

  const target = await hostDevice();

  /* The host executes in this process, so if this code is running at all, the
     desktop is available. There is deliberately no 'is the desktop up' check
     here: when it is down the phone cannot reach this API in the first place,
     because the desktop is what serves it.

     That is an honest consequence of being local-first with no cloud relay,
     and it is why the offline story is 'the workspace keeps working, desktop
     actions wait' rather than 'commands queue in the cloud'. `drainQueue`
     still exists for the narrow real case: the process died between a row
     being created and its executor starting. */

  const row = await db.raw.remoteAction.create({
    data: {
      workspaceId: WORKSPACE_ID,
      action: def.name,
      params: JSON.stringify(params),
      originDeviceId: input.originDeviceId ?? null,
      targetDeviceId: target,
      conversationId: input.conversationId ?? null,
      state: 'queued',
      statusText: def.title,
      steps: JSON.stringify([]),
    },
  });

  if (input.after) follows.set(row.id, input.after);

  const view = toView(row);
  /* Broadcast, never recorded in the sync log.
     The log is the durable, replayed history of workspace ENTITIES — things
     that must converge on every device and survive a restart. An action is
     neither: it is a short-lived conversation between two devices with its own
     channel and its own endpoint. Logging it meant a phone reconnecting later
     replayed 'action created, state queued' over the finished state it had
     just fetched, and three cancelled actions came back as three cards saying
     Sakhi was still working. */
  void announceAction(view);

  await audit({
    deviceId: input.originDeviceId,
    deviceName: input.originDeviceName,
    kind: 'action',
    summary: `${def.title} — ${def.name}`,
    detail: JSON.stringify(params),
  });

  /* `confirmed` is honoured only when the request came from the computer
     itself — the person sitting at it pressed the button there. A phone's
     request never carries its own approval: an action that needs one waits,
     and is released by the computer or by the owner's PIN (`confirmAction`).
     An action planned by a model never carries it either. */
  const confirmedOnDevice = Boolean(input.confirmed) && Boolean(input.originDeviceId) && input.originDeviceId === target;

  /* Started, not awaited. The caller is an HTTP request from a phone and must
     get its action id back immediately; everything after this point streams
     over the device bus. */
  void run(row.id, def.name, params, confirmedOnDevice).catch((e) => {
    console.error('[remote] action crashed:', (e as Error).message);
  });

  return view;
}

/**
 * Confirms a paused action and lets it proceed.
 *
 * Who may say yes is not who asked. The person at the computer may. A phone
 * may only as the owner: it must hold the "manage security" permission and
 * the owner's PIN must have been entered on it for this very action
 * (`verifyOwner` spends that proof). The phone that queued the action is no
 * exception — asking for something is not authority to approve it.
 *
 * Saying no needs none of that: the device that asked, the computer, or an
 * overseeing phone may withdraw an action.
 *
 * The confirmation is good for the action exactly as it is stored — `run`
 * re-derives the request from the row and the approval is spent against
 * that — and it lapses if nobody answers in time.
 */
export async function confirmAction(
  id: string,
  granted: boolean,
  by?: Viewer,
  verifyOwner?: () => boolean,
): Promise<RemoteActionView | null> {
  const row = await db.raw.remoteAction.findUnique({ where: { id } });
  if (!row || row.state !== 'waiting_for_permission') return null;
  if (!(await mayAccess(row, by))) return null;

  const ttl = getPolicy().approvalTtlSeconds * 1000;
  if (Date.now() - new Date(row.updatedAt).getTime() > ttl) {
    approvalSettled(id);
    await audit({ kind: 'permission', summary: `Expired: ${row.action}` });
    return await transition(id, {
      state: 'cancelled',
      statusText: 'Expired',
      error: 'Nobody confirmed this in time, so it was not run. Ask again if you still want it.',
    });
  }

  if (!granted) {
    approvalSettled(id);
    await audit({ kind: 'permission', summary: `Declined: ${row.action}` });
    return await transition(id, {
      state: 'cancelled',
      statusText: 'Declined',
      error: 'You declined this action, so nothing was changed.',
    });
  }

  if (by && by.kind !== 'desktop') {
    if (!(await oversees(by.id))) {
      throw new ActionRejected('This needs approval at the computer. To approve from this phone, turn on “Manage security” for it on the desktop — it then asks for the owner’s PIN here.', 'permission');
    }
    if (!verifyOwner?.()) throw new ActionRejected('Enter the owner’s PIN to approve this.', 'owner');
    await audit({ deviceId: by.id, kind: 'permission', summary: `Approved with the PIN: ${row.action}` });
  }

  approvalSettled(id);
  void run(id, row.action, safeObject(row.params), true).catch(() => {});
  return toView(row);
}

/**
 * Answers the question an executor stopped on, and runs the action again.
 *
 * The answer must be one of the choices that were offered: the phone is
 * picking from a list the desktop wrote, not supplying a value of its own,
 * which keeps the "nothing executes that was not already in the registry"
 * property intact. Only the device that asked, the computer, or an overseeing
 * phone may answer.
 */
export async function answerAction(id: string, value: string, by?: Viewer): Promise<RemoteActionView | null> {
  const row = await db.raw.remoteAction.findUnique({ where: { id } });
  if (!row || row.state !== 'waiting_for_input') return null;
  if (!(await mayAccess(row, by))) return null;
  const prompt = safeObject(row.prompt) as { param?: string; choices?: { id: string }[] };
  if (!prompt.param || !Array.isArray(prompt.choices)) return null;
  if (!prompt.choices.some((c) => c && c.id === value)) return null;

  const params = { ...safeObject(row.params), [prompt.param]: value };
  const view = await transition(id, {
    state: 'queued',
    statusText: getAction(row.action)?.title ?? row.action,
    params: JSON.stringify(params),
    prompt: null,
  });
  if (!view) return null;
  /* The answer changed the action, so it is judged again as it now stands.
     One that needs a yes waits for it again: the approval it had was for the
     action before the answer, and is spent. */
  void run(id, row.action, params, false).catch(() => {});
  return view;
}

export async function cancelAction(id: string, by?: Viewer): Promise<boolean> {
  const row = await db.raw.remoteAction.findUnique({ where: { id } });
  if (!row) return false;
  if (!(await mayAccess(row, by))) return false;
  const ctrl = inFlight.get(id);
  if (ctrl) ctrl.abort();
  if (['completed', 'failed', 'cancelled'].includes(row.state)) return false;
  if (row.state === 'waiting_for_permission') approvalSettled(id);
  await transition(id, { state: 'cancelled', statusText: 'Cancelled', error: null });
  return true;
}

/**
 * Runs one action to completion.
 *
 * Steps are appended as the executor reports them, and each append is pushed —
 * this is what makes the phone's card a live list rather than a spinner.
 */
async function run(
  id: string,
  name: string,
  params: Record<string, unknown>,
  confirmed: boolean
): Promise<void> {
  const def = getAction(name);
  if (!def) {
    await transition(id, { state: 'failed', error: `Unknown action “${name}”.` });
    return;
  }

  /* Registered before anything can pause or block, so a Stop pressed during
     setup reaches the controller rather than finding nothing to abort. */
  const abort = new AbortController();
  inFlight.set(id, abort);

  if (!(await waitForPrevious(id, abort.signal))) {
    inFlight.delete(id);
    await transition(id, {
      state: 'failed',
      statusText: 'That did not work',
      error: 'Skipped, because the step before it did not finish.',
    });
    return;
  }

  if (!(await transition(id, { state: 'planning', statusText: def.title }))) {
    inFlight.delete(id);
    return; // Already cancelled.
  }

  /* ── The security gateway ────────────────────────────────────────
     Asked here, immediately before the executor, with the action as stored
     and the origin device's grants as they are now. Whatever was true when
     the action was queued — yesterday, for one that waited out a restart —
     is not consulted.

     `confirmed` becomes a single-use approval bound to this exact action;
     the gateway spends it only if the request still hashes to the same
     thing, and it cannot lift a denial. */
  const stored = await db.raw.remoteAction.findUnique({ where: { id }, select: { originDeviceId: true } });
  const request = await gatewayInput(def, params, stored?.originDeviceId, abort.signal, id);
  if (confirmed) request.approvalId = issueApproval(await bindingOf(request));
  const ticket = await guard(request);

  if (!ticket.allowed) {
    inFlight.delete(id);
    if (ticket.decision.decision === 'REQUIRE_APPROVAL') {
      await transition(id, {
        state: 'waiting_for_permission',
        statusText: `${def.title} — waiting for the owner to approve`,
      });
      if (request.principal?.kind === 'device') {
        const asking = `${request.principal.label} is asking to: ${def.title}.`;
        try {
          hub.emit('notification', { level: 'warn', message: `${asking} Approve or deny it under Phone Connection.` });
          /* Seen with Sakhi minimised or closed to the tray, too. */
          toast('Sakhi needs your approval', `${asking} Open Sakhi → Phone Connection to answer.`);
        } catch { /* a notice that cannot be shown does not change the wait */ }
        void tellOverseers(id, asking, stored?.originDeviceId ?? null);
      }
      return;
    }
    await transition(id, {
      state: 'failed',
      statusText: 'Not allowed',
      error: ticket.decision.message,
    });
    return;
  }

  const steps: { at: string; text: string }[] = [];
  let lastPush = 0;

  const ctx: ActionContext = {
    step: (text: string) => {
      steps.push({ at: new Date().toISOString(), text });
      /* Throttled to a push every 150ms so a chatty executor cannot flood a
         phone on mobile data; the final state always carries the full list. */
      const now = Date.now();
      if (now - lastPush > 150) {
        lastPush = now;
        void transition(id, { steps: JSON.stringify(steps), statusText: text });
      }
    },
    signal: abort.signal,
  };

  if (!(await transition(id, { state: 'executing', statusText: def.title }))) {
    inFlight.delete(id);
    ticket.finish({ ok: false, cancelled: true, note: 'Stopped before it started.' });
    return; // Stopped while it was being prepared.
  }

  try {
    /* Whatever the action does on the way — a screen task pressing buttons —
       is judged for the device that asked for it. */
    const result = await runInTurn({ channel: 'remote', correlationId: id, principal: request.principal }, () => def.run(params, ctx));
    if (abort.signal.aborted) {
      ticket.finish({ ok: false, cancelled: true });
      await transition(id, { state: 'cancelled', statusText: 'Cancelled', steps: JSON.stringify(steps) });
      return;
    }
    ticket.finish({ ok: true, note: result.summary });
    recordDesktop(name, params, { ok: true, summary: result.summary, data: result.data });
    await transition(id, {
      state: 'completed',
      statusText: result.summary,
      steps: JSON.stringify(steps),
      result: JSON.stringify({ summary: result.summary, ...(result.data ?? {}) }),
      error: null,
    });
  } catch (e) {
    const message = (e as Error).message;
    if (abort.signal.aborted || (e as Error).name === 'AbortError') {
      ticket.finish({ ok: false, cancelled: true });
      await transition(id, { state: 'cancelled', statusText: 'Cancelled', steps: JSON.stringify(steps) });
      return;
    }
    ticket.finish({
      ok: false,
      error: e instanceof NeedsInput ? 'needs-input' : (e as Error).name || 'Error',
      note: e instanceof NeedsInput ? `Stopped to ask: ${e.question}` : message,
    });
    if (e instanceof NeedsInput) {
      await transition(id, {
        state: 'waiting_for_input',
        statusText: e.question,
        steps: JSON.stringify(steps),
        prompt: JSON.stringify({ param: e.param, question: e.question, choices: e.choices }),
      });
      return;
    }
    recordDesktop(name, params, { ok: false, summary: message });
    await transition(id, {
      state: 'failed',
      statusText: 'That did not work',
      steps: JSON.stringify(steps),
      error: message,
    });
  } finally {
    inFlight.delete(id);
  }
}

export async function getActionView(id: string, by?: Viewer): Promise<RemoteActionView | null> {
  const row = await db.raw.remoteAction.findUnique({ where: { id } });
  if (!row || !(await mayAccess(row, by))) return null;
  return toView(row);
}

export async function listActionsFor(filter: { state?: ActionState; limit?: number; viewer?: Viewer } = {}) {
  /* A phone sees what it asked for. The computer, and a phone allowed to
     oversee, see everything. */
  const by = filter.viewer;
  const own = by && by.kind !== 'desktop' && !(await oversees(by.id)) ? { originDeviceId: by.id } : {};
  const rows = await db.raw.remoteAction.findMany({
    where: { workspaceId: WORKSPACE_ID, ...(filter.state ? { state: filter.state } : {}), ...own },
    orderBy: { createdAt: 'desc' },
    take: filter.limit ?? 50,
  });
  return rows.filter((r: { originDeviceId?: string | null }) => !('originDeviceId' in own) || r.originDeviceId === by!.id).map(toView);
}

/**
 * Closes out actions that could not have survived the last shutdown.
 *
 * `planning` and `executing` are in-process states: the AbortController and
 * the running executor live in memory, so a row still in one of them when the
 * server starts belongs to a process that is gone. Left alone it shows on the
 * phone forever as a card that says Sakhi is working, with a Stop button that
 * stops nothing — which is exactly the sort of thing this design is meant not
 * to do.
 *
 * They are marked failed rather than cancelled, because that is what happened:
 * the action did not complete and nobody chose to stop it.
 */
async function reconcileOrphans(): Promise<number> {
  const { count } = await db.raw.remoteAction.updateMany({
    where: { workspaceId: WORKSPACE_ID, state: { in: ['planning', 'executing'] } },
    data: {
      state: 'failed',
      statusText: 'Interrupted',
      error: 'Sakhi was closed before this finished, so it did not complete.',
    },
  });
  return count;
}

/**
 * Runs everything that was queued while the desktop was away, and closes out
 * anything the last shutdown interrupted.
 *
 * Anything still `queued` is genuinely outstanding — a completed action is
 * never in that state — so this cannot re-run work that already happened.
 */
export async function drainQueue(): Promise<number> {
  const orphaned = await reconcileOrphans();
  if (orphaned) console.log(`  actions ${orphaned} interrupted action(s) closed out`);

  const rows = await db.raw.remoteAction.findMany({
    where: { workspaceId: WORKSPACE_ID, state: 'queued' },
    orderBy: { createdAt: 'asc' },
    take: 25,
  });
  for (const row of rows) {
    void run(row.id, row.action, safeObject(row.params), false).catch(() => {});
  }
  return rows.length;
}

/** How many actions are waiting for the user or for the desktop. */
export async function pendingCount(): Promise<number> {
  return db.raw.remoteAction.count({
    where: { workspaceId: WORKSPACE_ID, state: { in: ['queued', 'waiting_for_permission', 'waiting_for_input'] } },
  });
}
