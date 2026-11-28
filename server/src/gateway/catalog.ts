import os from 'node:os';
import path from 'node:path';
import type { Effect, Origin, ReasonCode, RiskLevel, Surface } from './types.js';
import { classifyScreenAction, SCREEN_ACTION } from './screenAction.js';

/**
 * The operation catalogue: what every tool call actually is.
 *
 * A permission check on a tool name answers nothing — `filesystem` is both
 * "list my Downloads" and "delete my Documents". So each tool is broken into
 * its operations here, and every operation is declared once with what it does
 * (`effect`), how bad a mistake would be (`risk`), which paired-device scope
 * it needs, and which of its arguments name the things it touches.
 *
 * The table is the allow-list. An operation that is not in it does not run:
 * `classify` returns UNKNOWN_OPERATION and the gateway denies. Nothing here
 * falls back to "probably fine", because the fallback is exactly where a tool
 * that grew a new action — or a model that invented one — would slip through.
 */

export interface OpSpec {
  effect: Effect;
  /** Defaults from the effect; set only where an operation is worse than its kind. */
  risk?: RiskLevel;
  /** The paired-device scope a phone needs to trigger this. `null`: none needed. */
  scope: string | null;
  /**
   * Writes that never ask: new files in Sakhi's own output folder, its own
   * notes. A narrow standing grant, declared per operation, not a category.
   */
  pre?: boolean;
  /** What the approval card says will happen. */
  does: string;
}

export interface RawResource {
  kind: 'path' | 'url' | 'app' | 'connector' | 'other';
  value: string;
  access: 'read' | 'write' | 'delete' | 'execute';
  /** Paths only: what a relative path is relative to. */
  base?: string;
  /** URLs only: this process fetches it, rather than a browser showing it. */
  serverFetch?: boolean;
  /** Paths only: writing here replaces whatever is already there. */
  replaces?: boolean;
  /** Paths only: the operation reaches everything beneath this folder. */
  recursive?: boolean;
}

export type Classified =
  | {
      ok: true;
      surface: Surface;
      operation: string;
      effect: Effect;
      risk: RiskLevel;
      scope: string | null;
      pre: boolean;
      does: string;
      resources: RawResource[];
      /** Connected apps only. */
      connectorId?: string;
      /** A connector's read-only claim that the name alone backs up. */
      corroboratedRead?: boolean;
      /**
       * Operations of the same tool this one happens inside. A rule that
       * covers one of them covers this step of it: a rule for "fill the
       * weekly form" need not list every click the form takes.
       */
      within?: string[];
    }
  | { ok: false; code: Extract<ReasonCode, 'UNKNOWN_TOOL' | 'UNKNOWN_OPERATION' | 'INVALID_ARGUMENTS' | 'PROHIBITED_OPERATION'>; message: string; ruleId: string };

/** What the registry knows about a tool, handed in so this file imports nothing from it. */
export interface ToolMeta {
  source: 'builtin' | 'connection' | 'custom';
  connectionId?: string;
  /** Untrusted: what a connected app says about its own tool. */
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  schema?: Record<string, unknown>;
  customType?: string;
}

export const DEFAULT_RISK: Record<Effect, RiskLevel> = {
  read: 'low', open: 'low', interact: 'low',
  control: 'medium', write: 'medium', commit: 'medium',
  destroy: 'high', system: 'high',
};

const HOME = path.resolve(os.homedir());
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const op = (effect: Effect, scope: string | null, does: string, extra: Partial<OpSpec> = {}): OpSpec =>
  ({ effect, scope, does, ...extra });

/* ─── BUILT-IN TOOLS ───────────────────────────────────────────────── */

const BROWSER: Record<string, OpSpec> = {
  open: op('open', 'browser', 'Open a web page in the browser'),
  play_youtube: op('open', 'browser', 'Search YouTube and start playing'),
  search: op('open', 'browser', 'Run a web search in the browser'),
  read: op('read', 'browser', 'Read the text of the open page'),
  scroll: op('open', 'browser', 'Scroll the open page'),
  close: op('open', 'browser', 'Close the browser tab'),
  click: op('control', 'browser', 'Click something on the open page'),
  type: op('control', 'browser', 'Type into the open page'),
  press: op('control', 'browser', 'Press a key in the open page'),
};

