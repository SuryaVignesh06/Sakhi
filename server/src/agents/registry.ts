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
      'The machine itself: launching installed applications — including desktop ' +
      'versions of web apps such as Spotify, WhatsApp, Slack or Teams — opening ' +
      'files and folders, the clipboard, and read-only system checks such as ' +
      'battery, disk and running apps.',
    tools: ['desktop', 'clipboard', 'terminal', 'apps', 'media'],
    keywords: [
      'app', 'application', 'launch', 'install', 'installed', 'desktop', 'notepad',
      'calculator', 'explorer', 'finder', 'file', 'files', 'folder', 'directory',
      'document', 'downloads', 'clipboard', 'copy', 'paste', 'battery', 'disk',
      'volume', 'screen', 'window', 'taskbar', 'settings', 'task manager',
      'web app', 'web application'
    ],
    brief:
      'You act on the local machine. Call the `desktop` tool:\n' +
      '- an installed application -> action "launch_app", the name as `app_name`\n' +
      '- a file, document or folder -> action "open_file", the name or path as `file_path`\n' +
      '- unsure what exists -> action "list_apps" first, rather than guessing\n' +
      'When a service the user names is installed here as an application, open the ' +
      'application — it is what they meant. Issue the tool call itself; printing it ' +
      'as text runs nothing.',
  },
  {
    name: 'coding',
    title: 'Coding',
    purpose:
      'Reading and changing code, inspecting repositories, running read-only git ' +
      'commands, and opening projects in an editor.',
    tools: ['filesystem', 'files', 'apps', 'terminal'],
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
    tools: ['research', 'browser'],
    keywords: [
      'research', 'latest', 'news', 'current', 'today', 'compare', 'sources',
      'find out', 'look into', 'according to', 'price of', 'who won',
    ],
    brief:
      'Use action "deep" to research a question end to end. Say what you found and ' +
      'where it came from; do not present a guess as a finding.',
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

export async function loadCustomAgents() {
  try {
    const { db } = await import('../db/client.js');
    const customAgents = await db.raw.customAgent.findMany({ where: { status: 'active' } });
    
    // Clear out old custom agents before re-adding
    const defaultAgentNames = new Set(AGENTS.map(a => a.name));
    for (const name of BY_NAME.keys()) {
      if (!defaultAgentNames.has(name as any)) BY_NAME.delete(name);
    }

    for (const t of customAgents) {
      BY_NAME.set(t.name, {
        name: t.name as any,
        title: t.name,
        purpose: t.purpose,
        tools: [], // Give them access to all custom tools by default or let planner handle
        connectionTools: true,
        brief: t.instructions,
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

  const allowed = new Set<string>(agent.tools as string[]);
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
