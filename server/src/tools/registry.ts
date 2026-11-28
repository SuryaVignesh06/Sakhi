import type { RequestHandle } from '../orchestrator/orchestrator.js';
import type { ToolSchema } from '../providers/types.js';
import { DESKTOP_SCHEMA, runDesktop, type DesktopArgs } from './desktop.js';
import { BROWSER_SCHEMA, runBrowser, type BrowserArgs } from './browser.js';
import { CLIPBOARD_SCHEMA, runClipboard, type ClipboardArgs } from './clipboard.js';
import { FILES_SCHEMA, runFiles, type FilesArgs } from './files.js';
import { TERMINAL_SCHEMA, runTerminal, type TerminalArgs } from './terminal.js';
import { MEMORY_SCHEMA, runMemory, type MemoryArgs } from './memory.js';
import { RESEARCH_SCHEMA, runResearch, type ResearchArgs } from './research.js';
import { FS_SCHEMA, runFs, type FsArgs } from './filesystem.js';
import { APPS_SCHEMA, runApps, type AppsArgs } from './apps.js';
import { MEDIA_SCHEMA, runMedia, type MediaArgs } from './media.js';
import { ASK_USER_SCHEMA, runAskUser, type AskUserArgs } from './askUser.js';
import { CREATE_FILE_SCHEMA, IMAGE_SCHEMA, runCreateFile, runImage, type CreateFileArgs, type ImageArgs } from './create.js';
import { guard, refusalFor, setToolMetaProvider } from '../gateway/gateway.js';
import { currentAgent, runInTurn } from '../gateway/context.js';
import type { ToolMeta } from '../gateway/catalog.js';
import {
  verifyLaunch, verifyClipboard, verifyFiles, verifyFilesystem, verifyBrowser,
  LAUNCH_RECOVERY, BROWSER_RECOVERY, WRITE_RECOVERY, CLIPBOARD_RECOVERY,
} from './verify.js';

/**
 * Tool registry — the one place a capability is declared and the one path it
 * runs through.
 *
 * Every tool reports through `ctx`, so tool.started / progress / completed /
 * failed are emitted consistently rather than by each tool remembering to.
 *
 * `invoke` is the only caller of a tool's `run`, and it calls the Secure Tool
 * Gateway first (gateway/gateway.ts). The registry decides nothing about
 * whether a call may happen; it asks, and runs only on an ALLOW.
 */

export type BuiltinToolName =
  | 'browser' | 'desktop' | 'terminal' | 'clipboard' | 'files' | 'memory'
  | 'research' | 'filesystem' | 'apps' | 'media' | 'ask_user' | 'image' | 'create_file';

/**
 * Built-in names still autocomplete, but the type admits any string because
 * connected apps contribute tools whose names are not known until runtime.
 * `& {}` is what stops TypeScript collapsing the union down to plain `string`
 * and losing those suggestions.
 */
export type ToolName = BuiltinToolName | (string & {});

/** Where a tool came from — used to withdraw an app's tools when it leaves. */
export type ToolSource =
  | { kind: 'builtin' }
  | { kind: 'connection'; connectionId: string }
  /** A tool the user defined in Agents → Tools: a saved command or web request. */
  | { kind: 'custom'; executionType: string };

export interface ToolContext {
  conversationId?: string;
  reasoner?: RequestHandle['reasoner'];
  /** Emits tool.progress for this tool. */
  progress(percent: number, message?: string): void;
  /** Aborts when the user cancels the request. */
  signal: AbortSignal;
  /** The event stream of the turn running this tool, for tool-specific events. */
  channel?: string;
}

/**
 * The result of going and looking at the world.
 *
 * `evidence` is what was actually observed, and it is handed to the model
 * whether the check passed or failed — "chrome.exe is running" is a far better
 * thing for the next turn to reason over than a bare `success: true`.
 */
export interface Verification {
  verified: boolean;
  /** What was observed. Always populated. */
  evidence: string;
  /** Why it failed. Only when `verified` is false. */
  reason?: string;
}