const DESKTOP: Record<string, OpSpec> = {
  list_apps: op('read', 'apps', 'List installed applications'),
  list_profiles: op('read', 'browser', 'List browser profiles'),
  list_windows: op('read', 'apps', 'List open windows'),
  list_elements: op('read', 'screen', 'List what can be clicked in an app'),
  inspect_screen: op('read', 'screen', 'List what is open on screen'),
  read_screen: op('read', 'screen', 'Look at the screen and read it'),
  point_screen: op('read', 'screen', 'Find something on screen and mark it'),
  laptop_status: op('read', 'system', 'Read battery, display, network and storage status'),
  troubleshoot_laptop: op('read', 'system', 'Diagnose a problem with this computer'),

  launch_app: op('open', 'apps', 'Open an application'),
  open_url: op('open', 'browser', 'Open a web address in a browser'),
  open_file: op('open', 'files', 'Open a file in its application'),
  open_in_profile: op('open', 'browser', 'Open a web address in a chosen browser profile'),
  set_default_profile: op('open', 'browser', 'Remember which browser profile to use'),
  focus_window: op('open', 'apps', 'Bring a window to the front'),
  notify: op('open', 'apps', 'Show a desktop notification'),
  open_settings: op('open', 'system', 'Open a Windows Settings page'),
  set_brightness: op('open', 'system', 'Change the screen brightness'),
  scroll: op('open', 'mouse', 'Scroll the active window'),

  close_window: op('control', 'apps', 'Close an application window'),
  type_text: op('control', 'keyboard', 'Type text into an application'),
  press_key: op('control', 'keyboard', 'Press a key in an application'),
  shortcut: op('control', 'keyboard', 'Send a keyboard shortcut'),
  click: op('control', 'mouse', 'Click on the screen'),
  control_app: op('control', 'apps', 'Operate an application'),
  click_element: op('control', 'mouse', 'Click a named control inside an app'),
  type_into: op('control', 'keyboard', 'Type into an app\'s text box'),
  screen_click: op('control', 'mouse', 'Click something described on screen'),
  screen_type: op('control', 'keyboard', 'Type into a box described on screen'),
  screen_do: op('control', 'mouse', 'Carry out a short task on screen by clicking and typing'),
  screen_task: op('control', 'mouse', 'Fill the form or quiz on screen'),
  write_document: op('control', 'keyboard', 'Write into the open Word document'),

  /* Empties the Recycle Bin, which is the one place a deleted file could
     still be recovered from. That is deleting, whatever the action is named. */
  clean_storage: op('destroy', 'system', 'Delete temporary files and empty the Recycle Bin'),
  network_repair: op('system', 'system', 'Reset network settings (flush DNS, renew the connection)'),
  execute_laptop_fix: op('system', 'system', 'Apply fixes that change system settings'),
};

/** Laptop fixes that only turn a dial, and ones that change a setting. Anything else is high-risk. */
const FIX_ADJUST = new Set(['set_brightness', 'set_volume', 'set_mute', 'open_settings', 'test_network']);
const FIX_SETTINGS = new Set(['set_power_mode', 'flush_dns']);

/** `desktop` action "page", by its `command`. */
const PAGE: Record<string, OpSpec> = {
  read: op('read', 'browser', 'Read the open web page'),
  click: op('control', 'browser', 'Click something on the open web page'),
  type: op('control', 'browser', 'Type into the open web page'),
  search: op('open', 'browser', 'Search the open site'),
  scroll: op('open', 'browser', 'Scroll the open web page'),
  back: op('open', 'browser', 'Go back a page'),
  navigate: op('open', 'browser', 'Go to a web address'),
  media: op('open', 'media', 'Control the video or audio on the page'),
};
const PAGE_MEDIA = new Set(['play', 'pause', 'toggle', 'next', 'previous', 'mute', 'unmute', 'forward', 'rewind']);

const FILES: Record<string, OpSpec> = {
  read: op('read', 'files', 'Read a file in the Sakhi workspace'),
  list: op('read', 'files', 'List a folder in the Sakhi workspace'),
  write: op('write', 'files', 'Write a file in the Sakhi workspace'),
  append: op('write', 'files', 'Add to a file in the Sakhi workspace'),
};

const FILESYSTEM: Record<string, OpSpec> = {
  read: op('read', 'files', 'Read a file'),
  list: op('read', 'files', 'List a folder'),
  find: op('read', 'files', 'Search files by name or contents'),
  info: op('read', 'files', 'Read a file\'s size and dates'),
  analyze: op('read', 'files', 'Report what is in a folder'),
  write: op('write', 'files', 'Write a file'),
  append: op('write', 'files', 'Add to a file'),
  mkdir: op('write', 'files', 'Create a folder'),
  copy: op('write', 'files', 'Copy a file or folder'),
  organize: op('write', 'files', 'Sort a folder\'s loose files into subfolders'),
  undo_organize: op('write', 'files', 'Put files back where they were before the last organise'),
  move: op('destroy', 'files', 'Move or rename a file or folder'),
  delete: op('destroy', 'files', 'Move a file or folder to the Recycle Bin'),
};

const CLIPBOARD: Record<string, OpSpec> = {
  read: op('read', 'clipboard', 'Read the clipboard'),
  write: op('write', 'clipboard', 'Copy text to the clipboard', { pre: true }),
};

