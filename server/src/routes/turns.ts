import { hub } from '../events/emitter.js';
import { orchestrator } from '../orchestrator/orchestrator.js';
import { plan } from '../planner/planner.js';
import { db } from '../db/client.js';
import { ProviderUnavailable } from '../providers/types.js';
import { supervised } from '../trust/supervisor.js';
import type { RequestContext } from '../trust/context.js';

/**
 * Starting a turn of the desktop assistant.
 *
 * One function, because a turn has more than one way to begin: a message
 * typed or spoken now (`POST /api/chat`), and a request that was held until
 * the owner verified and is being released (`POST /api/trust/pending/…`).
 * Both must start the same turn under the same rules, so both come here with
 * the context the Security Supervisor gave them.
 *
 * Nothing in `body` is identity. Who the turn is for is `ctx`, built by the
 * supervisor; the body is the words and the options that go with them.
 */

export interface TurnBody {
  message: string;
  conversationId?: unknown;
  provider?: unknown;
  model?: unknown;
  projectId?: unknown;
  deepResearch?: unknown;
  imageMode?: unknown;
  attachments?: unknown;
}

/** One conversation per guest session — the guest's own, never the owner's. */
const guestConversations = new Map<string, string>();

export async function startDesktopTurn(body: TurnBody, ctx: RequestContext): Promise<{ requestId: string | null; conversationId: string }> {
  const { message, conversationId, provider, model, projectId, deepResearch, imageMode, attachments } = body;
  const guest = ctx.principal.kind === 'guest';

  /**
   * Settle the conversation id BEFORE anything is emitted.
   *
   * This used to announce `conversationId ?? h.id` — the request-handle id —
   * while `plan()` separately did `input.conversationId ?? newConversation()`
   * and wrote the turn's history under a DIFFERENT, freshly created row.
   *
   * So on a first turn the client was handed an id that no message was ever
   * stored against, sent it back on turn two, and the planner loaded an empty
   * history for it. The visible symptom is the one that matters: the
   * assistant answered every follow-up as though the conversation had just
   * started. Resolving it once, here, is what makes the id the client holds
   * and the id the history lives under the same id.
   */
  let convoId: string;
  if (guest) {
    /* A guest's words are not appended to whatever conversation the owner
       happened to have open, and the id the client sent is not used. */
    const key = ctx.guestSessionId ?? ctx.requestId;
    convoId = guestConversations.get(key) ?? (await db.newConversation('Guest session')).id;
    guestConversations.set(key, convoId);
    if (guestConversations.size > 20) guestConversations.delete([...guestConversations.keys()][0]);
  } else {
    convoId = typeof conversationId === 'string' && conversationId.trim()
      ? conversationId.trim()
      : (await db.newConversation(undefined, typeof projectId === 'string' && projectId ? projectId : undefined)).id;
  }

  // Return the request id immediately so the client can cancel, then stream
  // everything else over the event channel. The HTTP response is not the
  // transport for content — the event stream is.
  let handleId: string | null = null;
  let timedOut = false;

  const done = orchestrator.run(
    async (h) => {
      handleId = h.id;
      h.emit('conversation.started', {
        /* The window keeps the conversation it had open: a guest's exchange
           is stored in the guest's own thread, and the owner's next message
           does not find itself continuing it. */
        conversationId: guest && typeof conversationId === 'string' && conversationId.trim() ? conversationId.trim() : convoId,
        provider: (provider as string | undefined) ?? 'auto',
        model: (model as string | undefined) ?? 'auto',
      });
      return supervised(h, ctx, message, async () => plan(h, {
        attachments: guest ? undefined : (await import('../tools/formInputs.js')).selectedFormFiles(attachments),
        message, conversationId: convoId,
        provider: provider as never, model: model as string | undefined,
        projectId: guest ? undefined : (projectId as string | undefined),
        deepResearch: deepResearch === true,
        imageMode: imageMode === 'auto' || imageMode === 'draw' || imageMode === 'pixel' ? imageMode : undefined,
        privacy: ctx.privacy,
        allowedTools: ctx.tools ?? undefined,
      }));
    },
    {
      channel: ctx.channel,
      /* Nothing a chat turn does should take this long; deep research runs
         on its own budget well inside it. Past this something is stuck, and
         the user gets their composer back rather than a counter that never
         stops. */
      maxMs: 10 * 60_000,
      onTimeout: () => {
        timedOut = true;
        hub.emit('notification', {
          level: 'error',
          message: 'That took too long and was stopped. Try again, or switch to a different model.',
        });
      },
      onFinish: async (h) => {
        if (h.state === 'cancelled' && !timedOut) {
          hub.emit('notification', { level: 'info', message: 'Request cancelled.' });
        }
        // response.completed is emitted here, not in the planner, so it fires
        // on every exit path including failure — the frontend always leaves
        // its "active" state and the logo always stops.
        hub.emit('response.completed', {
          duration: Number(((h.durationMs ?? 0) / 1000).toFixed(2)),
        });
      },
    }
  );

  // Give the orchestrator a tick to assign the id before replying.
  await new Promise((r) => setImmediate(r));

  void done.then(async ({ handle, error }) => {
    if (!error) return;
    hub.emit('notification', {
      level: 'error',
      message: error instanceof ProviderUnavailable ? error.message : `Request failed: ${error.message}`,
    });
    await db.logAgent(null, 'planner', undefined, undefined, handle.durationMs, error.message).catch(() => {});
  });

  return { requestId: handleId, conversationId: convoId };
}