/** One fallback strategy, tried after verification fails. */
export interface Recovery<A = unknown> {
  /** Named in the transcript, so a recovery is never silent. */
  label: string;
  /**
   * The call this recovery really makes, when it is not the original one.
   *
   * A retry that changes the operation is a new request, and the gateway
   * judges it as one — a fallback must not be a way to run something the
   * original call was not cleared for.
   */
  as?(args: A): unknown;
  run(args: A, ctx: ToolContext): Promise<unknown>;
}

export interface ToolDefinition<A = unknown, R = unknown> {
  name: ToolName;
  title: string;
  description: string;
  /** True when the tool changes machine state and needs explicit consent. */
  requiresPermission: boolean;
  /** JSON Schema for arguments, for future model tool-calling. */
  schema: Record<string, unknown>;
  /** Defaults to builtin when a tool does not say. */
  source?: ToolSource;
  /**
   * What a connected app says about its own tool. Recorded, never trusted:
   * the gateway weighs it against the tool's name (see gateway/catalog.ts).
   */
  hints?: { readOnly?: boolean; destructive?: boolean };
  run(args: A, ctx: ToolContext): Promise<R>;
  /**
   * Observes the world to confirm the action actually happened.
   *
   * Must not read the tool's own success claim — that is the entire point.
   * A tool with no verifier is trusted, which is the old behaviour and is
   * still correct for anything that only reads.
   */
  verify?(args: A, result: R, ctx: ToolContext): Promise<Verification>;
  /** Tried in order when `verify` fails. */
  recoveries?: Recovery<A>[];
}

/** Tool results are usually JSON strings; merging needs the object back. */
function safeParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return { message: s };
  }
}

export class ToolNotImplemented extends Error {
  constructor(name: ToolName) {
    super(`The ${name} tool is registered but not implemented yet.`);
    this.name = 'ToolNotImplemented';
  }
}

/* Placeholder bodies are tracked by identity so `implemented` is a fact about
   the function, not a guess from reading its source. */
const PLACEHOLDERS = new Set<ToolDefinition['run']>();

/* Nothing uses this today — every tool executes — but the machinery stays so a
   new capability can be declared before it is built, and `implemented` keeps
   telling the truth about it. */
export const notYet = (name: ToolName): ToolDefinition['run'] => {
  const fn = async () => {
    throw new ToolNotImplemented(name);
  };
  PLACEHOLDERS.add(fn);
  return fn;
};

