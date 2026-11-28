import type { PlainLogItem, PlainLogSummary } from '../api';
import { API_BASE } from '../api';
import { persistNativeSession } from '../mobile/nativeSession';

/**
 * The client half of Sakhi Connect.
 *
 * One module, used by both clients. The desktop calls it with no token and is
 * recognised as the host because it is on loopback; the phone calls it with
 * the token it collected when it paired. Nothing else differs, which is why
 * there is one workspace API rather than two.
 */

const TOKEN_KEY = 'sakhi.device.token';
const DEVICE_KEY = 'sakhi.device.identity';
import { storedPin } from './host';
import { channelFor, SecureEventSource } from './secure/channel';

export interface DeviceIdentity {
  id: string;
  name: string;
  kind: string;
  platform: string;
}

export function storedToken(): string | null {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}

export async function storeToken(token: string, device: DeviceIdentity) {
  await persistNativeSession({ [TOKEN_KEY]: token, [DEVICE_KEY]: JSON.stringify(device) });
  try {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(DEVICE_KEY, JSON.stringify(device));
  } catch { /* private browsing; the session still works until reloaded */ }
}

export function storedIdentity(): DeviceIdentity | null {
  try {
    const raw = localStorage.getItem(DEVICE_KEY);
    return raw ? (JSON.parse(raw) as DeviceIdentity) : null;
  } catch { return null; }
}

export function clearToken() {
  void persistNativeSession({ [TOKEN_KEY]: null, [DEVICE_KEY]: null }).catch(() => {});
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(DEVICE_KEY);
  } catch { /* nothing to do */ }
}

/**
 * The API origin.
 *
 * Resolved once, in api.ts, from the host the page was loaded from — on the
 * phone that is the desktop's LAN address, not `localhost`, which there would
 * mean the phone itself. Re-exported here so this module reads as complete.
 */
export function apiBase(): string {
  return API_BASE;
}

const bearer = (): Record<string, string> => {
  const token = storedToken();
  return token ? { authorization: `Bearer ${token}` } : {};
};

export interface EventSourceLike {
  onopen: ((ev?: unknown) => void) | null;
  onmessage: ((ev: { data: string }) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
  close(): void;
}

/**
 * An event stream from the desktop.
 *
 * On a paired phone it comes through the encrypted channel, with the device
 * token in a header inside the ciphertext. On the desktop itself it is an
 * ordinary EventSource to loopback. Either way no credential is in the URL.
 */
export function eventSource(path: string): EventSourceLike {
  const pin = storedPin();
  if (pin) return new SecureEventSource(channelFor(pin), path, bearer);
  return new EventSource(`${apiBase()}${path}`) as unknown as EventSourceLike;
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly body?: unknown) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * Every cross-device route lives under this prefix.
 *
 * The backend mounts it there because several of these names — /events,
 * /tasks, /projects — already mean something else on the single-device API,
 * and an unprefixed mount shadowed them.
 */
const PREFIX = '/api/connect';

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = storedToken();

