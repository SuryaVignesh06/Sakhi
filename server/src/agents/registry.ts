import { tools } from '../tools/registry.js';
import type { ToolSchema } from '../providers/types.js';
import type { AgentDefinition } from './types.js';

/**
 * The specialists.
 *
 * Each one is a scope, not a personality. What makes the Browser agent a
 * browser agent is that it can drive a browser and cannot delete files —
 * narrowing the tool list is what makes its behaviour predictable and its
 * failures diagnosable.
 *
 * `planner` is the generalist fallback and deliberately holds everything: a
 * request that does not sort cleanly into a specialism must still be doable.
 */

const AGENTS: AgentDefinition[] = [
  {
    name: 'browser',
    title: 'Browser',
    purpose:
      'Anything on the web: opening sites, searching, reading pages, filling forms, ' +
      'clicking through flows, playing videos or music.',
    tools: ['browser', 'research', 'media'],
    keywords: [
      'youtube', 'browser', 'chrome', 'website', 'web page', 'webpage', 'url', 'link',
      'tab', 'google', 'gmail', 'instagram', 'facebook', 'twitter', 'reddit', 'netflix',
      'spotify', 'whatsapp', 'linkedin', 'wikipedia', 'amazon', 'flipkart', 'hotstar',
      'song', 'music', 'video', 'movie', 'playlist', 'stream', 'browse', 'navigate',
    ],
    brief:
      'You drive a real browser the user can watch. Act in the page; never describe ' +
      'what the user should click instead of clicking it, and never answer from ' +
      'memory when the request was to go and look.\n' +
      'Call the `browser` tool. The action decides everything:\n' +
      '- play a song, track or video -> action "play_youtube", the name as `query`\n' +
      '- open a named site -> action "open", the full https URL as `url`\n' +
      '- find something on the web -> action "search", the terms as `query`\n' +
      'Issue the tool call itself. Printing the call as text runs nothing.',
  },
  {
    name: 'desktop',
    title: 'Desktop',
    purpose:
      'The machine itself: launching and fully controlling installed applications — including ' +
      'playing, pausing, searching, and selecting in Spotify, typing into Notepad or text editors, ' +
      'calculating in Calculator, switching windows, typing text, keyboard shortcuts, mouse clicks, ' +
      'opening files, clipboard, and inspecting whatever is currently on the screen.',
    tools: ['desktop', 'media', 'clipboard', 'terminal', 'apps'],
    keywords: [
      'app', 'application', 'launch', 'install', 'installed', 'desktop', 'notepad',
      'calculator', 'explorer', 'finder', 'file', 'files', 'folder', 'directory',
      'document', 'downloads', 'clipboard', 'copy', 'paste', 'battery', 'disk',
      'volume', 'screen', 'window', 'taskbar', 'settings', 'task manager',
      'web app', 'web application', 'spotify', 'play', 'pause', 'song', 'music',
      'track', 'switch', 'focus', 'type', 'click', 'scroll', 'close', 'select',
      'shortcut', 'keys', 'press', 'inspect', 'screen'
    ],
    brief:
      'You control the local machine and its desktop applications with live control over EVERY app:\n' +
      '- To play, pause, skip, search, or select songs in Spotify -> call `desktop` action "control_app" with app_name: "spotify" and command ("search_and_play", "play", "pause", "next", "previous", "search", "select"). For playing a specific song, pass command "search_and_play" with query as the song name. To select a track by number from search results, pass command "select" with `index` (e.g. 1, 2, 3).\n' +
      '- To switch or bring any app to front -> call `desktop` action "focus_window" with `app_name`.\n' +
      '- To see what is open or on screen -> call `desktop` action "list_windows" or "inspect_screen".\n' +
      '- To type text into any app -> call `desktop` action "type_text" with `text` and `app_name`.\n' +
      '- To press keys (Enter, Space, Tab, Esc, Up, Down) -> call `desktop` action "press_key" with `key` and `app_name`.\n' +
      '- To use keyboard shortcuts (Ctrl+F, Ctrl+S, Ctrl+L, Ctrl+K, Ctrl+A, Alt+F4) -> call `desktop` action "shortcut" with `shortcut` and `app_name`.\n' +
      '- To click or scroll -> call `desktop` action "click" or "scroll".\n' +
      '- To close an app window -> call `desktop` action "close_window" with `app_name`.\n' +
      '- To launch an app -> call `desktop` action "launch_app" with `app_name` (and `query` for search).\n' +
      '- To use something INSIDE an app by its visible name — a page, tab, button or menu, e.g. "go to Projects in Claude" -> call `desktop` action "click_element" with `app_name` and `target`. If it is not found, call "list_elements" to see the names, then retry.\n' +
      '- To type into an app\'s chat box, search box or editor, e.g. "type hello in Claude" -> call `desktop` action "type_into" with `app_name` and `text` (submit true to press Enter and send).\n' +
      '- A request that changes a task already under way ("actually type it in Notepad instead", "also send it") is the current instruction: act on it.\n' +
      'Always issue the tool call itself; printing it as text executes nothing.',
  },
  {
    name: 'coding',
    title: 'Coding',
    purpose:
      'Reading and changing code, inspecting repositories, running read-only git ' +
      'commands, and opening projects in an editor.',
    tools: ['filesystem', 'files', 'apps', 'terminal', 'create_file'],
    keywords: [
      'code', 'codebase', 'repo', 'repository', 'git', 'commit', 'branch', 'merge',
      'pull request', 'refactor', 'compile', 'build', 'npm', 'typescript', 'python',
      'function', 'bug', 'test', 'lint', 'project', 'vs code', 'vscode',
    ],
    brief:
      'You work on the user\'s real code. Read a file before you change it, and ' +
      'make the smallest change that does the job.',
  },
  {
    name: 'research',
    title: 'Research',
    purpose:
      'Questions whose answer depends on current information, or on the contents ' +
      'of specific pages. Searches, reads and synthesises.',
    tools: ['research', 'browser', 'create_file'],
    keywords: [
      'research', 'latest', 'news', 'current', 'today', 'compare', 'sources',
      'find out', 'look into', 'according to', 'price of', 'who won',
    ],
    brief:
      'Use the `research` tool with action "deep" to research a question end to end — it returns ranked, ' +
      'cited evidence with [S#] source ids. Use action "read" for one specific URL. Never try to fetch pages ' +
      'with a shell command. Cite every claim by its [S#] id, prefer primary sources, and say plainly what ' +
      'the evidence does not establish instead of filling the gap from memory.',
  },
  {
    name: 'memory',
    title: 'Memory',
    purpose:
      'Recalling or recording durable facts and preferences about the user.',
    tools: ['memory'],
    keywords: ['remember', 'memorise', 'memorize', 'forget', 'note that', 'my preference'],
    brief:
      'Store only what will still be true next week. Never store credentials.',
  },
  {
    name: 'automation',
    title: 'Connected Apps',
    purpose:
      'Work inside an app the user has connected — GitHub, Notion, a shared folder ' +
      'and so on. Use this whenever the user names a connected app.',
    tools: [],
    connectionTools: true,
    brief:
      'You act inside the user\'s connected apps. Their actions are namespaced by ' +
      'app, e.g. `github__create_issue`. Read the result of each action before the next.',
  },
  {
    name: 'planner',
    title: 'General',
    purpose:
      'Anything that does not sort cleanly into another specialism, or that needs ' +
      'several kinds of capability at once.',
    /* Empty means "everything" — see toolsFor. The generalist must never be the
       agent that cannot do the thing. */
    tools: [],
    connectionTools: true,
    brief: '',
  },
];