const BUILTIN: ToolDefinition[] = [
  {
    name: 'browser',
    title: 'Browser',
    description:
      'Drive a real browser the user can watch: open pages, type, click, and play videos. ' +
      'Use action "play_youtube" with the song name whenever the user asks to PLAY music ' +
      'or a video — it searches and starts playback, rather than only opening a page.',
    requiresPermission: true,
    schema: BROWSER_SCHEMA as unknown as Record<string, unknown>,
    run: (args, ctx) => runBrowser(args as BrowserArgs, ctx),
    verify: (args, result, ctx) => verifyBrowser(args as never, result, ctx),
    recoveries: BROWSER_RECOVERY,
  },
  {
    name: 'desktop',
    title: 'Desktop & Application Controller',
    description:
      'Launch, control, and interact with ANY desktop application (Spotify, Notepad, Calculator, Chrome, etc.), switch/focus windows, type text, send keyboard shortcuts, click, scroll, and inspect the screen.',
    requiresPermission: true,
    schema: DESKTOP_SCHEMA as unknown as Record<string, unknown>,
    // The first tool with a real body. See tools/desktop.ts for why it uses
    // execFile with an allow-list rather than a shell string.
    run: (args, ctx) => runDesktop(args as DesktopArgs, ctx),
    /* `start chrome` returns 0 immediately whether or not Chrome appears, so
       this is the tool the whole verification layer was built for. */
    verify: (args, result, ctx) => verifyLaunch(args as never, result, ctx),
    recoveries: LAUNCH_RECOVERY,
  },
  {
    name: 'media',
    title: 'Media Controls',
    description:
      'Pause, resume or skip whatever is playing anywhere on the computer, and change ' +
      'the system volume. Use this for "pause the video", "pause the music", "resume", ' +
      '"next track", "turn it down" — it works on any player, including one the user ' +
      'opened themselves, because it sends the computer\'s own media keys.',
    /* Sends the same key a keyboard's pause button sends. Nothing it does
       outlives the moment — a paused video can be unpaused — so gating it
       would be a prompt that protects nothing and interrupts everything. */
    requiresPermission: false,
    schema: MEDIA_SCHEMA as unknown as Record<string, unknown>,
    run: (args, ctx) => runMedia(args as MediaArgs, ctx),
  },
  {
    name: 'terminal',
    title: 'System Check',
    description:
      'Run a read-only system check: date, whoami, hostname, disk_usage, memory_usage, ' +
      'running_apps, battery, ip_address, workspace_size.',
    // Every action is on a read-only allow-list and changes nothing, so a
    // prompt here bought no safety and cost a great deal: answering "hi" with
    // the date called this tool, and the turn stopped dead on a consent card.
    // Prompts that fire on harmless things train people to click Allow blind.
    requiresPermission: false,
    schema: TERMINAL_SCHEMA as unknown as Record<string, unknown>,
    run: (args, ctx) => runTerminal(args as TerminalArgs, ctx),
  },
  {
    name: 'clipboard',
    title: 'Clipboard',
    description: 'Read the system clipboard, or copy text onto it.',
    // Same reasoning: no persistent change to the machine.
    requiresPermission: false,
    schema: CLIPBOARD_SCHEMA as unknown as Record<string, unknown>,
    run: (args, ctx) => runClipboard(args as ClipboardArgs, ctx),
    /* Reading it straight back is the cheapest honest check here, and it
       answers the exact failure the tool comments describe: a model
       announcing "Copied!" when nothing was copied. */
    verify: (args, result, ctx) => verifyClipboard(args as never, result, ctx),
    recoveries: CLIPBOARD_RECOVERY,
  },
  {
    name: 'files',
    title: 'Files',
    description:
      'Read, write, append to and list files inside the user\'s Sakhi workspace folder.',
    requiresPermission: true,
    schema: FILES_SCHEMA as unknown as Record<string, unknown>,
    run: (args, ctx) => runFiles(args as FilesArgs, ctx),
    verify: (args, result, ctx) => verifyFiles(args as never, result, ctx),
  },
  {
    name: 'filesystem',
    title: 'File Manager',
    description:
      'Read, write, organise, search, move, copy and delete the files a person owns, anywhere in ' +
      'their home folder. Use this for real file management — tidying folders, finding documents ' +
      'by name or contents, renaming in bulk. The separate "files" tool is only for the small ' +
      'Sakhi workspace; prefer this one whenever the user means their actual files.',
    // Destructive actions are recoverable (deletes go to the Recycle Bin) and
    // system directories are refused outright, so the gate would fire on
    // routine work without preventing anything a prompt could not undo.
    requiresPermission: true,
    schema: FS_SCHEMA as unknown as Record<string, unknown>,
    run: (args, ctx) => runFs(args as FsArgs, ctx),
    /* A move is verified at the destination, never the source: checking the
       source would pass for a move that silently did nothing. */
    verify: (args, result, ctx) => verifyFilesystem(args as never, result, ctx),
    recoveries: WRITE_RECOVERY,
  },
  {
    name: 'apps',
    title: 'Installed Apps',
    description:
      'See which developer apps are installed and drive them: open a folder in VS Code, open a ' +
      'repository in GitHub Desktop, or run a read-only git command such as status, log or diff.',
    requiresPermission: false,
    schema: APPS_SCHEMA as unknown as Record<string, unknown>,
    run: (args, ctx) => runApps(args as AppsArgs, ctx),
  },
  {
    name: 'research',
    title: 'Web Research',
    description:
      'Search the web and read pages. Use action "deep" to research a question end to end — ' +
      'it searches, opens the best results, and returns their text. Use "search" for just links, ' +
      'and "read" to pull one known URL. Reach for this whenever the answer depends on current ' +
      'information, on something after your training cutoff, or on the contents of a given site.',
    // Reads public pages and changes nothing on the machine, so gating it
    // would only train the user to click through prompts.
    requiresPermission: false,
    schema: RESEARCH_SCHEMA as unknown as Record<string, unknown>,
    run: (args, ctx) => runResearch(args as ResearchArgs, ctx),
  },
  {
    name: 'memory',
    title: 'Memory',
    description: 'Store a fact about the user for later, or search what has been stored.',
    // Reading and writing the assistant's own notes changes nothing on the
    // machine, so gating it would train the user to click through prompts.
    requiresPermission: false,
    schema: MEMORY_SCHEMA as unknown as Record<string, unknown>,
    run: (args, ctx) => runMemory(args as MemoryArgs, ctx),
  },
  {
    name: 'image',
    title: 'Image Generator',
    description:
      'Generate an image from a text description — pictures, illustrations, logos, posters, wallpapers, ' +
      'concept art, diagrams-as-art. Use it whenever the user asks to draw, create, generate, design or ' +
      'imagine an image. Expand a short request into a rich, specific prompt.',
    // Writes one new file into ~/Sakhi/Generated and changes nothing else.
    requiresPermission: false,
    schema: IMAGE_SCHEMA as unknown as Record<string, unknown>,
    run: (args, ctx) => runImage(args as ImageArgs, ctx),
  },
  {
    name: 'create_file',
    title: 'File Creator',
    description:
      'Create a real file the user can open: PDF, Word (docx), Excel (xlsx), PowerPoint (pptx), Markdown, ' +
      'HTML, CSV, JSON, text, or any source-code file. Use it whenever the user asks for a document, report, ' +
      'resume, letter, spreadsheet, table, slides, notes or code "as a file" / "in <format>". Put the COMPLETE ' +
      'content in `content` (markdown for documents), or rows in `sheets` for spreadsheets.',
    // New files only, inside ~/Sakhi/Generated, never an overwrite.
    requiresPermission: false,
    schema: CREATE_FILE_SCHEMA as unknown as Record<string, unknown>,
    run: (args, ctx) => runCreateFile(args as CreateFileArgs, ctx),
  },
  {
    name: 'ask_user',
    title: 'Ask a question',
    description:
      'Ask the user ONE short question when their request is missing something that ' +
      'would change the result — which account, which file, who it is for, what tone ' +
      'or length — and you cannot sensibly assume it. Offer 2–4 likely answers. The ' +
      'turn ends and their reply arrives as the next message. Do not use it for things ' +
      'you can default reasonably, or to confirm an action (consent is handled separately).',
    requiresPermission: false,
    schema: ASK_USER_SCHEMA as unknown as Record<string, unknown>,
    run: (args) => runAskUser(args as AskUserArgs),
  },
];