  let res: Response;
  try {
    res = await fetch(`${apiBase()}${PREFIX}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch (e) {
    /* A rejected fetch is a network failure, not an HTTP error, and the
       browser's own message for it — "Failed to fetch" — names neither the
       address that was unreachable nor the thing the user has to do about it.
       The overwhelmingly common cause is the backend not running, so say so.
       Status 0: there was no response to take a status from. */
    throw new ApiError(
      `Cannot reach the Sakhi backend at ${apiBase()}. ` +
        `Check that Sakhi is open on the computer and both are on the same wifi, then scan its QR again. ` +
        `(${(e as Error).message})`,
      0
    );
  }

  const text = await res.text();
  let body: unknown = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { error: text }; }

  if (!res.ok) {
    const message =
      (body && typeof body === 'object' && 'error' in body && typeof (body as any).error === 'string')
        ? (body as any).error
        : `Request failed (${res.status})`;
    throw new ApiError(message, res.status, body);
  }
  return body as T;
}

const get = <T,>(path: string) => request<T>(path);
const post = <T,>(path: string, body?: unknown) =>
  request<T>(path, { method: 'POST', body: JSON.stringify(body ?? {}) });
const patch = <T,>(path: string, body?: unknown) =>
  request<T>(path, { method: 'PATCH', body: JSON.stringify(body ?? {}) });
const del = <T,>(path: string) => request<T>(path, { method: 'DELETE' });

/* ─── TYPES ───────────────────────────────────────────────────────── */

export interface Project {
  id: string; name: string; description: string | null;
  instructions: string | null; rootPath: string | null;
  archived: boolean; version: number; createdAt: string; updatedAt: string;
}

export interface Task {
  id: string; title: string; description: string | null;
  projectId: string | null;
  status: 'open' | 'done'; priority: 'low' | 'normal' | 'high';
  dueAt: string | null; subtasks: { id: string; title: string; done: boolean }[];
  version: number; createdAt: string; updatedAt: string;
}

export interface Note {
  id: string; title: string; content: string;
  projectId: string | null; version: number;
  createdAt: string; updatedAt: string;
}

export interface CalEvent {
  id: string; title: string; notes: string | null;
  projectId: string | null; startsAt: string; endsAt: string | null;
  allDay: boolean; version: number; createdAt: string; updatedAt: string;
}

export interface RemoteAction {
  id: string; action: string; title: string;
  state: 'queued' | 'planning' | 'waiting_for_permission' | 'waiting_for_input' | 'executing' | 'completed' | 'failed' | 'cancelled';
  statusText: string | null;
  steps: { at: string; text: string }[];
  params: Record<string, unknown>;
  result: Record<string, unknown> | null;
  /** Set while state is waiting_for_input: the question and the allowed answers. */
  prompt: { param: string; question: string; choices: { id: string; label: string; detail?: string | null }[] } | null;
  error: string | null;
  originDeviceId: string | null; targetDeviceId: string | null;
  createdAt: string; updatedAt: string;
}

export type UnlockMethod = 'password' | 'pin';

export interface OpenWindow {
  pid: number; process: string; app: string; title: string;
}

export interface BrowserProfile {
  id: string; browser: 'chrome' | 'edge' | 'brave'; browserName: string;
  directory: string; name: string; email: string | null; accountName: string | null; lastUsed: boolean;
}

export interface Device {
  id: string; name: string; kind: string; platform: string;
  isHost: boolean; online: boolean; isSelf: boolean;
  lastSeenAt: string | null; createdAt: string;
  permissions: Record<string, boolean>;
}

export interface PairingSession {
  id: string; code: string;
  state: 'pending' | 'claimed' | 'confirmed' | 'completed' | 'expired' | 'cancelled';
  expiresAt: string; secondsRemaining: number;
  claim: { name: string; kind: string; platform: string } | null;
  /** The desktop key's fingerprint and the encrypted listener's port, for a phone that types the address. */
  fingerprint?: string;
  port?: number;
  hostConfirmed: boolean; clientConfirmed: boolean;
  url: string | null; addresses: string[];
  /** Whether a phone can reach this computer right now, and the VPN that may be in the way. */
  network?: { reach: 'lan' | 'vpn-only' | 'none'; vpn: string | null };
}

export interface CommandOutcome {
  intent: string; ok: boolean; message: string; question?: string;
  entity?: { type: string; id: string; name: string };
  action?: RemoteAction;
  data?: Record<string, unknown>;
}

export interface CommandResult {
  outcomes: CommandOutcome[];
  changed: boolean;
  question?: string;
  reply: string;
  conversational: boolean;
  via: 'pattern' | 'model';
  plan: { steps: { intent: string; fields: Record<string, unknown> }[]; speak?: string };
}

export interface SyncRecord {
  seq: number; eventId: string;
  entityType: 'project' | 'task' | 'note' | 'calendar' | 'device' | 'action';
  entityId: string; operation: 'created' | 'updated' | 'deleted';
  deviceId: string | null; payload: unknown; at: string;
}

export interface Snapshot {
  seq: number;
  projects: Project[]; tasks: Task[]; notes: Note[]; events: CalEvent[];
}

/**
 * Every power state a machine can be in, from the point of view of something
 * trying to reach it.
 *
 * Most are not observable by the desktop — a computer cannot report that it is
 * off. They exist because the PHONE has to name what it is looking at, and
 * "offline" alone conflates asleep, shut down, and on a different wifi, which
 * call for completely different advice.
 */
export type PowerState =
  | 'online' | 'locked' | 'sleeping' | 'hibernating' | 'shutting_down'
  | 'restarting' | 'powered_off' | 'waking' | 'booting' | 'offline' | 'unknown';

export type PowerOperation =
  | 'lock' | 'sleep' | 'hibernate' | 'restart' | 'shutdown' | 'wake' | 'cancel';

export interface PowerCapability {
  operation: PowerOperation;
  supported: boolean;
  /** Why not, in a sentence. The phone renders this instead of the button. */
  reason?: string;
}

export interface SystemInfo {
  hostname: string; platform: string; osName: string; arch: string;
  uptimeSeconds: number;
  cpu: { model: string; cores: number; usage: number | null; load1: number | null };
  memory: { totalBytes: number; usedBytes: number; freeBytes: number; usedPercent: number };
  disks: { mount: string; totalBytes: number; freeBytes: number; usedBytes: number; usedPercent: number }[];
  battery: { percent: number; charging: boolean; minutesRemaining: number | null } | null;
  gpus: string[];
  at: string;
}

export interface PowerStatus {
  provider: string | null;
  platform: string;
  state: PowerState;
  capabilities: PowerCapability[];
  intent: { state: PowerState; operation: PowerOperation; at: string } | null;
  wakeOnLan: {
    availableFromThisApp: false;
    reason: string;
    targets: { mac: string; address: string; broadcast: string; interface: string }[];
    armed: boolean | null;
  };
}

export interface SystemStatus {
  /** null when this device has no `system` scope; the reason says so. */
  system: SystemInfo | null;
  systemReason: string | null;
  power: PowerStatus | null;
  powerReason: string | null;
  /** Sakhi's own lock on the computer, and whether this phone may open it with the PIN. */
  sakhi?: { locked: boolean; canUnlock: boolean };
  desktop: { id: string; name: string };
  at: string;
}

export interface ActionSpec {
  name: string; title: string; description: string;
  permission: string; risk: 'low' | 'medium' | 'high';
  params: Record<string, { type: string; required?: boolean; description: string; enum?: string[] }>;
}

export interface FileEntry {
  name: string; path: string; kind: 'file' | 'directory' | 'other';
  size: number; modifiedAt: string | null; hidden: boolean; ext: string;
}
export interface FileRoot { name: string; path: string; kind: 'drive' | 'folder'; }

/** What has keyboard focus on the laptop after a tap. */
export interface ScreenFocus { editable: boolean; password?: boolean; name?: string; type?: string }

/** One input event sent to the desktop. x/y are normalised 0..1 of the frame. */
export type ScreenInput =
  | { type: 'move'; x: number; y: number }
  | { type: 'click'; x?: number; y?: number; button?: 'left' | 'right'; count?: 1 | 2 }
  /** Trackpad: move the pointer BY dx, dy pixels. */
  | { type: 'nudge'; dx: number; dy: number }
  /** Trackpad: hold or release a button (drag). */
  | { type: 'button'; button?: 'left' | 'right'; down: boolean }
  | { type: 'wheel'; dx?: number; dy?: number }
  | { type: 'text'; text: string }
  | { type: 'key'; key?: string; keys?: string[]; mods?: string[] };

/**
 * How much of the phone the laptop is looking at.
 *
 * 'display' — getDisplayMedia succeeded and this is the WHOLE phone, other
 *             apps and all. Available where the platform allows it.
 * 'app'     — it did not, which is the common case on Android. What is being
 *             mirrored is the Sakhi app's own screen and nothing else.
 *
 * Carried on every frame so the panel can say which one it is. A mirror that
 * quietly shows less than it claims is worse than no mirror.
 */
export type PhoneScreenMode = 'display' | 'app';

export interface PhoneScreenStatus {
  streaming: boolean;
  mode: PhoneScreenMode | null;
  /** Why not, in the phone's own words. Null while it is working. */
  reason: string | null;
  at: number;
}

export interface PhoneFrame {
  /** A complete data: URL, ready for an <img src>. */
  image: string;
  width: number;
  height: number;
  mode: PhoneScreenMode;
  at: number;
}

/** One thing the laptop wants to do to the phone. x/y are 0..1 of the frame. */
export type PhoneInput =
  | { type: 'tap'; x: number; y: number }
  | { type: 'longpress'; x: number; y: number }
  | { type: 'scroll'; x: number; y: number; dy: number }
  | { type: 'text'; text: string }
  | { type: 'key'; key: string }
  | { type: 'back' }
  | { type: 'home' };

export interface NowPlaying {
  active: boolean;
  title?: string; artist?: string; album?: string; app?: string; artwork?: string; sessionId?: string;
  status?: string; position?: number; duration?: number;
  canNext?: boolean; canPrev?: boolean;
  /** When `position` was true (ms since epoch). */
  positionAt?: number;
  canSeek?: boolean;
}

/* ─── CALLS ───────────────────────────────────────────────────────── */

export const connect = {
  /* pairing */
  openPairing: () => post<{ session: PairingSession }>('/pair/session'),
  readPairing: (id: string) => get<{ session: PairingSession }>(`/pair/session/${id}`),
  cancelPairing: (id: string) => del<{ ok: boolean }>(`/pair/session/${id}`),
  claim: (code: string, claim: { name: string; kind: string; platform: string }) =>
    post<{ session: PairingSession; desktop: { name: string; platform: string } }>('/pair/claim', { code, ...claim }),
  confirmPairing: (sessionId: string, side: 'host' | 'client', grants?: Record<string, boolean>) =>
    post<{ session: PairingSession }>('/pair/confirm', { sessionId, side, ...(grants ? { grants } : {}) }),
  collect: (sessionId: string) =>
    post<{ token: string; device: DeviceIdentity; desktop: { id: string; name: string; platform: string } }>(
      '/pair/collect', { sessionId }
    ),

  /* files — the laptop's disk, from the phone. Gated on the `files` scope. */
  fileRoots: () => get<{ roots: FileRoot[] }>('/files/roots'),
  listFiles: (path: string, hidden = false) =>
    get<{ path: string; parent: string | null; entries: FileEntry[] }>(`/files/list?path=${encodeURIComponent(path)}${hidden ? '&hidden=1' : ''}`),
  searchFiles: (path: string, q: string) =>
    get<{ entries: FileEntry[] }>(`/files/search?path=${encodeURIComponent(path)}&q=${encodeURIComponent(q)}`),
  /**
   * A file's contents as a local object URL — for <img>, <video>, or saving.
   *
   * It used to be a link straight to the desktop with the device token in
   * its query string. Now the bytes are fetched like any other request
   * (encrypted, token in a header) and handed to the page as a blob; the
   * caller revokes the URL when it is done with it.
   */
  fileBlobUrl: async (path: string, download = false): Promise<string> => {
    const r = await fetch(`${apiBase()}${PREFIX}/files/content?path=${encodeURIComponent(path)}${download ? '&download=1' : ''}`, { headers: bearer() });
    if (!r.ok) throw new ApiError(`Could not read the file (${r.status})`, r.status);
    return URL.createObjectURL(await r.blob());
  },
  /** Saves or opens a file from the desktop on this phone. */
  openFile: async (path: string, name: string, download: boolean): Promise<void> => {
    const url = await connect.fileBlobUrl(path, download);
    const a = document.createElement('a');
    a.href = url;
    if (download) a.download = name; else { a.target = '_blank'; a.rel = 'noreferrer'; }
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  },
  readText: async (path: string, maxBytes = 512 * 1024): Promise<string> => {
    const token = storedToken();
    const r = await fetch(`${apiBase()}${PREFIX}/files/content?path=${encodeURIComponent(path)}`, {
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), Range: `bytes=0-${maxBytes - 1}` },
    });
    if (!r.ok && r.status !== 206) throw new ApiError(`Could not read the file (${r.status})`, r.status);
    return r.text();
  },
  uploadFile: async (dir: string, file: File, overwrite = false): Promise<FileEntry> => {
    const token = storedToken();
    const r = await fetch(
      `${apiBase()}${PREFIX}/files/upload?path=${encodeURIComponent(dir)}&name=${encodeURIComponent(file.name)}${overwrite ? '&overwrite=1' : ''}`,
      { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) } }
    );
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new ApiError((body as { error?: string }).error ?? `Upload failed (${r.status})`, r.status, body);
    return (body as { entry: FileEntry }).entry;
  },
  mkdir: (path: string, name: string) => post<{ entry: FileEntry }>('/files/mkdir', { path, name }),
  renameFile: (path: string, name: string) => post<{ entry: FileEntry }>('/files/rename', { path, name }),
  deleteFile: (path: string) => del<{ ok: boolean }>(`/files?path=${encodeURIComponent(path)}`),

  /* screen mirroring & control — the `remote` scope, Windows for now */
  screenFrame: (width: number, quality: number) =>
    get<{ image: string; width: number; height: number }>(`/screen/frame?w=${Math.round(width)}&q=${Math.round(quality)}`),
  /**
   * One frame as the JPEG itself, returned as an object URL (revoke it once a
   * newer frame replaces it) with the desktop's real size. Throws ApiError
   * 404 on a backend too old to have it — the caller then uses screenFrame.
   */
  screenFrameJpeg: async (width: number, quality: number): Promise<{ image: string; width: number; height: number }> => {
    const token = storedToken();
    let r: Response;
    try {
      r = await fetch(`${apiBase()}${PREFIX}/screen/frame.jpg?w=${Math.round(width)}&q=${Math.round(quality)}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        cache: 'no-store',
      });
    } catch (e) {
      throw new ApiError(`Cannot reach the Sakhi backend at ${apiBase()}. (${(e as Error).message})`, 0);
    }
    if (!r.ok) {
      const body = await r.json().catch(() => ({}));
      throw new ApiError((body as { error?: string }).error ?? `Request failed (${r.status})`, r.status, body);
    }
    const blob = await r.blob();
    return {
      image: URL.createObjectURL(blob),
      width: Number(r.headers.get('X-Screen-Width')) || 0,
      height: Number(r.headers.get('X-Screen-Height')) || 0,
    };
  },
  /**
   * The live mirror's socket: frames pushed as the screen changes, input
   * sent back up the same connection (see server/src/remote/screenStream.ts).
   */
  screenSocket: (width: number): WebSocket => {
    const pin = storedPin();
    /* On a phone: an encrypted socket, the token inside it. On the desktop: loopback. */
    if (pin) return channelFor(pin).socket('/screen-stream', { w: String(Math.round(width)) }, bearer()) as unknown as WebSocket;
    const base = (apiBase() || window.location.origin).replace(/^http/, 'ws');
    return new WebSocket(`${base}/screen-stream?w=${Math.round(width)}`);
  },
  /** `focus` comes back after a tap: whether a text box on the laptop now has the caret. */
  screenInput: (events: ScreenInput[]) => post<{ ok: boolean; focus?: ScreenFocus }>('/screen/input', { events }),

  /* remote unlock — the `power` scope, Windows + helper for now */
  unlockStatus: () => get<{ supported: boolean; helper: boolean; sac: boolean }>('/power/unlock/status'),
  unlock: (secret: string, method: UnlockMethod = 'password') =>
    post<{ ok: boolean }>('/power/unlock', { method, secret }),

  /* media — the `media` scope */
  mediaNow: (signal?: AbortSignal) => request<NowPlaying>('/media/now', { signal }),
  mediaStream: (onMedia: (media: NowPlaying) => void, onError: () => void) => {
    const source = eventSource(`${PREFIX}/media/stream`);
    source.onmessage = event => {
      try {
        const media = JSON.parse(event.data) as NowPlaying;
        if (typeof media.active === 'boolean') onMedia(media);
      } catch { /* Keep the last observed state on malformed frames. */ }
    };
    source.onerror = onError;
    return () => source.close();
  },
  media: (op: string, body?: { seconds?: number; sessionId?: string }) => post<{ ok: boolean; done: boolean }>(`/media/${op}`, body ?? {}),

  /* security — for a phone the desktop has allowed to manage it. Anything
     that widens what Sakhi may do takes a `proof` from `verify` (the owner's
     PIN, entered on this phone and checked on the desktop). */
  security: {
    status: () => get<any>('/security/status'),
    verify: (pin: string, purpose: string) => post<{ ok: true; proof: string }>('/security/verify', { pin, purpose }),
    lock: () => post<{ ok: boolean }>('/security/lock'),
    unlock: (proof: string) => post<{ ok: boolean }>('/security/unlock', { proof }),
    startGuest: (proof: string, minutes: number, scope: Record<string, unknown>) => post<{ ok: boolean }>('/security/guest/start', { proof, minutes, scope }),
    endGuest: () => post<{ ok: boolean }>('/security/guest/end'),
    resumePending: (id: string, proof: string) => post<{ accepted: boolean }>(`/security/pending/${id}/resume`, { proof }),
    cancelPending: (id: string) => post<{ ok: boolean }>(`/security/pending/${id}/cancel`),
    answerApproval: (id: string, granted: boolean, proof?: string) => post<{ ok: boolean }>(`/security/approvals/${id}`, { granted, proof }),
    rules: () => get<{ rules: any[] }>('/security/rules'),
    approveRule: (id: string, version: number, proof: string) => post<{ rule: any }>(`/security/rules/${id}/approve`, { version, proof }),
    resumeRule: (id: string, proof: string) => post<{ rule: any }>(`/security/rules/${id}/resume`, { proof }),
    rejectRule: (id: string) => post<{ rule: any }>(`/security/rules/${id}/reject`),
    suspendRule: (id: string) => post<{ rule: any }>(`/security/rules/${id}/suspend`),
    revokeRule: (id: string) => post<{ rule: any }>(`/security/rules/${id}/revoke`),
    autonomy: () => get<{ jobs: any[] }>('/security/autonomy'),
    cancelJob: (id: string) => post<{ ok: boolean }>(`/security/autonomy/jobs/${id}/cancel`),
    events: () => get<{ events: { at: string; tool: string; operation: string; who: string; kind: string; decision: string | null; reasonCode: string | null; state: string; message: string; risk: string }[] }>('/security/events?limit=20'),
    /** Someone at the locked computer asking the administrator to be let in. */
    accessRequests: () => get<{ requests: { id: string; reason: string; createdAt: number; expiresAt: number; status: 'pending' | 'approved' | 'denied' | 'expired'; decidedBy?: string; grantUntil?: number }[] }>('/security/access-requests'),
    /** No needs nothing. Yes needs a proof for `access:<id>` from this phone, and the owner's policy allowing it. */
    answerAccess: (id: string, granted: boolean, proof?: string, minutes?: number) =>
      post<{ ok: boolean; status: string; grantUntil?: number }>(`/security/access-requests/${encodeURIComponent(id)}`, { granted, proof, minutes }),
  },

  /* the lock screen asking this phone to open the computer */
  accessRequests: () => get<{ requests: { id: string; reason: string; createdAt: number; expiresAt: number }[]; canApprove: boolean; minutes: number }>('/access-requests'),
  answerAccessRequest: (id: string, granted: boolean) =>
    post<{ ok: boolean; status: string; grantUntil?: number }>(`/access-requests/${encodeURIComponent(id)}`, { granted }),

  /* devices */
  devices: () => get<{ devices: Device[]; scopes: { id: string; label: string }[] }>('/devices'),
  me: () => get<{ device: DeviceIdentity; desktop: { id: string; name: string; platform: string; online: boolean }; addresses?: string[] }>('/devices/me'),
  /** Sakhi's own lock on the computer, and whether this phone may open it with the PIN. */
  lockState: () => get<{ locked: boolean; canUnlock: boolean }>('/lock-state'),
  /** `proof`: from the PIN prompt, when the change is one only the owner may make (handing a phone security controls). */
  setPermissions: (id: string, patchBody: Record<string, boolean>, proof?: string) =>
    post<{ permissions: Record<string, boolean> }>(`/devices/${id}/permissions`, proof ? { ...patchBody, proof } : patchBody),
  disconnect: (id: string) => del<{ ok: boolean }>(`/devices/${id}`),

  /* mobile device lock & remote control */
  getDeviceLockStatus: (id: string) =>
    get<{ locked: boolean; hasPasskey: boolean; lockedAt: string | null; lockedBy: string | null }>(`/devices/${id}/lock-status`),
  lockDevice: (id: string, passkey?: string) =>
    post<{ ok: boolean; locked: boolean }>(`/devices/${id}/lock`, { passkey }),
  unlockDevice: (id: string, passkey?: string) =>
    post<{ ok: boolean; locked: boolean }>(`/devices/${id}/unlock`, { passkey }),
  setDevicePasskey: (id: string, passkey: string, currentPasskey?: string) =>
    post<{ ok: boolean; hasPasskey: boolean }>(`/devices/${id}/passkey`, { passkey, currentPasskey }),
  controlDevice: (id: string, command: 'ring' | 'alert' | 'clipboard', payload?: any) =>
    post<{ ok: boolean }>(`/devices/${id}/control`, { command, payload }),

  /* ── the phone's screen, on the laptop ──────────────────────────────
     The mirror above runs the other way round. Here the PHONE is the active
     side: the laptop asks, the phone answers with what its platform will
     actually give it, and the phone pushes the frames. See
     server/src/remote/deviceScreen.ts for why it has to be that way. */

  /** Ask a phone to start or stop mirroring itself. */
  requestPhoneScreen: (
    deviceId: string,
    action: 'start' | 'stop',
    opts: { fps?: number; quality?: number; width?: number } = {},
  ) => post<{ ok: boolean }>('/device-screen/request', { deviceId, action, ...opts }),

  /** What that phone says it can do, and why not when it cannot. */
  phoneScreenStatus: (deviceId: string) =>
    get<PhoneScreenStatus>(`/device-screen/status?deviceId=${encodeURIComponent(deviceId)}`),

  /**
   * The newest frame, or null when there is not one yet.
   *
   * The route answers 204 for "nothing to show right now" — the phone has not
   * started, or the last frame aged out — which is an ordinary state of a live
   * view rather than a missing resource, so it comes back as null here.
   */
  phoneScreenFrame: async (deviceId: string): Promise<PhoneFrame | null> => {
    const token = storedToken();
    const r = await fetch(
      `${apiBase()}${PREFIX}/device-screen/frame?deviceId=${encodeURIComponent(deviceId)}`,
      { headers: token ? { Authorization: `Bearer ${token}` } : {} },
    );
    if (r.status === 204) return null;
    if (!r.ok) throw new ApiError(`Could not read the phone screen (${r.status})`, r.status);
    return (await r.json()) as PhoneFrame;
  },

  /** Drive the phone. Coordinates are normalised 0..1 of the frame. */
  phoneScreenInput: (deviceId: string, events: PhoneInput[]) =>
    post<{ ok: boolean; sent: number }>('/device-screen/input', { deviceId, events }),

  /* ── what the phone posts back ─────────────────────────────────────── */

  /** The phone publishing one frame of itself. */
  pushPhoneFrame: (frame: { image: string; width: number; height: number; mode: PhoneScreenMode }) =>
    post<{ ok: boolean }>('/device-screen/frame', frame),

  /** The phone saying whether it is streaming, and why not when it is not. */
  pushPhoneScreenStatus: (status: { streaming: boolean; mode: PhoneScreenMode | null; reason: string | null }) =>
    post<{ ok: boolean }>('/device-screen/status', status),

  /* the laptop browsing a phone's files (phone answers via phoneFilesRespond) */
  phoneFiles: (deviceId: string, op: 'list' | 'read', path = '') =>
    post<{ ok: boolean; data?: any; error?: string; code?: string }>('/phone-files/request', { deviceId, op, path }),
  phoneFilesRespond: (requestId: string, body: { ok: boolean; data?: unknown; error?: string; code?: string }) =>
    post<{ ok: boolean }>('/phone-files/response', { requestId, ...body }),

  /* workspace */
  snapshot: () => get<Snapshot>('/workspace'),
  sync: (sinceSeq: number) => get<{ records: SyncRecord[]; head: number }>(`/sync?since=${sinceSeq}`),

  projects: () => get<{ projects: Project[] }>('/projects'),
  createProject: (body: { name: string; description?: string }) => post<{ project: Project }>('/projects', body),
  updateProject: (id: string, body: Partial<Project>) => patch<{ project: Project }>(`/projects/${id}`, body),
  deleteProject: (id: string) => del<{ ok: boolean }>(`/projects/${id}`),
  projectContents: (id: string) => get<{ tasks: Task[]; notes: Note[]; events: CalEvent[] }>(`/projects/${id}/contents`),

  tasks: (params: { status?: 'open' | 'done'; projectId?: string } = {}) => {
    const q = new URLSearchParams();
    if (params.status) q.set('status', params.status);
    if (params.projectId) q.set('projectId', params.projectId);
    return get<{ tasks: Task[] }>(`/tasks${q.toString() ? `?${q}` : ''}`);
  },
  today: () => get<{ due: Task[]; overdue: Task[] }>('/tasks/today'),
  createTask: (body: Partial<Task> & { title: string }) => post<{ task: Task }>('/tasks', body),
  updateTask: (id: string, body: Partial<Task> & { addSubtask?: string }) => patch<{ task: Task }>(`/tasks/${id}`, body),
  deleteTask: (id: string) => del<{ ok: boolean }>(`/tasks/${id}`),

  notes: (params: { projectId?: string; q?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.projectId) qs.set('projectId', params.projectId);
    if (params.q) qs.set('q', params.q);
    return get<{ notes: Note[] }>(`/notes${qs.toString() ? `?${qs}` : ''}`);
  },
  createNote: (body: { content: string; title?: string; projectId?: string | null }) =>
    post<{ note: Note }>('/notes', body),
  updateNote: (id: string, body: Partial<Note>) => patch<{ note: Note }>(`/notes/${id}`, body),
  deleteNote: (id: string) => del<{ ok: boolean }>(`/notes/${id}`),

  events: (from?: string, to?: string) => {
    const q = new URLSearchParams();
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    return get<{ events: CalEvent[] }>(`/events${q.toString() ? `?${q}` : ''}`);
  },
  createEvent: (body: { title: string; startsAt: string; endsAt?: string | null; projectId?: string | null; allDay?: boolean; notes?: string | null }) =>
    post<{ event: CalEvent }>('/events', body),
  updateEvent: (id: string, body: Partial<Pick<CalEvent, 'title' | 'startsAt' | 'endsAt' | 'allDay' | 'notes' | 'projectId'>>) =>
    patch<{ event: CalEvent }>(`/events/${id}`, body),
  deleteEvent: (id: string) => del<{ ok: boolean }>(`/events/${id}`),

  /* commands and actions */
  command: (body: { message: string; conversationId?: string; projectId?: string | null }) =>
    post<CommandResult>('/command', body),

  /* system + power */
  system: () => get<SystemStatus>('/system'),

  /* open windows on the desktop, and closing them */
  windows: () => get<{ windows: OpenWindow[] }>('/windows'),

  catalogue: () => get<{ actions: ActionSpec[] }>('/actions/catalogue'),
  actions: (limit = 30) => get<{ actions: RemoteAction[]; pending: number }>(`/actions?limit=${limit}`),
  /**
   * `confirmed` says the user has already been asked, on the device sending
   * this. The desktop's high-risk gate then does not stop and ask a second
   * time — which it would otherwise do on a screen nobody is looking at.
   */
  runAction: (action: string, params: Record<string, unknown> = {}, opts: { confirmed?: boolean } = {}) =>
    post<{ action: RemoteAction }>('/actions', { action, params, confirmed: opts.confirmed === true }),
  /** A yes from a phone needs `proof`: the owner's PIN, verified for `action:<id>`. See mobile/ownerApproval.ts. */
  confirmAction: (id: string, granted: boolean, proof?: string) =>
    post<{ action: RemoteAction }>(`/actions/${id}/confirm`, { granted, ...(proof ? { proof } : {}) }),
  cancelAction: (id: string) => post<{ cancelled: boolean }>(`/actions/${id}/cancel`),
  action: (id: string) => get<{ action: RemoteAction }>(`/actions/${id}`),
  /** Answers a question an action stopped on; `value` is one of prompt.choices[].id. */
  answerAction: (id: string, value: string) =>
    post<{ action: RemoteAction }>(`/actions/${id}/answer`, { value }),
  /* the user's real browsers and their profiles */
  browserProfiles: () => get<{ profiles: BrowserProfile[] }>('/browser/profiles'),

  /** What Sakhi did on the laptop, in plain words (server gateway/plainLog.ts). */
  activity: (limit = 40) =>
    get<{ items: PlainLogItem[]; summary: PlainLogSummary; limited: boolean }>(`/activity?limit=${limit}`),

  audit: (limit = 100) =>
    get<{ entries: { id: string; kind: string; summary: string; detail: string | null; deviceName: string | null; at: string }[] }>(
      `/audit?limit=${limit}`
    ),
};

