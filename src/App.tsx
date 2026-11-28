import React, { useCallback, useState, useEffect, useMemo, useRef } from 'react';
import wakeReplies from '../server/src/audio/wakeReplies.json';
import { useOutline } from './settingsStore';
import {
  Home, MessageCircle, FolderGit2, Box, CheckCircle, Users, Zap, LayoutGrid, Layers, Settings,
  Clock, TrendingUp, Circle, CheckCircle2,
  Paperclip, Mic, Globe, FileText, ArrowRight, ChevronRight, ChevronLeft, X,
  Brain, Cpu, HardDrive, Database, Calendar, Video, Search, Plus, Trash2, Edit3,
  Sparkles, Activity, Check, PanelRight, Send, Volume2, VolumeX, AudioLines,
  Copy, ThumbsUp, ThumbsDown, Share2, RotateCcw, Download, Square, Sun, Moon, MoreVertical,
  Settings2, SendHorizontal, Telescope, MessagesSquare, Library, ListTodo, History, Wrench, MonitorSmartphone
} from 'lucide-react';
import logoImg from './logo.png';
import SettingsView from './SettingsView';
import WindowControls from './components/WindowControls';
import SecurityLogView from './SecurityLogView';
import { traceFromSession } from './components/ProcessTrace';
import { installScreenRecorder } from './screenRecorder';
import { GoogleCalendarView } from './GoogleCalendarView';
import CalendarView, { type ViewMode as CalendarViewMode } from './CalendarView';
import ModelSelector from './ModelSelector';
import AssistantStream, { Markdown, cleanChatText } from './AssistantStream';
import { useAssistantStream, useSessionFlags } from './useAssistantStream';
import ChatView, { type ChatMessageItem } from './ChatView';
import ShineBorder from './registry/magicui/shine-border';
import NewChatIcon from './components/ui/NewChatIcon';
import AgentsView from './AgentsView';
import ProjectsView from './ProjectsView';
import SideNav from './Sidebar';
import { ProfileModal, type UserProfile } from './components/ProfileModal';
import { SakhiConnect } from './connect/SakhiConnect';
import DevicesView from './connect/DevicesView';
import PlannerView from './PlannerView';
import RemoteView from './RemoteView';
import SearchView from './SearchView';
import LibraryView from './LibraryView';
import { type TaskItem } from './taskTypes';
import { useSharedWorkspace } from './connect/WorkspaceContext';
import { addPlannerTask, editPlannerTask, plannerTasksFromWorkspace, useWorkspaceMeta } from './workspaceBridge';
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
import { askPin, PinHost } from './security/PinPrompt';
import { TrustBanner } from './security/TrustBanner';
import { trustApi, useTrust } from './security/trustApi';
import { takeUtterance } from './speech';
import type { SpokenCaption } from './voice/output';
import PlusMenu, { type Attachment, type ImageMode } from './PlusMenu';
import AttachmentChips from './components/AttachmentChips';
import { describeAttachments } from './attachments';
import { useTheme } from './theme';
import { TextAnimate } from '@/registry/magicui/text-animate';
import VoiceAgentOverlay from './components/VoiceAgentOverlay';
import { ConnectionsPanel } from './components/Connections/ConnectionsPanel';
import { ResearchDossier } from './components/chat-extras/ResearchDossier';
import type { ResearchPackage } from './events';
import { stepTimings } from './events';
import { fetchProjectConversation } from './api';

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

const GlowingSineWave = ({ color = "#E7E7E7" }: { color?: string }) => (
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
      <g filter="drop-shadow(0 0 10px rgba(231, 231, 231, 0.35))">
        <path
          d="M48 26 C40 20 30 24 28 34 C24 40 28 48 32 52 C28 58 32 68 40 70 C48 72 54 66 58 60 C62 66 68 72 76 70 C84 68 88 58 84 52 C88 48 92 40 88 34 C86 24 76 20 68 26 C62 20 54 20 48 26 Z"
          fill="rgba(231, 231, 231, 0.08)"
          stroke="#E7E7E7"
          strokeWidth="1.4"
          strokeDasharray="3 2"
        />
        <path d="M58 24 V 72" stroke="#E7E7E7" strokeWidth="1" strokeDasharray="2 2" opacity="0.6" />
        {/* Nodes */}
        <circle cx="42" cy="38" r="2.5" fill="#E7E7E7" />
        <circle cx="74" cy="38" r="2.5" fill="#E7E7E7" />
        <circle cx="50" cy="50" r="3" fill="#FFFFFF" />
        <circle cx="66" cy="50" r="3" fill="#FFFFFF" />
        <circle cx="44" cy="62" r="2.5" fill="#E7E7E7" />
        <circle cx="72" cy="62" r="2.5" fill="#E7E7E7" />
      </g>
    </svg>
  </div>
);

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
  { name: 'Remote',   icon: MonitorSmartphone },
];