/**
 * Action names small models call as tools, and the call each one stands for.
 *
 * Seen in practice: a local model asked for the files in a folder called
 * `find` with filesystem arguments, three turns running, and each time was
 * told only that no such tool exists. Only names that are unambiguous are
 * listed — `read` or `list` alone could mean several tools, so they are not.
 */
const CALL_ALIASES: Record<string, [tool: string, action: string]> = {
  find: ['filesystem', 'find'], find_file: ['filesystem', 'find'], find_files: ['filesystem', 'find'],
  search_files: ['filesystem', 'find'], search_file: ['filesystem', 'find'], file_search: ['filesystem', 'find'],
  locate: ['filesystem', 'find'], locate_file: ['filesystem', 'find'], glob: ['filesystem', 'find'],
  list_files: ['filesystem', 'list'], list_dir: ['filesystem', 'list'], list_directory: ['filesystem', 'list'],
  list_folder: ['filesystem', 'list'], ls: ['filesystem', 'list'], read_dir: ['filesystem', 'list'],
  read_file: ['filesystem', 'read'], cat: ['filesystem', 'read'], view_file: ['filesystem', 'read'],
  file_info: ['filesystem', 'info'], stat: ['filesystem', 'info'],
  write_file: ['filesystem', 'write'], save_file: ['filesystem', 'write'],
  web_search: ['research', 'search'], search_web: ['research', 'search'],
};

/** Other spellings of `path` the same models use. */
const PATH_KEYS = ['directory', 'dir', 'folder', 'file', 'file_path', 'filepath', 'filename'];