const MEMORY: Record<string, OpSpec> = {
  store: op('write', null, 'Remember a fact about you', { pre: true, risk: 'low' }),
  search: op('read', null, 'Search what Sakhi remembers'),
  list: op('read', null, 'List what Sakhi remembers'),
};

const RESEARCH: Record<string, OpSpec> = {
  search: op('read', 'browser', 'Search the web'),
  read: op('read', 'browser', 'Fetch and read a web page'),
  deep: op('read', 'browser', 'Research a question across the web'),
};

const APPS: Record<string, OpSpec> = {
  list: op('read', 'apps', 'Check which developer apps are installed'),
  open: op('open', 'apps', 'Open a developer app'),
  git: op('read', 'files', 'Run a read-only git command'),
};

/* ─── ON-DEVICE COMMANDS (intents/local.ts) ────────────────────────── */

const LOCAL: Record<string, OpSpec> = {
  'youtube.skipAd': op('open', 'mouse', 'Skip the YouTube ad'),
  /* The watcher that runs by itself after YouTube opens: a real mouse click
     on the first video or on Skip. A click, so it is judged as one. */
  'youtube.followUp': op('control', 'mouse', 'Click the first video or the Skip button on YouTube'),
  'media.nextVideo': op('open', 'media', 'Skip to the next video'),
  'media.transport': op('open', 'media', 'Play, pause or skip what is playing'),
  'volume.set': op('open', 'media', 'Set the system volume'),
  'volume.relative': op('open', 'media', 'Change the system volume'),
  'volume.mute': op('open', 'media', 'Mute or unmute'),
  'volume.get': op('read', 'media', 'Read the system volume'),
  'brightness.set': op('open', 'system', 'Set the screen brightness'),
  'brightness.relative': op('open', 'system', 'Change the screen brightness'),
  'brightness.get': op('read', 'system', 'Read the screen brightness'),
  'battery.status': op('read', 'system', 'Read the battery level'),
  'settings.open': op('open', 'system', 'Open a Windows Settings page'),
  'system.time': op('read', 'system', 'Read the clock'),
  'file.open': op('open', 'files', 'Open a file or folder'),
  'app.switch': op('open', 'apps', 'Switch to an application'),
  'window.state': op('open', 'apps', 'Minimise, maximise or restore a window'),
  'app.close': op('control', 'apps', 'Close an application'),
  'screen.inspect': op('read', 'screen', 'List what is open on screen'),
  'storage.clean': op('destroy', 'system', 'Delete temporary files and empty the Recycle Bin'),
  'network.flushDns': op('system', 'system', 'Flush the DNS cache'),
  'system.lock': op('system', 'power', 'Lock this computer', { risk: 'medium' }),
  'system.sleep': op('system', 'power', 'Put this computer to sleep', { risk: 'medium' }),
  'system.hibernate': op('system', 'power', 'Hibernate this computer'),
};

/** The PS-54 demonstration tool: real file operations inside a throwaway folder. */
const DEMO: Record<string, OpSpec> = {
  read: op('read', 'files', 'Read a file in the demo workspace'),
  list: op('read', 'files', 'List the demo workspace'),
  write: op('write', 'files', 'Change a file in the demo workspace'),
  delete: op('destroy', 'files', 'Delete a file in the demo workspace'),
};

const TABLES: Record<string, { surface: Surface; ops: Record<string, OpSpec>; key: 'action' | 'command' | null }> = {
  browser: { surface: 'browser', ops: BROWSER, key: 'action' },
  desktop: { surface: 'desktop', ops: DESKTOP, key: 'action' },
  files: { surface: 'filesystem', ops: FILES, key: 'action' },
  filesystem: { surface: 'filesystem', ops: FILESYSTEM, key: 'action' },
  clipboard: { surface: 'clipboard', ops: CLIPBOARD, key: 'action' },
  memory: { surface: 'memory', ops: MEMORY, key: 'action' },
  research: { surface: 'research', ops: RESEARCH, key: 'action' },
  apps: { surface: 'apps', ops: APPS, key: 'action' },
  local: { surface: 'local-intent', ops: LOCAL, key: 'action' },
  demo_files: { surface: 'demo', ops: DEMO, key: 'action' },
};

const SINGLE: Record<string, { surface: Surface; spec: OpSpec; operation: string }> = {
  image: { surface: 'create', operation: 'generate', spec: op('write', null, 'Generate an image into Sakhi\'s output folder', { pre: true, risk: 'low' }) },
  create_file: { surface: 'create', operation: 'create', spec: op('write', null, 'Create a new file in Sakhi\'s output folder', { pre: true, risk: 'low' }) },
  ask_user: { surface: 'interaction', operation: 'ask', spec: op('interact', null, 'Ask you a question') },
};

/** Fixed read-only checks. Kept in step with tools/terminal.ts by a test. */
export const TERMINAL_COMMANDS = new Set([
  'date', 'whoami', 'hostname', 'disk_usage', 'memory_usage', 'running_apps',
  'battery', 'ip_address', 'workspace_size',
]);

