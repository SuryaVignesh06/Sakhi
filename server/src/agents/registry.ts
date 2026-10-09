import { tools } from '../tools/registry.js';
import type { ToolSchema } from '../providers/types.js';
import type { AgentDefinition } from './types.js';
import type { AgentGrant } from '../gateway/types.js';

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
    tools: ['browser', 'desktop', 'research', 'media'],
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
      '- fill the form or answer the quiz already on screen -> `desktop` action "screen_task", goal = full user request. It reads screenshots and uses direct screen clicks and keyboard input on Windows, verifies, scrolls and continues. No browser helper is required. Do not open a new browser or merely describe the form.\n' +
      'Issue the tool call itself. Printing the call as text runs nothing.',
  },
  {
    name: 'desktop',
    title: 'Desktop & Laptop Controller',
    purpose:
      'The machine itself: full hardware and laptop controls (battery health, power efficiency modes, display brightness, Wi-Fi, Bluetooth, volume, disk cleanup, CPU/RAM performance), launching and controlling applications, troubleshooting laptop/system problems step-by-step, and executing resolution fixes automatically when asked.',
    /* `filesystem` because this agent's keywords — file, folder, document,
       downloads — send file questions here, and without the tool it could
       only say it had no way to look. Every write and delete through it is
       still judged per action by the security gateway. */
    tools: ['desktop', 'media', 'clipboard', 'terminal', 'apps', 'filesystem'],
    keywords: [
      'app', 'application', 'launch', 'install', 'installed', 'desktop', 'laptop', 'hardware',
      'notepad', 'calculator', 'explorer', 'finder', 'file', 'files', 'folder', 'directory',
      'document', 'downloads', 'clipboard', 'copy', 'paste', 'battery', 'battery health', 'battery drain',
      'power mode', 'efficiency', 'power', 'disk', 'disk cleanup', 'temp files', 'storage sense',
      'volume', 'audio', 'sound', 'screen', 'brightness', 'night light', 'wifi', 'wi-fi', 'bluetooth',
      'troubleshoot', 'slow', 'lag', 'lagging', 'freezing', 'overheating', 'resolve', 'fix',
      'window', 'taskbar', 'settings', 'task manager', 'web app', 'web application', 'spotify',
      'play', 'pause', 'song', 'music', 'track', 'switch', 'focus', 'type', 'click', 'scroll',
      'close', 'select', 'shortcut', 'keys', 'press', 'inspect', 'screen', 'fill', 'form', 'field'
    ],
    brief:
      'You control the local machine, its laptop hardware, and its desktop applications with live control over EVERY feature:\n' +
      '- To discover all laptop hardware features & status (battery, brightness, wifi, bluetooth, volume, storage, RAM/CPU) -> call `desktop` action "laptop_status".\n' +
      '- When the user describes a problem or asks "how can I resolve / fix this" (battery drain, wifi issues, laptop slowness/lag, no sound, low storage, overheating) -> call `desktop` action "troubleshoot_laptop" with `issue: "<problem>"`. Give the live diagnostic and clear, step-by-step guidance ("1. Open this... 2. Click that..."), and ALWAYS proactively offer: "Would you like me to do that for you, boss? Just say \'can you do that for me\' or \'fix it\' and I will take care of it right away!".\n' +
      '- When the user asks "can you do that for me", "do that for me", "fix it for me", or to carry out a fix -> call `desktop` action "execute_laptop_fix" with `issue: "<problem>"` or the specific actions (set_brightness, open_settings, clean_storage, network_repair), and confirm what was carried out.\n' +
      '- To set screen brightness (0 to 100%) -> call `desktop` action "set_brightness" with `level`.\n' +
      '- To open any Windows Settings page -> call `desktop` action "open_settings" with `setting: "battery"|"wifi"|"display"|"sound"|"storage"|"bluetooth"|"nightlight"|"troubleshoot"|"apps"|"windowsupdate"`.\n' +
      '- To clean temporary files and empty Recycle Bin -> call `desktop` action "clean_storage".\n' +
      '- To flush DNS and repair internet connectivity -> call `desktop` action "network_repair".\n' +
      '- To play, pause, skip, search, or select songs in Spotify -> call `desktop` action "control_app" with app_name: "spotify" and command ("search_and_play", "play", "pause", "next", "previous", "search", "select"). For playing a specific song, pass command "search_and_play" with query as the song name. To select a track by number from search results, pass command "select" with `index` (e.g. 1, 2, 3).\n' +
      '- To switch or bring any app to front -> call `desktop` action "focus_window" with `app_name`.\n' +
      '- To LOOK at the screen and read it — "what\'s on my screen", "read this", "get the data from this app", any question about what is visible -> call `desktop` action "read_screen" with `question` set to what the user wants. It sees the pixels; never answer such a request from window titles.\n' +
      '- To find a file or folder, or say what is in a folder -> call `filesystem` action "find" with `name` set to part of its name (leave `path` empty to search all the user\'s folders), then action "list" with the `location` it returned. Answer with the full locations.\n' +
      '- To list which windows are open (titles only) -> call `desktop` action "list_windows" or "inspect_screen".\n' +
      '- To type text into any app -> call `desktop` action "type_text" with `text` and `app_name`.\n' +
      '- To write into a web page or fill form fields -> use `desktop` action "page", command "type", with the exact `field` label and literal `text`. Fill each requested field using its supplied value, preserve case and punctuation, and leave submit false unless the user asked to submit. Use command "scroll" to move the page or its content panel.\n' +
      '- To fill a form or quiz on screen -> `desktop` action "screen_task", goal = full user request. It reads screenshots, clicks and types directly, verifies changes, scrolls and continues. No browser helper is required. A configured vision model reads the screen; the chosen model reasons about the questions. Ask for missing personal details. Do not substitute read_screen for an action request.\n' +
      '- To write about a topic into the open Word document -> `desktop` action "write_document", goal = full user request. It generates the content, inserts it at the cursor and verifies the inserted text. Do not create a separate file or type the literal words "about the topic".\n' +
      '- For other work in an app -> `desktop` action "screen_do", goal = the complete requested outcome. It observes the screen after each click, keypress or scroll. Report an incomplete task accurately.\n' +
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

/**
 * What an agent is allowed to call, as the security gateway enforces it.
 *
 * `toolsFor` decides which tools a model is SHOWN. That alone is a suggestion:
 * a model can emit a call to any name it likes. This is the same list handed
 * to the gateway as a grant, so a Research agent that asks for `filesystem`
 * is refused by code rather than merely not having been told about it.
 */
export function grantFor(agent: AgentDefinition): AgentGrant {
  const generalist = !agent.tools.length && agent.connectionTools === true;
  return {
    id: agent.name,
    title: agent.title,
    tools: generalist ? '*' : new Set<string>([...(agent.tools as string[]), 'ask_user']),
    connectionTools: agent.connectionTools === true,
  };
}

/** A compact roster for the Supervisor's routing decision. */
export function roster(): string {
  return Array.from(BY_NAME.values())
    .filter((a) => a.name !== 'planner')
    .map((a) => `- ${a.name}: ${a.purpose}`)
    .join('\n');
}