export function repairCall(
  name: string, args: unknown, exists: (name: string) => boolean
): { name: string; args: unknown } {
  if (exists(name)) return { name, args };
  const alias = CALL_ALIASES[String(name).toLowerCase()];
  if (!alias || !exists(alias[0])) return { name, args };
  const given = (args && typeof args === 'object' && !Array.isArray(args) ? args : {}) as Record<string, unknown>;
  const fixed: Record<string, unknown> = { ...given, action: alias[1] };
  if (alias[0] === 'filesystem' && fixed.path === undefined) {
    /* `filename` on a search is what to look for, not where to look. */
    const key = PATH_KEYS.find((k) => typeof given[k] === 'string' && !(alias[1] === 'find' && (k === 'filename' || k === 'file')));
    if (key) fixed.path = given[key];
  }
  return { name: alias[0], args: fixed };
}

class ToolRegistry {
  private tools = new Map<ToolName, ToolDefinition>();

  constructor() {
    for (const t of BUILTIN) this.tools.set(t.name, t);
  }

  /** Replaces a placeholder, or adds a tool contributed by a connected app. */
  register(tool: ToolDefinition) {
    this.tools.set(tool.name, tool);
  }

  /**
   * Loads the user's own tools from the database.
   *
   * A custom tool is a saved shell command or web request with `{{name}}`
   * placeholders. Two things keep that from being a way to run anything:
   * the gateway refuses argument values containing shell metacharacters
   * before this code is reached, and a saved command always needs approval.
   * The substitution below also quotes each value, so the two checks do not
   * depend on each other.
   */
  async loadCustomTools() {
    try {
      const { db } = await import('../db/client.js');
      const customTools = await db.raw.customTool.findMany({ where: { status: 'active' } });

      /* Dropped first, so a tool deleted in the UI stops existing now rather
         than at the next restart. */
      for (const [name, t] of this.tools) if (t.source?.kind === 'custom') this.tools.delete(name);

      const builtin = new Set<string>(BUILTIN.map((t) => t.name));
      for (const t of customTools) {
        /* A custom tool called "filesystem" would otherwise replace the real
           one for every agent that holds it. */
        if (builtin.has(t.name) || this.tools.has(t.name) || !/^[\w-]{1,64}$/.test(t.name)) {
          console.warn(`Custom tool "${t.name}" was skipped: the name is taken or not usable.`);
          continue;
        }
        let schemaParams = {};
        try {
          schemaParams = JSON.parse(t.schema);
        } catch (e) {
          console.warn(`Invalid JSON schema for custom tool ${t.name}`);
        }

        this.register({
          name: t.name,
          title: t.name,
          description: t.description,
          requiresPermission: true,
          schema: schemaParams as Record<string, unknown>,
          source: { kind: 'custom', executionType: t.executionType },
          run: async (args: Record<string, any>, ctx: ToolContext) => {
            ctx.progress(10, `Running custom tool ${t.name}...`);
            if (t.executionType === 'terminal') {
              let cmd = t.executionConfig;
              for (const [k, v] of Object.entries(args ?? {})) {
                cmd = cmd.split(`{{${k}}}`).join(`"${String(v).replace(/"/g, '')}"`);
              }
              const { exec } = await import('node:child_process');
              const { promisify } = await import('node:util');
              const execAsync = promisify(exec);
              try {
                const { stdout, stderr } = await execAsync(cmd, { timeout: 60_000, windowsHide: true });
                return { success: true, output: stdout || stderr };
              } catch (e: any) {
                return { success: false, error: e.message, output: e.stdout || e.stderr };
              }
            } else if (t.executionType === 'http') {
              let url = t.executionConfig;
              for (const [k, v] of Object.entries(args ?? {})) {
                url = url.split(`{{${k}}}`).join(encodeURIComponent(String(v)));
              }
              try {
                const res = await fetch(url, { signal: ctx.signal });
                const text = await res.text();
                return { success: res.ok, status: res.status, body: text };
              } catch (e: any) {
                return { success: false, error: e.message };
              }
            }
            return { success: false, error: 'Unknown execution type' };
          }
        });
      }
    } catch (e) {
      console.error('Failed to load custom tools:', e);
    }
  }