/* ─── LIVE CHANNEL ────────────────────────────────────────────────── */

export type DeviceEvent =
  | { type: 'sync'; record: SyncRecord }
  | { type: 'action'; action: RemoteAction }
  | { type: 'presence'; devices: { id: string; name: string; kind: string; online: boolean }[] }
  | { type: 'hello'; deviceId: string; seq: number }
  | { type: 'files.changed'; path: string }
  | {
      type: 'device.control';
      deviceId: string;
      command:
        | 'lock' | 'unlock' | 'ring' | 'alert' | 'clipboard'
        /* The laptop asking a phone to mirror itself, and driving it once it
           does. The phone is the active side: it answers by posting a status,
           and may answer that it cannot. */
        | 'screen.start' | 'screen.stop' | 'screen.input' | 'files.request';
      payload?: any;
    }
  | { type: 'ping' };

/**
 * Opens the device stream and keeps it open.
 *
 * EventSource rather than a WebSocket, deliberately: a phone browser suspends
 * sockets when the app is backgrounded and gives no reliable close event, while
 * EventSource reconnects by itself when the page comes back. The reconnect
 * handler re-runs catch-up, so a resumed phone is current within a second.
 *
 * Returns a close function.
 */
export function openDeviceStream(handlers: {
  onEvent: (e: DeviceEvent) => void;
  onOpen?: () => void;
  onError?: () => void;
}): () => void {
  let source: EventSourceLike | null = null;
  let closed = false;
  let retry = 1000;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const open = () => {
    if (closed) return;
    source = eventSource(`${PREFIX}/stream`);

    source.onopen = () => {
      retry = 1000;
      handlers.onOpen?.();
    };

    source.onmessage = (ev) => {
      try {
        handlers.onEvent(JSON.parse(ev.data) as DeviceEvent);
      } catch { /* a malformed frame is not worth tearing the stream down for */ }
    };

    source.onerror = () => {
      handlers.onError?.();
      source?.close();
      source = null;
      if (closed) return;
      /* Backoff, capped. A phone that has lost wifi should not hammer a
         desktop that is not there, and should still be quick to recover. */
      timer = setTimeout(open, retry);
      retry = Math.min(retry * 2, 15_000);
    };
  };

  open();

  const resume = () => {
    if (document.visibilityState !== 'visible' || closed) return;
    if (timer) clearTimeout(timer);
    source?.close();
    open();
  };
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('online', resume);

  return () => {
    closed = true;
    document.removeEventListener('visibilitychange', resume);
    window.removeEventListener('online', resume);
    if (timer) clearTimeout(timer);
    source?.close();
  };
}
