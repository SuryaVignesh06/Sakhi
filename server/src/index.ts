import 'dotenv/config';
import http from 'node:http';
import express from 'express';
import cors from 'cors';
import { WebSocketServer } from 'ws';
import { api } from './routes/index.js';
import { hub } from './events/emitter.js';
import { db } from './db/client.js';
import { closeBrowser } from './tools/browser.js';
import { connections } from './mcp/manager.js';
import { orchestrator } from './orchestrator/orchestrator.js';
import { deviceBus } from './remote/bus.js';
import { ensureWorkspace, lanAddresses } from './workspace/identity.js';
import { authenticate } from './devices/registry.js';
import { drainQueue } from './remote/queue.js';
import { broadcastPresence } from './routes/connect.js';
import { dropLegacyActionRecords, head, prune } from './sync/log.js';
import { browserBridge } from './browser/bridge.js';

const PORT = Number(process.env.PORT ?? 3007);

const app = express();
/* `origin: true` reflects whatever Origin the request carried, which is what
   lets the phone — served from http://192.168.x.x:5173 — call this API at all.
   The server binds to the LAN by design; see the listen call below. */
app.use(cors({ origin: true, credentials: true }));
// Screenshots come back as data URLs, which are ~1.4x the PNG.
app.use(express.json({ limit: '24mb' }));

app.use('/api', api);

// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('[http] unhandled:', err.message);
  res.status(500).json({ error: err.message });
});

const server = http.createServer(app);

/* WebSocket is the preferred transport; /api/events (SSE) is the fallback the
   frontend uses when a socket cannot be opened. Both feed the same hub, so the
   event ordering guarantee holds regardless of which one a client picked. */
/* Every socket path is routed from the one `upgrade` handler below. A
   WebSocketServer given `{ server, path }` answers 400 to every upgrade whose
   path is not its own — so while /events was attached that way, each phone's
   /device-events socket was refused before its handler ran, and the phone
   quietly fell back to polling. */
const wss = new WebSocketServer({ noServer: true });
wss.on('connection', (socket) => {
  const id = hub.addWebSocket(socket);
  hub.replayTo(id, 0);
});

/* The device channel. Separate from `hub`: that one streams one
   conversation's reasoning to one screen, this one carries workspace facts
   between devices. See remote/bus.ts. */
const deviceWss = new WebSocketServer({ noServer: true });

server.on('upgrade', async (req, socket, headSpace) => {
  const pathname = (req.url ?? '').split('?')[0];
  if (pathname === '/events') {
    wss.handleUpgrade(req, socket, headSpace, (ws) => wss.emit('connection', ws, req));
    return;
  }
  /* The Sakhi browser helper in the user's own Chrome — see browser/bridge.ts. */
  if (browserBridge.handles(req)) {
    browserBridge.upgrade(req, socket, headSpace);
    return;
  }
  if (pathname !== '/device-events') {
    socket.destroy();
    return;
  }
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const token = url.searchParams.get('token') ?? undefined;
    const remote = req.socket.remoteAddress ?? '';
    const loopback = remote === '::1' || remote === '127.0.0.1' || remote === '::ffff:127.0.0.1';

    const device = token
      ? await authenticate(token)
      : loopback
      ? await (await import('./devices/registry.js')).hostAsDevice()
      : null;

    if (!device) {
      socket.write(['HTTP/1.1 401 Unauthorized', '', ''].join('\r\n'));
      socket.destroy();
      return;
    }

    deviceWss.handleUpgrade(req, socket, headSpace, async (ws) => {
      const id = deviceBus.addWebSocket(ws, device.id);
      deviceBus.sendTo(id, { type: 'hello', deviceId: device.id, seq: await head() });
      void broadcastPresence();
    });
  } catch {
    socket.destroy();
  }
});

const stopHeartbeat = hub.startHeartbeat();
const stopDeviceHeartbeat = deviceBus.startHeartbeat();

/* Bound to every interface, not just loopback.
   A phone cannot reach 127.0.0.1 on someone else's machine, and the whole
   point of this feature is that it can reach this one. */
/* The port is retried, not surrendered. Under `tsx watch` the previous
   process is still letting go of :3007 while this one starts, and a stale
   server from an earlier terminal can hold it for longer. Either way the
   old behaviour — crash on EADDRINUSE, leaving the watcher idle and the UI
   saying "backend not connected" — turned a two-second race into a state
   that only a hunt through Task Manager could fix. Anything else that fails
   to bind is still fatal: a wrong port or a permissions problem does not get
   better with time. */
let bindAttempts = 0;
server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code !== 'EADDRINUSE') throw err;
  bindAttempts += 1;
  if (bindAttempts === 1 || bindAttempts % 5 === 0) {
    console.warn(
      `Port ${PORT} is busy (attempt ${bindAttempts}) — another Sakhi backend is probably still running. ` +
      'Retrying every 2s; stop the other one or run `npm run dev` from the project root, which clears it.'
    );
  }
  setTimeout(() => server.listen(PORT, '0.0.0.0'), 2000);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Sakhi backend :${PORT}`);
  for (const ip of lanAddresses()) console.log(`  phone   http://${ip}:${PORT}`);
  console.log(`  events  ws://localhost:${PORT}/events`);
  console.log(`  events  http://localhost:${PORT}/api/events  (SSE)`);
  console.log(`  health  http://localhost:${PORT}/api/health`);

  /* Connected apps are reattached in the background. Spawning connectors can
     take seconds — an npx one may even download first — and none of that
     should hold up the port the UI is waiting on. */
  void connections.init().then(() => {
    const live = connections.list().filter((c) => c.state === 'connected');
    if (live.length) {
      const total = live.reduce((n, c) => n + c.tools.length, 0);
      console.log(`  apps    ${live.map((c) => c.label).join(', ')} (${total} actions)`);
    }
  });

  import('./tools/registry.js').then(({ tools }) => {
    tools.loadCustomTools().catch(console.error);
  });
  import('./agents/registry.js').then(({ loadCustomAgents }) => {
    loadCustomAgents().catch(console.error);
  });

  /* The workspace and this machine's device identity must exist before any
     cross-device route is hit. Anything queued while the desktop was closed
     runs once that identity is in place. */
  void ensureWorkspace()
    .then(async () => {
      const drained = await drainQueue();
      if (drained) console.log(`  queue   ${drained} action(s) resumed`);
      const dropped = await dropLegacyActionRecords();
      if (dropped) console.log(`  sync    ${dropped} stale action record(s) removed from the log`);
      await prune();
      await broadcastPresence();
    })
    .catch((e) => console.warn('[workspace] could not initialise:', (e as Error).message));
});

/* Shut down cleanly: cancel in-flight work so upstream fetches abort rather
   than being left dangling, then close the DB. */
async function shutdown(signal: string) {
  console.log(`\n[${signal}] shutting downâ€¦`);
  stopHeartbeat();
  stopDeviceHeartbeat();
  const cancelled = orchestrator.cancelAll();
  if (cancelled) console.log(`  cancelled ${cancelled} in-flight request(s)`);
  wss.close();
  deviceWss.close();
  server.close();
  // A headed Chromium outlives its parent otherwise, leaving a window the user
  // has to close by hand after the server is gone.
  await closeBrowser();
  // Connector child processes are ours; leaving them running would orphan an
  // npx-spawned server on every restart until the machine is rebooted.
  await connections.shutdown();
  await db.disconnect();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