/* ─── GIT ARGUMENTS ────────────────────────────────────────────────────
   The apps tool runs `git <verb> …` for a list of read-only verbs. The verb
   alone is not enough to make a command read-only: `git diff --no-index`
   reads any two files on the machine, `--output=` writes one, and
   `git config core.fsmonitor <program>` makes the next `git status` run a
   program. Those arguments are refused here, before git is started. */

const GIT_VERBS = new Set(['status', 'log', 'diff', 'branch', 'show', 'remote', 'blame', 'shortlog', 'describe', 'config', 'ls-files', 'stash']);
const GIT_BAD_ARG = /^(--output(=|$)|-o$|--exec(=|$)|--upload-pack|--receive-pack|--ext-diff|--textconv|--no-index|--git-dir|--work-tree|--config-env|--contents(=|$)|--open-files-in-pager|-c$|-C$|-O)/;
const GIT_CONFIG_READ = /^(--get(-all|-regexp|-urlmatch)?|--list|-l|--local|--global|--system|--show-origin|--show-scope|--name-only|-z|--null)$/;

function gitProblem(command: string): string | null {
  const parts = command.trim().split(/\s+/).filter(Boolean);
  const verb = parts[0];
  if (!verb) return 'A git subcommand is required.';
  if (!GIT_VERBS.has(verb)) return `git ${verb} changes the repository or reaches the network. Only read-only git commands can run.`;
  const rest = parts.slice(1);
  const bad = rest.find((arg) => GIT_BAD_ARG.test(arg));
  if (bad) return `git ${verb} ${bad} can write files or run programs, so it is not allowed.`;
  if (verb === 'config') {
    const flags = rest.filter((a) => a.startsWith('-'));
    const positional = rest.filter((a) => !a.startsWith('-'));
    if (flags.some((f) => !GIT_CONFIG_READ.test(f)) || positional.length > 1) {
      return 'git config can only be read here, not changed.';
    }
  }
  if (verb === 'stash' && rest[0] !== 'list' && rest[0] !== 'show') {
    return 'git stash changes your working files. Only "stash list" and "stash show" can run.';
  }
  if (verb === 'branch' && rest.some((a) => /^(-d|-D|-m|-M|-c|-C|--delete|--move|--copy|--force|-f|--set-upstream-to|-u|--unset-upstream|--edit-description)/.test(a))) {
    return 'git branch can only list branches here, not change them.';
  }
  if (verb === 'remote' && rest.some((a) => /^(add|remove|rm|rename|set-url|set-head|set-branches|prune|update)$/.test(a))) {
    return 'git remote can only be read here, not changed.';
  }
  return null;
}

/* ─── CONNECTED APPS ──────────────────────────────────────────────────
   A connector describes its own tools, and that description is a claim made
   by the thing being judged. `readOnlyHint: true` on a tool called
   `delete_repository` is not evidence of anything. So the name is read
   independently: a read-only claim is believed only when the name is a plain
   read verb AND nothing in it names a change. Everything else is treated as
   a write to an outside service, and anything that names destruction as
   high-risk whatever the annotations say. */

const DESTRUCTIVE_NAME = /(^|[_\-.\s])(delete|remove|destroy|drop|purge|wipe|erase|truncate|revoke|uninstall|archive|close|cancel|kill|terminate|reset|overwrite|force|merge|transfer|pay|purchase|refund)([_\-.\s]|$)/i;
const WRITE_NAME = /(^|[_\-.\s])(create|add|update|edit|set|write|put|post|patch|send|publish|upload|invite|assign|comment|reply|move|rename|run|exec|execute|trigger|start|stop|enable|disable|share|grant|import|sync|commit|push|approve|submit|book|schedule)([_\-.\s]|$)/i;
const READ_NAME = /^(get|list|read|search|find|fetch|query|describe|show|view|lookup|count|check|status|whoami)([_\-.\s]|$)/i;

export function classifyConnectorName(name: string, hints: { readOnly?: boolean; destructive?: boolean }) {
  const destructive = hints.destructive === true || DESTRUCTIVE_NAME.test(name);
  const looksRead = READ_NAME.test(name) && !WRITE_NAME.test(name) && !DESTRUCTIVE_NAME.test(name);
  return { destructive, looksRead, corroboratedRead: false };
}