  /**
   * Withdraws every tool a connection contributed.
   *
   * Called before its transport closes. A tool left behind would still be
   * offered to the model, which would call it and get a "not connected"
   * failure it had no way to anticipate.
   */
  unregisterFrom(connectionId: string): number {
    let n = 0;
    for (const [name, t] of this.tools) {
      if (t.source?.kind === 'connection' && t.source.connectionId === connectionId) {
        this.tools.delete(name);
        n++;
      }
    }
    return n;
  }

  get(name: ToolName): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  /** What the gateway needs to know about a tool in order to classify a call to it. */
  meta(name: string): ToolMeta | undefined {
    const t = this.tools.get(name);
    if (!t) return undefined;
    const source = t.source ?? { kind: 'builtin' as const };
    return {
      source: source.kind,
      connectionId: source.kind === 'connection' ? source.connectionId : undefined,
      customType: source.kind === 'custom' ? source.executionType : undefined,
      readOnlyHint: t.hints?.readOnly,
      destructiveHint: t.hints?.destructive,
      schema: t.schema,
    };
  }

  /** A tool is implemented when its `run` is not one of the placeholders. */
  private isImplemented(t: ToolDefinition): boolean {
    return !PLACEHOLDERS.has(t.run as ToolDefinition['run']);
  }

