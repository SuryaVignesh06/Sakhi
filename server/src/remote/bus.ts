import type { WebSocket } from 'ws';
import type { ServerResponse } from 'node:http';
import { onSync, type SyncRecord } from '../sync/log.js';

/**
 * The device channel.
 *
 * Separate from the existing `hub` in events/emitter.ts, deliberately. That
 * one carries the reasoning stream for one conversation on one screen — chunks,
 * planner stages, tool cards. This one carries workspace facts between
 * devices: a task appeared, an action changed state, a phone came online.
 *
 * Mixing them would mean every phone received every token of every desktop
 * conversation, and every desktop received sync traffic on the channel its
 * chat view reduces.
 *
 * Transport is a WebSocket where one can be opened and SSE otherwise, because
 * a phone browser that has been backgrounded reconnects far more reliably over
 * SSE than over a socket the OS quietly killed.
 */

export type DeviceEvent =
  | { type: 'sync'; record: SyncRecord }
  | { type: 'action'; action: RemoteActionView }
  | { type: 'presence'; devices: { id: string; name: string; kind: string; online: boolean }[] }
  | { type: 'hello'; deviceId: string; seq: number }
  | { type: 'files.changed'; path: string }
  | { type: 'device.control'; deviceId: string; command:
      | 'lock' | 'unlock' | 'ring' | 'alert' | 'clipboard'
      /* The laptop asking a phone to mirror itself, and driving it once it
         does. See remote/deviceScreen.ts for why the phone is the active
         side of that exchange. */
      | 'screen.start' | 'screen.stop' | 'screen.input' | 'files.request';
      payload?: unknown }
  | { type: 'ping' };

/** The shape of an action as every client sees it. Defined here to keep the
    bus free of a circular import back into the queue. */
export interface RemoteActionView {
  id: string;
  action: string;
  title: string;
  state: string;
  statusText: string | null;
  steps: { at: string; text: string }[];
  params: Record<string, unknown>;
  result: Record<string, unknown> | null;
  /** Set while `state` is waiting_for_input: what was asked and the allowed answers. */
  prompt: { param: string; question: string; choices: { id: string; label: string; detail?: string | null }[] } | null;
  error: string | null;
  originDeviceId: string | null;
  targetDeviceId: string | null;
  createdAt: string;
  updatedAt: string;
}

type Client =
  | { kind: 'ws'; id: string; deviceId: string; socket: WebSocket }
  | { kind: 'sse'; id: string; deviceId: string; res: ServerResponse };

class DeviceBus {
  private clients = new Map<string, Client>();
  private onlineSince = new Map<string, number>();

  addWebSocket(socket: WebSocket, deviceId: string): string {
    const id = crypto.randomUUID();
    this.clients.set(id, { kind: 'ws', id, deviceId, socket });
    this.markOnline(deviceId);
    const drop = () => { this.clients.delete(id); this.refreshPresence(); };
    socket.on('close', drop);
    socket.on('error', drop);
    this.refreshPresence();
    return id;
  }

  addSse(res: ServerResponse, deviceId: string): string {
    const id = crypto.randomUUID();
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': '*',
    });
    res.write(': connected\n\n');
    this.clients.set(id, { kind: 'sse', id, deviceId, res });
    this.markOnline(deviceId);
    res.on('close', () => { this.clients.delete(id); this.refreshPresence(); });
    this.refreshPresence();
    return id;
  }

  /** Ends every live connection a device holds. For revocation and permission changes. */
  disconnect(deviceId: string) {
    for (const c of [...this.clients.values()]) {
      if (c.deviceId !== deviceId) continue;
      this.clients.delete(c.id);
      try { if (c.kind === 'ws') c.socket.close(4401, 'revoked'); else c.res.end(); } catch { /* already gone */ }
    }
    this.refreshPresence();
  }

  private markOnline(deviceId: string) {
    this.onlineSince.set(deviceId, Date.now());
  }

  /** Is this device holding a live connection right now? */
  isOnline(deviceId: string): boolean {
    for (const c of this.clients.values()) if (c.deviceId === deviceId) return true;
    return false;
  }

  onlineDeviceIds(): string[] {
    return [...new Set([...this.clients.values()].map((c) => c.deviceId))];
  }

  /** Sends to every connected device. */
  broadcast(event: DeviceEvent) {
    for (const c of this.clients.values()) this.write(c, event);
  }

  /** Sends to one device, on every connection it holds. */
  send(deviceId: string, event: DeviceEvent): boolean {
    let delivered = false;
    for (const c of this.clients.values()) {
      if (c.deviceId === deviceId) { this.write(c, event); delivered = true; }
    }
    return delivered;
  }

  sendTo(id: string, event: DeviceEvent) {
    const c = this.clients.get(id);
    if (c) this.write(c, event);
  }

  private write(c: Client, event: DeviceEvent) {
    const line = JSON.stringify(event);
    try {
      if (c.kind === 'ws') {
        if (c.socket.readyState === 1) c.socket.send(line);
      } else {
        c.res.write(`data: ${line}\n\n`);
      }
    } catch {
      this.clients.delete(c.id);
    }
  }

  private presenceHook: (() => Promise<void>) | null = null;
  /** Set by the routes module, which knows how to name devices. */
  setPresenceHook(fn: () => Promise<void>) { this.presenceHook = fn; }
  private refreshPresence() { void this.presenceHook?.().catch(() => {}); }

  get clientCount() { return this.clients.size; }

  startHeartbeat(ms = 25_000) {
    const t = setInterval(() => {
      for (const c of this.clients.values()) {
        if (c.kind === 'sse') {
          try { c.res.write(': ping\n\n'); } catch { this.clients.delete(c.id); }
        } else if (c.socket.readyState === 1) {
          try { c.socket.ping(); } catch { this.clients.delete(c.id); }
        }
      }
    }, ms);
    t.unref?.();
    return () => clearInterval(t);
  }
}

export const deviceBus = new DeviceBus();

/**
 * Every committed workspace change goes out to every device, automatically.
 *
 * This single line is what section 2 of the brief asks for: the user never
 * presses "sync". A write lands, the log records it, and the record is on the
 * other device before the user has looked up.
 */
onSync((record) => deviceBus.broadcast({ type: 'sync', record }));