const BY_NAME = new Map<string, AgentDefinition>(AGENTS.map((a) => [a.name, a]));

export const listAgents = (): AgentDefinition[] => Array.from(BY_NAME.values());

export const getAgent = (name: string): AgentDefinition | undefined => BY_NAME.get(name);

/** A custom agent's id: lowercase, hyphenated, never a built-in name. */
export function customAgentId(name: string): string {
  const slug = String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'agent';
  return `custom-${slug}`;
}

/** Custom agents in the order they were made, for routing by name. */
let customRoster: { id: string; title: string }[] = [];
export const listCustomAgents = () => customRoster;

/**
 * The user's own agents: a name and a description of how it should work.
 *
 * Each becomes a specialist with every tool (like the generalist), whose
 * brief IS the user's description. The planner sees it in the roster with
 * that description as its purpose, so it is chosen when a request fits; and
 * "@Name …" or "ask Name to …" sends a request to it directly (router.ts).
 *
 * Keyed by `custom-<slug>`, never the raw name: an agent named "browser"
 * used to silently replace the built-in Browser agent.
 */
export async function loadCustomAgents() {
  try {
    const { db } = await import('../db/client.js');
    const customAgents = await db.raw.customAgent.findMany({
      where: { status: 'active' },
      orderBy: { createdAt: 'asc' },
    });

    const builtIn = new Set<string>(AGENTS.map((a) => a.name));
    for (const name of BY_NAME.keys()) {
      if (!builtIn.has(name)) BY_NAME.delete(name);
    }

    customRoster = [];
    for (const t of customAgents) {
      const id = customAgentId(t.name);
      if (builtIn.has(id) || BY_NAME.has(id)) continue;
      customRoster.push({ id, title: t.name });
      BY_NAME.set(id, {
        name: id as any,
        title: t.name,
        purpose: t.purpose,
        tools: [],
        connectionTools: true,
        brief:
          `You are "${t.name}", an agent the user made for themselves. ` +
          'They described how you should work — follow it closely, in what you do and in how you reply:\n\n' +
          `${t.instructions}\n\n` +
          'Where their description does not cover something, use good judgement in the same spirit.',
      });
    }
  } catch (e) {
    console.error('Failed to load custom agents:', e);
  }
}

/**
 * The tool schemas one agent is allowed to use.
 *
 * Filtered from the live registry rather than stored, so an app connected
 * five seconds ago is already available to the agents entitled to it, and a
 * disconnected one disappears from them.
 */
export function toolsFor(agent: AgentDefinition): ToolSchema[] {
  const all = tools.schemas();
  const fromConnections = new Set(
    tools
      .list()
      .filter((t) => t.source.kind === 'connection')
      .map((t) => t.name)
  );

  // The generalist: everything, including connected apps.
  if (!agent.tools.length && agent.connectionTools) return all;

  /* Every specialist may ask the user a question back; none should have to
     guess at something only the user knows. */
  const allowed = new Set<string>([...(agent.tools as string[]), 'ask_user']);
  return all.filter((s) => {
    const name = s.function.name;
    if (fromConnections.has(name)) return agent.connectionTools === true;
    return allowed.has(name);
  });
}

/** A compact roster for the Supervisor's routing decision. */
export function roster(): string {
  return Array.from(BY_NAME.values())
    .filter((a) => a.name !== 'planner')
    .map((a) => `- ${a.name}: ${a.purpose}`)
    .join('\n');
}