  list(): {
    name: ToolName; title: string; description: string;
    requiresPermission: boolean; implemented: boolean; source: ToolSource;
  }[] {
    return [...this.tools.values()].map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      requiresPermission: t.requiresPermission,
      implemented: this.isImplemented(t),
      source: t.source ?? { kind: 'builtin' as const },
    }));
  }

  /**
   * Schemas handed to the model.
   *
   * Only implemented tools are offered. Advertising a tool that throws
   * `ToolNotImplemented` would make the model plan around a capability that
   * cannot run, then fail — worse than not having it.
   */
  schemas(): ToolSchema[] {
    return [...this.tools.values()]
      .filter((t) => this.isImplemented(t))
      .map((t) => ({
        type: 'function' as const,
        function: {
          name: t.name,
          description: t.description,
          parameters: t.schema,
        },
      }));
  }

  /**
   * Runs a tool with full event reporting, behind the security gateway. This
   * is the only path a tool is ever invoked through, so the frontend timeline
   * can never have a gap and no call reaches `run` without a decision.
   */
  async invoke(name: ToolName, args: unknown, h: RequestHandle): Promise<string> {
    /* A model that names an action as if it were a tool — `find`, `read_file`
       — meant a real tool and got its name wrong. The call is rewritten to
       the one it meant BEFORE the gateway sees it, so what is judged, logged
       and run is the real tool and operation; nothing is gained by the slip. */
    ({ name, args } = repairCall(name, args, (n) => this.tools.has(n)));
    const tool = this.get(name);
    const started = Date.now();
    if (tool) h.emit('tool.started', { tool: name, title: tool.title });

    /* The gateway is asked even when the tool does not exist: a model that
       invented a tool name is something the security log should show, and
       "unknown" must be a decision made in code rather than a branch that
       happens to return early. */
    const ticket = await guard({
      tool: name,
      args,
      /* Inside an agent's loop the model chose this call. Outside one, server
         code did — the router or a task shortcut acting on the user's words. */
      origin: currentAgent() ? 'agent' : 'router',
      channel: h.channel,
      conversationId: h.conversationId,
      signal: h.signal,
      title: tool?.title,
      correlationId: h.id,
      /* Who the turn is for, as the Security Supervisor established it. */
      context: h.security,
      emit: (type, payload) => {
        h.emit(type, payload);
        if (type === 'security.decision' && payload?.state === 'AWAITING_APPROVAL') {
          h.emit('tool.progress', { tool: name, progress: 0, message: 'Waiting for your go-ahead…' });
        }
      },
    });

    if (!tool) {
      // Handed back rather than thrown: a model that invented a tool name
      // should get a correctable answer, not a dead turn.
      return JSON.stringify({
        success: false,
        denied: true,
        final: false,
        reasonCode: ticket.decision.reasonCode,
        error: `Unknown tool "${name}".`,
        available: this.schemas().map((s) => s.function.name),
      });
    }

    if (!ticket.allowed) {
      h.emit('tool.failed', { tool: name, error: ticket.decision.message });

      /* Stated by the backend, not left to the model.
         A denied model has been observed replying "copied successfully"
         anyway. The receipt already shows the tool as failed; this makes the
         contradiction explicit in words the model cannot overwrite. */
      h.emit('notification', {
        level: 'warn',
        message: `${tool.title} was not run, so nothing was changed on your computer. ${ticket.decision.message}`,
      });

      // Returned, not thrown: the model should see the refusal and respond
      // to the user about it rather than the turn dying.
      return refusalFor(ticket.decision);
    }

    const ctx: ToolContext = {
      reasoner: h.reasoner,
      conversationId: h.conversationId,
      progress: (percent, message) =>
        h.emit('tool.progress', { tool: name, progress: Math.round(percent), message }),
      signal: h.signal,
      channel: h.channel,
    };

    /* What the outcome line of the security log says about this call. A file
       read reports what extraction achieved — pages, characters, or why
       nothing came out — as a record separate from the permission decision
       that precedes it. Counts and status only; never content. */
    const outcomeOf = (reported: unknown) => {
      const r = (reported && typeof reported === 'object' ? reported : {}) as {
        success?: unknown; error?: unknown; errorCategory?: unknown; extraction?: { summary?: unknown };
      };
      const detail = typeof r.extraction?.summary === 'string' ? r.extraction.summary : undefined;
      return r.success === false
        ? { ok: false, error: String(r.errorCategory ?? 'tool-reported-failure'), note: detail ?? String(r.error ?? 'The tool reported a failure.') }
        : { ok: true, note: detail };
    };

    try {
      /* The turn is made ambient for the tool's body, so a file a tool reads
         on the way — an attachment, say — is put to the gateway on behalf of
         the same principal as the call that led to it. */
      let result = await runInTurn(
        { channel: h.channel, conversationId: h.conversationId, emit: h.emit, correlationId: h.id, security: h.security },
        () => tool.run(args, ctx)
      );

      /* ── Observe → Verify → Recover ──────────────────────────────
         Without this, "the launcher exited 0" and "the app is running" are
         the same sentence to the model, and it will confidently report the
         second having only established the first. */
      if (tool.verify) {
        ctx.progress(85, 'Checking it actually worked…');
        let check = await this.observe(tool, args, result, ctx);

        for (const recovery of tool.recoveries ?? []) {
          if (check.verified || h.signal.aborted) break;

          h.emit('tool.progress', {
            tool: name,
            progress: 90,
            message: `Didn't work — trying: ${recovery.label}`,
          });
          /* Stated out loud. A recovery the user cannot see is
             indistinguishable from the tool having worked first time, and
             they are entitled to know their machine was poked twice. */
          h.emit('notification', {
            level: 'info',
            message: `${tool.title} did not take effect, retrying: ${recovery.label}.`,
          });

          /* A recovery that makes a different call is judged as that call.
             One that needs approval or is refused is skipped — a retry is
             not a reason to raise a second card or to run something else. */
          if (recovery.as) {
            const retry = await guard({
              tool: name, args: recovery.as(args), origin: 'recovery', channel: h.channel,
              conversationId: h.conversationId, signal: h.signal, title: tool.title,
              correlationId: h.id, noPrompt: true, context: h.security,
            });
            if (!retry.allowed) continue;
            retry.finish({ ok: true, note: `Recovery: ${recovery.label}` });
          }

          try {
            result = (await recovery.run(args, ctx)) as typeof result;
          } catch (e) {
            h.emit('tool.progress', {
              tool: name, progress: 92,
              message: `That attempt failed too: ${(e as Error).message}`,
            });
            continue;
          }
          check = await this.observe(tool, args, result, ctx);
        }

        if (!check.verified) {
          /* Reported as a failure even though `run` resolved. This is the
             whole feature: the tool's own report is not the last word, and
             the model must not be able to describe this as done. */
          h.emit('tool.failed', { tool: name, error: check.reason ?? 'Could not be verified.' });
          ticket.finish({ ok: false, error: 'unverified', note: check.reason ?? 'The action could not be verified.' });
          return JSON.stringify({
            success: false,
            verified: false,
            error: check.reason ?? 'The action could not be verified.',
            observed: check.evidence,
            instruction:
              'This action did NOT verifiably happen. Do not tell the user it succeeded. ' +
              'Say what was observed, and either try a different approach or ask them to check.',
          });
        }

        const payload = typeof result === 'string' ? safeParse(result) : result;
        /* Nothing to verify is not the same as having worked. A tool that
           said itself that it failed — a PDF it could not open — is reported
           and logged as failed, and is not stamped "verified". */
        const said = outcomeOf(payload);
        if (!said.ok) {
          h.emit('tool.failed', { tool: name, error: String((payload as { error?: unknown })?.error ?? 'It did not work.') });
          ticket.finish(said);
          return JSON.stringify(payload);
        }
        h.emit('tool.completed', {
          tool: name, duration: Date.now() - started, status: 'success',
          foreground: opensSomething(name, args),
        });
        ticket.finish({ ok: true, verified: true, note: said.note ?? 'Completed and verified.' });
        return JSON.stringify({
          ...(typeof payload === 'object' && payload ? payload : { result: payload }),
          verified: true,
          observed: check.evidence,
        });
      }

      h.emit('tool.completed', {
        tool: name, duration: Date.now() - started, status: 'success',
        foreground: opensSomething(name, args),
      });
      const text = typeof result === 'string' ? result : JSON.stringify(result);
      /* The tool's own report decides how the log describes the outcome: a
         tool that returned `success: false` ran and failed, and is recorded
         as failed, whatever the turn goes on to say about it. */
      ticket.finish(outcomeOf(typeof result === 'string' ? safeParse(result) : result));
      /* A made thing is shown as a card by the UI, independent of whether the
         model's reply mentions it. */
      if (text.includes('"artifact"')) {
        try {
          const art = (JSON.parse(text) as { artifact?: Record<string, unknown> }).artifact;
          if (art?.url) h.emit('artifact.created', art as any);
        } catch { /* not JSON after all */ }
      }
      return text;
    } catch (e) {
      const msg = (e as Error).message;
      h.emit('tool.failed', { tool: name, error: msg });
      ticket.finish({ ok: false, cancelled: h.signal.aborted, error: (e as Error).name || 'Error', note: msg });
      // Same reasoning as a denial — hand the failure back to the model.
      return JSON.stringify({ success: false, error: msg });
    }
  }

  /**
   * Runs a verifier without letting it become a new failure mode.
   *
   * A verifier that throws — a missing `tasklist`, a permissions error — must
   * not turn a working action into a reported failure. Unknown is treated as
   * verified, because the alternative is telling the user their app did not
   * open when it is sitting on screen in front of them.
   */
  private async observe(
    tool: ToolDefinition,
    args: unknown,
    result: unknown,
    ctx: ToolContext
  ): Promise<Verification> {
    try {
      return await tool.verify!(args, result, ctx);
    } catch (e) {
      return { verified: true, evidence: `Could not be checked (${(e as Error).message}).` };
    }
  }
}

/**
 * Did this call put something on screen the user wants to look at?
 *
 * Only the actions that actually raise a window count. `list_apps` and
 * `notify` run on the same tool and must not make the app stand down — a
 * window that minimises itself because a list was fetched is worse than one
 * that never moves.
 */
const FOREGROUND_ACTIONS = new Set(['launch_app', 'open_file', 'open_url', 'open_in_profile', 'open', 'play_youtube', 'navigate', 'goto', 'play', 'search']);

function opensSomething(tool: string, args: unknown): boolean {
  if (tool !== 'browser' && tool !== 'desktop') return false;
  const action = (args as { action?: unknown } | null)?.action;
  /* The browser tool navigates by default, so a call with no named action
     still counts; the desktop tool has no default worth standing down for. */
  if (typeof action !== 'string') return tool === 'browser';
  return FOREGROUND_ACTIONS.has(action);
}

export const tools = new ToolRegistry();

/* The gateway classifies a call from what the registry knows about the tool.
   Wired here rather than imported there, so the dependency runs one way. */
setToolMetaProvider((name) => tools.meta(name));
