import { recoverAway, stopAway } from './system/awayMode.js';
import { redactSecrets } from './security/secrets.js';
import 'dotenv/config';
import { desktopAuthenticated, desktopLogin, publishDesktopSession, requireDesktop } from './security/localAuth.js';
import http from 'node:http';
import express from 'express';
import cors from 'cors';
import { WebSocketServer } from 'ws';
import { api } from './routes/index.js';
import { warmTts } from './audio/tts.js';
import { hub } from './events/emitter.js';
import { db } from './db/client.js';
import { closeBrowser } from './tools/browser.js';
import { connections } from './mcp/manager.js';
import { orchestrator } from './orchestrator/orchestrator.js';
import { deviceBus } from './remote/bus.js';
import { ensureWorkspace, lanAddresses } from './workspace/identity.js';
import { authenticate, hasScope } from './devices/registry.js';
import { screenStream } from './remote/screenStream.js';
import { screenAgent } from './remote/agent.js';
import { drainQueue } from './remote/queue.js';
import { broadcastPresence } from './routes/connect.js';
import { dropLegacyActionRecords, head, prune } from './sync/log.js';
import { browserBridge } from './browser/bridge.js';
import { announceUnseen, startScheduler } from './scheduler/runner.js';

import { screenActivityStream } from './remote/screenActivity.js';
import { keepFullSpeed } from './system/fullSpeed.js';
import { stopMediaMonitor } from './remote/media.js';
import { startBrainSync } from './brain/brain.js';
import { closeStaleGuest } from './trust/guest.js';
import { errorHandler, guardRouter, processGuards } from './security/safeRoutes.js';
import { trustedOrigin } from './security/localAuth.js';
import { startLanIfPaired } from './connect/channel/service.js';
import { tokenFrom } from './devices/registry.js';
import { isLocked } from './trust/session.js';
import { remoteInputGate } from './remote/screenInput.js';
/* The Learning Agent registers itself as an observer of finished turns. */
import './learning/learner.js';

const PORT = Number(process.env.PORT ?? 3007);

const app = express();
/* A guest session belongs to the people who were in the room when the owner
   started it. Sakhi coming back up is not the owner saying so again. */
try { closeStaleGuest(); } catch (e) { console.warn('[trust] could not close a stale guest session:', (e as Error).message); }
/* The API listens on this computer only — always. A paired phone does not
   reach it directly: it goes through the encrypted channel on its own port
   (connect/channel/lan.ts), which forwards here over loopback. So there is no
   plaintext Sakhi API on the network, whatever is configured. */
const BIND_HOST = '127.0.0.1';
/* CORS is not authentication, and is no longer permissive either: only the
   desktop's own window may read responses cross-origin. */
app.use(cors({ origin: (origin, done) => done(null, trustedOrigin(origin)), credentials: true }));
// Screenshots come back as data URLs, which are ~1.4x the PNG.
app.use(express.json({ limit: '24mb' }));
app.all('/desktop-login', express.urlencoded({ extended: false, limit: '2kb' }), desktopLogin);

/* The desktop shell's feed for the screen-edge glow (electron/main.cjs). */
app.get('/api/screen/activity', requireDesktop, screenActivityStream);
/* Every handler's rejection goes to the error handler below rather than
   becoming an unhandled rejection — which, in this process, ended it. */
guardRouter(api as never);
app.use('/api', api);
/* A controlled answer and a correlation id; the detail stays in the log. */
app.use(errorHandler);
void redactSecrets;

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
  /* Only a turn still in flight. Replaying the whole buffer re-rendered the
     last finished turn on every page load — the SSE path already did this. */
  hub.replayActiveTurn(id);
  /* Scheduled jobs that finished while no window was open. */
  void announceUnseen().catch(() => {});
});

/* The device channel. Separate from `hub`: that one streams one
   conversation's reasoning to one screen, this one carries workspace facts
   between devices. See remote/bus.ts. */
const deviceWss = new WebSocketServer({ noServer: true });

