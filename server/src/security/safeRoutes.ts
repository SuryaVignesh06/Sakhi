import crypto from 'node:crypto';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { redactSecrets } from './secrets.js';

/**
 * Keeping one failed request from taking the whole backend down.
 *
 * ── What was wrong ──────────────────────────────────────────────────
 * Express 4 does not look at what an `async` route handler returns. When one
 * rejected — the database was unavailable, a table was missing — nothing
 * caught it, it became an unhandled rejection, and a speech library loaded in
 * this process (phonemizer, via Kokoro) turns every unhandled rejection into
 * a thrown error. One failing GET ended the process, and with it every
 * running turn, approval card and paired phone.
 *
 * ── What this does ──────────────────────────────────────────────────
 * `guardRouter` wraps every handler already registered on a router (and the
 * routers nested in it) so a rejection goes to Express's error path instead.
 * `errorHandler` turns that into a controlled response: a status that says
 * whose fault it was, a sentence with no stack trace or file path in it, and
 * a correlation id that is also on the server's log line. `processGuards`
 * decides what happens to anything that still escapes.
 */

type Layer = { handle: Function & { stack?: Layer[] }; route?: { stack: Layer[] } };

function wrap(fn: Function): Function {
  /* Error middleware (four arguments) is Express's own error path; leave it. */
  if (fn.length > 3 || (fn as { __guarded?: boolean }).__guarded) return fn;
  const guarded: RequestHandler = function (this: unknown, req, res, next) {
    try {
      const out = fn.call(this, req, res, next) as unknown;
      if (out && typeof (out as Promise<unknown>).then === 'function') (out as Promise<unknown>).catch(next);
    } catch (e) { next(e); }
  };
  (guarded as { __guarded?: boolean }).__guarded = true;
  return guarded;
}

/** Routes rejections from every handler under `router` to the error handler. Call once, after the routes exist. */
export function guardRouter(router: { stack: Layer[] }): void {
  for (const layer of router.stack) {
    if (layer.route) for (const l of layer.route.stack) l.handle = wrap(l.handle) as Layer['handle'];
    else if (layer.handle?.stack) guardRouter(layer.handle as unknown as { stack: Layer[] });
    else layer.handle = wrap(layer.handle) as Layer['handle'];
  }
}

const isStorage = (e: { name?: string; code?: unknown; message?: string }) =>
  /^Prisma/.test(e.name ?? '') || (typeof e.code === 'string' && /^P\d{4}$|^SQLITE|^EBUSY$|^EIO$|^ENOSPC$/.test(e.code));

/**
 * The last word on a failed request.
 *
 * A 4xx the route chose keeps its own message. Anything else is ours: the
 * client gets a plain sentence and an id; the detail stays in the log.
 */
export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  const e = (err ?? {}) as { status?: number; statusCode?: number; name?: string; code?: unknown; message?: string; type?: string };
  const correlationId = crypto.randomUUID().slice(0, 12);
  const asked = Number(e.status ?? e.statusCode);
  const status = asked >= 400 && asked < 500 ? asked : isStorage(e) ? 503 : 500;
  const line = `[http ${correlationId}] ${req.method} ${req.path} -> ${status}: ${redactSecrets(String(e.message ?? err)).split('\n').filter(Boolean).pop()?.slice(0, 300)}`;
  if (status >= 500) console.error(line); else console.warn(line);
  if (res.headersSent) { try { res.end(); } catch { /* the socket is gone */ } return; }
  res.status(status).json({
    error: status === 503 ? 'Sakhi\'s storage is not available right now. Nothing was changed; try again in a moment.'
      : status >= 500 ? 'Something went wrong on the desktop. Nothing was changed.'
      : e.type === 'entity.too.large' ? 'That is too large to send.'
      : e.type === 'entity.parse.failed' ? 'That request could not be read.'
      : 'That request could not be handled.',
    code: status === 503 ? 'STORAGE_UNAVAILABLE' : status >= 500 ? 'INTERNAL' : 'BAD_REQUEST',
    correlationId,
  });
};

/**
 * What happens to a failure nothing caught.
 *
 * An unhandled rejection is logged and survived: it is a promise somebody
 * forgot to await, and the request it belonged to has already failed. If they
 * arrive in a burst, something is broken rather than unlucky, and the process
 * shuts down cleanly so the desktop shell can start a fresh one.
 *
 * An uncaught exception is different — the process is in an unknown state —
 * and ends in a controlled shutdown. The one exception is a library
 * re-throwing a rejection this handler has just dealt with.
 */
export function processGuards(shutdown: (why: string) => void, opts: { burst?: number; windowMs?: number } = {}) {
  const burst = opts.burst ?? 20;
  const windowMs = opts.windowMs ?? 60_000;
  const recent: number[] = [];
  const handled = new WeakSet<object>();
  let lastReason: unknown;

  const onRejection = (reason: unknown) => {
    lastReason = reason;
    if (reason && typeof reason === 'object') handled.add(reason);
    const id = crypto.randomUUID().slice(0, 12);
    console.error(`[process ${id}] unhandled rejection (survived): ${redactSecrets(String((reason as Error)?.message ?? reason)).slice(0, 300)}`);
    const now = Date.now();
    recent.push(now);
    while (recent.length && now - recent[0] > windowMs) recent.shift();
    if (recent.length >= burst) shutdown(`${recent.length} unhandled failures in ${Math.round(windowMs / 1000)}s`);
  };
  const onException = (err: unknown) => {
    if (err === lastReason || (err && typeof err === 'object' && handled.has(err))) return;   // a library re-throwing what was just handled
    console.error(`[process] uncaught exception, shutting down: ${redactSecrets(String((err as Error)?.stack ?? err)).slice(0, 600)}`);
    shutdown('uncaught exception');
  };
  /* First in line, so the reason is recorded before any library's listener re-throws it. */
  process.prependListener('unhandledRejection', onRejection);
  process.on('uncaughtException', onException);
  return () => { process.off('unhandledRejection', onRejection); process.off('uncaughtException', onException); };
}