/** The icon rail. No labels: each button names itself on hover. */
const RAIL_NAV: NavEntry[] = [
  { name: 'Planner',  icon: ListTodo },
  { name: 'Calendar', icon: Calendar },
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
/** "Take a screenshot", "screenshot this", "capture my screen". */
const SCREENSHOT_ASK = /^\s*(?:hey\s+sakhi[, ]*)?(?:please\s+|can you\s+|could you\s+)?(?:take|grab|capture|get)\s+(?:a\s+|me\s+a\s+)?(?:screen\s*shot|screenshot|picture of (?:my|the) screen)\b|^\s*screenshot(?:\s+(?:this|my screen|the screen))?\s*[.!]?\s*$/i;
/** "Record my screen", "start screen recording", "stop recording". */
const RECORD_ASK = /^\s*(?:hey\s+sakhi[, ]*)?(?:please\s+|can you\s+)?(?:(?:start|begin)\s+(?:a\s+)?(?:screen\s+)?record(?:ing)?(?:\s+(?:my|the)\s+screen)?|record\s+(?:my|the)\s+screen|(?:stop|end|finish)\s+(?:the\s+)?(?:screen\s+)?record(?:ing)?)\b/i;

const TAB_ALIASES: Record<string, string> = {
  Home:        'Chat',
  Mobile:      'Remote',
  Dashboard:   'Chat',
  Tools:       'Agents',
  Tasks:       'Calendar',
  Connections: 'Integrations',
  Plugins:     'Integrations',
};

/** The tab an alias should open on arrival, when it is a section of a page. */
const TAB_ALIAS_SECTION: Record<string, string> = {
  Tools: 'tools',
  Tasks: 'Agenda',
};

const resolveTab = (name: string) => TAB_ALIASES[name] ?? name;

/** The conversation as Markdown, for the + menu's export and copy. */
const transcriptOf = (msgs: { sender: string; text: string }[]) =>
  msgs
    .filter((m) => m.text?.trim())
    .map((m) => `**${m.sender === 'user' ? 'You' : 'Sakhi'}:** ${m.text.trim()}`)
    .join('\n\n');

/**
 * Tabs that own the whole canvas.
 *
 * Everything else is prose and stays inside the centred measure. These render
 * their own header band and scrolling body, so the content column's padding,
 * width cap and bottom-alignment all work against them.
 */
/** The bar's destinations, in the order they are read. */
const NAV_TABS = [
  { id: 'Chat', label: 'Chat' },
  { id: 'Agents', label: 'Agents' },
  { id: 'Calendar', label: 'Calendar' },
  { id: 'Remote', label: 'Mobile' },
];

const FULL_BLEED_TABS = new Set([
  'Planner', 'Projects', 'Calendar', 'Chat', 'Books', 'Library', 'Remote',
  'Memory', 'Agents', 'Automations', 'Integrations', 'Devices', 'Logs',
]);

/* ─── SYSTEM PROCESSES BREAKDOWN DATA ────────────────────────────── */
const SYSTEM_PROCESSES: Record<string, { name: string; usage: string; color: string }[]> = {
  cpu: [
    { name: 'Vite Dev Server', usage: '11.2%', color: '#F5F5F5' },
    { name: 'Electron Main Engine', usage: '6.4%', color: '#E7E7E7' },
    { name: 'Kokoro TTS Inference', usage: '4.1%', color: '#9B9B9B' },
    { name: 'System Idle', usage: '78.3%', color: '#666666' },
  ],
  gpu: [
    { name: 'Gemini 2.5 Pro Inference', usage: '8.5%', color: '#E7E7E7' },
    { name: 'Ferrofluid WebGL Canvas', usage: '3.1%', color: '#F5F5F5' },
    { name: 'NVENC Video Pipeline', usage: '0.4%', color: '#9B9B9B' },
  ],
  ram: [
    { name: 'Node.js Worker Runtime', usage: '1.4 GB', color: '#E7E7E7' },
    { name: 'Electron App Renderer', usage: '820 MB', color: '#B4B4B4' },
    { name: 'OS System Services', usage: '4.1 GB', color: '#666666' },
  ],
  disk: [
    { name: 'Sakhi Workspace', usage: '12.4 GB', color: '#E7E7E7' },
    { name: 'Local Model Weights', usage: '8.2 GB', color: '#9B9B9B' },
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
    <div className="nav-section-wrapper memory-view">
      <div className="section-header-block">
        <div className="section-header-title">
          <h2>Memory</h2>
          <p>Find saved preferences, project details and conversation history.</p>
        </div>
        <div className="section-header-actions">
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
            aria-label="Search memories"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="filter-pills-row">
          {['All', 'Conversations', 'Preferences', 'Project', 'General', 'Learned'].map((f) => (
            <button
              key={f}
              className={`filter-pill ${filter === f ? 'active' : ''}`}
              aria-pressed={filter === f}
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
              <Brain size={15} style={{ color: 'var(--accent-blue, #A5A5A5)' }} /> Stored Chat Logs (Structured Bullet Points)
            </span>
            <span className="calendar-date-badge">#Conversations</span>
          </div>
          <ul style={{ listStyleType: 'disc', paddingLeft: '20px', marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {messages.map((m) => (
              <li key={m.id} style={{ fontSize: '13px', lineHeight: '1.5', color: 'var(--text-primary)' }}>
                <strong style={{ color: m.sender === 'user' ? 'var(--text-primary)' : 'var(--accent-blue, #A5A5A5)' }}>
                  [{m.timestamp}] {m.sender === 'user' ? 'User' : 'Sakhi'}:
                </strong>{' '}
                {m.text}
              </li>
            ))}
          </ul>
        </div>
      )}

      {filteredMemories.length === 0 && filter !== 'Conversations' && <p className="memory-empty">No memories found. Try another search or add a memory.</p>}
      <div className="memory-grid">
        {filteredMemories.map((m: any) => (
          <div key={m.id} className="feature-glass-card" style={{ position: 'relative' }}>
            <div className="card-top-row">
              <span className="card-title-text">
                <Brain size={15} style={{ color: 'var(--accent-blue, #A5A5A5)' }} /> {m.title}
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span className="calendar-date-badge">#{m.tag}</span>
                <button
                  onClick={() => handleDeleteMemory(m.id)}
                  title="Delete memory"
                  className="memory-delete"
                  aria-label={`Delete memory: ${m.title}`}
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
    color: '#E7E7E7',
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
    color: '#A6A6A6',
    models: [
      { id: 'Claude 3.5 Sonnet', desc: 'Industry-leading code generation & complex analytical writing', badge: 'Best Coding' },
      { id: 'Claude 3.5 Haiku', desc: 'Blazing fast responses for rapid conversation flow', badge: 'Ultra Fast' },
      { id: 'Claude 3.0 Opus', desc: 'Deep creative reasoning & high-context comprehension', badge: 'Deep Reasoning' },
    ],
  },
  {
    category: 'OpenAI',
    icon: Zap,
    color: '#E7E7E7',
    models: [
      { id: 'GPT-4o', desc: 'Omni multimodal intelligence for code, math & general tasks', badge: 'Omni' },
      { id: 'GPT-4o-mini', desc: 'Fast, lightweight GPT model for daily tasks', badge: 'Mini' },
      { id: 'o3-mini', desc: 'Specialized reasoning model for STEM, math & logic puzzles', badge: 'Reasoning' },
    ],
  },
  {
    category: 'OpenRouter & DeepSeek',
    icon: Globe,
    color: '#7B7B7B',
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
export const getDynamicGreeting = (nickname = 'Surya'): string => {
  const now = new Date();
  const hour = now.getHours();
  const dateStr = now.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });

  let options: string[] = [];
  if (hour >= 5 && hour < 12) {
    options = [
      `Good morning, **${nickname}**! What's on your mind today? (${dateStr})`,
      `Morning, **${nickname}**! Ready to code and tackle new ideas today?`,
      `Good morning, **${nickname}**! How can I assist your workspace today?`,
      `Hello **${nickname}**! Hope your morning is going great. What shall we build?`,
    ];
  } else if (hour >= 12 && hour < 17) {
    options = [
      `Good afternoon, **${nickname}**! What's on your mind today? (${dateStr})`,
      `Hello **${nickname}**! What would you like to create or automate today?`,
      `Good afternoon, **${nickname}**! Ready to continue working on your features?`,
      `Hey **${nickname}**! How can I assist you this afternoon?`,
    ];
  } else if (hour >= 17 && hour < 22) {
    options = [
      `Good evening, **${nickname}**! What's on your mind tonight? (${dateStr})`,
      `Hello **${nickname}**! How can I help with your projects this evening?`,
      `Good evening, **${nickname}**! Ready to refine code or test automated tasks?`,
      `Hey **${nickname}**! Let's build something extraordinary tonight.`,
    ];
  } else {
    options = [
      `Working late, **${nickname}**? What's on your mind tonight? (${dateStr})`,
      `Late night coding, **${nickname}**! How can I assist your workspace?`,
      `Hello **${nickname}**! What would you like to build tonight?`,
      `Night shift session, **${nickname}**! Ready to tackle your next feature?`,
    ];
  }

  const idx = Math.floor(Math.random() * options.length);
  return options[idx];
};

/* Short by design: a long greeting delays the question the user came to ask. */
const WAKE_REPLIES = wakeReplies;

const pick = (list: string[]) => list[Math.floor(Math.random() * list.length)];

/**
 * What Sakhi says the moment she is asked to do something, the way a person
 * would — "Just a minute, boss, I'm reading the screen" — so a spoken
 * request is never met with silence while it is worked on. Questions and
 * chat get no preface: their answer is the reply.
 */
function acknowledgementFor(text: string): string | null {
  const t = text.toLowerCase().trim();
  if (/\bscreen\b/.test(t) && /\b(read|see|look|what|tell|check|show)\b/.test(t)) {
    return pick(["Just a minute, boss, I'm reading the screen.", "Give me a second, boss, I'm looking at your screen."]);
  }
  if (/\b(document|pdf|docx|notes|report|slides|presentation|spreadsheet|write[\s-]?up)\b/.test(t) && /\b(make|create|write|turn|put|draft|prepare|generate|save)\b/.test(t)) {
    return pick(["Sure, boss, I'll put that together.", "On it, boss, I'll write that up."]);
  }
  if (/^(?:please\s+|can you\s+|could you\s+)?(?:research|look up|look into|search|find out|dig up)\b/.test(t)) {
    return pick(["Give me a moment, boss, I'll look into it.", "Sure, boss, let me find out."]);
  }
  if (/^(?:please\s+|can you\s+|could you\s+)?(?:open|launch|start|play|pause|resume|close|minimi[sz]e|maximi[sz]e|turn|set|mute|unmute|skip|next|send|type|write|make|create|remind|schedule|add|organi[sz]e|move|copy|delete|book|order|download|install)\b/.test(t)) {
    return pick(['On it, boss.', 'Sure, boss.', 'Right away, boss.', 'Okay boss, give me a second.']);
  }
  return null;
}

/** "Open my library", "show the library", "where are my documents". */
const OPEN_LIBRARY = /\b(?:open|show|go\s+to|take\s+me\s+to)\b.{0,15}\blibrary\b|\bwhere\s+(?:are|is)\s+(?:my|the)\s+(?:documents?|pdfs?|files\s+you\s+made)\b/i;

/* ─── MAIN APP ─────────────────────────────────────────────────────── */
/**
 * Said to end the conversation, the way you would to Alexa: "stop", "stop
 * listening", "nothing", "never mind", "that's all", "bye". Handled on the
 * spot — Sakhi stops talking, anything running is cancelled and she stops
 * listening. None of it is a request for the model to think about.
 */
export const STOP_CALL =
  /^(?:(?:ok(?:ay)?|hey\s+sakhi|sakhi|no)[\s,]+)?(?:stop(?:\s+(?:listening|it|that|talking|now|everything|please))*|nothing(?:\s+else)?|no(?:pe)?,?\s*(?:nothing|thanks?|thank\s+you)|never\s*mind|that'?s\s+(?:all|it)|cancel(?:\s+(?:it|that))?|go\s+to\s+sleep|be\s+quiet|quiet|shut\s+up|bye(?:\s+bye)?|good\s*bye|forget\s+(?:it|that)|leave\s+it|thanks?|thank\s+you(?:,?\s+that'?s\s+all)?|i'?m\s+done|exit|dismiss)(?:\s+please)?[\s.!,]*$/i;

/** "Connect my phone", "show me the QR to pair my phone", "add my iPhone". */
const CONNECT_PHONE =
  /\b(?:(?:connect|pair|link|add|hook\s+up|set\s+up)\b.{0,30}\b(?:phone|mobile|android|iphone|cell)|(?:qr|pairing\s+code)\b.{0,40}\b(?:connect|pair|phone|mobile)|(?:phone|mobile)\b.{0,25}\b(?:qr|pairing)|\b(?:show|open|give)\b.{0,15}\bpairing\b)/i;

export const App = () => {
  /* The outline colours chosen in Settings → Appearance. */
  const outline = useOutline();
  const [activeTab, setActiveTabRaw] = useState('Chat');
  const [settingsOpen, setSettingsOpen] = useState(false);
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
    const resolved = resolveTab(name);
    setSettingsOpen(resolved === 'Settings');
    if (resolved === 'Settings') return;
    setActiveTabRaw(resolved);
    setTabSection(TAB_ALIAS_SECTION[name]);
    if (resolved !== 'Settings') setSettingsCategory(undefined);
  }, []);
  /* The account menu deep-links into Settings, so the category it wants has
     to survive the tab change that opens the page. */
  const [settingsCategory, setSettingsCategory] = useState<string | undefined>(undefined);
  const openSettings = useCallback((category?: string) => {
    setSettingsCategory(category);
    setActiveTab('Settings');
  }, [setActiveTab]);
  /* The project a turn belongs to. Null means the global workspace, whose
     memories apply everywhere. */
  const [activeProject, setActiveProject] = useState<Project | null>(null);
  /* A question asked from the Projects page, held until the project it
     belongs to has actually been made active. Sending it inline would run on
     the previous render's `activeProject`, so the turn would be filed against
     the project you just navigated away from — or none at all. */
  const [pendingAsk, setPendingAsk] = useState<string | null>(null);
  /* One task list behind the planner, so the rail, the grid and the strips
     never disagree about what is due — and it is the shared workspace, so the
     Calendar, the chat and the phone see the same tasks at the same times. */
  const workspace = useSharedWorkspace();
  const workspaceMeta = useWorkspaceMeta();
  const plannerTasks = useMemo<TaskItem[]>(
    () => plannerTasksFromWorkspace(workspace, workspaceMeta),
    [workspace?.tasks, workspaceMeta],
  );
  const [plannerSelected, setPlannerSelected] = useState<string | null>(null);
  /* Polled only while the Developer panel is on screen — there is no reason
     to keep sampling CPU for a page nobody is looking at. */
  const [sysInfo, setSysInfo] = useState<SystemInfo | null>(null);
  const [chatInput, setChatInput] = useState('');
  const [composerFocused, setComposerFocused] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [leftSidebarOpen, setLeftSidebarOpen] = useState(true);
  const [isVoiceModeActive, setIsVoiceModeActive] = useState(false);
  /**
   * How the current voice session began. A wake word means the user is in
   * another app and called out — Sakhi answers in the floating overlay over
   * that app, not by filling her own window. The mic button means they are
   * here, in the app.
   */
  const [voiceOrigin, setVoiceOrigin] = useState<'wake' | 'app'>('app');
  useEffect(() => { if (!isVoiceModeActive) setVoiceOrigin('app'); }, [isVoiceModeActive]);
  /**
   * The overlay in typing mode: the user clicked into its chat box, so the call
   * stopped listening but the overlay stays up. Saying "Sakhi" (or Ctrl+Space)
   * puts it back to listening.
   */
  const [widgetTyping, setWidgetTyping] = useState(false);
  /** What the overlay shows as "you" while typing: the last line typed into it. */
  const [widgetAsked, setWidgetAsked] = useState('');
  const [widgetQuestionClosed, setWidgetQuestionClosed] = useState('');
  /** The last thing heard in this call — the call forgets it the moment it closes. */
  const lastHeard = useRef('');
  const [voiceTranscript, setVoiceTranscript] = useState('');
  const [isCalendarOpen, setIsCalendarOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [webSearch, setWebSearch] = useState(false);
  /* The + menu's Create Image switch. Stays on until turned off, so a run of
     pictures does not need re-arming for each one. */
  const [imageMode, setImageMode] = useState<ImageMode | null>(null);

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
  /* Screen recording from the island runs in this page (src/screenRecorder.ts). */
  useEffect(() => installScreenRecorder(), []);
  /* Reserve a draggable title strip for the transparent window controls. */
  useEffect(() => {
    const api = (window as any).sakhi;
    if (!api?.windowControl) return;
    document.documentElement.classList.add('has-titlebar');
    return () => document.documentElement.classList.remove('has-titlebar');
  }, []);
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
  const chatMenuRef = useRef<HTMLDivElement>(null);
  const [chatMenuOpen, setChatMenuOpen] = useState(false);
  const [historyDrawerOpen, setHistoryDrawerOpen] = useState(false);

  /* Time of day, resolved once per render of the home screen. Not state:
     nobody sits on this screen through a boundary, and a timer to catch the
     one who does would repaint the app every minute for a word. */
  const greeting =
    new Date().getHours() < 12 ? 'Good morning'
      : new Date().getHours() < 17 ? 'Good afternoon'
      : 'Good evening';

  const [userProfile, setUserProfile] = useState<UserProfile>(() => {
    try {
      const raw = localStorage.getItem('sakhi.user.profile');
      if (raw) return JSON.parse(raw);
    } catch {}
    return { name: 'Surya', nickname: 'Surya', role: 'Full Stack & AI Engineer', bio: '' };
  });
  const [profileModalOpen, setProfileModalOpen] = useState(false);

  useEffect(() => {
    fetch(`${API_BASE}/api/profile`)
      .then((r) => r.json())
      .then((p) => {
        if (p && (p.name || p.nickname)) {
          setUserProfile((prev) => ({ ...prev, ...p }));
          try {
            localStorage.setItem('sakhi.user.profile', JSON.stringify(p));
          } catch {}
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (chatMenuRef.current && !chatMenuRef.current.contains(e.target as Node)) {
        setChatMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  /* Starts empty. A pre-seeded greeting looked like the assistant had already
     spoken; the chat view shows its own idle state instead. */
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  /** Set after Sakhi speaks a question back; the next dictated phrase is the answer. */
  const awaitingAnswer = useRef(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);

  /* ─── TURN BOOKKEEPING ────────────────────────────────────────────
     `busy` is true from the moment a message is posted until the backend
     emits response.completed. The gap between those two is real network
     latency, so it is tracked separately rather than guessed at. */
  const [isSending, setIsSending] = useState(false);
  const [turnStartedAt, setTurnStartedAt] = useState(0);
  const [conversationId, setConversationId] = useState<string | undefined>();

  /* ── Separate threads ──────────────────────────────────────────────
     The main chat and every project each keep their own conversation. Only
     one is on screen at a time; the others wait in `threadsRef`. A project's
     thread used to be the main chat with a project flag set, so opening a
     project replaced whatever you were chatting about, and "New chat" kept
     writing into the project you had last opened.

     `threadKey` is 'global' for the main chat or a project id. Switching is
     done imperatively (not in an effect) so the thread being left is saved
     with the messages it actually had, before anything clears them. */
  const [threadKey, setThreadKey] = useState<string>('global');
  const threadKeyRef = useRef('global');
  const threadsRef = useRef<Record<string, { messages: ChatMessageItem[]; conversationId?: string }>>({});
  /** Which thread the running turn belongs to, so its reply lands there. */
  const turnThread = useRef('global');
  const liveThread = useRef<{ messages: ChatMessageItem[]; conversationId?: string }>({ messages: [] });
  liveThread.current = { messages, conversationId };

  const switchThread = useCallback((next: string): string | undefined => {
    const prev = threadKeyRef.current;
    if (prev === next) return liveThread.current.conversationId;
    threadsRef.current[prev] = { ...liveThread.current };
    const stored = threadsRef.current[next];
    threadKeyRef.current = next;
    setThreadKey(next);
    setMessages(stored?.messages ?? []);
    setConversationId(stored?.conversationId);
    liveThread.current = { messages: stored?.messages ?? [], conversationId: stored?.conversationId };
    /* A project opened for the first time since launch: bring back its last
       conversation from the local database. */
    if (!stored && next !== 'global') {
      void fetchProjectConversation(next).then((r) => {
        if (threadKeyRef.current !== next || !r.conversationId) return;
        const restored: ChatMessageItem[] = r.messages.map((m) => ({
          id: m.id,
          sender: m.role === 'user' ? 'user' : 'assistant',
          text: m.content,
          timestamp: new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          ...(m.role === 'assistant' && m.model ? { meta: { model: m.model } } : {}),
        }));
        setMessages((cur) => (cur.length ? cur : restored));
        setConversationId((cur) => cur ?? r.conversationId ?? undefined);
      });
    }
    return stored?.conversationId;
  }, []);

  /** Adds a finished reply to the thread its turn was asked in — even if the
      user has since moved to another thread. */
  const appendToTurn = useCallback((m: ChatMessageItem) => {
    const key = turnThread.current;
    if (key === threadKeyRef.current) {
      setMessages((prev) => [...prev, m]);
    } else {
      const t = threadsRef.current[key] ?? { messages: [] };
      threadsRef.current[key] = { ...t, messages: [...t.messages, m] };
    }
  }, []);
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
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => {
    if (!session.conversationId) return;
    if (turnThread.current === threadKeyRef.current) setConversationId(session.conversationId);
    else {
      const t = threadsRef.current[turnThread.current] ?? { messages: [] };
      threadsRef.current[turnThread.current] = { ...t, conversationId: session.conversationId };
    }
  }, [session.conversationId]);

  /* The first event of a turn closes the send gap. */
  useEffect(() => {
    if (session.active && isSending) setIsSending(false);
  }, [session.active, isSending]);

  /* Watchdog: If a network blip or unhandled rejection leaves isSending stuck without an active session, reset it. */
  useEffect(() => {
    if (!isSending) return;
    const timer = setTimeout(() => {
      if (isSending && !session.active) {
        setIsSending(false);
        pendingTurn.current = false;
      }
    }, 10000);
    return () => clearTimeout(timer);
  }, [isSending, session.active]);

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

    appendToTurn({
        id: `a${Date.now()}`,
        sender: 'assistant',
        text:
          text ||
          (session.artifacts.length
            ? (session.artifacts.length === 1 ? `Here is ${session.artifacts[0].name}.` : `Here are ${session.artifacts.length} files.`)
            : failed.length
            ? `I could not finish that — ${failed.map(f => f.title).join(', ')} did not run.`
            : steps.length
              ? `Completed ${steps.length} step${steps.length > 1 ? 's' : ''}, but the model did not generate a reply. Try asking again or switching models.`
              : 'The turn ended without a reply. Check that the selected model is available.'),
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        ...(steps.length ? { steps } : {}),
        meta: {
          model: session.model,
          provider: session.provider,
          duration: session.duration,
          tokens: session.tokens,
        },
        ...(text || session.artifacts.length ? {} : { error: true }),
        ...(session.clarify?.choices.length ? { choices: session.clarify.choices, question: session.clarify.question } : {}),
        ...(session.research ? { research: session.research } : {}),
        ...(session.artifacts.length ? { artifacts: session.artifacts } : {}),
        ...(turnStartedAt ? { timings: stepTimings(session.stages, turnStartedAt, Date.now(), session.respondedAt) } : {}),
        trace: { ...traceFromSession(session, Date.now()), startedAt: session.startedAt ?? turnStartedAt ?? Date.now() },
    });

    /* Sakhi asked something back ("which Chrome profile?"). Say it out loud
       and then listen for the answer, so it can be given the way a person
       would give it — by speaking — as well as by tapping a choice or typing.
       A voice call does both already: it speaks every reply and then listens. */
    if (session.clarify && !wasStopped && !isVoiceModeActive) {
      const question = session.clarify.spoken ?? session.clarify.question;
      void speakNow(question)
        .catch(() => { /* the question is on screen; synthesis failing is not fatal */ })
        .finally(() => {
          awaitingAnswer.current = true;
          if (!dictation.recording) void dictation.start();
        });
    }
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
  const summon = () => {
    setVoiceTranscript('');
    setVoiceOrigin('wake');
    setWidgetTyping(false);
    lastHeard.current = '';
    setIsVoiceModeActive(true);
    void (window as any).sakhi?.showWidget?.();
    /* No spoken hello here. Called by name, the call itself answers ("Yes?")
       if the name was said on its own — and stays quiet when the request
       follows in the same breath ("Hey Sakhi, open YouTube"), instead of
       talking over it. Ctrl+Space or the Voice button: the overlay appearing
       is the answer, and it just listens. */
  };
  const wake = useWakeWord(!isVoiceModeActive, () => summon());
  useEffect(() => {
    (window as any).sakhi?.updateWidget?.({ wakeError: wake.error, wakeListening: wake.listening });
  }, [wake.error, wake.listening]);

  /* Ctrl+Space: the overlay comes up over whatever is on screen, listening —
     also from typing mode. Pressed while listening, it ends the call. */
  const summonRef = useRef(summon);
  summonRef.current = summon;
  const voiceActiveRef = useRef(isVoiceModeActive);
  voiceActiveRef.current = isVoiceModeActive;
  useEffect(() => {
    const off = (window as any).sakhi?.onToggleVoice?.(() => {
      if (voiceActiveRef.current) {
        setWidgetTyping(false);
        setIsVoiceModeActive(false);
      } else {
        summonRef.current();
      }
    });
    return () => { if (typeof off === 'function') off(); };
  }, []);


  /* ─── SENDING ───────────────────────────────────────────────────────
     One path only: POST to the backend and listen. The frontend deliberately
     cannot call a model itself — it has no key handling, no provider logic and
     no fallback that answers on its own. Anything shown below came from an
     event the backend actually emitted.

     This used to fan out to Ollama, Gemini, OpenRouter and OpenAI straight from
     the browser, which meant tool calling could never work (no tool loop lives
     here) and keys sat in localStorage. */

  /* "Show me the QR to connect my phone": the pairing screen, opened here and
     now — no model is needed to decide that, and none should be waited on. */
  const [pairingOpen, setPairingOpen] = useState(false);

  /* Who Sakhi currently takes the person here to be — for the banner, the
     island's wording, and nothing that decides anything. */
  const { status: trust, refresh: refreshTrust } = useTrust();

  const handleSendMessage = async (textOverride?: string, attachmentOverride?: Attachment[], origin?: { voice?: boolean }) => {
    /* How these words arrived. A spoken request carries the id the speech
       route gave its utterance, so the backend can apply Owner-only voice;
       what the voice is worth is decided there, not here. */
    const spoken = origin?.voice ? takeUtterance() : null;
    /* Attachments ride only on a message typed here, never on a spoken or
       programmatic one that happens to be sent while they sit in the box. */
    const attached = attachmentOverride ?? (textOverride === undefined ? attachments : []);
    const typed = (textOverride !== undefined ? textOverride : chatInput).trim();
    const text = typed || (attached.length ? 'Take a look at what I attached.' : '');
    if (!text) return;
    setWidgetQuestionClosed('');

    /* Answered by tapping or typing instead of speaking: stop listening for it. */
    if (awaitingAnswer.current) {
      awaitingAnswer.current = false;
      dictation.stop();
    }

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
        await handlePermission(pending.id, yes, false, spoken ? { via: 'voice', ...spoken } : undefined);
        return;
      }
    }

    if (OPEN_LIBRARY.test(text) && text.length <= 80) {
      if (textOverride === undefined) setChatInput('');
      setActiveTab('Library');
      void (window as any).sakhi?.restore?.();
      return;
    }

    /* A screenshot or a screen recording is one button the shell presses
       itself (electron/main.cjs) — no model, no wait. */
    const shell = (window as any).sakhi;
    const shotAsk = SCREENSHOT_ASK.test(text) && text.length <= 80;
    const recordAsk = RECORD_ASK.test(text) && text.length <= 80 ? (/^\s*(?:please\s+)?(?:stop|end|finish)\b/i.test(text) ? 'stop' : 'start') : null;
    if ((shotAsk && shell?.screenshot) || (recordAsk && shell?.toggleRecording)) {
      if (textOverride === undefined) setChatInput('');
      const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      let reply: string;
      if (shotAsk) {
        const r = await shell.screenshot();
        reply = r?.ok ? 'Done — saved to **Pictures › Screenshots** and copied to your clipboard.' : `I couldn't take it: ${r?.error ?? 'unknown error'}`;
      } else {
        const now = await shell.recordingState?.().catch(() => null);
        if ((recordAsk === 'stop') !== Boolean(now?.recording)) reply = recordAsk === 'stop' ? 'Nothing is being recorded right now.' : 'Already recording — say “stop recording” when you’re done.';
        else {
          const r = await shell.toggleRecording();
          reply = !r?.ok ? `I couldn't ${recordAsk} the recording: ${r?.error ?? 'unknown error'}`
            : r.recording ? 'Recording your screen. Say **stop recording** (or tap the red dot on the island) when you’re done.'
            : 'Stopped — the video is saved in **Videos › Sakhi Recordings**.';
        }
      }
      setMessages(prev => [...prev,
        { id: `u${Date.now()}`, sender: 'user', text, timestamp: stamp },
        { id: `a${Date.now()}`, sender: 'assistant', text: reply, timestamp: stamp }]);
      return;
    }

    if (CONNECT_PHONE.test(text) && text.length <= 120) {
      if (textOverride === undefined) setChatInput('');
      const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setMessages(prev => [
        ...prev,
        { id: `u${Date.now()}`, sender: 'user', text, timestamp: stamp },
        { id: `a${Date.now()}`, sender: 'assistant', text: 'Here’s the code — open the Sakhi app on your phone and tap **Scan the QR code**.', timestamp: stamp },
      ]);
      setPairingOpen(true);
      void (window as any).sakhi?.restore?.();
      return;
    }

    if (busy) return;

    /* Asked inside an open project: it stays there, in that project's
       thread. Asked from anywhere else: it goes to the main chat. */
    const inProject = activeTab === 'Projects' && threadKeyRef.current !== 'global';
    let convoForTurn = conversationId;
    if (!inProject) {
      if (threadKeyRef.current !== 'global') convoForTurn = switchThread('global');
      setActiveTab('Chat');
    }
    turnThread.current = threadKeyRef.current;
    setLeftSidebarOpen(false);

    setMessages(prev => [
      ...prev,
      {
        id: `u${Date.now()}`,
        sender: 'user',
        text: attached.length ? `${text}\n\n📎 ${attached.map((a) => a.name).join(', ')}` : text,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
    ]);
    if (textOverride === undefined) setChatInput('');
    if (attached.length) setAttachments([]);
    const outgoing = attached.length ? `${text}${await describeAttachments(attached)}` : text;

    setTurnStartedAt(Date.now());
    setIsSending(true);
    setForceIdle(false);
    stopped.current = false;
    pendingTurn.current = true;

    /* Reset the session for the new turn.

       The id is whatever we already hold, or nothing — never a locally minted
       `c_<timestamp>`. Inventing one here put a value into state that the
       backend had no row for, and the next turn sent it back as the
       conversation to load history from. The backend settles the id and says
       what it is; until it does, this stays empty. */
    push({
      type: 'conversation.started',
      payload: {
        conversationId: convoForTurn,
        provider: backendProvider(getSelected()),
        model: getSelected()?.id,
      },
    } as any);

    // Only forward a model the user actually picked; otherwise the backend
    // resolves one itself (local runtimes first).
    const picked = getSelected();
    const res = await sendChat({
      attachments: attached.map(({ id, name, path, text, size }) => ({ id, name, path, text, size })),
      message: outgoing,
      conversationId: convoForTurn,
      provider: backendProvider(picked),
      model: picked?.id,
      projectId: turnThread.current !== 'global' ? turnThread.current : undefined,
      deepResearch: webSearch,
      imageMode: imageMode ?? undefined,
      ...(spoken ? { via: 'voice' as const, utteranceId: spoken.utteranceId } : {}),
    });

    /* ── Held for the owner ──────────────────────────────────────────
       The backend did not start this: Sakhi is locked, or the voice could not
       be tied to the owner. It is waiting there under an id. The PIN goes
       into Sakhi's own dialog — never into this chat — and releases exactly
       this request; cancelling drops it. */
    if (res.ok && res.authRequired) {
      const held = res.authRequired;
      pendingTurn.current = false;
      setIsSending(false);
      push({ id: `auth-${Date.now()}`, timestamp: Date.now(), type: 'response.completed', payload: {} });
      const stamp = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      appendToTurn({ id: `h${Date.now()}`, sender: 'assistant', text: held.message, timestamp: stamp() });
      if (spoken) void speakNow(held.message).catch(() => {});
      void (window as any).sakhi?.restore?.();
      const proof = await askPin({
        purpose: `pending:${held.pendingId}`,
        title: held.reason === 'locked' ? 'Sakhi is locked' : 'Verify it\u2019s you',
        detail: held.reason === 'locked' ? 'Enter your PIN to unlock Sakhi and send this.' : 'Enter your PIN to run this request.',
        quote: text,
        confirmLabel: held.reason === 'locked' ? 'Unlock and send' : 'Verify and run',
      });
      if (!proof) {
        void trustApi.cancelPending(held.pendingId).catch(() => {});
        appendToTurn({ id: `h${Date.now()}c`, sender: 'assistant', text: 'Okay — I didn\u2019t run that.', timestamp: stamp() });
        return;
      }
      try { await trustApi.resumePending(held.pendingId, proof, held.reason === 'locked'); }
      catch (e) { appendToTurn({ id: `h${Date.now()}e`, sender: 'assistant', text: (e as Error).message, timestamp: stamp(), error: true }); }
      return;
    }

    if (!res.ok) {
      pendingTurn.current = false;
      setIsSending(false);
      push({
        id: `err-${Date.now()}`,
        timestamp: Date.now(),
        type: 'response.completed',
        payload: {},
      });
      appendToTurn({
        id: `e${Date.now()}`,
        sender: 'assistant',
        text: res.error ?? 'The request could not be sent.',
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        error: true,
      });
      return;
    }

    requestId.current = res.requestId ?? null;
  };

  /* The latest send function, for callbacks created before this render. */
  const handleSendRef = useRef(handleSendMessage);
  handleSendRef.current = handleSendMessage;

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
    onFinal: (said) => {
      /* The answer to a question Sakhi just asked is sent as soon as it is
         heard — waiting for a Send press would make a spoken answer pointless. */
      if (awaitingAnswer.current) {
        awaitingAnswer.current = false;
        dictation.stop();
        void handleSendMessage(said, undefined, { voice: true });
        return;
      }
      setChatInput((prev) => (prev ? `${prev.replace(/\s+$/, '')} ${said}` : said));
    },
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
    if (!settingsOpen) return;
    let alive = true;
    const read = async () => {
      const s = await fetchSystem();
      if (alive) setSysInfo(s);
    };
    void read();
    const t = setInterval(read, 2000);
    return () => { alive = false; clearInterval(t); };
  }, [settingsOpen]);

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

  /* The sentences of the reply being spoken, with their timing — the island
     types them out as they are heard. Kept off React state: the island is
     the only one drawing them. */
  const captions = useRef<{ turn: number; list: SpokenCaption[] }>({ turn: -1, list: [] });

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
    onAnswerPermission: (id, granted) => { void handlePermission(id, granted, false, { via: 'voice', ...takeUtterance() }); },
    wakeReplies: WAKE_REPLIES,
    /* The island's listening bars follow the voice itself — sent straight to
       it, not through React state, so App never re-renders for a meter. */
    onLevel: (level) => { (window as any).sakhi?.updateWidget?.({ level }); },
    onCaption: (c) => {
      const cur = captions.current;
      if (c.turn !== cur.turn) { cur.turn = c.turn; cur.list = []; }
      cur.list[c.n] = c;
      (window as any).sakhi?.updateWidget?.({ say: cur.list.filter(Boolean) });
    },
    onUtterance: async (text) => {
      if (STOP_CALL.test(text.trim())) { await endCallRef.current(); return; }
      const ack = acknowledgementFor(text);
      if (ack) acknowledgeRef.current(ack);
      await handleSendMessage(text, undefined, { voice: true });
    },
    /* Spoken over a running task — "stop", "no, open Notepad instead":
       cancel what is running, then do the new thing. A bare stop just stops. */
    onInterrupt: async (text) => {
      if (STOP_CALL.test(text.trim())) { await endCallRef.current(); return; }
      await handleStop();
      if (/^(?:stop|cancel|wait|hold on|never ?mind|forget (?:it|that)|no|nope)[\s.!]*$/i.test(text.trim())) {
        void speakNow('Stopped.').catch(() => {});
        return;
      }
      /* The cancelled turn has to finish closing before the next one opens,
         or its late "completed" event would end the new turn early. */
      const until = Date.now() + 3000;
      while (busyRef.current && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
      await handleSendRef.current(text, undefined, { voice: true });
    },
  });

  if (call.heard) lastHeard.current = call.heard;
  const finishRef = useRef(call.finishNow);
  finishRef.current = call.finishNow;
  const interruptRef = useRef(call.interrupt);
  interruptRef.current = call.interrupt;
  const acknowledgeRef = useRef(call.acknowledge);
  acknowledgeRef.current = call.acknowledge;
  /* "Stop", "nothing", "bye": quiet now, cancel what is running, stop listening. */
  const endCallRef = useRef(async () => {});
  endCallRef.current = async () => {
    call.end();
    stopSpeaking();
    setWidgetTyping(false);
    setIsVoiceModeActive(false);
    if (busyRef.current) void handleStop();
  };

  /* A new turn starts with no captions; the last answer's words are gone. */
  useEffect(() => {
    if (!session.active) return;
    captions.current = { turn: -1, list: [] };
    (window as any).sakhi?.updateWidget?.({ say: [] });
  }, [session.active]);

  /**
   * Turn other audio down while the user talks to Sakhi, and while she
   * answers — from the moment she is called until the request is sent, again
   * whenever speech is heard, and while her reply plays. Music under a voice
   * is what made "Feel" come out as "field". Released a moment after, so the
   * volume does not pump between words.
   */
  const [awaitingRequest, setAwaitingRequest] = useState(false);
  useEffect(() => { setAwaitingRequest(isVoiceModeActive); }, [isVoiceModeActive]);
  useEffect(() => { if (call.heard) setAwaitingRequest(false); }, [call.heard]);
  const wantDuck = isVoiceModeActive && (awaitingRequest || call.hearing || call.state === 'speaking' || call.state === 'interrupted');
  const ducked = useRef(false);
  useEffect(() => {
    const send = (on: boolean) => {
      if (ducked.current === on) return;
      ducked.current = on;
      void fetch(`${API_BASE}/api/audio/duck`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on }),
      }).catch(() => {});
    };
    if (wantDuck) { send(true); return; }
    const t = window.setTimeout(() => send(false), 700);
    return () => window.clearTimeout(t);
  }, [wantDuck]);
  useEffect(() => () => {
    if (ducked.current) void fetch(`${API_BASE}/api/audio/duck`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"on":false}' }).catch(() => {});
  }, []);

  /**
   * Put the overlay away after ten quiet seconds.
   *
   * "Quiet" means nothing happened: no words heard (even partial ones), no
   * reply streaming, no tool running, nothing waiting for permission. Each of
   * those resets the clock, so she never vanishes mid-task or while being
   * spoken to — only once the user has genuinely stopped. She then goes back
   * to listening for her name alone.
   */
  const IDLE_MS = 10_000;
  const lastActivity = useRef(Date.now());
  const toolsRunning = Object.values(session.tools).some((t) => t.status === 'running');
  useEffect(() => {
    lastActivity.current = Date.now();
    /* Not on live captions: a TV or a song in the room produces those all the
       time, and used to keep a finished call open — and listening — forever. */
  }, [call.state, call.heard, session.response, session.active, toolsRunning, session.permissions.length]);
  useEffect(() => {
    if (!isVoiceModeActive) return;
    const t = window.setInterval(() => {
      const since = Date.now() - lastActivity.current;
      /* Someone mid-sentence holds the call open — but not for ever: speech
         that never turns into a request (a TV, a song) is background. */
      const talking = (call.hearing || Boolean(call.partial)) && since < 25_000;
      const quiet =
        (call.state === 'idle' || call.state === 'listening') &&
        !talking &&
        !session.active &&
        !toolsRunning &&
        !session.permissions.length && !session.clarify;
      if (quiet && since >= IDLE_MS) {
        /* The call ends; the island folds back to its resting pill. */
        setIsVoiceModeActive(false);
      }
    }, 500);
    return () => window.clearInterval(t);
  }, [isVoiceModeActive, call.state, call.partial, call.hearing, session.active, toolsRunning, session.permissions.length, session.clarify]);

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

    /* The island rests at the top of the screen for as long as Sakhi runs —
       a black pill with voice, the logo and chat. The one place it steps
       aside is Sakhi's own full-screen voice view, which would make it a
       second copy of the same call. */
    const inAppCall = isVoiceModeActive && voiceOrigin !== 'wake' && !widgetTyping;
    const apply = () => {
      if (inAppCall && document.hasFocus()) void api.hideWidget?.();
      else void api.showWidget?.();
    };
    apply();
    window.addEventListener('blur', apply);
    window.addEventListener('focus', apply);
    return () => {
      window.removeEventListener('blur', apply);
      window.removeEventListener('focus', apply);
    };
  }, [isVoiceModeActive, voiceOrigin, widgetTyping]);

  /**
   * What Sakhi is doing right now, in a few words, for the island's status:
   * the running step's own message ("Reading your screen", "Opening
   * Spotify"), else the planner's stage, else nothing (the state says it).
   */
  const doing = useMemo(() => {
    const computer = session.computerUse;
    if (session.active && computer && !['COMPLETED', 'FAILED', 'CANCELLED'].includes(computer.state)) return computer.message;
    const running = Object.values(session.tools)
      .filter((t) => t.status === 'running')
      .sort((a, b) => b.startedAt - a.startedAt)[0];
    /* Only steps that say what is being done. How the turn is being set up —
       choosing a model, counting tools, picking who handles it — is not news. */
    const stage = [...session.stages].reverse().find((st) =>
      !['Understanding Request', 'Analyzing Context', 'Selecting Model', 'Preparing Tools', 'Selecting Agent', 'Planning', 'Completed'].includes(st.stage) &&
      !/tools? available|who should handle|breaking this into steps|^on it$/i.test(st.description ?? ''));
    const raw = running?.message || running?.title || (session.active ? stage?.description : '') || '';
    return raw
      .replace(/^[A-Z][\w ]* agent\s+[—-]\s+/, '')
      .replace(/[.…]+$/, '')
      .trim()
      .slice(0, 60);
  }, [session.tools, session.stages, session.active, session.computerUse]);

  useEffect(() => {
    const api = (window as any).sakhi;
    if (!api?.updateWidget) return;
    /* Nothing open: the island rests. */
    const showQuestion = session.clarify && !session.active && session.clarify.question !== widgetQuestionClosed;
    if (!isVoiceModeActive && !widgetTyping && !showQuestion && !session.active && !session.permissions.length && session.securityDecision?.decision !== 'DENY') {
      api.updateWidget({ active: false, mode: 'voice', state: 'idle', level: 0, say: [], partial: '', you: '', sakhi: '', ask: null, approval: null, agent: undefined, isDark: applied === 'dark' });
      return;
    }

    /* Only the overlay's own exchange. The typed chat's last question and
       answer used to show here as if they had just been said. */
    const voice = isVoiceModeActive;
    const you = voice ? call.heard || '' : widgetAsked;
    /* Typing has no call to report on, so the state comes off the session. */
    const typedState = session.permissions.length ? 'waiting_permission'
      : session.securityDecision?.decision === 'DENY' ? 'blocked'
      : session.active && session.computerUse?.state === 'VERIFYING' ? 'verifying'
      : session.active ? (voiceActivity ?? 'thinking') : 'idle';
    api.updateWidget({
      active: true,
      /* The island's chat box opens only for a conversation that is happening
         in the island. A turn typed in the main window shows there as a small
         status pill, not as a second chat panel over the app. */
      mode: voice || !(widgetTyping || widgetAsked) ? 'voice' : 'text',
      state: voice ? call.state : typedState,
      /* The words being spoken right now — the live transcript. */
      partial: voice ? call.partial ?? '' : '',
      you,
      sakhi: you ? session.response || '' : '',
      agent: session.agent && session.agent !== 'planner' ? session.agent : undefined,
      isDark: applied === 'dark',
      doing,
      approval: session.permissions[0] ?? null,
      /* The island says it in words when trust is what is holding things up,
         or when the last action was refused rather than done. */
      trust: trust?.state === 'AUTHENTICATION_REQUIRED' ? 'Verify it’s you — open Sakhi'
        : trust?.state === 'LOCKED' ? 'Locked'
        : session.permissions[0]?.ownerAuth ? 'Needs your PIN'
        : session.securityDecision?.decision === 'DENY' ? session.securityDecision.message
        : trust?.state === 'GUEST_SESSION' && !doing ? 'Guest mode'
        : undefined,
      /* A question back ("which Chrome profile?"): the island asks it with
         its options, side by side. */
      ask: showQuestion && session.clarify
        ? { question: session.clarify.question, choices: session.clarify.choices, upload: session.clarify.upload, fields: session.clarify.fields, setup: session.clarify.setup }
        : null,
    });
  }, [isVoiceModeActive, widgetTyping, widgetAsked, widgetQuestionClosed, call.state, call.partial, call.heard, session.response, session.active, session.permissions, session.securityDecision, session.computerUse?.state, voiceActivity, session.agent, messages, applied, doing, session.clarify, trust?.state]);

  /* The overlay's chat box and close button, forwarded by the main process. */
  useEffect(() => {
    const api = (window as any).sakhi;
    if (!api?.onWidgetChat) return;
    const offChat = api.onWidgetChat((text: string, files?: Omit<Attachment, 'kind'>[]) => {
      lastActivity.current = Date.now();
      setWidgetTyping(true);
      setIsVoiceModeActive(false);
      setWidgetAsked(text);
      void handleSendMessage(text, files?.map(file => ({ ...file, kind: 'file' })));
    });
    /* Clicked into the chat box: stop listening, keep the overlay. The last
       spoken exchange stays on the card until something is typed. */
    const offTyping = api.onWidgetTyping?.(() => {
      setWidgetAsked(lastHeard.current);
      setWidgetTyping(true);
      setIsVoiceModeActive(false);
    });
    const offDismiss = api.onWidgetDismiss?.(() => {
      setWidgetQuestionClosed(session.clarify?.question || '');
      setWidgetTyping(false);
      setIsVoiceModeActive(false);
    });
    /* The island's pause: "I'm done" — send what was said now. Nothing said
       yet means the user is simply stopping, so the call ends. */
    const offFinish = api.onWidgetFinish?.(() => {
      lastActivity.current = Date.now();
      if (!finishRef.current()) {
        setWidgetTyping(false);
        setIsVoiceModeActive(false);
      }
    });
    /* The overlay's Voice button: listen again, from chat mode or idle. */
    const offVoice = api.onWidgetVoice?.(() => {
      lastActivity.current = Date.now();
      if (!voiceActiveRef.current) summonRef.current();
      else setWidgetTyping(false);
    });
    /* The island's stop: like saying "stop" — she goes quiet, anything
       running is cancelled, and she stops listening. */
    const offStop = api.onWidgetStop?.(() => {
      void endCallRef.current();
    });
    return () => { offChat?.(); offTyping?.(); offDismiss?.(); offVoice?.(); offFinish?.(); offStop?.(); };
  });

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

  /* Flush a question queued from the Projects page. Running it from an
     effect means `activeProject` is already the project that was asked
     about, which is the whole point of asking from there. */
  useEffect(() => {
    if (!pendingAsk) return;
    const text = pendingAsk;
    setPendingAsk(null);
    void handleSendMessage(text);
    // handleSendMessage is rebuilt every render; re-running on it would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingAsk, activeProject?.id]);

  const handleStop = async () => {
    if (!pendingTurn.current && !isSending) return;
    stopped.current = true;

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
    await cancelChat(requestId.current ?? undefined);
  };

  /**
   * Answers an approval card. Resolves false when the answer was not taken.
   *
   * A card marked owner-only is approved with the PIN, typed into Sakhi's own
   * dialog; the proof it yields is good for that one card. A spoken "yes" is
   * passed along with the utterance it came from, and the backend decides
   * whether that voice may approve — when it may not, the card stays up.
   */
  const handlePermission = async (
    id: string, granted: boolean, remember: boolean,
    how?: { via: 'voice'; utteranceId?: string; said?: string }
  ): Promise<boolean> => {
    const ask = session.permissions.find((p) => p.id === id);
    let proof: string | undefined;
    if (granted && ask?.ownerAuth && !how) {
      proof = (await askPin({
        purpose: `approval:${id}`, title: 'Approve as the owner', confirmLabel: 'Approve',
        detail: 'This one needs your PIN. It approves this action once, and nothing else.',
        quote: ask.effect ?? ask.reason,
      })) ?? undefined;
      if (!proof) return false;
    }
    const r = await postPermission(id, granted, remember, how ?? { via: 'click', proof });
    if (!r.ok && r.needsOwner) {
      push({ id: `own-${Date.now()}`, timestamp: Date.now(), type: 'notification', payload: { level: 'warn', message: r.error ?? 'That needs the owner.' } } as any);
    }
    return r.ok;
  };

  /* A request released from somewhere other than the composer — the Security
     panel's "Verify and run" — is still a turn in this conversation. */
  useEffect(() => {
    const begin = () => { setTurnStartedAt(Date.now()); setIsSending(true); setForceIdle(false); stopped.current = false; pendingTurn.current = true; };
    const abort = () => { pendingTurn.current = false; setIsSending(false); };
    window.addEventListener('sakhi:turn-starting', begin);
    window.addEventListener('sakhi:turn-aborted', abort);
    return () => { window.removeEventListener('sakhi:turn-starting', begin); window.removeEventListener('sakhi:turn-aborted', abort); };
  }, []);

  const dismissNotice = (id: string) => {
    // Notices live in the reducer, so they are cleared by an event like
    // everything else rather than by mutating state behind its back.
    push({ id: `d${id}`, type: 'notice.dismissed', timestamp: Date.now(), payload: { id } });
  };

  /* ── The composer, built once and placed twice ──────────────────────
     Home's dashboard puts it in the right-hand column under the detail
     panel; every other screen keeps it in the centred column. It is a
     hundred and thirty lines of dictation state, menus and send logic, so
     it is built here as one node rather than written out at both sites and
     left to drift apart. */
  /* The map replaces the whole Home screen while the thread is empty. Once a
     question has been asked the answer is the thing to read, so the greeting
     and the centred composer come back. */
  /* The bell counts things that are actually late, read from the calendar
     store the dashboard and the calendar page both use. A bell that always
     shows a dot is a bell nobody looks at. */
  const alertCount = useMemo(() => {
    try {
      const raw = localStorage.getItem('sakhi.calendar.v2');
      const rows = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(rows)) return 0;
      const d = new Date();
      const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      return rows.filter((r: { date: string; status: string; kind: string }) =>
        r.date < today && r.status !== 'Completed' && r.status !== 'Cancelled'
        && (r.kind === 'Task' || r.kind === 'Deadline')).length;
    } catch {
      return 0;
    }
  }, [activeTab]);

  const composerNode = (
    <div
      className={`composer stagger-3 ${composerFocused ? 'composer--focused' : ''} ${
        dictation.recording ? 'composer--recording' : ''
      }`}
    >
      {/* The travelling border.

          This was a WebGL shader (PulsatingBorder) until the glow came off
          it. Once softness, bloom and smoke were all zero the shader was
          drawing a plain hairline — a full GPU canvas, a ResizeObserver and
          a scroll listener, for something two masked gradients do. ShineBorder
          is that, in CSS, and it runs on the same three hues.

          `glow` is off for the same reason the shader's bloom was: this
          surface wants a line and nothing else. */}
      <ShineBorder
        className="composer-shine"
        shineColor={outline ?? ["#F9A8D4", "#FFFFFF", "#7DD3FC"]}
        style={outline ? undefined : { display: 'none' }}
        borderRadius={32}
        borderWidth={1}
        duration={9}
        glow={false}
      />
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

      {/* The hint row that used to sit here explained the routing —
          which is machinery, not something the person typing needs
          to act on, and it pushed the field down the bar. */}
      <AttachmentChips items={attachments} onRemove={(id) => setAttachments((prev) => prev.filter((a) => a.id !== id))} />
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
          onOpenIntegrations={() => setActiveTab('Integrations')}
          getTranscript={() => transcriptOf(messages)}
          imageMode={imageMode}
          onImageMode={setImageMode}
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
                disabled={!chatInput.trim() && !attachments.length}
                aria-label="Send message"
              >
                <SendHorizontal size={18} strokeWidth={1.5} aria-hidden="true" />
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );

  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem('sakhi.sidebar.collapsed') === 'true';
    } catch {
      return false;
    }
  });
  const [researchPanelOpen, setResearchPanelOpen] = useState(false);
  const [researchData, setResearchData] = useState<ResearchPackage | null>(null);

  /* Opens the dossier for the research package behind a message. A message
     that was not researched has nothing to show, so nothing opens — the old
     panel filled that case with sample data, which read as real. */
  const handleOpenResearchDetail = useCallback((detail: any) => {
    const pkg: ResearchPackage | undefined = detail?.research ?? session.research;
    if (!pkg) return;
    setResearchData(pkg);
    setSidebarCollapsed(true);
    setResearchPanelOpen(true);
  }, [session.research]);

  /** The chat surface, shared by the main chat and each project's workspace. */
  const renderChatView = (bare = false) => (
    <ChatView
      bare={bare}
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
      attachments={attachments}
      onRemoveAttachment={(id) => setAttachments((prev) => prev.filter((a) => a.id !== id))}
      onOpenIntegrations={() => setActiveTab('Integrations')}
      getTranscript={() => transcriptOf(messages)}
      webSearch={webSearch}
      onToggleWebSearch={setWebSearch}
      imageMode={imageMode}
      onImageMode={setImageMode}
      onOpenSettings={() => setActiveTab('Settings')}
      activeProject={threadKey !== 'global' ? activeProject : null}
      /* A contextual thread is filed against the conversation the
         passage was in, and runs on the model the user picked — so
         both have to reach the selection assistant inside ChatView. */
      conversationId={conversationId}
      model={getSelected()?.id}
      provider={backendProvider(getSelected())}
      onOpenResearchDetail={handleOpenResearchDetail}
    />
  );

  const handleSidebarTab = (tabId: string) => {
    if (tabId === 'Chat') {
      /* "New chat" is the main chat. The previous one is already saved in the
         local database turn by turn; a project's thread is left untouched. */
      switchThread('global');
      setMessages([]);
      setConversationId(undefined);
      setChatInput('');
      setAttachments([]);
      stopSpeaking();
      setActiveTab('Chat');
      setLeftSidebarOpen(false);
    } else {
      setActiveTab(tabId);
    }
  };

  return (
    <div className={`app-shell ${mounted ? 'app-mounted' : ''}`}>
      {/* One column of chrome and nothing above the content. The nav carries
          what the top bar used to: brand, destinations, theme, notifications,
          settings and sign-out. */}
      <div className="app-titlebar" aria-hidden="true" />
      <WindowControls />
      <div className="app-columns">
        <SideNav
          tabs={NAV_TABS}
          activeTab={settingsOpen ? 'Settings' : activeTab}
          onTab={handleSidebarTab}
          theme={applied}
          onToggleTheme={toggleTheme}
          onOpenSettings={openSettings}
          collapsed={sidebarCollapsed}
          onToggleCollapse={setSidebarCollapsed}
          profile={userProfile}
          onOpenProfile={() => setProfileModalOpen(true)}
          profileOpen={profileModalOpen}
        />

        <main className="app-main-panel">
          <div className="panel" style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {/* The panel header — the model picker and the chat menu — belongs
              to the pages that chat. Device, remote and other section pages
              carry their own headers and had these two buttons floating over
              them for no reason. */}
          {(activeTab === 'Chat' || activeTab === 'Projects') && (
            <div className="panel-head">
              {/* Section pages write their own heading, and a fuller one — the
                  panel would otherwise stack "Agents" above "AI Agents". */}
              {/* The dashboard says the brand in the top bar and greets you
                  in 50px type immediately below; a third "Sakhi" between the
                  two was the same word three times in 90 pixels. */}
              {/* AI Chat heading removed per user request */}
              <div className="panel-head-actions" ref={modelRef}>
                <ModelSelector
                  onChange={(m) => {
                    setSelectedModel(m.name);
                    // Picking a local model implies offline; a cloud model implies online.
                    setIsOfflineMode(m.provider === 'local');
                  }}
                />
                <div className="chat-menu-wrap" ref={chatMenuRef} style={{ position: 'relative' }}>
                  <button
                    type="button"
                    className="icon-btn icon-btn--40"
                    onClick={() => setChatMenuOpen(o => !o)}
                    aria-label="Chat options"
                    data-label="Options"
                  >
                    <MoreVertical size={20} strokeWidth={1.5} aria-hidden="true" />
                  </button>

                  {/* Its own class, not `.profile-menu` with inline patches.

                        That class is written for the sidebar foot: bottom-
                        anchored, `left: 0; right: 0; width: 100%`. Overriding
                        only `right` and `top` inline left `left: 0` in force,
                        so the 220px box grew rightwards from the wrap and ran
                        off the panel — which clips. And setting `top` without
                        clearing `bottom` squeezed the menu between both edges:
                        it measured 220x16, which is the empty sliver that
                      showed under the button. */}
                  {chatMenuOpen && (
                    <div className="chat-menu-pop" role="menu">

                      <button
                        type="button"
                        className="profile-menu-item jelly-item"
                        onClick={() => {
                          /* The chat being left is already in the local
                             database — every turn is written as it happens. */
                          setChatMenuOpen(false);
                          switchThread('global');
                          setMessages([]);
                          setConversationId(undefined);
                          setChatInput('');
                        }}
                      >
                        <Plus size={16} strokeWidth={1.5} aria-hidden="true" />
                        <span>New chat</span>
                      </button>

                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

        {/* Content column */}
        {/* The section views are workspaces, not prose: they carry their own
            header, their own scrolling band and their own padding, so they opt
            out of the centred 940px measure the chat column uses. Leaving them
            inside it was what squeezed the Books grid into a column narrower
            than one book card. */}
        <div key={activeTab} data-workspace={activeTab} className={`content-col ${(FULL_BLEED_TABS.has(activeTab) || (activeTab === 'Chat' && researchPanelOpen)) ? 'content-col--full' : ''}`}>
          {activeTab === 'Planner' ? (
            <PlannerView
              tasks={plannerTasks}
              selectedId={plannerSelected}
              onSelect={setPlannerSelected}
              onEdit={(id, patch) => { void editPlannerTask(workspace, id, patch).catch(() => {}); }}
              onToggle={(id) => {
                const t = plannerTasks.find((x) => x.id === id);
                if (t) void editPlannerTask(workspace, id, { status: t.status === 'Completed' ? 'In Progress' : 'Completed' }).catch(() => {});
              }}
              userName={userProfile.nickname || userProfile.name}
              onAdd={(title, dueISO) => { void addPlannerTask(workspace, title, dueISO).catch(() => {}); }}
            />
          ) : activeTab === 'Projects' ? (
            <ProjectsView
              activeId={activeProject?.id}
              /* The open project's workspace: its own chat thread, beside its
                 memory and brief. The main chat is untouched by anything here. */
              openProject={activeProject && threadKey === activeProject.id ? activeProject : null}
              chat={renderChatView(true)}
              onOpen={(p) => {
                setActiveProject(p);
                switchThread(p ? p.id : 'global');
              }}
              /* Asking from a project card starts a fresh thread inside that
                 project, so the answer is scoped to its brief and memory
                 rather than continuing whatever was on screen before. */
              onAsk={(p, prompt) => {
                setActiveProject(p);
                switchThread(p.id);
                setChatInput('');
                setPendingAsk(prompt);
              }}
            />
          ) : activeTab === 'Books' ? (
            <SearchView
              offlineMode={isOfflineMode}
              onAskAI={(prompt) => {
                setChatInput(prompt);
                setActiveTab('Chat');
                handleSendMessage(prompt);
              }}
            />
          ) : activeTab === 'Library' ? (
            <LibraryView />
          ) : activeTab === 'Remote' ? (
            <RemoteView />
          ) : activeTab === 'Chat' ? (
            <div className={`chat-split-container ${researchPanelOpen ? 'has-research-panel' : ''}`}>
              <div className="chat-split-left">
                {renderChatView()}
              </div>
              {researchPanelOpen && (
                <div className="chat-split-right">
                  {researchData && (
                    <ResearchDossier pkg={researchData} onClose={() => setResearchPanelOpen(false)} />
                  )}
                </div>
              )}
            </div>
          ) : activeTab === 'Calendar' ? (
            <CalendarView initialView={tabSection as CalendarViewMode | undefined} />
          ) : activeTab === 'Memory' ? (
            <MemorySectionView messages={messages} />
          ) : activeTab === 'Agents' && tabSection === 'tools' ? (
            <AgentsSectionView initialSection="tools" />
          ) : activeTab === 'Agents' ? (
            <AgentsView
              onOpenLogs={() => setActiveTab('Logs')}
              onTry={(name, prompt) => {
                /* Straight into a chat addressed to the agent, cursor after
                   its name, ready for the request — or with a suggested
                   request already filled in. */
                setActiveTab('Chat');
                setChatInput(prompt ?? `@${name} `);
                requestAnimationFrame(() => textareaRef.current?.focus());
              }}
            />
          ) : activeTab === 'Devices' ? (
            /* Sakhi Connect lives here: the phones paired to this workspace,
               what each may do to this computer, and what they have done. */
            <DevicesView />
          ) : activeTab === 'Logs' ? (
            /* The security gateway's record of what the agents tried. Reached
               from the profile panel; local to this device. */
            <SecurityLogView />
          ) : activeTab === 'Integrations' ? (
            <IntegrationsSectionView />
          ) : activeTab === 'Automations' ? (
            <AutomationsSectionView />
          ) : (
            <>
              {/* The greeting is a *welcome*, so it belongs to an empty thread
                  only. 'Home' and 'Chat' both land in this branch, so switching
                  tabs never dismissed it: the answer appended underneath and the
                  screen ended up showing a greeting and a reply at once. */}
              {messages.length === 0 && (
                <div className="content-hero stagger-1">
                  <h1 className="greeting-line-1">
                    {/* Read off the clock. This said "Good afternoon" at
                        every hour of the day, including 3am. */}
                    <span className="g-light">{greeting},</span>{' '}
                    <span className="g-bold">{userProfile.nickname || userProfile.name}</span>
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

              {composerNode}

            </>
          )}
          </div>
        </div>
      </main>

      </div>

      {/* Settings Modal View */}
      {settingsOpen && (
        <SettingsView
          onClose={() => setSettingsOpen(false)}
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
          initialCategory={settingsCategory}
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
                  <HardDrive size={16} color="#A6A6A6" />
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
      {/* The one place a PIN is typed: Sakhi's own dialog, never the chat box. */}
      <PinHost />
      {/* Guest Voice Mode or a lock is never a hidden state. */}
      <TrustBanner status={trust} refresh={() => void refreshTrust()} />
      {/* Voice AI Agent Full Overlay Screen (Triggered by wake words "Hey Feter", "Sakhi" or mic button) */}
      <VoiceAgentOverlay
        isOpen={isVoiceModeActive && voiceOrigin !== 'wake'}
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
          who: m.sender === 'user' ? ('you' as const) : ('sakhi' as const),
          text: m.text,
          live: m.sender === 'assistant' && busy && m.id === messages[messages.length - 1]?.id,
        }))}
      />

      {pairingOpen ? <SakhiConnect onClose={() => setPairingOpen(false)} /> : null}

      <ProfileModal
        isOpen={profileModalOpen}
        onClose={() => setProfileModalOpen(false)}
        initialProfile={userProfile}
        onSave={(updated) => {
          setUserProfile(updated);
          try {
            localStorage.setItem('sakhi.user.profile', JSON.stringify(updated));
          } catch {}
        }}
      />

    </div>
  );
};