server.on('upgrade', async (req, socket, headSpace) => {
  const pathname = (req.url ?? '').split('?')[0];
  if (pathname === '/events') {
    if (!desktopAuthenticated(req)) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, headSpace, (ws) => wss.emit('connection', ws, req));
    return;
  }
  /* The Sakhi browser helper in the user's own Chrome — see browser/bridge.ts. */
  if (browserBridge.handles(req)) {
    browserBridge.upgrade(req, socket, headSpace);
    return;
  }
  /* The phone's live screen mirror — see remote/screenStream.ts. Same token
     as the device channel, and only for a device allowed to see the screen. */
  if (pathname === '/screen-stream') {
    try {
      /* The token comes from the Authorization header — set by the encrypted
         channel when it bridges a phone's socket — and never from the URL. */
      const token = tokenFrom(req as never);
      const device = token
        ? await authenticate(token)
        : desktopAuthenticated(req)
        ? await (await import('./devices/registry.js')).hostAsDevice()
        : null;
      const refuse = (status: string) => { socket.write(`HTTP/1.1 ${status}

`); socket.destroy(); };
      if (!device) return refuse('401 Unauthorized');
      if (!hasScope(device, 'remote')) return refuse('403 Forbidden');
      if (!screenAgent.available()) return refuse('501 Not Implemented');
      if (isLocked()) return refuse('423 Locked');
      /* Input from the mirror is the gateway's to allow, as this device. */
      const inputGate = remoteInputGate(token ? device.id : null);
      screenStream.upgrade(req, socket, headSpace, async () => {
        /* Asked again before every frame and every input batch: locking Sakhi
           ends a mirror that is already open, and nothing typed on the phone
           after that reaches this computer. */
        if (isLocked()) return false;
        if (!token) return desktopAuthenticated(req);
        return hasScope(await authenticate(token) ?? undefined, 'remote');
      }, inputGate, token ? device.id : null);
    } catch {
      socket.destroy();
    }
    return;
  }
  if (pathname !== '/device-events') {
    socket.destroy();
    return;
  }
  try {
    const token = tokenFrom(req as never);

    const device = token
      ? await authenticate(token)
      : desktopAuthenticated(req)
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
  setTimeout(() => server.listen(PORT, BIND_HOST), 2000);
});

server.listen(PORT, BIND_HOST, () => {
  /* Only the process that holds the port writes the desktop's session
     credential. It used to be written on start-up, before binding — so a
     second backend that could never take the port still replaced the file,
     and the window then presented a credential the running backend had never
     issued: every request refused, pairing included. */
  publishDesktopSession();
  void recoverAway().catch(() => {});
  void warmTts().catch(() => {});
  console.log(`Sakhi backend :${PORT}`);
  /* Out of Windows' efficiency mode: a voice turn is waiting on this process. */
  keepFullSpeed(process.pid);
  /* Not reachable from the network: phones use the encrypted channel, logged when it starts. */
  void lanAddresses;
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
      /* The network listener, only if there is a phone to listen for. */
      await startLanIfPaired();
      /* Needs the workspace: scheduled jobs live on its calendar. */
      await startScheduler();
      /* Mirrors chats, projects, notes and memories into the chosen Obsidian vault. */
      startBrainSync();
      console.log('  jobs    scheduler running');
    })
    .catch((e) => console.warn('[workspace] could not initialise:', (e as Error).message));
});

/* Shut down cleanly: cancel in-flight work so upstream fetches abort rather
   than being left dangling, then close the DB. */
async function shutdown(signal: string) {
  stopMediaMonitor();
  console.log(`\n[${signal}] shutting downâ€¦`);
  stopHeartbeat();
  stopDeviceHeartbeat();
  /* Quitting Sakhi ends away mode and puts the lid and protection back. A
     crash leaves the record behind, and the next start carries on from it. */
  if (signal !== 'FAULT') await stopAway('shutdown').catch(() => {});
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
  process.exit(signal === 'FAULT' ? 1 : 0);
}

/* Anything that still escapes: survive a stray rejection, shut down cleanly on
   a real crash or a storm of failures. Exit code 1 so the shell restarts it. */
processGuards((why) => {
  console.error(`[process] controlled shutdown: ${why}`);
  const force = setTimeout(() => process.exit(1), 4000);
  force.unref?.();
  void shutdown('FAULT').catch(() => process.exit(1));
});

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
