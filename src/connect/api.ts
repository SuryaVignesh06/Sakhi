import { API_BASE } from '../api';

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

export interface DeviceIdentity {
  id: string;
  name: string;
  kind: string;
  platform: string;
}

export function storedToken(): string | null {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}

export function storeToken(token: string, device: DeviceIdentity) {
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
        `Start it with "npm run dev" in the project folder, then try again. ` +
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
  hostConfirmed: boolean; clientConfirmed: boolean;
  url: string | null; addresses: string[];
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

/** One input event sent to the desktop. x/y are normalised 0..1 of the frame. */
export type ScreenInput =
  | { type: 'move'; x: number; y: number }
  | { type: 'click'; x: number; y: number; button?: 'left' | 'right'; count?: 1 | 2 }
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
  title?: string; artist?: string; album?: string; app?: string;
  status?: string; position?: number; duration?: number;
  canNext?: boolean; canPrev?: boolean;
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
  /** A URL the browser can open directly — <img>, <video>, or a download link. */
  fileUrl: (path: string, download = false) => {
    const token = storedToken();
    return `${apiBase()}${PREFIX}/files/content?path=${encodeURIComponent(path)}${download ? '&download=1' : ''}${token ? `&token=${encodeURIComponent(token)}` : ''}`;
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
  screenInput: (events: ScreenInput[]) => post<{ ok: boolean }>('/screen/input', { events }),

  /* remote unlock — the `power` scope, Windows + helper for now */
  unlockStatus: () => get<{ supported: boolean; helper: boolean; sac: boolean }>('/power/unlock/status'),
  unlock: (secret: string, method: UnlockMethod = 'password') =>
    post<{ ok: boolean }>('/power/unlock', { method, secret }),

  /* media — the `media` scope */
  mediaNow: () => get<NowPlaying>('/media/now'),
  media: (op: string, body?: { seconds?: number }) => post<{ ok: boolean; done: boolean }>(`/media/${op}`, body ?? {}),

  /* devices */
  devices: () => get<{ devices: Device[]; scopes: { id: string; label: string }[] }>('/devices'),
  me: () => get<{ device: DeviceIdentity; desktop: { id: string; name: string; platform: string; online: boolean } }>('/devices/me'),
  setPermissions: (id: string, patchBody: Record<string, boolean>) =>
    post<{ permissions: Record<string, boolean> }>(`/devices/${id}/permissions`, patchBody),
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
  createEvent: (body: { title: string; startsAt: string; endsAt?: string; projectId?: string | null }) =>
    post<{ event: CalEvent }>('/events', body),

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
  confirmAction: (id: string, granted: boolean) =>
    post<{ action: RemoteAction }>(`/actions/${id}/confirm`, { granted }),
  cancelAction: (id: string) => post<{ cancelled: boolean }>(`/actions/${id}/cancel`),
  /** Answers a question an action stopped on; `value` is one of prompt.choices[].id. */
  answerAction: (id: string, value: string) =>
    post<{ action: RemoteAction }>(`/actions/${id}/answer`, { value }),
  /* the user's real browsers and their profiles */
  browserProfiles: () => get<{ profiles: BrowserProfile[] }>('/browser/profiles'),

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
        | 'screen.start' | 'screen.stop' | 'screen.input';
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
  const token = storedToken();
  const url = `${apiBase()}${PREFIX}/stream${token ? `?token=${encodeURIComponent(token)}` : ''}`;

  let source: EventSource | null = null;
  let closed = false;
  let retry = 1000;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const open = () => {
    if (closed) return;
    source = new EventSource(url);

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

  return () => {
    closed = true;
    if (timer) clearTimeout(timer);
    source?.close();
  };
}
