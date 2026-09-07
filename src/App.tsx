import React, { useCallback, useState, useEffect, useMemo, useRef } from 'react';
import {
  Home, MessageCircle, FolderGit2, Box, CheckCircle, Users, Zap, LayoutGrid, Layers, Settings,
  Clock, TrendingUp, Circle, CheckCircle2,
  Paperclip, Mic, Globe, FileText, ArrowRight, ChevronRight, ChevronLeft, X,
  Brain, Cpu, HardDrive, Database, Calendar, Video, Search, Plus, Trash2, Edit3,
  Sparkles, Activity, Check, PanelRight, Send, Volume2, VolumeX, AudioLines,
  Copy, ThumbsUp, ThumbsDown, Share2, RotateCcw, Download, Square, Sun, Moon, MoreVertical,
  Settings2, SendHorizontal, Telescope, MessagesSquare, Library, ListTodo
} from 'lucide-react';
import logoImg from './logo.png';
import orbImg from './orb.png';
import SoftAurora from './SoftAurora';
import BackgroundShader from './components/BackgroundShader';
import NoiseBackground from './components/NoiseBackground';
import SettingsView from './SettingsView';
import { GoogleCalendarView } from './GoogleCalendarView';
import CalendarView, { type ViewMode as CalendarViewMode } from './CalendarView';
import ModelSelector from './ModelSelector';
import AssistantStream, { Markdown, cleanChatText } from './AssistantStream';
import { useAssistantStream, useSessionFlags } from './useAssistantStream';
import ChatView, { type ChatMessageItem } from './ChatView';
import ProjectsView from './ProjectsView';
import PlannerView from './PlannerView';
import BooksView from './BooksView';
import { type TaskItem } from './taskTypes';
import type { Project } from './api';
import {
  answerPermission as postPermission, API_BASE, backendProvider, cancelChat,
  fetchSystem, LIVE_EVENTS_URL, sendChat, type SystemInfo,
} from './api';
import { getSelected } from './modelStore';
import { preloadSpeech, speak as speakNow, stopSpeaking } from './speech';
import { useDictation } from './useDictation';
import { useMicLevel } from './useMicLevel';
import { LiveWaveform } from './components/ui/live-waveform';
import { useWakeWord } from './useWakeWord';
import { useVoiceCall } from './useVoiceCall';
import PlusMenu, { type Attachment } from './PlusMenu';
import { useTheme } from './theme';
import ChatPage from './components/Chat/ChatPage';
import { TextAnimate } from '@/registry/magicui/text-animate';
import VoiceAgentOverlay from './components/VoiceAgentOverlay';
import { ConnectionsPanel } from './components/Connections/ConnectionsPanel';

/* ─── DASHBOARD GRAPHIC SVGS ────────────────────────────────────────── */
const CardMiniWave = () => (
  <svg width="100%" height="16" viewBox="0 0 60 16" fill="none" style={{ marginTop: 'auto', flexShrink: 0 }}>
    <path
      d="M2 10 C10 6, 18 14, 26 10 C34 6, 42 14, 50 10 C54 8, 57 9, 58 10"
      stroke="rgba(255, 255, 255, 0.16)"
      strokeWidth="1.2"
      strokeLinecap="round"
    />
  </svg>
);

const GlowingSineWave = ({ color = "#E2E8F0" }: { color?: string }) => (
  <svg width="100%" height="20" viewBox="0 0 110 22" preserveAspectRatio="none" fill="none" style={{ flex: 1, maxWidth: 70, minWidth: 35, marginLeft: 'auto' }}>
    <path
      d="M2 11 C14 3, 24 19, 36 11 C48 3, 58 19, 70 11 C80 4, 92 18, 104 11"
      stroke={color}
      strokeWidth="2"
      strokeLinecap="round"
    />
    <circle cx="104" cy="11" r="3.5" fill={color} style={{ filter: `drop-shadow(0 0 6px ${color})` }} />
  </svg>
);

const BrainDotMatrix = () => (
  <div className="brain-matrix-container" aria-hidden="true">
    <svg width="120" height="96" viewBox="0 0 120 96" fill="none">
      {/* Background Matrix Dots */}
      {Array.from({ length: 8 }).map((_, r) =>
        Array.from({ length: 12 }).map((_, c) => (
          <circle
            key={`${r}-${c}`}
            cx={10 + c * 9}
            cy={10 + r * 11}
            r="1"
            fill="rgba(255, 255, 255, 0.10)"
          />
        ))
      )}
      {/* Brain Silhouette with Neural Nodes */}
      <g filter="drop-shadow(0 0 10px rgba(226, 232, 240, 0.35))">
        <path
          d="M48 26 C40 20 30 24 28 34 C24 40 28 48 32 52 C28 58 32 68 40 70 C48 72 54 66 58 60 C62 66 68 72 76 70 C84 68 88 58 84 52 C88 48 92 40 88 34 C86 24 76 20 68 26 C62 20 54 20 48 26 Z"
          fill="rgba(226, 232, 240, 0.08)"
          stroke="#E2E8F0"
          strokeWidth="1.4"
          strokeDasharray="3 2"
        />
        <path d="M58 24 V 72" stroke="#E2E8F0" strokeWidth="1" strokeDasharray="2 2" opacity="0.6" />
        {/* Nodes */}
        <circle cx="42" cy="38" r="2.5" fill="#E2E8F0" />
        <circle cx="74" cy="38" r="2.5" fill="#E2E8F0" />
        <circle cx="50" cy="50" r="3" fill="#FFFFFF" />
        <circle cx="66" cy="50" r="3" fill="#FFFFFF" />
        <circle cx="44" cy="62" r="2.5" fill="#E2E8F0" />
        <circle cx="72" cy="62" r="2.5" fill="#E2E8F0" />
      </g>
    </svg>
  </div>
);

/* ─── FULL BACKGROUND SHADER GRADIENT + GRAIN ────────────────────────
   The shader canvas paints the animated gradient; the noise layer sits on
   top of it (and on top of the frosted overlay) so the grain stays crisp
   instead of being blurred back into flat colour. */
const BackgroundAnimation = ({ isDark = true }: { isDark?: boolean; paused?: boolean }) => {
  return (
    <>
      <BackgroundShader isDark={isDark} />
      <NoiseBackground />
    </>
  );
};

/* ─── NAV DATA ───────────────────────────────────────────────────────
   One rule decides what belongs here: the rail holds things you WORK with,
   Settings holds things you CONFIGURE. Anything that appeared in both was
   resolved to a single canonical home rather than hidden in one of them —
   see TAB_ALIASES for where the retired destinations now land.

   Grouping rather than one long list: eleven undifferentiated rows is a menu
   to be read, three labelled runs is a shape to be recognised. */
type NavEntry = { name: string; icon: React.ComponentType<any>; label?: string };

/**
 * The four destinations that carry their names, in the top segment.
 *
 * These are the places you *work* — the ones worth a word rather than a
 * glyph. Everything else is a place you *visit*, and lives in the rail.
 */
const PRIMARY_NAV: NavEntry[] = [
  { name: 'Home',     icon: Home },
  { name: 'Chat',     icon: MessagesSquare },
  { name: 'Projects', icon: FolderGit2 },
  { name: 'Books',    icon: Library },
];

/** The icon rail. No labels: each button names itself on hover. */
const RAIL_NAV: NavEntry[] = [
  { name: 'Planner',      icon: ListTodo },
  { name: 'Calendar',     icon: Calendar },
  { name: 'Memory',       icon: Brain },
  { name: 'Agents',       icon: Users },
  { name: 'Automations',  icon: Zap },
  { name: 'Integrations', icon: Layers },
];

/**
 * Retired destinations and where they resolve to.
 *
 * Tools is not a place you go — it is what an agent is made of, so it became a
 * tab inside Agents rather than a rail entry of its own. Connections and
 * Plugins were two names for connecting an external service; Integrations is
 * the one that survived. Tasks and Calendar were the same question asked
 * twice — "what am I doing, and when" — so a task is now an item on the
 * calendar rather than a page of its own. Nothing 404s: an old entry point
 * still lands on the page that owns the feature now.
 */
const TAB_ALIASES: Record<string, string> = {
  Tools: 'Agents',
  Connections: 'Integrations',
  Plugins: 'Integrations',
  Tasks: 'Calendar',
};

/** The tab an alias should open on arrival, when it is a section of a page. */
const TAB_ALIAS_SECTION: Record<string, string> = {
  Tools: 'tools',
  /* Someone who asked for Tasks wants the list, not the week grid. */
  Tasks: 'Agenda',
};

const resolveTab = (name: string) => TAB_ALIASES[name] ?? name;

/**
 * Tabs that own the whole canvas.
 *
 * Everything else is prose and stays inside the centred measure. These render
 * their own header band and scrolling body, so the content column's padding,
 * width cap and bottom-alignment all work against them.
 */
const FULL_BLEED_TABS = new Set([
  'Planner', 'Projects', 'Calendar', 'Chat', 'Books',
  'Memory', 'Agents', 'Automations', 'Integrations',
]);

/* ─── SYSTEM PROCESSES BREAKDOWN DATA ────────────────────────────── */
const SYSTEM_PROCESSES: Record<string, { name: string; usage: string; color: string }[]> = {
  cpu: [
    { name: 'Vite Dev Server', usage: '11.2%', color: '#F5F5F5' },
    { name: 'Electron Main Engine', usage: '6.4%', color: '#E2E8F0' },
    { name: 'Kokoro TTS Inference', usage: '4.1%', color: '#22C55E' },
    { name: 'System Idle', usage: '78.3%', color: '#666666' },
  ],
  gpu: [
    { name: 'Gemini 2.5 Pro Inference', usage: '8.5%', color: '#E2E8F0' },
    { name: 'Ferrofluid WebGL Canvas', usage: '3.1%', color: '#F5F5F5' },
    { name: 'NVENC Video Pipeline', usage: '0.4%', color: '#22C55E' },
  ],
  ram: [
    { name: 'Node.js Worker Runtime', usage: '1.4 GB', color: '#E2E8F0' },
    { name: 'Electron App Renderer', usage: '820 MB', color: '#B4B4B4' },
    { name: 'OS System Services', usage: '4.1 GB', color: '#666666' },
  ],
  disk: [
    { name: 'Sakhi Workspace', usage: '12.4 GB', color: '#E2E8F0' },
    { name: 'Local Model Weights', usage: '8.2 GB', color: '#22C55E' },
    { name: 'Cache & Artifact Store', usage: '2.1 GB', color: '#B4B4B4' },
  ],
};

/* ─── CALENDAR DATES & MEETINGS DATA ────────────────────────────── */
const CALENDAR_DATES = [
  { day: 'MON', date: '03', fullDate: '2026-08-03' },
  { day: 'TUE', date: '04', fullDate: '2026-08-04' },
  { day: 'WED', date: '05', fullDate: '2026-08-05' },
  { day: 'THU', date: '06', fullDate: '2026-08-06' },
  { day: 'FRI', date: '07', fullDate: '2026-08-07' },
  { day: 'SAT', date: '08', fullDate: '2026-08-08' },
  { day: 'SUN', date: '09', fullDate: '2026-08-09' },
  { day: 'MON', date: '10', fullDate: '2026-08-10' },
];