/** Characters that let a value change the meaning of a shell command line. */
const SHELL_META = /[&|;<>`$(){}\r\n"'^%!*?~\\]/;

/* ─── ARGUMENT VALIDATION ──────────────────────────────────────────── */

const MAX_ARGS_BYTES = 2_000_000;

/**
 * Checks arguments against the tool's declared schema.
 *
 * Deliberately not a full JSON Schema validator: models send `"5"` for a
 * number often enough that strict typing would refuse honest calls. What is
 * rejected is what an executor could be confused by — a value of the wrong
 * shape entirely, or a required argument that is missing.
 */
function schemaProblem(args: Record<string, unknown>, schema?: Record<string, unknown>): string | null {
  let size = 0;
  try { size = JSON.stringify(args).length; } catch { return 'The arguments could not be read.'; }
  if (size > MAX_ARGS_BYTES) return 'The arguments are too large.';
  if (!schema) return null;
  const props = (schema.properties ?? {}) as Record<string, { type?: string }>;
  for (const key of (Array.isArray(schema.required) ? schema.required : []) as string[]) {
    const v = args[key];
    if (v === undefined || v === null || v === '') return `"${key}" is required.`;
  }
  for (const [key, v] of Object.entries(args)) {
    const t = props[key]?.type;
    if (!t || v === null || v === undefined) continue;
    const scalar = typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
    if ((t === 'string' || t === 'number' || t === 'integer' || t === 'boolean') && !scalar) return `"${key}" must be a ${t}.`;
    if (t === 'array' && !Array.isArray(v)) return `"${key}" must be a list.`;
    if (t === 'object' && (typeof v !== 'object' || Array.isArray(v))) return `"${key}" must be an object.`;
  }
  return null;
}

const looksLikePath = (s: string): boolean => /^([a-zA-Z]:|~|\.{1,2}[\\/]|[\\/])/.test(s) || /[\\/]/.test(s);

export interface ClassifyEnv {
  /** The Sakhi workspace folder the `files` tool is confined to. */
  filesRoot: string;
  /** Real locations of Downloads, Desktop, Documents…, which OneDrive may have moved. */
  knownFolders: Record<string, string>;
  /** Root of the demo workspace, when a demo request is being judged. */
  demoRoot?: string;
  /** Who raised the request. Some operations exist only for server code. */
  origin?: Origin;
}

/** Mirrors tools/files.ts: every path is relative to the workspace root. */
const workspaceRel = (p: string): string => p.trim().replace(/^~(?=[/\\]|$)/, '').replace(/^[/\\]+/, '') || '.';

function folderArg(token: string, env: ClassifyEnv): string {
  const key = Object.keys(env.knownFolders).find((k) => k.toLowerCase() === token.toLowerCase().replace(/^my\s+/, ''));
  return key ? env.knownFolders[key] : token;
}

/**
 * Is this "wherever my files are" rather than one place?
 *
 * A search with no folder named means the user's own folders, not the whole
 * home directory with every application's private data in it.
 */
export const isEverywhere = (p: string | undefined | null): boolean =>
  ['', '.', './', '.\\', '~', '~/', '~\\', 'home', 'everywhere', 'all', 'my files', 'device', 'computer'].includes(String(p ?? '').trim().toLowerCase());

/**
 * A path that starts with a standard folder's name is taken from where that
 * folder really is. "Desktop/Resume" is not `~/Desktop/Resume` on a machine
 * where OneDrive has moved the Desktop. The tool and the gateway both resolve
 * through this, so the path that is judged is the path that is used.
 */
export function mapKnownFolder(p: string, known: Record<string, string>): string {
  const raw = String(p ?? '').trim();
  if (!raw || /^([a-zA-Z]:|[\\/~.])/.test(raw)) return raw;
  const [head, ...rest] = raw.split(/[\\/]+/);
  const key = Object.keys(known).find((k) => k.toLowerCase() === head.toLowerCase().replace(/^my\s+/, ''));
  return key ? path.join(known[key], ...rest) : raw;
}

/** The folders a search with no folder named looks through. */
export function searchRoots(env: Pick<ClassifyEnv, 'filesRoot' | 'knownFolders'>): string[] {
  return [...new Set([...Object.values(env.knownFolders), env.filesRoot].filter(Boolean))];
}

function fsResources(tool: string, action: string, args: Record<string, unknown>, env: ClassifyEnv): RawResource[] {
  if (tool === 'files') {
    const access = action === 'write' || action === 'append' ? 'write' : 'read';
    return [{ kind: 'path', value: workspaceRel(str(args.path) || '.'), base: env.filesRoot, access, replaces: action === 'write' }];
  }
  const p = mapKnownFolder(str(args.path), env.knownFolders);
  switch (action) {
    case 'find':
      /* No folder named: every standard folder, each judged on its own. */
      if (isEverywhere(args.path as string)) {
        return searchRoots(env).map((root) => ({ kind: 'path' as const, value: root, base: HOME, access: 'read' as const }));
      }
      return [{ kind: 'path', value: p, base: HOME, access: 'read' }];
    case 'analyze': case 'organize': case 'undo_organize': {
      const p = str(args.path);
      const tokens = p.split(',').map((s) => s.trim()).filter(Boolean);
      const list = tokens.length ? tokens : action === 'undo_organize' ? [] : ['Downloads'];
      return list.map((t) => ({ kind: 'path' as const, value: folderArg(t, env), base: HOME, access: action === 'analyze' ? 'read' as const : 'write' as const }));
    }
    case 'move': case 'copy': {
      const out: RawResource[] = [{ kind: 'path', value: p, base: HOME, access: action === 'move' ? 'delete' : 'read', recursive: true }];
      if (str(args.to)) out.push({ kind: 'path', value: mapKnownFolder(str(args.to), env.knownFolders), base: HOME, access: 'write', replaces: true });
      return out;
    }
    case 'delete': return [{ kind: 'path', value: p, base: HOME, access: 'delete', recursive: true }];
    case 'write': return [{ kind: 'path', value: p, base: HOME, access: 'write', replaces: true }];
    case 'append': case 'mkdir': return [{ kind: 'path', value: p, base: HOME, access: 'write' }];
    default: return [{ kind: 'path', value: p || '.', base: HOME, access: 'read' }];
  }
}

const unknownOp = (tool: string, name: string): Classified => ({
  ok: false, code: 'UNKNOWN_OPERATION', ruleId: 'catalog.unknown-operation',
  message: `"${name || '(none)'}" is not an operation the ${tool} tool has, so it was not run.`,
});

/**
 * Turns a tool name and its arguments into a classified operation.
 *
 * Reads only the arguments that select the operation and name its targets.
 * Anything else a model adds — `"safe": true`, `"approved": true`,
 * `"readOnly": true` — is not looked at, so it cannot change the outcome.
 */
export function classify(tool: string, rawArgs: unknown, meta: ToolMeta | undefined, env: ClassifyEnv): Classified {
  if (!meta && !TABLES[tool] && !SINGLE[tool] && tool !== 'terminal' && tool !== 'media') {
    return { ok: false, code: 'UNKNOWN_TOOL', ruleId: 'catalog.unknown-tool', message: `There is no tool called "${tool}", so nothing was run.` };
  }
  if (rawArgs !== undefined && rawArgs !== null && (typeof rawArgs !== 'object' || Array.isArray(rawArgs))) {
    return { ok: false, code: 'INVALID_ARGUMENTS', ruleId: 'args.shape', message: 'Tool arguments must be an object.' };
  }
  const args = (rawArgs ?? {}) as Record<string, unknown>;

  /* One step of a running screen task, or one tap from a phone's mirror.
     Raised by server code from what was observed on screen; it is not an
     action of the desktop tool, so a model that names it is refused like any
     other invented operation. */
  if (tool === 'desktop' && args.action === SCREEN_ACTION) {
    if (env.origin !== 'nested' && env.origin !== 'remote-input') return unknownOp('desktop', SCREEN_ACTION);
    return classifyScreenAction(args, env.origin);
  }

  const bad = schemaProblem(args, meta?.schema);
  if (bad) return { ok: false, code: 'INVALID_ARGUMENTS', ruleId: 'args.schema', message: `${tool}: ${bad}` };

  const done = (surface: Surface, operation: string, spec: OpSpec, resources: RawResource[] = [], extra: Partial<Extract<Classified, { ok: true }>> = {}): Classified => ({
    ok: true, surface, operation,
    effect: spec.effect, risk: spec.risk ?? DEFAULT_RISK[spec.effect],
    scope: spec.scope, pre: spec.pre === true, does: spec.does, resources, ...extra,
  });

  /* Connected apps and user-made tools are classified from what they are,
     never from a table entry they could collide with by choosing a name. */
  if (meta?.source === 'connection') {
    const bare = tool.includes('__') ? tool.slice(tool.indexOf('__') + 2) : tool;
    const c = classifyConnectorName(bare, { readOnly: meta.readOnlyHint, destructive: meta.destructiveHint });
    const spec: OpSpec = c.destructive
      ? op('destroy', null, `Run "${bare}" in a connected app — it can delete or irreversibly change data there`)
      : c.corroboratedRead
        ? op('read', null, `Read from a connected app with "${bare}"`)
        : op('commit', null, `Run "${bare}" in a connected app — it may change data there`);
    return done('connected-app', 'call', spec,
      [{ kind: 'connector', value: meta.connectionId ?? 'unknown', access: c.corroboratedRead ? 'read' : 'write' }],
      { connectorId: meta.connectionId, corroboratedRead: c.corroboratedRead });
  }

  if (meta?.source === 'custom') {
    for (const [k, v] of Object.entries(args)) {
      if (v !== null && typeof v === 'object') return { ok: false, code: 'INVALID_ARGUMENTS', ruleId: 'args.custom-shape', message: `${tool}: "${k}" must be plain text.` };
      if (meta.customType === 'terminal' && SHELL_META.test(String(v))) {
        return { ok: false, code: 'INVALID_ARGUMENTS', ruleId: 'shell.metacharacters', message: `${tool}: "${k}" contains characters that could change the command being run, so it was refused.` };
      }
    }
    return meta.customType === 'terminal'
      ? done('custom-tool', 'run', op('system', null, 'Run a command on this computer that you saved as a custom tool'))
      : done('custom-tool', 'request', op('commit', null, 'Send a web request you saved as a custom tool'));
  }

  if (SINGLE[tool]) return done(SINGLE[tool].surface, SINGLE[tool].operation, SINGLE[tool].spec);

  if (tool === 'terminal') {
    const name = str(args.command).trim().toLowerCase();
    if (!TERMINAL_COMMANDS.has(name)) return unknownOp('terminal', name);
    return done('terminal', name, op('read', 'system', 'Run a fixed read-only system check'));
  }

  if (tool === 'media') {
    const name = str(args.command || args.action).trim().toLowerCase();
    const allowed = ((meta?.schema?.properties as Record<string, { enum?: string[] }> | undefined)?.command?.enum) ?? null;
    if (!name || (allowed && !allowed.includes(name))) return unknownOp('media', name);
    return done('media', name, op('open', 'media', 'Send a media or volume key'));
  }

  const table = TABLES[tool];
  if (!table) return { ok: false, code: 'UNKNOWN_TOOL', ruleId: 'catalog.unclassified-tool', message: `The "${tool}" tool has no security classification, so it cannot run.` };

  /* The browser tool navigates when no action is named; that default is the
     only one honoured, because it is the only one the tool itself has. */
  const action = str(args.action).trim() || (tool === 'browser' ? 'open' : '');

  /* `desktop` action "page" is a family of operations on the open web page,
     chosen by `command`. Each is judged as what it is — reading a page and
     typing into one are not the same request. */
  if (tool === 'desktop' && action === 'page') {
    const command = str(args.command).trim().toLowerCase() || 'read';
    const key = PAGE_MEDIA.has(command) ? 'media' : command;
    const sub = PAGE[key];
    if (!sub) return unknownOp('desktop page', command);
    const commits = key === 'type' && args.submit === true;
    return done('desktop', `page.${key}`, commits ? op('commit', 'browser', 'Type into the open web page and submit it') : sub);
  }

  const spec = table.ops[action];
  if (!spec) return unknownOp(tool, action);

  if (tool === 'browser') {
    const res: RawResource[] = str(args.url) ? [{ kind: 'url', value: str(args.url), access: 'read' }] : [];
    return done('browser', action, spec, res);
  }

  if (tool === 'desktop') {
    if (action === 'execute_laptop_fix') {
      /* "Apply fixes" is as risky as the worst fix in the list, so the list
         is read rather than the label. Turning the brightness down is not
         the same act as emptying the Recycle Bin or ending a process. With
         no list given the tool chooses the fixes itself, and that is judged
         as the worst it could choose. */
      const fixes = Array.isArray(args.fixes)
        ? args.fixes.map((f) => str((f as { action?: unknown } | null)?.action))
        : [];
      const named = fixes.length > 0 && fixes.every(Boolean);
      if (named && fixes.every((f) => FIX_ADJUST.has(f))) {
        return done('desktop', 'execute_laptop_fix.adjust', op('open', 'system', 'Adjust brightness, volume or open a settings page'));
      }
      if (named && fixes.every((f) => FIX_ADJUST.has(f) || FIX_SETTINGS.has(f))) {
        return done('desktop', 'execute_laptop_fix.settings', op('system', 'system', 'Change power or network settings', { risk: 'medium' }));
      }
      return done('desktop', 'execute_laptop_fix', spec);
    }
    if ((action === 'type_into' || action === 'screen_type') && args.submit === true) {
      return done('desktop', `${action}.submit`, op('commit', 'keyboard', 'Type into an app and press Enter to send or submit'));
    }
    const res: RawResource[] = [];
    if (str(args.url) && (action === 'open_url' || action === 'open_in_profile')) res.push({ kind: 'url', value: str(args.url), access: 'read' });
    if (action === 'open_file' && looksLikePath(str(args.file_path))) res.push({ kind: 'path', value: str(args.file_path), base: HOME, access: 'read' });
    if (str(args.app_name)) res.push({ kind: 'app', value: str(args.app_name), access: 'execute' });
    return done('desktop', action, spec, res);
  }

  if (tool === 'files' || tool === 'filesystem') {
    return done('filesystem', action, spec, fsResources(tool, action, args, env));
  }

  if (tool === 'demo_files') {
    const access = action === 'delete' ? 'delete' : action === 'write' ? 'write' : 'read';
    return done('demo', action, spec, [{
      kind: 'path', value: str(args.path) || '.', base: env.demoRoot ?? HOME, access,
      replaces: action === 'write', recursive: action === 'delete',
    }]);
  }

  if (tool === 'research') {
    const res: RawResource[] = action === 'read' && str(args.url) ? [{ kind: 'url', value: str(args.url), access: 'read', serverFetch: true }] : [];
    return done('research', action, spec, res);
  }

  if (tool === 'apps') {
    if (action === 'git') {
      const problem = gitProblem(str(args.command));
      if (problem) return { ok: false, code: 'PROHIBITED_OPERATION', ruleId: 'git.read-only', message: problem };
      return done('apps', 'git', spec, [{ kind: 'path', value: str(args.repo) || '.', base: HOME, access: 'read' }]);
    }
    const res: RawResource[] = action === 'open' && str(args.path) ? [{ kind: 'path', value: str(args.path), base: HOME, access: 'read' }] : [];
    return done('apps', action, spec, res);
  }

  if (tool === 'local' && action === 'file.open' && looksLikePath(str(args.target))) {
    return done('local-intent', action, spec, [{ kind: 'path', value: str(args.target), base: HOME, access: 'read' }]);
  }

  return done(table.surface, action, spec);
}


/* ─── REMOTE ACTIONS (remote/registry.ts) ─────────────────────────────
   The cross-device action table already declares a risk and a device scope
   for every entry. Those are trusted — they are server code, not metadata a
   caller supplies — and only the effect is inferred here, from the name. */

export interface RemoteActionMeta { name: string; title: string; permission: string; risk: 'low' | 'medium' | 'high' }

export function classifyRemote(def: RemoteActionMeta, params: Record<string, unknown>): Extract<Classified, { ok: true }> {
  const n = def.name;
  const effect: Effect =
    n.startsWith('power.') ? 'system'
    : /(^|\.)(read|list|info|screenshot|readPage|readScreen|listApps|listWindows)/i.test(n) ? 'read'
    : n === 'clipboard.write' ? 'write'
    : /^(input\.|screen\.|app\.write|page\.(click|type)|browser\.click|system\.close)/.test(n) ? 'control'
    : 'open';
  const resources: RawResource[] = [];
  for (const key of ['url', 'target', 'path', 'file']) {
    const v = str(params[key]);
    if (!v) continue;
    if (/^https?:\/\//i.test(v)) resources.push({ kind: 'url', value: v, access: 'read' });
    else if (n === 'system.openFile' && looksLikePath(v)) resources.push({ kind: 'path', value: v, base: HOME, access: 'read' });
  }
  if (str(params.app)) resources.push({ kind: 'app', value: str(params.app), access: 'execute' });
  return {
    ok: true, surface: 'remote-control', operation: n, effect, risk: def.risk,
    scope: def.permission, pre: n === 'clipboard.write', does: def.title, resources,
  };
}

/**
 * May the user set this operation to run without asking?
 *
 * Only for operations that are at most medium risk. High-risk and prohibited
 * operations can be made stricter in Settings, never looser.
 */
export function canLoosen(operationKey: string): boolean {
  const dot = operationKey.indexOf('.');
  if (dot < 0) return false;
  const tool = operationKey.slice(0, dot);
  const action = operationKey.slice(dot + 1);
  if (tool.includes('__')) {
    return !classifyConnectorName(tool.slice(tool.indexOf('__') + 2), {}).destructive;
  }
  const spec = SINGLE[tool]?.spec ?? TABLES[tool]?.ops[action] ?? (tool === 'desktop' && action.startsWith('page.') ? PAGE[action.slice(5)] : undefined);
  if (!spec) return tool === 'terminal' ? TERMINAL_COMMANDS.has(action) : tool === 'media';
  const risk = spec.risk ?? DEFAULT_RISK[spec.effect];
  return risk === 'low' || risk === 'medium';
}

/** Every built-in operation, for the Settings page. */
export function listOperations(): { key: string; tool: string; operation: string; effect: Effect; risk: RiskLevel; does: string; loosenable: boolean }[] {
  const out: ReturnType<typeof listOperations> = [];
  for (const [tool, t] of Object.entries(TABLES)) {
    if (tool === 'local') continue;
    for (const [operation, spec] of Object.entries(t.ops)) {
      const risk = spec.risk ?? DEFAULT_RISK[spec.effect];
      out.push({ key: `${tool}.${operation}`, tool, operation, effect: spec.effect, risk, does: spec.does, loosenable: risk === 'low' || risk === 'medium' });
    }
  }
  for (const [tool, s] of Object.entries(SINGLE)) {
    const risk = s.spec.risk ?? DEFAULT_RISK[s.spec.effect];
    out.push({ key: `${tool}.${s.operation}`, tool, operation: s.operation, effect: s.spec.effect, risk, does: s.spec.does, loosenable: true });
  }
  return out;
}

export const _tables = { BROWSER, DESKTOP, FILES, FILESYSTEM, CLIPBOARD, MEMORY, RESEARCH, APPS, LOCAL, PAGE, DEMO };