const DATE_MEETINGS: Record<string, { id: string; title: string; time: string; members: string; type: string; isNow?: boolean }[]> = {
  '2026-08-05': [
    { id: 'm1', title: 'AI System Architecture Sync', time: '10:30 AM', members: '4 Members • Zoom', type: 'Meeting', isNow: true },
    { id: 'm2', title: 'Sakhi OS Roadmap Review', time: '02:00 PM', members: 'Core Team', type: 'Work' },
  ],
  '2026-08-06': [
    { id: 'm3', title: 'Team Daily Standup', time: '09:30 AM', members: 'Engineering Team', type: 'Meeting' },
    { id: 'm4', title: 'Sprint Retrospective', time: '04:00 PM', members: 'Product Team', type: 'Work' },
  ],
  '2026-08-07': [
    { id: 'm5', title: 'Design System Sprint', time: '11:00 AM', members: 'UI/UX Guild', type: 'Work' },
  ],
  '2026-08-10': [
    { id: 'm6', title: 'Product Release v2.4', time: '05:00 PM', members: 'All Hands', type: 'Urgent' },
  ],
};

/* ─── PROFILE MENU ─────────────────────────────────────────────────── */
interface ProfileActionArgs {
  setActiveTab: (t: string) => void;
  setIsVoiceModeActive: (fn: (v: boolean) => boolean) => void;
  toggleTheme: () => void;
}

const PROFILE_MENU: {
  label: string;
  icon: typeof Home;
  hint?: string;
  action: (a: ProfileActionArgs) => void;
}[] = [
  {
    label: 'Settings',
    icon: Settings,
    action: ({ setActiveTab }) => setActiveTab('Settings'),
  },
  {
    label: 'Memory',
    icon: Brain,
    action: ({ setActiveTab }) => setActiveTab('Memory'),
  },
  {
    label: 'Toggle voice mode',
    icon: Mic,
    hint: 'V',
    action: ({ setIsVoiceModeActive }) => setIsVoiceModeActive(v => !v),
  },
  {
    label: 'Toggle theme',
    icon: Sparkles,
    action: ({ toggleTheme }) => toggleTheme(),
  },
];

/* ─── MESSAGE INTERFACE ────────────────────────────────────────────── */
export interface MessageItem {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  timestamp: string;
}



/* ─── 2. MEMORY VIEW ─────────────────────────────────────────────── */
const MemorySectionView = ({ messages }: { messages: MessageItem[] }) => {
  const [filter, setFilter] = useState('All');
  const [search, setSearch] = useState('');
  const [showAddModal, setShowAddModal] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newCategory, setNewCategory] = useState('Preferences');
  const [newText, setNewText] = useState('');

  const INITIAL_MEMORIES = [
    { id: 'mem-1', title: 'Coding Preferences', tag: 'Preferences', text: 'Prefers TypeScript, React with Vite, HSL dark modes, and functional component design.', pinned: true },
    { id: 'mem-2', title: 'Project Workspace', tag: 'Project', text: 'Default directory is C:\\Users\\surya\\OneDrive\\Desktop\\Sakhi. Main entry electron/main.cjs.', pinned: true },
    { id: 'mem-3', title: 'System Environment', tag: 'General', text: 'Windows 11, Node v20+, NVIDIA RTX GPU active for local LLM & TTS inference.', pinned: false },
    { id: 'mem-4', title: 'AI Learned Patterns', tag: 'Learned', text: 'Prefers minimal 10-category settings and non-scrolling right rail dashboards.', pinned: false },
  ];

  const [memories, setMemories] = useState(() => {
    try {
      const saved = localStorage.getItem('eva.memories.v1');
      return saved ? JSON.parse(saved) : INITIAL_MEMORIES;
    } catch {
      return INITIAL_MEMORIES;
    }
  });

  const saveMemories = (next: typeof memories) => {
    setMemories(next);
    try {
      localStorage.setItem('eva.memories.v1', JSON.stringify(next));
    } catch {}
  };

  const handleAddMemory = () => {
    if (!newTitle.trim() || !newText.trim()) return;
    const item = {
      id: `mem-${Date.now()}`,
      title: newTitle.trim(),
      tag: newCategory,
      text: newText.trim(),
      pinned: false,
    };
    saveMemories([item, ...memories]);
    setNewTitle('');
    setNewText('');
    setShowAddModal(false);
  };

  const handleDeleteMemory = (id: string) => {
    saveMemories(memories.filter((m: any) => m.id !== id));
  };

  const handleDownloadMemories = () => {
    const exportData = {
      app: 'Sakhi OS',
      exportedAt: new Date().toISOString(),
      structuredMemories: memories,
      chatLogs: messages.map(m => ({ timestamp: m.timestamp, sender: m.sender, text: m.text })),
    };
    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `eva_memories_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredMemories = memories.filter((m: any) => {
    const matchesFilter = filter === 'All' || m.tag === filter;
    const matchesSearch = !search.trim() || `${m.title} ${m.text} ${m.tag}`.toLowerCase().includes(search.toLowerCase());
    return matchesFilter && matchesSearch;
  });

  return (
    <div className="nav-section-wrapper stagger-1">
      <div className="section-header-block">
        <div className="section-header-title">
          <h2>Long-Term Memory & Context Knowledgebase</h2>
          <p>All conversation entries and extracted user facts stored in structured memory format</p>
        </div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <button className="btn-secondary" style={{ height: 34, fontSize: 12.5 }} onClick={handleDownloadMemories}>
            <Download size={14} /> Download Memory
          </button>
          <button className="btn-primary" style={{ height: 34, fontSize: 12.5 }} onClick={() => setShowAddModal(true)}>
            <Plus size={14} /> Add Memory
          </button>
        </div>
      </div>

      <div className="section-scroll">
      <div className="section-toolbar">
        <div className="search-input-box">
          <Search size={15} />
          <input
            type="text"
            placeholder="Search long-term memories..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="filter-pills-row">
          {['All', 'Conversations', 'Preferences', 'Project', 'General', 'Learned'].map((f) => (
            <button
              key={f}
              className={`filter-pill ${filter === f ? 'active' : ''}`}
              onClick={() => setFilter(f)}
            >
              {f}
            </button>
          ))}
        </div>
      </div>

      {/* Add Memory Modal */}
      {showAddModal && (
        <div className="settings-modal-overlay" style={{ zIndex: 100 }}>
          <div className="settings-modal-card" style={{ maxWidth: '480px', height: 'auto', padding: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h3 style={{ margin: 0, fontSize: '16px', color: 'var(--text-primary)' }}>Add New Memory</h3>
              <button className="settings-close-btn" onClick={() => setShowAddModal(false)}><X size={16} /></button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div>
                <label style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '4px', display: 'block' }}>Memory Title</label>
                <input
                  type="text"
                  placeholder="e.g. Preferred Framework"
                  value={newTitle}
                  onChange={e => setNewTitle(e.target.value)}
                  className="setting-input-text"
                  style={{ width: '100%' }}
                />
              </div>
              <div>
                <label style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '4px', display: 'block' }}>Category</label>
                <select
                  value={newCategory}
                  onChange={e => setNewCategory(e.target.value)}
                  className="setting-select"
                  style={{ width: '100%' }}
                >
                  <option>Preferences</option>
                  <option>Project</option>
                  <option>General</option>
                  <option>Learned</option>
                </select>
              </div>
              <div>
                <label style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '4px', display: 'block' }}>Memory Content</label>
                <textarea
                  rows={4}
                  placeholder="Detail the memory or preference to remember..."
                  value={newText}
                  onChange={e => setNewText(e.target.value)}
                  className="setting-input-text"
                  style={{ width: '100%', resize: 'vertical' }}
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '12px' }}>
                <button className="btn-secondary" onClick={() => setShowAddModal(false)}>Cancel</button>
                <button className="btn-primary" onClick={handleAddMemory}>Save Memory</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Conversation Log Bullet Points */}
      {(filter === 'All' || filter === 'Conversations') && (
        <div className="feature-glass-card" style={{ marginBottom: '16px' }}>
          <div className="card-top-row">
            <span className="card-title-text">
              <Brain size={15} style={{ color: 'var(--accent-blue, #38BDF8)' }} /> Stored Chat Logs (Structured Bullet Points)
            </span>
            <span className="calendar-date-badge">#Conversations</span>
          </div>
          <ul style={{ listStyleType: 'disc', paddingLeft: '20px', marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {messages.map((m) => (
              <li key={m.id} style={{ fontSize: '13px', lineHeight: '1.5', color: 'var(--text-primary)' }}>
                <strong style={{ color: m.sender === 'user' ? 'var(--text-primary)' : 'var(--accent-blue, #38BDF8)' }}>
                  [{m.timestamp}] {m.sender === 'user' ? 'User' : 'Sakhi'}:
                </strong>{' '}
                {m.text}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="memory-grid">
        {filteredMemories.map((m: any) => (
          <div key={m.id} className="feature-glass-card" style={{ position: 'relative' }}>
            <div className="card-top-row">
              <span className="card-title-text">
                <Brain size={15} style={{ color: 'var(--accent-blue, #38BDF8)' }} /> {m.title}
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span className="calendar-date-badge">#{m.tag}</span>
                <button
                  onClick={() => handleDeleteMemory(m.id)}
                  title="Delete memory"
                  style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: '2px' }}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
            <p className="card-desc-text" style={{ marginTop: '8px' }}>{m.text}</p>
          </div>
        ))}
      </div>
      </div>
    </div>
  );
};

/* ─── 3. AGENTS WORKSPACE (agents + their tools) ──────────────────── */
/**
 * Agents and Tools are one workspace with two tabs, not two destinations.
 *
 * A tool is a capability an agent holds; the only questions you ever ask about
 * one — who can use it, does it ask before it runs — are answered by reading
 * it next to the agents. Splitting them across two rail entries meant the
 * "Used by Coding, General" line on a tool card pointed at a different page.
 */
const AgentsSectionView = ({ initialSection = 'agents' }: { initialSection?: string }) => {
  const [section, setSection] = useState(initialSection);

  /* An alias (the retired Tools destination) arriving while this page is
     already mounted has to move the tab, not just set its initial value. */
  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  return section === 'tools'
    ? <ToolsSectionView onSection={setSection} section={section} />
    : <AgentsRoster onSection={setSection} section={section} />;
};

/** The two-tab switch both halves of the workspace render in their header. */
const WorkspaceTabs = ({
  section,
  onSection,
}: {
  section: string;
  onSection: (s: string) => void;
}) => (
  <div className="workspace-tabs" role="tablist" aria-label="Agents workspace">
    {[
      { id: 'agents', label: 'Agents', icon: Users },
      { id: 'tools', label: 'Tools', icon: LayoutGrid },
    ].map(({ id, label, icon: Icon }) => (
      <button
        key={id}
        type="button"
        role="tab"
        aria-selected={section === id}
        className={`workspace-tab ${section === id ? 'workspace-tab--active' : ''}`}
        onClick={() => onSection(id)}
      >
        <Icon size={14} />
        <span>{label}</span>
      </button>
    ))}
  </div>
);

const AgentsRoster = ({
  section,
  onSection,
}: {
  section: string;
  onSection: (s: string) => void;
}) => {
  /* Mirrors server/src/agents/registry.ts. `routes` are the words that send a
     request straight here without a planning round-trip — the thing that makes
     "open youtube" work on a 2B local model that cannot emit routing JSON. */
  const defaultAgents = [
    {
      name: 'Browser',
      status: 'running',
      task: 'Drives a real browser you can watch: opens sites, searches, plays videos and music.',
      routes: ['open youtube', 'play …', 'go to …', 'search for …', 'any URL'],
    },
    {
      name: 'Desktop',
      status: 'running',
      task: 'Launches installed applications — including desktop builds of web apps — and opens files and folders.',
      routes: ['launch …', 'open <file>.pdf', 'notepad', 'downloads folder'],
    },
    {
      name: 'Coding',
      status: 'idle',
      task: 'Reads and changes code, inspects repositories, runs read-only git commands.',
      routes: ['repo', 'commit', 'refactor', 'branch'],
    },
    {
      name: 'Research',
      status: 'idle',
      task: 'Questions whose answer depends on current information. Searches, reads, synthesises.',
      routes: ['research …', 'latest news', 'who won'],
    },
    {
      name: 'Memory',
      status: 'running',
      task: 'Recalls and records durable facts and preferences about you.',
      routes: ['remember that …', 'forget …'],
    },
    {
      name: 'Connected Apps',
      status: 'idle',
      task: 'Works inside an app you have connected — GitHub, Notion, a shared folder.',
      routes: ['names a connected app'],
    },
    {
      name: 'General',
      status: 'running',
      task: 'The fallback. Holds every tool, and takes anything that does not sort cleanly elsewhere.',
      routes: ['everything else'],
    },
  ];

  const [customAgents, setCustomAgents] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [formData, setFormData] = useState({ name: '', purpose: '', instructions: '' });

  const fetchAgents = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/agents/custom`);
      if (res.ok) {
        const data = await res.json();
        setCustomAgents(data.agents || []);
      }
    } catch (err) {
      console.error(err);
    }
  }, []);

  useEffect(() => {
    fetchAgents();
  }, [fetchAgents]);

  const handleCreateAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await fetch(`${API_BASE}/agents/custom`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(formData)
      });
      if (res.ok) {
        setShowForm(false);
        setFormData({ name: '', purpose: '', instructions: '' });
        fetchAgents();
      }
    } catch (err) {
      console.error(err);
    }
  };

  const handleDeleteAgent = async (id: string) => {
    try {
      const res = await fetch(`${API_BASE}/agents/custom/${id}`, { method: 'DELETE' });
      if (res.ok) fetchAgents();
    } catch (err) {
      console.error(err);
    }
  };

  return (
    <div className="nav-section-wrapper stagger-1">
      <div className="section-header-block">
        <div className="section-header-title">
          <h2>AI Agents</h2>
          <p>
            Each agent is a scope, not a personality — what it may touch is what makes its
            behaviour predictable. Requests are routed to one of these.
          </p>
          <WorkspaceTabs section={section} onSection={onSection} />
        </div>
        <button className="btn-primary" style={{ height: 34, fontSize: 12.5, flex: 'none' }} onClick={() => setShowForm(!showForm)}>
          <Plus size={14} /> {showForm ? 'Cancel' : 'New Agent'}
        </button>
      </div>

      <div className="section-scroll">
        {showForm && (
          <form onSubmit={handleCreateAgent} className="section-form">
            <p className="section-form-title">Create a custom agent</p>

            <div className="form-row">
              <div className="form-field">
                <label htmlFor="agent-name">Name</label>
                <input
                  id="agent-name"
                  type="text"
                  required
                  value={formData.name}
                  onChange={e => setFormData({ ...formData, name: e.target.value })}
                  placeholder="e.g. Code Reviewer"
                />
              </div>
              <div className="form-field">
                <label htmlFor="agent-purpose">Purpose</label>
                <input
                  id="agent-purpose"
                  type="text"
                  required
                  value={formData.purpose}
                  onChange={e => setFormData({ ...formData, purpose: e.target.value })}
                  placeholder="e.g. Reviews code for style and security issues"
                />
              </div>
            </div>

            <div className="form-field">
              <label htmlFor="agent-instructions">Instructions</label>
              <textarea
                id="agent-instructions"
                required
                rows={4}
                value={formData.instructions}
                onChange={e => setFormData({ ...formData, instructions: e.target.value })}
                placeholder="What this agent should do, and how it should decide."
              />
              <p className="form-hint">Appended to the system prompt whenever this agent runs.</p>
            </div>

            <div className="form-actions">
              <button type="submit" className="btn-primary" style={{ height: 34, padding: '0 16px', fontSize: 12.5 }}>
                Save Agent
              </button>
              <button
                type="button"
                className="btn-secondary"
                style={{ height: 34, padding: '0 14px', fontSize: 12.5 }}
                onClick={() => setShowForm(false)}
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {customAgents.length > 0 && (
          <>
            <p className="section-group-label">Your agents</p>
            <div className="agent-grid">
              {customAgents.map(ag => (
                <div key={ag.id} className="feature-glass-card feature-glass-card--custom">
                  <div className="card-top-row">
                    <span className="card-title-text"><Users size={15} color="var(--accent)" /> {ag.name}</span>
                    <span className="status-badge active">{ag.status}</span>
                  </div>
                  <p className="card-desc-text card-desc-text--clamp">{ag.purpose}</p>
                  <div className="card-bottom-actions">
                    <span className="card-meta-text">Added {new Date(ag.createdAt).toLocaleDateString()}</span>
                    <div className="card-action-group">
                      <button className="btn-secondary" onClick={() => handleDeleteAgent(ag.id)}>Delete</button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        <p className="section-group-label">Built in</p>
        <div className="agent-grid">
          {defaultAgents.map((ag, idx) => (
            <div key={`def-${idx}`} className="feature-glass-card">
              <div className="card-top-row">
                <span className="card-title-text"><Users size={15} color="currentColor" /> {ag.name}</span>
                <span className={`status-badge ${ag.status}`}>{ag.status}</span>
              </div>
              <p className="card-desc-text card-desc-text--clamp">{ag.task}</p>
              <div className="route-chip-row">
                {ag.routes.map((r) => (
                  <span key={r} className="route-chip">{r}</span>
                ))}
              </div>
              <div className="card-bottom-actions">
                <span className="card-meta-text">Routes without a planning call</span>
                <div className="card-action-group">
                  <button className="btn-secondary">Logs</button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

/* ─── 5. AUTOMATIONS VIEW ─────────────────────────────────────────── */
/**
 * The workspace for scheduled and triggered work — currently empty, and
 * saying so.
 *
 * This page used to list four automations ("Launch Dev Workspace", "Nightly
 * Document Backup") marked active and reporting "14 runs" each. None of them
 * existed: there is an `AutomationHistory` table in the schema and no engine,
 * no routes and no scheduler behind it. A page that reports work it never did
 * is worse than an empty one — you can't act on an empty page by mistake.
 *
 * The create action is disabled rather than absent, so the destination still
 * says what it is for, and lights up when the backend lands.
 */
const AutomationsSectionView = () => (
  <div className="nav-section-wrapper stagger-1">
    <div className="section-header-block">
      <div className="section-header-title">
        <h2>Automations</h2>
        <p>
          Work that runs on a schedule or a trigger instead of on a request —
          a morning briefing, a nightly backup, a watched folder.
        </p>
      </div>
      <button
        className="btn-primary"
        style={{ height: 34, fontSize: 12.5, flex: 'none' }}
        disabled
        title="The automation engine isn't running yet"
      >
        <Plus size={14} /> New Automation
      </button>
    </div>

    <div className="section-scroll">
      <div className="section-empty">
        <Zap size={22} strokeWidth={1.6} />
        <p className="section-empty-title">No automations yet</p>
        <p className="section-empty-note">
          The scheduler that runs these isn't built yet, so nothing can be
          created here. Until it is, ask for the work in Chat and the agents
          will do it on the spot.
        </p>
      </div>
    </div>
  </div>
);

/* ─── 6. TOOLS (a tab of the Agents workspace, not a destination) ─── */
const ToolsSectionView = ({
  section,
  onSection,
}: {
  section: string;
  onSection: (s: string) => void;
}) => {
  /* Mirrors server/src/tools/registry.ts, including which of them stop to ask.
     The gate is on state change, not on sensitivity: a tool that only reads
     never prompts, because prompts that fire on harmless things train people
     to click Allow without looking. */
  const defaultTools = [
    { name: 'Browser', perm: 'Asks first', agents: 'Browser, Research', desc: 'Drives a real browser: opens pages, types, clicks, and plays videos.' },
    { name: 'Desktop & File Opener', perm: 'Asks first', agents: 'Desktop', desc: 'Launches an installed application or opens any file, document or folder by name.' },
    { name: 'File Manager', perm: 'Asks first', agents: 'Coding, General', desc: 'Reads, writes, organises, searches, moves and deletes files anywhere in your home folder.' },
    { name: 'Files', perm: 'Asks first', agents: 'Coding, General', desc: 'Reads and writes inside the Sakhi workspace folder only.' },
    { name: 'Web Research', perm: 'Runs freely', agents: 'Research, Browser', desc: 'Searches the web and reads pages end to end. Changes nothing on your machine.' },
    { name: 'System Check', perm: 'Runs freely', agents: 'Desktop', desc: 'Read-only checks: date, disk usage, memory, running apps, battery, IP address.' },
    { name: 'Clipboard', perm: 'Runs freely', agents: 'Desktop', desc: 'Reads the system clipboard, or copies text onto it.' },
    { name: 'Installed Apps', perm: 'Runs freely', agents: 'Coding, Desktop', desc: 'Finds installed developer apps and runs read-only git commands.' },
    { name: 'Memory', perm: 'Runs freely', agents: 'Memory', desc: 'Stores a fact about you for later, or searches what has been stored.' },
  ];

  const [customTools, setCustomTools] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [formData, setFormData] = useState({ name: '', description: '', schema: '{}', executionType: 'terminal', executionConfig: '' });

  const fetchTools = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/tools/custom`);
      if (res.ok) {
        const data = await res.json();
        setCustomTools(data.tools || []);
      }
    } catch (err) {
      console.error(err);
    }
  }, []);

  useEffect(() => {
    fetchTools();
  }, [fetchTools]);

  const handleCreateTool = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await fetch(`${API_BASE}/tools/custom`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(formData)
      });
      if (res.ok) {
        setShowForm(false);
        setFormData({ name: '', description: '', schema: '{}', executionType: 'terminal', executionConfig: '' });
        fetchTools();
      }
    } catch (err) {
      console.error(err);
    }
  };

  const handleDeleteTool = async (id: string) => {
    try {
      const res = await fetch(`${API_BASE}/tools/custom/${id}`, { method: 'DELETE' });
      if (res.ok) fetchTools();
    } catch (err) {
      console.error(err);
    }
  };

  return (
    <div className="nav-section-wrapper stagger-1">
      <div className="section-header-block">
        <div className="section-header-title">
          <h2>Tools</h2>
          <p>
            What the agents can actually do. Anything that changes your machine asks first;
            anything that only reads does not.
          </p>
          <WorkspaceTabs section={section} onSection={onSection} />
        </div>
        <button className="btn-primary" style={{ height: 34, fontSize: 12.5, flex: 'none' }} onClick={() => setShowForm(!showForm)}>
          <Plus size={14} /> {showForm ? 'Cancel' : 'New Tool'}
        </button>
      </div>

      <div className="section-scroll">
        {showForm && (
          <form onSubmit={handleCreateTool} className="section-form">
            <p className="section-form-title">Create a custom tool</p>

            <div className="form-row">
              <div className="form-field form-field--mono">
                <label htmlFor="tool-name">Name</label>
                <input
                  id="tool-name"
                  type="text"
                  required
                  value={formData.name}
                  onChange={e => setFormData({ ...formData, name: e.target.value })}
                  placeholder="search_github"
                />
              </div>
              <div className="form-field">
                <label htmlFor="tool-exec-type">Runs as</label>
                <select
                  id="tool-exec-type"
                  value={formData.executionType}
                  onChange={e => setFormData({ ...formData, executionType: e.target.value })}
                >
                  <option value="terminal">Terminal command</option>
                  <option value="http">HTTP request</option>
                </select>
              </div>
            </div>

            <div className="form-field">
              <label htmlFor="tool-desc">Description</label>
              <input
                id="tool-desc"
                type="text"
                required
                value={formData.description}
                onChange={e => setFormData({ ...formData, description: e.target.value })}
                placeholder="Searches GitHub for repositories"
              />
              <p className="form-hint">This is what the model reads when deciding whether to reach for it. Be precise.</p>
            </div>

            <div className="form-field form-field--mono">
              <label htmlFor="tool-schema">Parameters (JSON Schema)</label>
              <textarea
                id="tool-schema"
                required
                rows={3}
                value={formData.schema}
                onChange={e => setFormData({ ...formData, schema: e.target.value })}
                placeholder={'{"type":"object","properties":{"query":{"type":"string"}}}'}
              />
            </div>

            <div className="form-field form-field--mono">
              <label htmlFor="tool-config">
                {formData.executionType === 'terminal' ? 'Command template' : 'URL template'}
              </label>
              <textarea
                id="tool-config"
                required
                rows={2}
                value={formData.executionConfig}
                onChange={e => setFormData({ ...formData, executionConfig: e.target.value })}
                placeholder={
                  formData.executionType === 'terminal'
                    ? 'curl https://api.github.com/search/repositories?q={{query}}'
                    : 'https://api.github.com/search/repositories?q={{query}}'
                }
              />
              <p className="form-hint">
                {'{{name}}'} is replaced with the matching parameter. Terminal tools ask for
                permission before every run.
              </p>
            </div>

            <div className="form-actions">
              <button type="submit" className="btn-primary" style={{ height: 34, padding: '0 16px', fontSize: 12.5 }}>
                Save Tool
              </button>
              <button
                type="button"
                className="btn-secondary"
                style={{ height: 34, padding: '0 14px', fontSize: 12.5 }}
                onClick={() => setShowForm(false)}
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {customTools.length > 0 && (
          <>
            <p className="section-group-label">Your tools</p>
            <div className="tool-grid">
              {customTools.map(t => (
                <div key={t.id} className="feature-glass-card feature-glass-card--custom">
                  <div className="card-top-row">
                    <span className="card-title-text"><LayoutGrid size={15} color="var(--accent)" /> {t.name}</span>
                    <span className="status-badge running">Active</span>
                  </div>
                  <p className="card-desc-text card-desc-text--clamp">{t.description}</p>
                  <div className="card-bottom-actions">
                    <span className="card-meta-text">
                      {t.executionType === 'terminal' ? 'Terminal command' : 'HTTP request'}
                    </span>
                    <div className="card-action-group">
                      <button className="btn-secondary" onClick={() => handleDeleteTool(t.id)}>Delete</button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        <p className="section-group-label">Built in</p>
        <div className="tool-grid">
          {defaultTools.map((t, idx) => (
            <div key={`def-${idx}`} className="feature-glass-card">
              <div className="card-top-row">
                <span className="card-title-text"><LayoutGrid size={15} color="currentColor" /> {t.name}</span>
                <span className={`status-badge ${t.perm === 'Asks first' ? 'idle' : 'running'}`}>{t.perm}</span>
              </div>
              <p className="card-desc-text card-desc-text--clamp">{t.desc}</p>
              <div className="card-bottom-actions">
                <span className="card-meta-text">Used by {t.agents}</span>
                <div className="card-action-group">
                  <button className="btn-secondary">Configure</button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

/* ─── 7. INTEGRATIONS (the one place external services are managed) ── */
/**
 * This page used to render six hardcoded cards — GitHub "connected", Slack
 * "disconnected" — whose Connect buttons did nothing, while the real thing sat
 * in Settings → Connections under a different name. Two names, two lists, one
 * of them fiction.
 *
 * There is now one: `ConnectionsPanel`, reading live state from the backend.
 * Settings → Connections is gone and points here.
 */
const IntegrationsSectionView = () => (
  <div className="nav-section-wrapper stagger-1">
    <div className="section-header-block">
      <div className="section-header-title">
        <h2>Integrations</h2>
        <p>
          Connect an app and Sakhi asks it what it can do. Those actions join the
          toolset your agents draw on, so you can just say what you want done.
        </p>
      </div>
    </div>

    <div className="section-scroll">
      <ConnectionsPanel />
    </div>
  </div>
);

const LM_MODEL_CATEGORIES = [
  {
    category: 'Google Gemini',
    icon: Sparkles,
    color: '#E2E8F0',
    models: [
      { id: 'Gemini 3.6 Flash', desc: 'Next-gen experimental Flash model with ultra-low latency & multimodal vision', badge: 'Flash' },
      { id: 'Gemini 3.1 Pro', desc: 'Advanced reasoning & complex problem solving engine', badge: 'Reasoning' },
      { id: 'Gemini 2.5 Pro', desc: 'Default high-performance balanced flagship model', badge: 'Flagship' },
      { id: 'Gemini 1.5 Flash', desc: 'Fast, lightweight conversational model for quick answers', badge: 'Fast' },
    ],
  },
  {
    category: 'Anthropic Claude',
    icon: Cpu,
    color: '#F59E0B',
    models: [
      { id: 'Claude 3.5 Sonnet', desc: 'Industry-leading code generation & complex analytical writing', badge: 'Best Coding' },
      { id: 'Claude 3.5 Haiku', desc: 'Blazing fast responses for rapid conversation flow', badge: 'Ultra Fast' },
      { id: 'Claude 3.0 Opus', desc: 'Deep creative reasoning & high-context comprehension', badge: 'Deep Reasoning' },
    ],
  },
  {
    category: 'OpenAI',
    icon: Zap,
    color: '#E2E8F0',
    models: [
      { id: 'GPT-4o', desc: 'Omni multimodal intelligence for code, math & general tasks', badge: 'Omni' },
      { id: 'GPT-4o-mini', desc: 'Fast, lightweight GPT model for daily tasks', badge: 'Mini' },
      { id: 'o3-mini', desc: 'Specialized reasoning model for STEM, math & logic puzzles', badge: 'Reasoning' },
    ],
  },
  {
    category: 'OpenRouter & DeepSeek',
    icon: Globe,
    color: '#3B82F6',
    models: [
      { id: 'DeepSeek R1', desc: 'Open-weights reasoning model with chain-of-thought processing', badge: 'Open Reasoning' },
      { id: 'DeepSeek V3', desc: 'High-speed Mixture-of-Experts (MoE) model', badge: 'MoE' },
      { id: 'OpenRouter Auto', desc: 'Dynamically routes your prompt to the best available LLM API', badge: 'Smart Router' },
    ],
  },
  {
    category: 'Local Device LLMs (Offline / Privacy)',
    icon: HardDrive,
    color: 'var(--text-primary)',
    models: [
      { id: 'Llama 3.2 3B (Local)', desc: 'Meta open-source local LLM running directly on your CPU/GPU', badge: 'Local 3B' },
      { id: 'Qwen 2.5 Coder 7B (Local)', desc: 'Alibaba local coding model for offline code assistance', badge: 'Local Code 7B' },
      { id: 'Mistral 7B (Local)', desc: 'Mistral AI efficient local 7B model for offline privacy', badge: 'Local 7B' },
      { id: 'Phi-3 Mini (Local)', desc: 'Microsoft compact local model running offline', badge: 'Local Mini' },
    ],
  },
];

/* ─── DYNAMIC CONTEXT & TIME-AWARE RANDOM GREETINGS ────────────────── */
export const getDynamicGreeting = (): string => {
  const now = new Date();
  const hour = now.getHours();
  const dateStr = now.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });

  let options: string[] = [];
  if (hour >= 5 && hour < 12) {
    options = [
      `Good morning, **Surya**! What's on your mind today? (${dateStr})`,
      `Morning, **Surya**! Ready to code and tackle new ideas today?`,
      `Good morning, **Surya**! How can I assist your workspace today?`,
      `Hello **Surya**! Hope your morning is going great. What shall we build?`,
    ];
  } else if (hour >= 12 && hour < 17) {
    options = [
      `Good afternoon, **Surya**! What's on your mind today? (${dateStr})`,
      `Hello **Surya**! What would you like to create or automate today?`,
      `Good afternoon, **Surya**! Ready to continue working on your features?`,
      `Hey **Surya**! How can I assist you this afternoon?`,
    ];
  } else if (hour >= 17 && hour < 22) {
    options = [
      `Good evening, **Surya**! What's on your mind tonight? (${dateStr})`,
      `Hello **Surya**! How can I help with your projects this evening?`,
      `Good evening, **Surya**! Ready to refine code or test automated tasks?`,
      `Hey **Surya**! Let's build something extraordinary tonight.`,
    ];
  } else {
    options = [
      `Working late, **Surya**? What's on your mind tonight? (${dateStr})`,
      `Late night coding, **Surya**! How can I assist your workspace?`,
      `Hello **Surya**! What would you like to build tonight?`,
      `Night shift session, **Surya**! Ready to tackle your next feature?`,
    ];
  }

  const idx = Math.floor(Math.random() * options.length);
  return options[idx];
};

/* Short by design: a long greeting delays the question the user came to ask. */
const WAKE_REPLIES = ['Yes?', "I'm here.", 'Yes, boss?', 'Go ahead.'];

/* ─── MAIN APP ─────────────────────────────────────────────────────── */
export const App = () => {
  const [activeTab, setActiveTabRaw] = useState('Home');
  /* Which tab of a multi-tab workspace to open on arrival. Only set when the
     caller asked for a retired destination that is now a section of a page. */
  const [tabSection, setTabSection] = useState<string | undefined>(undefined);

  /**
   * The single entry point for changing page.
   *
   * Everything routes through here so a retired name — Tools, Connections,
   * Plugins — lands on the page that owns that feature now instead of falling
   * through to the Home branch and looking like a dead link.
   */
  const setActiveTab = useCallback((name: string) => {
    setActiveTabRaw(resolveTab(name));
    setTabSection(TAB_ALIAS_SECTION[name]);
  }, []);
  /* The project a turn belongs to. Null means the global workspace, whose
     memories apply everywhere. */
  const [activeProject, setActiveProject] = useState<Project | null>(null);
  /* One task list behind the planner, so the rail, the grid and the strips
     never disagree about what is due. */
  const [plannerTasks, setPlannerTasks] = useState<TaskItem[]>([]);
  const [plannerSelected, setPlannerSelected] = useState<string | null>(null);
  /* Polled only while the Developer panel is on screen — there is no reason
     to keep sampling CPU for a page nobody is looking at. */
  const [sysInfo, setSysInfo] = useState<SystemInfo | null>(null);
  const [chatInput, setChatInput] = useState('');
  const [composerFocused, setComposerFocused] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [leftSidebarOpen, setLeftSidebarOpen] = useState(true);
  const [isVoiceModeActive, setIsVoiceModeActive] = useState(false);
  const [voiceTranscript, setVoiceTranscript] = useState('');
  const [isCalendarOpen, setIsCalendarOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [webSearch, setWebSearch] = useState(false);

  /* Backend event stream. Every assistant visual below — stages, tool cards,
     thinking, streaming text, voice state — is rendered from these events.
     With no backend running the session stays empty and nothing is faked.
     Exposed on window in dev so the protocol can be exercised without one. */
  const { session, conn, push } = useAssistantStream({
    wsUrl: import.meta.env.VITE_WS_URL,
    // Live only: this page keeps its own transcript, so replaying the previous
    // turn on load would show an answer to a question the user cannot see.
    sseUrl: LIVE_EVENTS_URL,
  });
  const flags = useSessionFlags(session);

  useEffect(() => {
    (window as any).__ff = { push, session, conn };
  }, [push, session, conn]);
  /* One source of truth, shared with Settings and persisted. The old local
     useState here could not be reached by the Settings panel, which is why its
     Light/Dark/System buttons did nothing. */
  const { preference, applied, setPreference, toggle: toggleTheme } = useTheme();
  const [selectedModel, setSelectedModel] = useState('Gemini 2.5 Pro');
  const [isOfflineMode, setIsOfflineMode] = useState(false);
  const [modelDropdownOpen, setModelDropdownOpen] = useState(false);
  const [modelModalOpen, setModelModalOpen] = useState(false);
  const [modelSearch, setModelSearch] = useState('');
  const [offlineWarning, setOfflineWarning] = useState<string | null>(null);
  const modelRef = useRef<HTMLDivElement>(null);
  const [localModels, setLocalModels] = useState<string[]>([
    'Llama 3.2 3B (Local)',
    'Qwen 2.5 Coder 7B (Local)',
    'Mistral 7B (Local)',
    'Phi-3 Mini (Local)',
  ]);

  /* Local tags come from the backend's provider layer. This used to hit a
     server on :3001 that no longer exists, which failed on every page load. */
  useEffect(() => {
    let cancelled = false;
    fetch(`${API_BASE}/api/providers/ollama/models`)
      .then(res => (res.ok ? res.json() : null))
      .then(data => {
        const names = (data?.models ?? []).map((m: { id: string }) => m.id);
        if (!cancelled && names.length) setLocalModels(names);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const [expandedSysMetric, setExpandedSysMetric] = useState<'cpu' | 'gpu' | 'ram' | 'disk' | null>(null);
  const [selectedCalDate, setSelectedCalDate] = useState('2026-08-05');
  const [todayTasks, setTodayTasks] = useState([
    { id: 't1', title: 'Complete Sakhi React Upgrade', time: '08:00 PM', priority: 'high', completed: false },
    { id: 't2', title: 'Run System Diagnostic & Memory Cleanup', time: '11:30 PM', priority: 'medium', completed: true },
    { id: 't3', title: 'Sync GitHub Repository & Release Build', time: '10:00 AM', priority: 'high', completed: false },
    { id: 't4', title: 'Review Local LLM Response Latency', time: '03:30 PM', priority: 'low', completed: false },
  ]);
  const profileRef = useRef<HTMLDivElement>(null);
  /* Starts empty. A pre-seeded greeting looked like the assistant had already
     spoken; the chat view shows its own idle state instead. */
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);

  const textareaRef = useRef<HTMLTextAreaElement>(null);

  /* ─── TURN BOOKKEEPING ────────────────────────────────────────────
     `busy` is true from the moment a message is posted until the backend
     emits response.completed. The gap between those two is real network
     latency, so it is tracked separately rather than guessed at. */
  const [isSending, setIsSending] = useState(false);
  const [turnStartedAt, setTurnStartedAt] = useState(0);
  const [conversationId, setConversationId] = useState<string | undefined>();
  const requestId = useRef<string | null>(null);
  /** True while a turn we started is still owed an answer. */
  const pendingTurn = useRef(false);
  /** Set by Stop, so the closing effect knows the end was deliberate. */
  const stopped = useRef(false);

  /* `session.active` is only ever cleared by a response.completed event. If the
     backend dies mid-turn that event never arrives, so a local override exists
     purely so the composer can always be recovered. It is cleared the moment a
     real turn starts again. */
  const [forceIdle, setForceIdle] = useState(false);
  const busy = !forceIdle && (isSending || session.active);

  useEffect(() => {
    if (session.conversationId) setConversationId(session.conversationId);
  }, [session.conversationId]);

  /* The first event of a turn closes the send gap. */
  useEffect(() => {
    if (session.active && isSending) setIsSending(false);
  }, [session.active, isSending]);

  /* Stop with Escape, the way every other "cancel this" in the app works. */
  useEffect(() => {
    if (!busy) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleStop();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy]);

  /**
   * Commits a finished turn into the transcript.
   *
   * Runs on the transition to `!active` and only for a turn this client
   * started, so a replayed or someone-else's turn cannot append a message the
   * user never asked for. The receipt is built from tool events only — if no
   * tool ran, no tool is claimed.
   */
  useEffect(() => {
    if (session.active || !pendingTurn.current) return;

    /* Nothing has arrived yet, so the turn has not really started — UNLESS the
       user already pressed Stop. Without that second clause, cancelling in the
       first moments left `pendingTurn` set and the composer stuck on "working"
       with no way back: the guard below would return early forever. */
    if (!session.stages.length && !session.response && !stopped.current) return;

    const wasStopped = stopped.current;
    stopped.current = false;
    pendingTurn.current = false;
    requestId.current = null;
    setIsSending(false);

    // Stopped with nothing to show: return to idle rather than inventing a
    // message about it. The user knows — they pressed the button.
    if (wasStopped && !session.response.trim() && !session.toolOrder.length) return;

    const steps = session.toolOrder
      .map(k => session.tools[k])
      .filter(Boolean)
      .map(t => ({ tool: t.tool, title: t.title || t.tool, status: t.status, duration: t.duration }));

    const text = session.response.trim();
    const failed = steps.filter(s => s.status === 'failed');

    setMessages(prev => [
      ...prev,
      {
        id: `a${Date.now()}`,
        sender: 'assistant',
        text:
          text ||
          (failed.length
            ? `I could not finish that — ${failed.map(f => f.title).join(', ')} did not run.`
            : 'The turn ended without a reply. Check that the selected model is available.'),
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        ...(steps.length ? { steps } : {}),
        meta: {
          model: session.model,
          provider: session.provider,
          duration: session.duration,
          tokens: session.tokens,
        },
        ...(text ? {} : { error: true }),
      },
    ]);
  }, [session.active, session.response, session.toolOrder, session.tools, session.stages.length,
      session.model, session.provider, session.duration, session.tokens]);

  useEffect(() => {
    const t = setTimeout(() => setMounted(true), 30);
    return () => clearTimeout(t);
  }, []);

  /* Dismiss the profile menu on an outside click or Escape. */
  useEffect(() => {
    if (!profileOpen) return;

    const onPointerDown = (e: PointerEvent) => {
      if (!profileRef.current?.contains(e.target as Node)) setProfileOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setProfileOpen(false);
    };

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [profileOpen]);

  /* Dismiss the model dropdown on an outside click or Escape. */
  useEffect(() => {
    if (!modelDropdownOpen) return;

    const onPointerDown = (e: PointerEvent) => {
      if (!modelRef.current?.contains(e.target as Node)) setModelDropdownOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModelDropdownOpen(false);
    };

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [modelDropdownOpen]);

  /* Always-on wake word: "Sakhi" / "Hey Sakhi", and the neighbours a
     recogniser actually lands on. Runs locally through Moonshine — see
     useWakeWord for why the old Web Speech version never fired at all.
     Disabled while the call is open rather than competing for the mic. */
  const wake = useWakeWord(!isVoiceModeActive, () => {
    setVoiceTranscript('');
    setIsVoiceModeActive(true);
    /* Answer out loud straight away. Opening a window silently leaves the
       user waiting to find out whether they were heard at all. */
    void speakNow(WAKE_REPLIES[Math.floor(Math.random() * WAKE_REPLIES.length)]);
  });
  void wake;


  /* ─── SENDING ───────────────────────────────────────────────────────
     One path only: POST to the backend and listen. The frontend deliberately
     cannot call a model itself — it has no key handling, no provider logic and
     no fallback that answers on its own. Anything shown below came from an
     event the backend actually emitted.

     This used to fan out to Ollama, Gemini, OpenRouter and OpenAI straight from
     the browser, which meant tool calling could never work (no tool loop lives
     here) and keys sat in localStorage. */

  const handleSendMessage = async (textOverride?: string) => {
    const text = (textOverride !== undefined ? textOverride : chatInput).trim();
    if (!text) return;

    /* Answer a pending consent question in words.
       Sakhi asks "shall I go ahead?" and then waits behind a card with two
       buttons, which means the reply it invited — "yes" — does nothing, and
       the turn is stuck until you notice the card and reach for the mouse.
       An affirmative or a refusal is now taken as the answer.

       Only these exact words count. Anything else is sent as an ordinary
       message and the card stays up: guessing intent here would risk reading
       consent into a sentence that never gave it. */
    const pending = session.permissions[0];
    if (pending) {
      const t = text.toLowerCase().replace(/[!.]+$/, '').trim();
      const yes = /^(y|ya|yes|yep|yeah|yup|ok|okay|sure|go ahead|do it|proceed|please do|confirm|allow)$/.test(t);
      const no = /^(n|no|nope|nah|stop|cancel|don'?t|do not|deny|abort)$/.test(t);
      if (yes || no) {
        if (textOverride === undefined) setChatInput('');
        setMessages(prev => [
          ...prev,
          {
            id: `u${Date.now()}`,
            sender: 'user',
            text,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          },
        ]);
        await handlePermission(pending.id, yes, false);
        return;
      }
    }

    if (busy) return;

    setActiveTab('Chat');
    setLeftSidebarOpen(false);

    setMessages(prev => [
      ...prev,
      {
        id: `u${Date.now()}`,
        sender: 'user',
        text,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
    ]);
    if (textOverride === undefined) setChatInput('');

    setTurnStartedAt(Date.now());
    setIsSending(true);
    setForceIdle(false);
    stopped.current = false;
    pendingTurn.current = true;

    // Reset current session state before starting new turn
    push({
      type: 'conversation.started',
      payload: {
        conversationId: conversationId || 'c_' + Date.now(),
        provider: backendProvider(getSelected()),
        model: getSelected()?.id,
      },
    } as any);

    // Only forward a model the user actually picked; otherwise the backend
    // resolves one itself (local runtimes first).
    const picked = getSelected();
    const res = await sendChat({
      message: text,
      conversationId,
      provider: backendProvider(picked),
      model: picked?.id,
      projectId: activeProject?.id,
    });

    if (!res.ok) {
      pendingTurn.current = false;
      setIsSending(false);
      setMessages(prev => [
        ...prev,
        {
          id: `e${Date.now()}`,
          sender: 'assistant',
          text: res.error ?? 'The request could not be sent.',
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          error: true,
        },
      ]);
      return;
    }

    requestId.current = res.requestId ?? null;
  };

  /**
   * Stops the running turn.
   *
   * This aborts the upstream HTTP call to the model, not just the UI: the
   * orchestrator holds an AbortSignal that is threaded into `fetch`. The id is
   * omitted when the POST has not come back yet, which cancels everything in
   * flight — the right behaviour when the user wants it to stop NOW.
   */
  /* ─── VOICE CALL ──────────────────────────────────────────────────
     Voice and chat are the SAME agent. An utterance goes through
     handleSendMessage exactly as typed text does, so tools, permissions,
     memory and history behave identically whichever way you talk to it. */
  const lastSpoken = useRef<string | undefined>(undefined);

  /* Which message is being read right now, so its button can show as active
     and a second press can stop it. */
  const [speakingId, setSpeakingId] = useState<string | null>(null);

  /**
   * Dictation into the composer.
   *
   * The engine settles one phrase at a time and hands each back, so the text
   * builds up in the box as you talk and is ordinary editable text the moment
   * you stop — no separate "transcript" state to accept or discard.
   */
  const dictation = useDictation({
    offline: isOfflineMode,
    onFinal: (said) =>
      setChatInput((prev) => (prev ? `${prev.replace(/\s+$/, '')} ${said}` : said)),
  });

  /* Real microphone loudness, so the waveform reflects the room rather than
     animating on a timer while nobody is speaking. */
  const mic = useMicLevel(dictation.recording);

  /* "Read every reply" — off by default. Remembered, because having to switch
     it on every launch is what makes a feature like this go unused. */
  const [speakReplies, setSpeakReplies] = useState<boolean>(false);
  useEffect(() => {
    try { localStorage.setItem('sakhi.speakReplies', String(speakReplies)); } catch { /* private mode */ }
    if (!speakReplies) stopSpeaking();
  }, [speakReplies]);

  useEffect(() => {
    if (activeTab !== 'Settings') return;
    let alive = true;
    const read = async () => {
      const s = await fetchSystem();
      if (alive) setSysInfo(s);
    };
    void read();
    const t = setInterval(read, 2000);
    return () => { alive = false; clearInterval(t); };
  }, [activeTab]);

  /**
   * What the backend is doing, when "working" is not specific enough.
   *
   * Read off the live session rather than guessed: a running tool is the one
   * unambiguous signal that work is being executed rather than planned.
   */
  const voiceActivity = useMemo<'planning' | 'executing' | null>(() => {
    if (Object.values(session.tools).some(t => t.status === 'running')) return 'executing';
    const stage = session.stages[session.stages.length - 1]?.stage;
    return stage === 'Planning' || stage === 'Selecting Agent' ? 'planning' : null;
  }, [session.tools, session.stages]);

  const call = useVoiceCall({
    active: isVoiceModeActive,
    busy,
    /* The answer as it streams, not after it lands. Speech starts on the
       first complete sentence, so the wait no longer grows with the length
       of the reply. */
    reply: session.response,
    replyDone: !busy,
    activity: voiceActivity,
    // Offline keeps recognition local; online takes the best engine there is
    // a key for, which the backend decides.
    engine: isOfflineMode ? 'moonshine' : 'online',
    pendingPermissionId: session.permissions[0]?.id,
    pendingPermissionPrompt: session.permissions[0]
      ? `Should I go ahead and ${session.permissions[0].reason || `use ${session.permissions[0].permission}`}? Say yes to continue, or no to stop.`
      : undefined,
    onAnswerPermission: (id, granted) => { void handlePermission(id, granted, false); },
    onUtterance: async (text) => {
      await handleSendMessage(text);
    },
  });

  /**
   * Get out of the way when Sakhi opens something.
   *
   * Asked to open YouTube she launched the browser BEHIND her own maximised
   * window, so the thing the user asked for was invisible and the request
   * looked like it had failed. On a tool that raised a window she minimises
   * and hands presence to the floating widget — still listening, still
   * interruptible, no longer covering the screen.
   *
   * Only under Electron; in a browser tab `window.sakhi` does not exist.
   */
  useEffect(() => {
    const api = (window as any).sakhi;
    if (!api?.onToggleVoice) return;
    return api.onToggleVoice(() => {
      setIsVoiceModeActive(v => !v);
    });
  }, []);

  /**
   * Auto-disappear after 5 seconds of inactivity.
   */
  useEffect(() => {
    const api = (window as any).sakhi;
    if (!api?.hideWidget) return;
    
    if (call.state === 'idle') {
      const timer = setTimeout(() => {
        const activeTools = Object.values(session.tools).filter(
          (t) => t.status === 'running'
        );
        if (activeTools.length === 0) {
          api.hideWidget();
          setIsVoiceModeActive(false);
        }
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [call.state, session.tools]);
  const stoodDownFor = useRef<string | null>(null);
  useEffect(() => {
    const api = (window as any).sakhi;
    if (!api?.standDown) return;

    const opened = Object.values(session.tools).find(
      (t) => t.foreground && t.status === 'completed'
    );
    if (!opened) return;

    /* Once per tool run, keyed on when it started, so re-renders during the
       rest of the turn do not keep minimising a window the user just
       restored by hand. */
    const key = `${opened.tool}:${opened.startedAt}`;
    if (stoodDownFor.current === key) return;
    stoodDownFor.current = key;
    void api.standDown();
  }, [session.tools]);

  /**
   * Warm the speech models when the app starts, not when they are first used.
   *
   * Cold-loading Kokoro measured ~36s and Moonshine ~24s on this machine. Any
   * of that paid at the moment someone presses the microphone reads as the
   * app hanging. Doing it at startup means the weights are resident long
   * before the first phrase, and the request is fire-and-forget so nothing
   * here waits on it.
   */
  useEffect(() => {
    void preloadSpeech();
  }, []);

  /**
   * Mirror the call into the floating desktop widget.
   *
   * The widget is a separate window with no state of its own, so everything
   * it draws is pushed from here. `window.sakhi` only exists under Electron;
   * in a browser tab this is a no-op.
   */
  useEffect(() => {
    const api = (window as any).sakhi;
    if (!api) return;

    /* The widget is the assistant's presence OUTSIDE the app. While the
       window has focus the overlay already shows the orb, so a second one
       floating over it is just a duplicate. It appears when focus leaves and
       goes away when it comes back. */
    if (!isVoiceModeActive) {
      void api.hideWidget?.();
      return;
    }

    const show = () => void api.showWidget?.();
    const hide = () => void api.hideWidget?.();

    // document.hasFocus() covers the case where the app was already in the
    // background when voice mode opened (a wake word, typically).
    if (document.hasFocus()) hide(); else show();

    window.addEventListener('blur', show);
    window.addEventListener('focus', hide);
    return () => {
      window.removeEventListener('blur', show);
      window.removeEventListener('focus', hide);
    };
  }, [isVoiceModeActive]);

  useEffect(() => {
    const api = (window as any).sakhi;
    if (!api?.updateWidget || !isVoiceModeActive) return;

    const lastUser = [...messages].reverse().find((m) => m.sender === 'user');
    const lastBot = [...messages].reverse().find((m) => m.sender === 'assistant');

    api.updateWidget({
      state: call.state,
      you: lastUser?.text ?? '',
      sakhi: lastBot?.text ?? '',
      isDark: applied === 'dark',
    });
  }, [isVoiceModeActive, call.state, messages, applied]);

  /* A call reads the answer straight off the event stream as it arrives — see
     the `reply` prop on useVoiceCall — so there is nothing to hand it once the
     message has landed. `lastSpoken` still guards the read-every-reply toggle
     below, which does work from finished messages. */

  /**
   * Speak one reply, on request.
   *
   * This used to fire automatically on every finished answer whenever the
   * toggle was on, which meant a long technical reply was read start to
   * finish while you were already reading it. Reading aloud is useful when
   * you ask for it and an imposition when you do not, so it is now a button
   * per message. The header toggle keeps the hands-free behaviour for anyone
   * who does want every answer spoken.
   */
  const speakMessage = useCallback((id: string, text: string) => {
    if (speakingId === id) {
      stopSpeaking();
      setSpeakingId(null);
      return;
    }
    setSpeakingId(id);
    void speakNow(text)
      .catch(() => { /* the text is on screen; synthesis failing is not fatal */ })
      .finally(() => setSpeakingId(cur => (cur === id ? null : cur)));
  }, [speakingId]);

  /* Opt-in "read everything" — off unless asked for, and stands down during a
     voice call, which owns playback itself. */
  useEffect(() => {
    if (!speakReplies || isVoiceModeActive || isSending) return;
    const last = [...messages].reverse().find(m => m.sender === 'assistant');
    if (!last?.text || last.id === lastSpoken.current) return;
    lastSpoken.current = last.id;
    void speakNow(last.text).catch(() => {});
  }, [messages, speakReplies, isVoiceModeActive, isSending]);

  /* Live captions, from whichever part of the utterance exists right now. */
  useEffect(() => {
    if (!isVoiceModeActive) return;
    setVoiceTranscript(call.partial || call.heard || '');
  }, [call.partial, call.heard, isVoiceModeActive]);

  const handleStop = async () => {
    if (!pendingTurn.current && !isSending) return;
    stopped.current = true;
    await cancelChat(requestId.current ?? undefined);

    /* The backend always emits response.completed on cancel, and that is what
       closes the turn. This is the belt-and-braces path for the case where the
       event never lands (backend gone, socket dropped) — without it the
       composer would stay disabled with no way to recover. */
    window.setTimeout(() => {
      if (stopped.current) {
        stopped.current = false;
        pendingTurn.current = false;
        requestId.current = null;
        setIsSending(false);
        setForceIdle(true);
      }
    }, 2500);
  };

  const handlePermission = async (id: string, granted: boolean, remember: boolean) => {
    await postPermission(id, granted, remember);
  };

  const dismissNotice = (id: string) => {
    // Notices live in the reducer, so they are cleared by an event like
    // everything else rather than by mutating state behind its back.
    push({ id: `d${id}`, type: 'notice.dismissed', timestamp: Date.now(), payload: { id } });
  };

  return (
    <div className={`app-shell ${mounted ? 'app-mounted' : ''} ${activeTab === 'Chat' ? 'app-shell--chat-active' : ''}`}
      style={{
        position: 'relative', // Needed so the absolute GradientWaves sits nicely
        background: 'transparent'
      }}>
      {/* No background canvas here. Section 3: the room has one light, and it
          is mounted on .app-shell::before. A second animated source fought it. */}

      {/* ══════════ HEADER (7.3) ══════════ */}
      <header className="app-header">
        {/* 7.2 — the logo is one of the three permitted accent elements. */}
        <div className="logo-mark" title="Sakhi">
          <img src={logoImg} alt="Sakhi" />
        </div>

        {/* The four places you work. Everything else is in the rail. */}
        <nav className="nav-pill shine shine--pill" aria-label="Primary">
          {PRIMARY_NAV.map(({ name, icon: Icon, label }) => (
            <button
              key={name}
              type="button"
              className={`nav-pill-item ${activeTab === name ? 'nav-pill-item--active ring-active' : ''}`}
              onClick={() => setActiveTab(name)}
              aria-current={activeTab === name ? 'page' : undefined}
            >
              <Icon size={18} strokeWidth={1.5} aria-hidden="true" />
              <span>{label ?? name}</span>
            </button>
          ))}
        </nav>

        <div className="header-right">
          {/* 7.10 — one container, two targets, only one ever looks active.
              Selection is a surface lift rather than the accent ring 7.10 asks
              for: Section 9 caps the view at three accent elements, and the
              logo, the current location and the primary action already spend
              them. Section 9 outranks the recipe by its own wording. */}
          <div className="theme-toggle shine shine--pill">
            <button
              type="button"
              className={`icon-btn icon-btn--40 ${applied === 'light' ? 'icon-btn--selected' : ''}`}
              onClick={() => setPreference('light')}
              aria-pressed={applied === 'light'}
              aria-label="Light theme"
            >
              <Sun size={20} strokeWidth={1.5} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`icon-btn icon-btn--40 ${applied === 'dark' ? 'icon-btn--selected' : ''}`}
              onClick={() => setPreference('dark')}
              aria-pressed={applied === 'dark'}
              aria-label="Dark theme"
            >
              <Moon size={20} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>

          {/* The reference puts support and notifications here. Sakhi has
              neither, so the cluster holds the two switches it does have. */}
          <div className="header-cluster shine shine--pill">
            <button
              type="button"
              className="icon-btn icon-btn--40"
              onClick={() => setSpeakReplies(v => !v)}
              aria-pressed={speakReplies}
              aria-label={speakReplies ? 'Mute spoken replies' : 'Read replies aloud'}
            >
              {speakReplies
                ? <Volume2 size={20} strokeWidth={1.5} aria-hidden="true" />
                : <VolumeX size={20} strokeWidth={1.5} aria-hidden="true" />}
            </button>
            <button
              type="button"
              className="icon-btn icon-btn--40"
              onClick={() => {
                setIsOfflineMode(prev => {
                  const next = !prev;
                  if (next && localModels.length > 0 && !selectedModel.includes('(Local)')) {
                    setSelectedModel(localModels[0]);
                  }
                  return next;
                });
              }}
              aria-pressed={isOfflineMode}
              aria-label={isOfflineMode ? 'Switch to cloud models' : 'Switch to local models'}
            >
              {isOfflineMode
                ? <HardDrive size={20} strokeWidth={1.5} aria-hidden="true" />
                : <Globe size={20} strokeWidth={1.5} aria-hidden="true" />}
            </button>
          </div>

          <div className="account-wrap" ref={profileRef} style={{ position: 'relative' }}>
            <button
              className="avatar"
              onClick={() => setProfileOpen(o => !o)}
              aria-haspopup="menu"
              aria-expanded={profileOpen}
              aria-label="Account"
            >
              SV
            </button>

            {profileOpen && (
              <div
                className="profile-menu"
                role="menu"
                style={{ position: 'absolute', right: 0, top: 'calc(100% + 12px)', width: 248, padding: 8, zIndex: 80 }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: 8 }}>
                  <div className="avatar avatar--36" style={{ cursor: 'default' }}>SV</div>
                  <div>
                    <div className="t-body" style={{ fontWeight: 500 }}>Surya Vignesh</div>
                    <div className="t-caption">surya@sakhi.ai</div>
                  </div>
                </div>

                <div className="profile-menu-sep" />

                {PROFILE_MENU.map(({ label, icon: Icon, hint, action }) => (
                  <button
                    key={label}
                    className="profile-menu-item"
                    role="menuitem"
                    onClick={() => {
                      setProfileOpen(false);
                      action({ setActiveTab, setIsVoiceModeActive, toggleTheme });
                    }}
                  >
                    <Icon size={16} strokeWidth={1.5} aria-hidden="true" />
                    <span>{label}</span>
                    {hint && <span className="profile-menu-hint">{hint}</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </header>

      <div className="app-columns">
        {/* ══════════ LEFT RAIL (7.4) — bare column, not a panel ══════════ */}
        <nav className="sidebar app-rail" aria-label="Secondary navigation">
          <div className="rail-group rail-group--top">
            {RAIL_NAV.map(({ name, icon: Icon, label }) => (
              <button
                key={name}
                type="button"
                className={`icon-btn ${activeTab === name ? 'icon-btn--active ring-active' : ''}`}
                onClick={() => setActiveTab(name)}
                aria-current={activeTab === name ? 'page' : undefined}
                aria-label={label ?? name}
                data-label={label ?? name}
              >
                <Icon size={20} strokeWidth={1.5} aria-hidden="true" />
              </button>
            ))}
          </div>

          <div className="rail-group rail-group--foot">
            <button
              type="button"
              className={`icon-btn ${isVoiceModeActive ? 'icon-btn--active ring-active' : ''}`}
              onClick={() => setIsVoiceModeActive(v => !v)}
              aria-pressed={isVoiceModeActive}
              aria-label="Voice mode"
              data-label="Voice mode"
            >
              <AudioLines size={20} strokeWidth={1.5} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`icon-btn ${activeTab === 'Settings' ? 'icon-btn--active ring-active' : ''}`}
              onClick={() => setActiveTab('Settings')}
              aria-current={activeTab === 'Settings' ? 'page' : undefined}
              aria-label="Settings"
              data-label="Settings"
            >
              <Settings2 size={20} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
        </nav>

      {/* ══════════ MAIN COLUMN ══════════ */}
      <main className="main-col">
        <div className="panel shine">
          {/* The panel header. Page name on the left, the controls that act on
              this page on the right — the model picker included, since which
              model answers is a property of the conversation, not of the app.
              Calendar and Planner render their own header band, so they get
              the bare panel rather than two stacked headers. */}
          {activeTab !== 'Calendar' && activeTab !== 'Planner' && (
            <div className="panel-head">
              {/* Section pages write their own heading, and a fuller one — the
                  panel would otherwise stack "Agents" above "AI Agents". */}
              {(activeTab === 'Home' || activeTab === 'Chat') && (
                <h1 className="panel-title">{activeTab === 'Home' ? 'Sakhi' : 'AI Chat'}</h1>
              )}
              <div className="panel-head-actions" ref={modelRef}>
                {/* Followed the History panel out of the right column — it is
                    the one action that panel carried that still has work to do. */}
                {(activeTab === 'Home' || activeTab === 'Chat') && messages.length > 0 && (
                  <button
                    type="button"
                    className="pill-action"
                    onClick={() => {
                      setMessages([]);
                      setConversationId(undefined);
                      setChatInput('');
                    }}
                  >
                    <Plus size={16} strokeWidth={1.5} aria-hidden="true" />
                    <span>New chat</span>
                  </button>
                )}
                <ModelSelector
                  onChange={(m) => {
                    setSelectedModel(m.name);
                    // Picking a local model implies offline; a cloud model implies online.
                    setIsOfflineMode(m.provider === 'local');
                  }}
                />
                <button
                  type="button"
                  className="icon-btn icon-btn--40"
                  onClick={() => setModelModalOpen(true)}
                  aria-label="Model and provider hub"
                >
                  <MoreVertical size={20} strokeWidth={1.5} aria-hidden="true" />
                </button>
              </div>
            </div>
          )}

        {/* Content column */}
        {/* The section views are workspaces, not prose: they carry their own
            header, their own scrolling band and their own padding, so they opt
            out of the centred 940px measure the chat column uses. Leaving them
            inside it was what squeezed the Books grid into a column narrower
            than one book card. */}
        <div className={`content-col ${FULL_BLEED_TABS.has(activeTab) ? 'content-col--full' : ''}`}>
          {activeTab === 'Planner' ? (
            <PlannerView
              tasks={plannerTasks}
              selectedId={plannerSelected}
              onSelect={setPlannerSelected}
              onEdit={(id, patch) =>
                setPlannerTasks((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)))
              }
              onToggle={(id) =>
                setPlannerTasks((ts) =>
                  ts.map((t) =>
                    t.id === id
                      ? { ...t, status: t.status === 'Completed' ? 'In Progress' : 'Completed' }
                      : t
                  )
                )
              }
              userName="Surya"
              onAdd={(title, dueISO) =>
                setPlannerTasks((ts) => [
                  ...ts,
                  {
                    id: `t${Date.now()}`,
                    title,
                    description: '',
                    status: 'Not Started',
                    priority: 'Medium',
                    category: 'Personal',
                    project: 'Sakhi',
                    /* A slot click supplies the exact time. Otherwise it
                       defaults to later today so the task lands on the grid
                       rather than vanishing into an unscheduled pile. */
                    dueDate: dueISO ?? new Date(Date.now() + 3 * 3600_000).toISOString(),
                    estimatedTime: '1h',
                    subtasks: [],
                    dependencies: [],
                    notes: '',
                  },
                ])
              }
            />
          ) : activeTab === 'Projects' ? (
            <ProjectsView
              activeId={activeProject?.id}
              onOpen={(p) => {
                setActiveProject(p);
                // Opening a project drops you into its conversation.
                if (p) setActiveTab('Chat');
              }}
            />
          ) : activeTab === 'Books' ? (
            <BooksView
              offlineMode={isOfflineMode}
              onAskAI={(prompt) => {
                setChatInput(prompt);
                setActiveTab('Home');
                handleSendMessage(prompt);
              }}
            />
          ) : activeTab === 'Chat' ? (
            <ChatView
              messages={messages}
              session={session}
              busy={busy}
              startedAt={turnStartedAt}
              connected={conn === 'open'}
              offlineMode={isOfflineMode}
              chatInput={chatInput}
              setChatInput={setChatInput}
              onSend={handleSendMessage}
              onStop={handleStop}
              onPermission={handlePermission}
              onDismissNotice={dismissNotice}
              logoSrc={logoImg}
              textareaRef={textareaRef}
              composerFocused={composerFocused}
              setComposerFocused={setComposerFocused}
              voiceActive={isVoiceModeActive}
              onToggleVoice={() => setIsVoiceModeActive(!isVoiceModeActive)}
              onAttach={(a) => setAttachments((prev) => [...prev, ...a])}
              webSearch={webSearch}
              onToggleWebSearch={setWebSearch}
              onOpenSettings={() => setActiveTab('Settings')}
              activeProject={activeProject}
              /* A contextual thread is filed against the conversation the
                 passage was in, and runs on the model the user picked — so
                 both have to reach the selection assistant inside ChatView. */
              conversationId={conversationId}
              model={getSelected()?.id}
              provider={backendProvider(getSelected())}
            />
          ) : activeTab === 'Calendar' ? (
            <CalendarView initialView={tabSection as CalendarViewMode | undefined} />
          ) : activeTab === 'Memory' ? (
            <MemorySectionView messages={messages} />
          ) : activeTab === 'Agents' ? (
            <AgentsSectionView initialSection={tabSection ?? 'agents'} />
          ) : activeTab === 'Automations' ? (
            <AutomationsSectionView />
          ) : activeTab === 'Integrations' ? (
            <IntegrationsSectionView />
          ) : (
            <>
              {/* The greeting is a *welcome*, so it belongs to an empty thread
                  only. 'Home' and 'Chat' both land in this branch, so switching
                  tabs never dismissed it: the answer appended underneath and the
                  screen ended up showing a greeting and a reply at once. */}
              {messages.length === 0 && (
                <div className="content-hero stagger-1">
                  <h1 className="greeting-line-1">
                    <span className="g-light">Good afternoon,</span>{' '}
                    <span className="g-bold">Surya</span>
                  </h1>
                  <h2 className="greeting-line-2">
                    <span className="g-light">What would you like to</span>{' '}
                    <span className="g-bold">build today?</span>
                  </h2>
                </div>
              )}

              {/* Live backend execution — planner stages, tool cards, thinking,
                  streaming response. Renders only events that actually arrived;
                  with no backend connected it renders nothing at all. */}
              <AssistantStream
                s={session}
                logoSrc={logoImg}
                speaking={speakingId === 'current'}
                onSpeak={() => speakMessage('current', session.response)}
              />

              {/* Compact Composer Chat Bar */}
              <div
                className={`composer stagger-3 ${composerFocused ? 'composer--focused' : ''} ${
                  dictation.recording ? 'composer--recording' : ''
                }`}
              >
                {/* Dictation transcript above the input/footer */}
                {dictation.recording && (
                  <div className="cv-dictation-top" style={{ padding: '8px 12px 0 12px', color: dictation.recording ? 'rgba(255, 255, 255, 0.6)' : '#FFF', fontSize: '14px', lineHeight: '1.5', whiteSpace: 'pre-wrap', wordBreak: 'break-word', transition: 'color 0.3s ease' }}>
                    {chatInput ? (
                      <span>{chatInput}</span>
                    ) : (
                      <span style={{ opacity: 0.5, fontStyle: 'italic' }}>Listening...</span>
                    )}
                  </div>
                )}

                {/* 7.8 — the empty hero state gets a hint row above the box. */}
                {messages.length === 0 && !dictation.recording && (
                  <p className="composer-hint">
                    <Sparkles size={18} strokeWidth={1.5} aria-hidden="true" />
                    Start your request, and Sakhi will route it to the right agent.
                  </p>
                )}

                <div className="cv-input-stack">
                  {!dictation.recording && (
                    <textarea
                      ref={textareaRef}
                      className="composer-input"
                      placeholder="What's on your mind?"
                      rows={2}
                      value={chatInput}
                      onChange={e => setChatInput(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          handleSendMessage();
                        }
                      }}
                      onFocus={() => {
                        setComposerFocused(true);
                        if (activeTab === 'Home') {
                          setActiveTab('Chat');
                          setLeftSidebarOpen(false);
                        }
                      }}
                      onBlur={() => setComposerFocused(false)}
                      aria-label="What's on your mind?"
                    />
                  )}
                </div>
                <div className="composer-footer">
                  <PlusMenu
                    onAttach={(a) => setAttachments((prev) => [...prev, ...a])}
                    webSearch={webSearch}
                    onToggleWebSearch={setWebSearch}
                    onOpenSettings={() => setActiveTab('Settings')}
                  />

                  {/* Mode chip. Deep research is the one mode with a real
                      backend switch behind it, so it is the one shown. */}
                  {!dictation.recording && (
                    <button
                      type="button"
                      className={`mode-chip ${webSearch ? 'mode-chip--on ring-active' : ''}`}
                      onClick={() => setWebSearch(!webSearch)}
                      aria-pressed={webSearch}
                    >
                      <Telescope size={18} strokeWidth={1.5} aria-hidden="true" />
                      <span>Deep research</span>
                    </button>
                  )}

                  {dictation.recording && (
                    <div className="composer-center-waveform" style={{ flex: 1, margin: '0 4px', height: 28, display: 'flex', alignItems: 'center' }}>
                      <LiveWaveform
                        active={dictation.recording}
                        processing={dictation.transcribing}
                        level={mic.level}
                        height={28}
                        barWidth={3}
                        barGap={2}
                        sensitivity={4}
                        fadeEdges={false}
                        mode="static"
                        barColor="var(--waveform-color, var(--text-1))"
                      />
                    </div>
                  )}

                  <div className="composer-footer-right">
                    {dictation.recording && (
                      <button
                        className="icon-btn"
                        type="button"
                        onClick={() => { dictation.stop(); setChatInput(''); }}
                        aria-label="Discard transcript"
                      >
                        <X size={18} strokeWidth={1.5} aria-hidden="true" />
                      </button>
                    )}
                    <button
                      className={`btn-mic ${dictation.recording ? 'active is-recording' : ''}`}
                      type="button"
                      onClick={dictation.toggle}
                      aria-label={dictation.recording ? 'Stop dictation' : 'Dictate into the box'}
                      aria-pressed={dictation.recording}
                    >
                      {dictation.recording
                        ? <Square size={16} strokeWidth={1.5} aria-hidden="true" />
                        : <Mic size={20} strokeWidth={1.5} aria-hidden="true" />}
                    </button>

                    {!dictation.recording && (
                      <>
                        <button
                          className={`btn-mic ${isVoiceModeActive ? 'active' : ''}`}
                          type="button"
                          onClick={() => setIsVoiceModeActive(!isVoiceModeActive)}
                          aria-label="Hands-free voice conversation"
                          aria-pressed={isVoiceModeActive}
                        >
                          <AudioLines size={20} strokeWidth={1.5} aria-hidden="true" />
                        </button>
                        <button
                          className="btn-send"
                          type="button"
                          onClick={() => handleSendMessage()}
                          disabled={!chatInput.trim()}
                          aria-label="Send message"
                        >
                          <SendHorizontal size={18} strokeWidth={1.5} aria-hidden="true" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </>
          )}
          </div>
        </div>
      </main>

      </div>

      {/* Settings Modal View */}
      {activeTab === 'Settings' && (
        <SettingsView
          onClose={() => setActiveTab('Home')}
          metrics={{
            cpu: sysInfo?.cpu ?? 0,
            mem: sysInfo?.mem ?? 0,
            gpu: sysInfo
              ? `${sysInfo.cpuModel} · ${sysInfo.cores} cores`
              : 'Backend not reachable',
            voiceLevel: 0,
          }}
          themePreference={preference}
          onThemeChange={setPreference}
          /* Settings configures; the workspace is where you do the thing. Its
             pointers out to Memory, Agents and Integrations navigate for real
             rather than describing where to go. */
          onNavigate={setActiveTab}
        />
      )}

      {/* Google Calendar View Modal */}
      {isCalendarOpen && (
        <GoogleCalendarView onClose={() => setIsCalendarOpen(false)} />
      )}

      {/* LM Studio Style Large Model & Provider Hub Modal */}
      {modelModalOpen && (
        <div className="lm-model-overlay" onClick={() => setModelModalOpen(false)}>
          <div className="lm-model-card" onClick={e => e.stopPropagation()}>
            <div className="lm-model-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <Box size={22} color="currentColor" />
                <div>
                  <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 700, color: 'var(--text-primary)' }}>AI Model & Provider Hub</h3>
                  <p style={{ margin: 0, fontSize: '12px', color: 'var(--text-muted)' }}>
                    Select your active LLM or switch between Online Cloud and Offline Local Mode
                  </p>
                </div>
              </div>
              <button className="sys-collapse-btn" onClick={() => setModelModalOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <div className="lm-model-search-bar">
              <Search size={16} style={{ color: 'var(--text-muted)' }} />
              <input
                type="text"
                placeholder="Filter models (e.g. Gemini 3.6, Claude 3.5, Llama)..."
                value={modelSearch}
                onChange={e => setModelSearch(e.target.value)}
              />
              {modelSearch && (
                <button onClick={() => setModelSearch('')} style={{ background: 'transparent', border: 'none', color: '#fff', cursor: 'pointer' }}>
                  <X size={14} />
                </button>
              )}
            </div>

            {/* Offline Mode Alert Toast if trying to select cloud while offline */}
            {offlineWarning && (
              <div className="lm-offline-alert">
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <HardDrive size={16} color="#F59E0B" />
                  <span>{offlineWarning}</span>
                </div>
                <button
                  className="lm-switch-online-btn"
                  onClick={() => {
                    setIsOfflineMode(false);
                    setOfflineWarning(null);
                  }}
                >
                  Switch to Online Mode
                </button>
              </div>
            )}

            <div className="lm-model-grid-scroll">
              {LM_MODEL_CATEGORIES.map(cat => {
                const filtered = cat.models.filter(m =>
                  m.id.toLowerCase().includes(modelSearch.toLowerCase()) ||
                  m.desc.toLowerCase().includes(modelSearch.toLowerCase())
                );
                if (filtered.length === 0) return null;
                const Icon = cat.icon;

                return (
                  <div key={cat.category} className="lm-category-block">
                    <div className="lm-category-title">
                      <Icon size={16} color={cat.color} />
                      <span>{cat.category}</span>
                    </div>
                    <div className="lm-models-subgrid">
                      {filtered.map(m => {
                        const isSelected = selectedModel === m.id;
                        const isLocal = m.id.includes('(Local)');

                        return (
                          <button
                            key={m.id}
                            className={`lm-model-tile ${isSelected ? 'selected' : ''}`}
                            onClick={() => {
                              if (isOfflineMode && !isLocal) {
                                setOfflineWarning(`Internet/Offline Mode Active: "${m.id}" requires an Online connection.`);
                              } else {
                                setSelectedModel(m.id);
                                setOfflineWarning(null);
                                setModelModalOpen(false);
                              }
                            }}
                          >
                            <div className="lm-tile-header">
                              <span className="lm-tile-name">{m.id}</span>
                              <span className="lm-tile-badge">{m.badge}</span>
                            </div>
                            <p className="lm-tile-desc">{m.desc}</p>
                            {isSelected && (
                              <div className="lm-tile-check">
                                <CheckCircle2 size={14} color="currentColor" />
                                <span>Active Model</span>
                              </div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
      {/* Voice AI Agent Full Overlay Screen (Triggered by wake words "Hey Feter", "Sakhi" or mic button) */}
      <VoiceAgentOverlay
        isOpen={isVoiceModeActive}
        onClose={() => setIsVoiceModeActive(false)}
        transcript={call.partial}
        callState={call.state}
        callError={call.error}
        /* A hands-free user cannot see the chat pane, so anything the backend
           says about the turn — a rate-limited model, a substitution — has to
           reach them here or not at all. The newest backend notice wins over
           the recogniser's aside, which is the less urgent of the two. */
        notice={session.notices[session.notices.length - 1]?.message ?? call.notice}
        onInterrupt={call.interrupt}
        isDark={applied === 'dark'}
        permissions={session.permissions}
        onPermission={handlePermission}
        /* The same messages the chat thread shows — the call is a different
           way into one conversation, not a second one. The tail is enough:
           this is a live transcript, not the archive. */
        turns={messages.slice(-12).map((m) => ({
          id: m.id,
          who: m.sender === 'user' ? ('you' as const) : ('eva' as const),
          text: m.text,
          live: m.sender === 'assistant' && busy && m.id === messages[messages.length - 1]?.id,
        }))}
      />
    </div>
  );
};
