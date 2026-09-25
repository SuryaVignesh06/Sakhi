import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, CalendarDays, Check, ChevronLeft, ChevronRight, Clock, Grid2X2,
  MapPin, Plus, Search, Sparkles, Target, Trash2, X,
} from 'lucide-react';

import JellyRadio from './components/ui/JellyRadio';
import './CalendarView.css';
import SpringCheck from './components/reactbits/SpringCheck';

/* ─── MODEL ───────────────────────────────────────────────────────────
   Everything on this page is one record type. A task is an item whose
   `kind` is Task — not a separate list living on a separate page — which
   is what lets a due task sit in the same grid slot as the meeting it is
   competing with. */

export type Kind = 'Task' | 'Event' | 'Meeting' | 'Reminder' | 'Deadline';
export type Priority = 'Urgent' | 'High' | 'Medium' | 'Low';
export type Status = 'Upcoming' | 'In Progress' | 'Completed' | 'Cancelled';
export type ViewMode = 'Day' | 'Week' | 'Month' | 'Year' | 'Agenda';

export interface Subtask {
  id: string;
  title: string;
  done: boolean;
}

export interface CalItem {
  id: string;
  title: string;
  /** Local calendar date, `YYYY-MM-DD`. */
  date: string;
  /** Minutes from midnight. Ignored when `allDay`. */
  start: number;
  /** Minutes. */
  duration: number;
  allDay: boolean;
  kind: Kind;
  category: string;
  priority: Priority;
  status: Status;
  location?: string;
  notes?: string;
  subtasks: Subtask[];
}

export interface CategoryDef {
  id: string;
  label: string;
  edge: string;
  tint: string;
}

const CATEGORIES: CategoryDef[] = [
  { id: 'coding',   label: 'Coding',     edge: '#888888', tint: 'rgba(136, 136, 136, 0.16)' },
  { id: 'study',    label: 'Study',      edge: '#828282', tint: 'rgba(130, 130, 130, 0.16)' },
  { id: 'meetings', label: 'Meetings',   edge: '#ADADAD', tint: 'rgba(173, 173, 173, 0.15)' },
  { id: 'personal', label: 'Personal',   edge: '#A2A2A2', tint: 'rgba(162, 162, 162, 0.15)' },
  { id: 'health',   label: 'Health',     edge: '#8E8E8E', tint: 'rgba(142, 142, 142, 0.15)' },
  { id: 'admin',    label: 'Admin',      edge: '#A5A5A5', tint: 'rgba(165, 165, 165, 0.15)' },
];

const catOf = (id: string) => CATEGORIES.find(c => c.id === id) ?? CATEGORIES[CATEGORIES.length - 1];

const VIEWS: ViewMode[] = ['Day', 'Week', 'Month', 'Year', 'Agenda'];
const KINDS: Kind[] = ['Task', 'Event', 'Meeting', 'Reminder', 'Deadline'];
const PRIORITIES: Priority[] = ['Urgent', 'High', 'Medium', 'Low'];

const DAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAY_UPPER = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/* The grid renders the whole day so nothing can be scheduled off-canvas;
   it just opens scrolled to the working hours. */
const HOUR_H = 62;
const OPEN_AT_HOUR = 8;

const STORE_KEY = 'sakhi.calendar.v2';

/* ─── DATE HELPERS ────────────────────────────────────────────────── */

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromISO = (s: string) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const addDays = (d: Date, n: number) => {
  const c = new Date(d);
  c.setDate(c.getDate() + n);
  return c;
};
const addMonths = (d: Date, n: number) => {
  const c = new Date(d.getFullYear(), d.getMonth() + n, 1);
  /* Clamp so 31 Jan + 1 month is the last of February, not the 3rd of March. */
  const last = new Date(c.getFullYear(), c.getMonth() + 1, 0).getDate();
  c.setDate(Math.min(d.getDate(), last));
  return c;
};
/** Monday-first, matching the day bar. */
const startOfWeek = (d: Date) => addDays(d, -((d.getDay() + 6) % 7));
const sameDay = (a: Date, b: Date) => iso(a) === iso(b);

/** ISO-8601 week number — the figure the "Week 34" pill shows. */
function isoWeek(date: Date): number {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 3);
  const firstThu = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  firstThu.setUTCDate(firstThu.getUTCDate() - ((firstThu.getUTCDay() + 6) % 7) + 3);
  return 1 + Math.round((d.getTime() - firstThu.getTime()) / (7 * 864e5));
}

const getTimezoneLabel = () => {
  const offset = -new Date().getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const hours = Math.floor(Math.abs(offset) / 60);
  const mins = Math.abs(offset) % 60;
  return `GMT${sign}${hours}${mins ? `:${pad(mins)}` : ''}`;
};

const gutterHourLabel = (h: number) => {
  if (h === 0) return '12 am';
  if (h < 12) return `${h} am`;
  if (h === 12) return '12 pm';
  return `${h - 12} pm`;
};

const clockRangeLabel = (startMins: number, durationMins: number) => {
  const endMins = startMins + durationMins;
  const formatTime = (m: number) => {
    const h24 = Math.floor(m / 60) % 24;
    const mins = m % 60;
    const h = h24 % 12 === 0 ? 12 : h24 % 12;
    return mins === 0 ? `${h}` : `${h}:${pad(mins)}`;
  };
  return `${formatTime(startMins)} - ${formatTime(endMins)}`;
};

const hhmm = (mins: number) => {
  const h24 = Math.floor(mins / 60) % 24;
  const m = mins % 60;
  return `${pad(h24)}:${pad(m)}`;
};

const clockLabel = (mins: number) => {
  const h24 = Math.floor(mins / 60) % 24;
  const m = mins % 60;
  const ampm = h24 >= 12 ? 'PM' : 'AM';
  const h = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h}:${pad(m)} ${ampm}`;
};

const hoursLabel = (mins: number) => `${Math.floor(mins / 60)}h${pad(mins % 60)}`;

/* ─── SEED ────────────────────────────────────────────────────────────
   Anchored to the running week rather than to a fixed month, so the page
   is never a museum of somebody else's January. */

function seed(): CalItem[] {
  const mon = startOfWeek(new Date());
  const on = (offset: number) => iso(addDays(mon, offset));
  const base = { allDay: false, status: 'Upcoming' as Status, subtasks: [] as Subtask[] };

  return [
    { ...base, id: 's1', title: 'Morning standup', date: on(0), start: 9 * 60 + 30, duration: 30, kind: 'Meeting', category: 'meetings', priority: 'Medium' },
    { ...base, id: 's2', title: 'Ship calendar rewrite', date: on(0), start: 11 * 60, duration: 150, kind: 'Task', category: 'coding', priority: 'Urgent', notes: 'Week / month / year views, then the task drawer.' ,
      subtasks: [
        { id: 's2a', title: 'Week grid with overlap layout', done: true },
        { id: 's2b', title: 'Month + year views', done: false },
      ] },
    { ...base, id: 's3', title: 'Product design course', date: on(1), start: 9 * 60 + 30, duration: 150, kind: 'Event', category: 'study', priority: 'Low' },
    { ...base, id: 's4', title: 'Conversational interview', date: on(1), start: 12 * 60 + 30, duration: 90, kind: 'Meeting', category: 'personal', priority: 'Medium', location: 'Room 2' },
    { ...base, id: 's5', title: 'Usability testing', date: on(3), start: 9 * 60, duration: 120, kind: 'Meeting', category: 'study', priority: 'High', location: 'Lab' },
    { ...base, id: 's6', title: 'App design review', date: on(2), start: 13 * 60, duration: 150, kind: 'Event', category: 'meetings', priority: 'Medium' },
    { ...base, id: 's7', title: 'Frontend development', date: on(4), start: 10 * 60, duration: 180, kind: 'Task', category: 'coding', priority: 'High' },
    { ...base, id: 's8', title: 'Pay the internet bill', date: on(2), start: 0, duration: 30, kind: 'Reminder', category: 'admin', priority: 'Low', allDay: true },
    { ...base, id: 's9', title: 'Gym — legs', date: on(5), start: 8 * 60, duration: 60, kind: 'Event', category: 'health', priority: 'Low' },
    { ...base, id: 's10', title: 'Submit the report', date: on(4), start: 17 * 60, duration: 30, kind: 'Deadline', category: 'admin', priority: 'Urgent' },
  ];
}

function load(): CalItem[] {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return seed();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length) {
      return parsed.map((p: CalItem) => ({ ...p, subtasks: p.subtasks ?? [] }));
    }
  } catch { /* fall through to the seed */ }
  return seed();
}

/* ─── OVERLAP LAYOUT ──────────────────────────────────────────────────
   Events that share a slot split the column between them. Without this,
   two 10:00 meetings sit exactly on top of each other and the second one
   is invisible. */

interface Placed { item: CalItem; col: number; cols: number }

function layoutDay(items: CalItem[]): Placed[] {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.duration - a.duration);
  const out: Placed[] = [];
  let cluster: CalItem[] = [];
  let clusterEnd = -1;

  const flush = () => {
    const colEnd: number[] = [];
    const placed = cluster.map(it => {
      let c = colEnd.findIndex(end => end <= it.start);
      if (c === -1) c = colEnd.length;
      colEnd[c] = it.start + Math.max(it.duration, 20);
      return { item: it, col: c };
    });
    placed.forEach(p => out.push({ ...p, cols: colEnd.length }));
    cluster = [];
    clusterEnd = -1;
  };

  for (const it of sorted) {
    if (cluster.length && it.start >= clusterEnd) flush();
    cluster.push(it);
    clusterEnd = Math.max(clusterEnd, it.start + Math.max(it.duration, 20));
  }
  if (cluster.length) flush();
  return out;
}

/* ─── MINI MONTH (sidebar) ────────────────────────────────────────── */

function MiniMonth({
  anchor, selected, itemsByDate, onPick,
}: {
  anchor: Date;
  selected: Date;
  itemsByDate: Map<string, CalItem[]>;
  onPick: (d: Date) => void;
}) {
  const [cursor, setCursor] = useState(() => new Date(anchor.getFullYear(), anchor.getMonth(), 1));

  /* Follow the main view when it moves to another month, so the two halves
     of the page never describe different times. */
  useEffect(() => {
    setCursor(new Date(anchor.getFullYear(), anchor.getMonth(), 1));
  }, [anchor.getFullYear(), anchor.getMonth()]);

  const today = new Date();
  const gridStart = startOfWeek(cursor);
  const cells = Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));
  /* Six rows only when the month actually needs them. */
  const rows = cells[35] && cells[35].getMonth() === cursor.getMonth() ? 6 : 5;

  return (
    <section className="cal-panel cal-mini">
      <header className="cal-mini-head">
        <h3>{MONTHS[cursor.getMonth()]} {cursor.getFullYear()}</h3>
        <div className="cal-mini-nav">
          <button onClick={() => setCursor(c => addMonths(c, -1))} aria-label="Previous month">
            <ChevronLeft size={16} strokeWidth={2} />
          </button>
          <button onClick={() => setCursor(c => addMonths(c, 1))} aria-label="Next month">
            <ChevronRight size={16} strokeWidth={2} />
          </button>
        </div>
      </header>

      <div className="cal-mini-grid" role="grid">
        {DAY_SHORT.map(d => <span key={d} className="cal-mini-dow">{d}</span>)}
        {cells.slice(0, rows * 7).map(d => {
          const key = iso(d);
          const dayItems = itemsByDate.get(key) ?? [];
          const out = d.getMonth() !== cursor.getMonth();
          return (
            <button
              key={key}
              className={[
                'cal-mini-day',
                out ? 'is-out' : '',
                sameDay(d, selected) ? 'is-sel' : '',
                sameDay(d, today) ? 'is-today' : '',
              ].join(' ')}
              onClick={() => onPick(d)}
              aria-current={sameDay(d, today) ? 'date' : undefined}
            >
              {d.getDate()}
              {dayItems.length > 0 && (
                <span className="cal-mini-dots">
                  {dayItems.slice(0, 3).map(it => (
                    <i key={it.id} style={{ background: catOf(it.category).edge }} />
                  ))}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}

/* ─── COMPONENT ───────────────────────────────────────────────────── */

export default function CalendarView({ initialView }: { initialView?: ViewMode } = {}) {
  const [items, setItems] = useState<CalItem[]>(load);
  const [view, setView] = useState<ViewMode>(initialView ?? 'Week');
  const [anchor, setAnchor] = useState<Date>(() => new Date());
  const [query, setQuery] = useState('');
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<CalItem | null>(null);
  const [isNew, setIsNew] = useState(false);
  /* The month cell the user asked to see in full, if any.
     "+2 more" used to jump to Day view, which answered "show me this day" by
     taking away the other thirty — the cell expands in place instead. */
  const [expandedDay, setExpandedDay] = useState<string | null>(null);

  const [matrixOpen, setMatrixOpen] = useState(false);
  const [quickTask, setQuickTask] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  useEffect(() => { if (initialView) setView(initialView); }, [initialView]);

  useEffect(() => {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(items)); } catch { /* quota — the page still works */ }
  }, [items]);

  /* Minute resolution is all the "now" line needs, and it avoids a 1s timer. */
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);

  const today = new Date();
  const nowMins = now.getHours() * 60 + now.getMinutes();

  /* ── filtering ── */
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter(it => {
      if (hidden.has(it.category)) return false;
      if (!q) return true;
      return `${it.title} ${it.kind} ${it.location ?? ''} ${it.notes ?? ''} ${catOf(it.category).label}`
        .toLowerCase().includes(q);
    });
  }, [items, hidden, query]);

  const byDate = useMemo(() => {
    const m = new Map<string, CalItem[]>();
    for (const it of visible) {
      const list = m.get(it.date);
      if (list) list.push(it);
      else m.set(it.date, [it]);
    }
    for (const list of m.values()) list.sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start);
    return m;
  }, [visible]);

  /* ── the range the header describes and the views draw ── */
  /* An expanded cell belongs to one month grid. Moving off it — a new view,
     a different month — should not leave a stale key behind that reopens a
     cell when the user comes back. */
  useEffect(() => {
    setExpandedDay(null);
  }, [view, anchor.getMonth(), anchor.getFullYear()]);

  const weekStart = useMemo(() => startOfWeek(anchor), [anchor]);
  const weekDays = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)), [weekStart]);
  const gridDays = view === 'Day' ? [anchor] : weekDays;

  const monthCells = useMemo(() => {
    const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
    const start = startOfWeek(first);
    return Array.from({ length: 42 }, (_, i) => addDays(start, i));
  }, [anchor]);

  const rangeItems = useMemo(() => {
    if (view === 'Year') return visible.filter(it => fromISO(it.date).getFullYear() === anchor.getFullYear());
    if (view === 'Month') {
      return visible.filter(it => {
        const d = fromISO(it.date);
        return d.getFullYear() === anchor.getFullYear() && d.getMonth() === anchor.getMonth();
      });
    }
    if (view === 'Day') return byDate.get(iso(anchor)) ?? [];
    const keys = new Set(weekDays.map(iso));
    return visible.filter(it => keys.has(it.date));
  }, [view, visible, byDate, anchor, weekDays]);

  const rangeLabel = useMemo(() => {
    if (view === 'Day') {
      return `${DAY_SHORT[(anchor.getDay() + 6) % 7]}, ${MONTHS[anchor.getMonth()]} ${anchor.getDate()}, ${anchor.getFullYear()}`;
    }
    if (view === 'Month') return `${MONTHS[anchor.getMonth()]} ${anchor.getFullYear()}`;
    if (view === 'Year') return String(anchor.getFullYear());
    const a = weekDays[0];
    const b = weekDays[6];
    return a.getMonth() === b.getMonth()
      ? `${MONTHS[a.getMonth()]} ${a.getDate()} – ${b.getDate()}, ${b.getFullYear()}`
      : `${MONTHS_SHORT[a.getMonth()]} ${a.getDate()} – ${MONTHS_SHORT[b.getMonth()]} ${b.getDate()}, ${b.getFullYear()}`;
  }, [view, anchor, weekDays]);

  /* ── mutation ── */
  const upsert = useCallback((next: CalItem) => {
    setItems(prev => (prev.some(p => p.id === next.id)
      ? prev.map(p => (p.id === next.id ? next : p))
      : [...prev, next]));
  }, []);

  const remove = useCallback((id: string) => {
    setItems(prev => prev.filter(p => p.id !== id));
    setEditing(cur => (cur && cur.id === id ? null : cur));
  }, []);

  const toggleDone = useCallback((id: string) => {
    setItems(prev => prev.map(p => (
      p.id === id ? { ...p, status: p.status === 'Completed' ? 'Upcoming' : 'Completed' } : p
    )));
  }, []);

  const draft = useCallback((date: Date, start: number, kind: Kind = 'Task'): CalItem => ({
    id: `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    title: '',
    date: iso(date),
    start,
    duration: 60,
    allDay: false,
    kind,
    category: 'coding',
    priority: 'Medium',
    status: 'Upcoming',
    subtasks: [],
  }), []);

  const openNew = useCallback((date: Date, start: number, kind: Kind = 'Task') => {
    setEditing(draft(date, start, kind));
    setIsNew(true);
  }, [draft]);

  const openExisting = (it: CalItem) => { setEditing({ ...it }); setIsNew(false); };

  const createHere = () => {
    /* Land on a plausible slot: the next half hour if the selected day is
       today, the start of the working day otherwise. */
    const start = sameDay(anchor, today)
      ? Math.min(23 * 60, Math.ceil(nowMins / 30) * 30)
      : 9 * 60;
    openNew(anchor, start);
  };

  const commit = () => {
    if (!editing) return;
    const title = editing.title.trim();
    upsert({ ...editing, title: title || 'Untitled' });
    setEditing(null);
  };

  const addQuickTask = () => {
    const title = quickTask.trim();
    if (!title) return;
    /* "urgent" is the only word worth parsing here — it is the one people
       actually type, and guessing more would be guessing wrong more often. */
    const urgent = /\burgent\b/i.test(title);
    upsert({
      ...draft(anchor, 9 * 60, 'Task'),
      title: title.replace(/\s*\burgent\b\s*/i, ' ').trim() || title,
      priority: urgent ? 'Urgent' : 'Medium',
      allDay: true,
    });
    setQuickTask('');
  };

  /* ── navigation ── */
  const step = (dir: 1 | -1) => {
    setAnchor(a => {
      if (view === 'Day') return addDays(a, dir);
      if (view === 'Week' || view === 'Agenda') return addDays(a, 7 * dir);
      if (view === 'Month') return addMonths(a, dir);
      return new Date(a.getFullYear() + dir, a.getMonth(), 1);
    });
  };

  /* Open on the working day rather than at midnight. */
  useEffect(() => {
    if (gridRef.current) gridRef.current.scrollTop = OPEN_AT_HOUR * HOUR_H;
  }, [view]);

  /* Shortcuts. Ignored while typing so they cannot hijack a field. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = el?.tagName === 'INPUT' || el?.tagName === 'TEXTAREA' || el?.isContentEditable;

      if (e.key === 'Escape') { setEditing(null); setMatrixOpen(false); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault(); searchRef.current?.focus(); return;
      }
      if (typing || editing) return;

      if (e.key.toLowerCase() === 'n') { e.preventDefault(); createHere(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
      else if (e.key.toLowerCase() === 't') { setAnchor(new Date()); }
      else if (['1', '2', '3', '4', '5'].includes(e.key)) setView(VIEWS[Number(e.key) - 1]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, view, anchor, nowMins]);

  /* ── sidebar figures ── */
  const categoryMinutes = useMemo(() => {
    const m = new Map<string, number>();
    for (const it of rangeItems) m.set(it.category, (m.get(it.category) ?? 0) + (it.allDay ? 0 : it.duration));
    return m;
  }, [rangeItems]);

  const dayTasks = useMemo(
    () => (byDate.get(iso(anchor)) ?? []).filter(it => it.kind === 'Task' || it.kind === 'Deadline'),
    [byDate, anchor],
  );

  const doneCount = rangeItems.filter(it => it.status === 'Completed').length;
  const scheduledMins = rangeItems.reduce((s, it) => s + (it.allDay ? 0 : it.duration), 0);

  /** Eat the frog: the heaviest unfinished thing on the selected day. */
  const frog = useMemo(() => {
    const rank: Record<Priority, number> = { Urgent: 0, High: 1, Medium: 2, Low: 3 };
    return (byDate.get(iso(anchor)) ?? [])
      .filter(it => it.status !== 'Completed' && it.status !== 'Cancelled')
      .sort((a, b) => rank[a.priority] - rank[b.priority] || b.duration - a.duration)[0] ?? null;
  }, [byDate, anchor]);

  const hours = Array.from({ length: 24 }, (_, h) => h);

  /* ── event card, shared by the day and week grids ── */
  const renderEvent = (p: Placed) => {
    const it = p.item;
    const c = catOf(it.category);
    const top = (it.start / 60) * HOUR_H;
    /* 24px was below the block's own content height: 16px of padding plus a
       12px title on two lines cannot fit, so a 15-minute event had its
       descenders sheared off. 30 is the smallest that clears one line. */
    const height = Math.max((it.duration / 60) * HOUR_H - 4, 30);
    const width = `calc(${100 / p.cols}% - 6px)`;
    const left = `calc(${(p.col * 100) / p.cols}% + 3px)`;
    const done = it.status === 'Completed';

    return (
      <button
        key={it.id}
        className={`cal-ev ${done ? 'cal-ev--done' : ''}`}
        style={{ top, height, width, left, background: c.tint, borderLeftColor: c.edge }}
        onClick={e => { e.stopPropagation(); openExisting(it); }}
        title={`${it.title} · ${clockLabel(it.start)}–${clockLabel(it.start + it.duration)}`}
      >
        <span className="cal-ev-title">
          {it.kind === 'Task' && (
            <span
              className={`cal-ev-check ${done ? 'is-on' : ''}`}
              style={{ borderColor: c.edge, background: done ? c.edge : 'transparent' }}
              onClick={e => { e.stopPropagation(); toggleDone(it.id); }}
              role="checkbox"
              aria-checked={done}
              aria-label={done ? 'Mark not done' : 'Mark done'}
            >
              {done && <Check size={9} strokeWidth={3.5} />}
            </span>
          )}
          <span className="cal-ev-name">{it.title}</span>
        </span>
        {height > 34 && (
          <span className="cal-ev-time">{clockRangeLabel(it.start, it.duration)}</span>
        )}
        {height > 65 && (it.kind === 'Meeting' || it.subtasks.length > 0 || it.location) && (
          <div className="cal-ev-avatars">
            <span className="cal-avatar" style={{ background: c.edge }}>SV</span>
            <span className="cal-avatar" style={{ background: '#A5A5A5' }}>AI</span>
          </div>
        )}
        {it.priority === 'Urgent' && !done && <span className="cal-ev-flag" style={{ background: c.edge }} />}
      </button>
    );
  };

  return (
    <div className="cal-root">
      {/* ── LEFT RAIL ── */}
      <aside className="cal-rail">
        <MiniMonth anchor={anchor} selected={anchor} itemsByDate={byDate} onPick={d => setAnchor(d)} />

        <section className="cal-panel">
          <h3 className="cal-panel-title">Categories</h3>
          <ul className="cal-catlist">
            {CATEGORIES.map(c => {
              const on = !hidden.has(c.id);
              return (
                <li key={c.id}>
                  <button
                    className={`cal-cat ${on ? '' : 'is-off'}`}
                    onClick={() => setHidden(prev => {
                      const next = new Set(prev);
                      if (next.has(c.id)) next.delete(c.id);
                      else next.add(c.id);
                      return next;
                    })}
                    aria-pressed={on}
                  >
                    <span className="cal-cat-box" style={{ background: on ? c.edge : 'transparent', borderColor: c.edge }}>
                      {on && <Check size={11} strokeWidth={3.4} />}
                    </span>
                    <span className="cal-cat-label">{c.label}</span>
                    <span className="cal-cat-hours">
                      <Clock size={11} strokeWidth={2} />
                      {hoursLabel(categoryMinutes.get(c.id) ?? 0)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        <section className="cal-panel">
          <div className="cal-panel-row">
            <h3 className="cal-panel-title">Tasks</h3>
            <span className="cal-panel-count">
              {dayTasks.filter(t => t.status === 'Completed').length}/{dayTasks.length}
            </span>
          </div>

          <div className="cal-quickadd">
            <button
              type="button"
              className="cal-quickadd-btn"
              onClick={addQuickTask}
              title="Add task to selected day"
              aria-label="Add task"
            >
              <Plus size={14} strokeWidth={2.4} />
            </button>
            <input
              value={quickTask}
              onChange={e => setQuickTask(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && addQuickTask()}
              placeholder="Add a task…"
              aria-label="Add a task to the selected day"
            />
          </div>

          {dayTasks.length === 0 && <p className="cal-empty">Nothing due on this day.</p>}
          <ul className="cal-tasklist">
            {dayTasks.map(t => {
              const c = catOf(t.category);
              const done = t.status === 'Completed';
              return (
                <li key={t.id}>
                  <SpringCheck
                    className="cal-spring"
                    label={t.title}
                    checked={done}
                    onChange={() => toggleDone(t.id)}
                    color="var(--text-primary, #fff)"
                    fillColor={c.edge}
                    checkColor="#0b0b0f"
                    boxSize={20}
                    boxRadius={10}
                    fontSize={14}
                    bounce={0.2}
                    strikeLag={0.12}
                    doneOpacity={0.42}
                    strike="left"
                  />
                  <button className="cal-task-open" onClick={() => openExisting(t)} aria-label={`Open ${t.title}`}>
                    <ChevronRight size={14} strokeWidth={2} />
                  </button>
                  {!t.allDay && <span className="cal-task-time">{hhmm(t.start)}</span>}
                </li>
              );
            })}
          </ul>
        </section>

        <section className="cal-panel">
          <h3 className="cal-panel-title">Prioritize</h3>
          <button className="cal-prio" onClick={() => setMatrixOpen(true)}>
            <Grid2X2 size={15} strokeWidth={1.9} />
            <span>Eisenhower Matrix</span>
            <ChevronRight size={15} strokeWidth={2} />
          </button>
          <button
            className="cal-prio"
            onClick={() => frog && openExisting(frog)}
            disabled={!frog}
            title={frog ? `Start with: ${frog.title}` : 'Nothing left on this day'}
          >
            <Target size={15} strokeWidth={1.9} />
            <span>Eat The Frog First</span>
            <ChevronRight size={15} strokeWidth={2} />
          </button>
          {frog && <p className="cal-frog">Next up · <strong>{frog.title}</strong></p>}
        </section>

        <section className="cal-panel cal-stats">
          <div><span className="cal-stat-v">{rangeItems.length}</span><span className="cal-stat-l">Items</span></div>
          <div><span className="cal-stat-v">{doneCount}</span><span className="cal-stat-l">Done</span></div>
          <div><span className="cal-stat-v">{hoursLabel(scheduledMins)}</span><span className="cal-stat-l">Booked</span></div>
        </section>
      </aside>

      {/* ── MAIN ── */}
      <main className="cal-main">
        <header className="cal-head">
          <div className="cal-head-left">
            <h1 className="cal-range">{MONTHS[anchor.getMonth()]} {anchor.getFullYear()}</h1>

            <button className="cal-todaybtn" onClick={() => setAnchor(new Date())} title="Jump to today (T)">
              Today
            </button>

            <div className="cal-arrows">
              <button onClick={() => step(-1)} aria-label="Previous" title="Previous (←)">
                <ChevronLeft size={18} strokeWidth={2.2} />
              </button>
              <button onClick={() => step(1)} aria-label="Next" title="Next (→)">
                <ChevronRight size={18} strokeWidth={2.2} />
              </button>
            </div>

            {(view === 'Week' || view === 'Day' || view === 'Agenda') && (
              <span className="cal-weekpill">Week {isoWeek(view === 'Day' ? anchor : weekStart)}</span>
            )}
          </div>

          <div className="cal-head-right">
            {/* Search beside Add event; the view switcher sits under them. */}
            <div className="cal-head-actions">
              <div className="cal-search">
                <Search size={15} strokeWidth={1.9} />
                <input
                  ref={searchRef}
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  placeholder="Search…"
                  aria-label="Search the calendar"
                />
              </div>

              <button className="cal-create" onClick={createHere} title="New item (N)">
                <Plus size={16} strokeWidth={2} /> Add event
              </button>
            </div>

            {/* Day / week / month / year / agenda.

                Was five buttons in a segmented pill. JellyRadio is the same
                control with the selection given weight: the chosen chip
                swells, its neighbours barge out of the way, and the springs
                settle with a stagger that runs outwards from whatever was
                picked.

                Driven rather than uncontrolled — `view` is also set by the
                1-5 number keys, by double-clicking a day, and by the section
                the page was opened at, so the chip has to follow state it
                does not own. */}
            <JellyRadio
              className="cal-viewseg jelly-radio--sakhi"
              ariaLabel="Calendar view"
              items={VIEWS.map(v => ({ value: v, label: v.toLowerCase() }))}
              value={view}
              onChange={v => setView(v as ViewMode)}
              size="sm"
              gap={4}
              radius={10}
              swell={0.16}
              barge={5}
              shrink={0.04}
              /* Passed as props, not set in a stylesheet.

                 The component writes these four as inline custom properties
                 on the group, and an inline declaration beats any class — so
                 a `.jelly-radio--sakhi { --jr-chip: ... }` rule is simply
                 never seen. It looked right in dark mode only because the
                 upstream zinc default happens to sit near this theme's
                 surfaces; in light mode the chips stayed dark on a white page.
                 Handing the tokens in is the only way they reach the chips. */
              chipColor="var(--bg-active)"
              activeColor="var(--text-1)"
              textColor="var(--text-2)"
              activeTextColor="var(--bg-base)"
            />

          </div>
        </header>

        {/* ── DAY / WEEK ── */}
        {(view === 'Week' || view === 'Day') && (
          <div className="cal-sheet">
            <div className={`cal-daybar ${view === 'Day' ? 'is-day' : ''}`}>
              <div className="cal-gutter-head">
                <span className="cal-tz-pill">{getTimezoneLabel()}</span>
              </div>
              {gridDays.map(d => (
                /* Selecting a day is not the same as wanting to see only
                   that day. A click moves the selection — the rail, the
                   quick-add and the "next up" line all follow it — and the
                   rest of the week stays where it is. Double-click is the
                   explicit "just this one", and so is the day tab above. */
                <div
                  key={iso(d)}
                  className={`cal-dayhead ${sameDay(d, today) ? 'is-today' : ''} ${
                    view === 'Week' && sameDay(d, anchor) ? 'is-sel' : ''
                  }`}
                  onClick={() => setAnchor(d)}
                  onDoubleClick={() => { setAnchor(d); setView('Day'); }}
                  role="button"
                  tabIndex={0}
                  aria-pressed={sameDay(d, anchor)}
                  onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setAnchor(d); } }}
                  title={`${DAY_SHORT[(d.getDay() + 6) % 7]} ${d.getDate()} — click to select, double-click to open on its own`}
                >
                  <span className="cal-dayname">{DAY_SHORT[(d.getDay() + 6) % 7].toLowerCase()}</span>
                  <span className="cal-daynum">{d.getDate()}</span>
                </div>
              ))}
            </div>

            {/* All-day band. Rendered only when something is in it, so an empty
                week does not pay a strip of blank space. */}
            {gridDays.some(d => (byDate.get(iso(d)) ?? []).some(it => it.allDay)) && (
              <div className={`cal-allday ${view === 'Day' ? 'is-day' : ''}`}>
                <div className="cal-allday-label">all-day</div>
                {gridDays.map(d => (
                  <div key={iso(d)} className="cal-allday-col">
                    {(byDate.get(iso(d)) ?? []).filter(it => it.allDay).map(it => {
                      const c = catOf(it.category);
                      const done = it.status === 'Completed';
                      return (
                        <button
                          key={it.id}
                          className={`cal-chip ${done ? 'is-done' : ''}`}
                          style={{ background: c.tint, borderLeftColor: c.edge }}
                          onClick={() => openExisting(it)}
                        >
                          {it.kind === 'Task' && (
                            <span
                              className={`cal-task-box cal-task-box--sm ${done ? 'is-on' : ''}`}
                              style={{ borderColor: c.edge, background: done ? c.edge : 'transparent' }}
                              onClick={e => { e.stopPropagation(); toggleDone(it.id); }}
                              role="checkbox"
                              aria-checked={done}
                            >
                              {done && <Check size={9} strokeWidth={3.5} />}
                            </span>
                          )}
                          {it.title}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}

            <div className="cal-grid" ref={gridRef}>
              <div className={`cal-grid-inner ${view === 'Day' ? 'is-day' : ''}`} style={{ height: 24 * HOUR_H }}>
                <div className="cal-gutter">
                  {hours.map(h => (
                    <div key={h} className="cal-gutter-cell" style={{ height: HOUR_H }}>
                      <span>{gutterHourLabel(h)}</span>
                    </div>
                  ))}
                </div>

                {gridDays.map(d => {
                  const key = iso(d);
                  const timed = (byDate.get(key) ?? []).filter(it => !it.allDay);
                  const placed = layoutDay(timed);
                  return (
                    <div
                      key={key}
                      className={`cal-col ${sameDay(d, today) ? 'is-today' : ''} ${
                        view === 'Week' && sameDay(d, anchor) ? 'is-sel' : ''
                      }`}
                    >
                      {hours.map(h => (
                        <div
                          key={h}
                          className="cal-slot"
                          style={{ height: HOUR_H }}
                          onClick={e => {
                            /* Half-hour precision from where the click landed —
                               clicking the lower half of 10:00 means 10:30. */
                            const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
                            const half = e.clientY - box.top > box.height / 2 ? 30 : 0;
                            openNew(d, h * 60 + half);
                          }}
                          title={`Add at ${pad(h)}:00`}
                        />
                      ))}

                      {placed.map(p => renderEvent(p))}

                      {sameDay(d, today) && (
                        <div className="cal-nowline" style={{ top: (nowMins / 60) * HOUR_H }}>
                          <span className="cal-nowdot" />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* ── MONTH ── */}
        {view === 'Month' && (
          <div className="cal-sheet">
            <div className="cal-month-dow">
              {DAY_UPPER.map(d => <span key={d}>{d}</span>)}
            </div>
            <div className="cal-month">
              {monthCells.map(d => {
                const key = iso(d);
                const list = byDate.get(key) ?? [];
                const out = d.getMonth() !== anchor.getMonth();
                return (
                  <div
                    key={key}
                    className={`cal-month-cell ${out ? 'is-out' : ''} ${sameDay(d, today) ? 'is-today' : ''} ${
                      sameDay(d, anchor) ? 'is-sel' : ''
                    } ${expandedDay === key ? 'is-open' : ''}`}
                    /* The whole cell is the target, not just the number —
                       most of a month cell is empty space, and clicking it
                       used to do nothing at all. */
                    onClick={() => setAnchor(d)}
                    onDoubleClick={() => openNew(d, 9 * 60)}
                  >
                    <div className="cal-month-top">
                      <button className="cal-month-num" onClick={() => setAnchor(d)}>
                        {d.getDate() === 1 ? `${MONTHS_SHORT[d.getMonth()]} 1` : d.getDate()}
                      </button>
                      <button className="cal-month-add" onClick={() => openNew(d, 9 * 60)} aria-label={`Add on ${key}`}>
                        <Plus size={12} strokeWidth={2.6} />
                      </button>
                    </div>
                    <div className="cal-month-list">
                      {(expandedDay === key ? list : list.slice(0, 3)).map(it => {
                        const c = catOf(it.category);
                        const done = it.status === 'Completed';
                        return (
                          <button
                            key={it.id}
                            className={`cal-month-ev ${done ? 'is-done' : ''}`}
                            style={{ background: c.tint, borderLeftColor: c.edge }}
                            onClick={() => openExisting(it)}
                          >
                            {!it.allDay && <span className="cal-month-ev-t">{hhmm(it.start)}</span>}
                            {it.title}
                          </button>
                        );
                      })}
                      {list.length > 3 && (
                        <button
                          className="cal-month-more"
                          onClick={e => {
                            e.stopPropagation();
                            setAnchor(d);
                            setExpandedDay(expandedDay === key ? null : key);
                          }}
                        >
                          {expandedDay === key ? 'Show less' : `+${list.length - 3} more`}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ── YEAR ── */}
        {view === 'Year' && (
          <div className="cal-sheet cal-yearsheet">
            <div className="cal-year">
              {MONTHS.map((label, mi) => {
                const first = new Date(anchor.getFullYear(), mi, 1);
                const start = startOfWeek(first);
                const cells = Array.from({ length: 42 }, (_, i) => addDays(start, i));
                const needsSix = cells[35].getMonth() === mi;
                return (
                  <section key={label} className="cal-yearmonth">
                    <button
                      className="cal-yearmonth-head"
                      onClick={() => { setAnchor(first); setView('Month'); }}
                    >
                      {label}
                    </button>
                    <div className="cal-yeargrid">
                      {DAY_SHORT.map(d => <span key={d} className="cal-year-dow">{d[0]}</span>)}
                      {cells.slice(0, needsSix ? 42 : 35).map(d => {
                        const list = byDate.get(iso(d)) ?? [];
                        const out = d.getMonth() !== mi;
                        return (
                          <button
                            key={iso(d)}
                            className={[
                              'cal-year-day',
                              out ? 'is-out' : '',
                              sameDay(d, today) ? 'is-today' : '',
                              list.length ? 'has-items' : '',
                            ].join(' ')}
                            onClick={() => { setAnchor(d); setView('Month'); }}
                            title={list.length ? `${list.length} item${list.length > 1 ? 's' : ''}` : undefined}
                          >
                            {d.getDate()}
                            {list.length > 0 && !out && (
                              <span className="cal-year-dot" style={{ background: catOf(list[0].category).edge }} />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          </div>
        )}

        {/* ── AGENDA ── */}
        {view === 'Agenda' && (
          <div className="cal-sheet cal-agendasheet">
            {weekDays.every(d => (byDate.get(iso(d)) ?? []).length === 0) && (
              <p className="cal-empty cal-empty--big">Nothing scheduled this week. Press <kbd>N</kbd> to add something.</p>
            )}
            {weekDays.map(d => {
              const list = byDate.get(iso(d)) ?? [];
              if (!list.length) return null;
              return (
                <section key={iso(d)} className="cal-agenda-day">
                  <div className={`cal-agenda-date ${sameDay(d, today) ? 'is-today' : ''}`}>
                    <span className="cal-agenda-dow">{DAY_UPPER[(d.getDay() + 6) % 7]}</span>
                    <span className="cal-agenda-num">{d.getDate()}</span>
                    <span className="cal-agenda-mon">{MONTHS_SHORT[d.getMonth()]}</span>
                  </div>
                  <div className="cal-agenda-list">
                    {list.map(it => {
                      const c = catOf(it.category);
                      const done = it.status === 'Completed';
                      return (
                        <button key={it.id} className={`cal-agenda-row ${done ? 'is-done' : ''}`} onClick={() => openExisting(it)}>
                          <span className="cal-agenda-rail" style={{ background: c.edge }} />
                          <span className="cal-agenda-time">
                            {it.allDay ? 'All day' : `${hhmm(it.start)} – ${hhmm(it.start + it.duration)}`}
                          </span>
                          <span className="cal-agenda-title">{it.title}</span>
                          <span className="cal-tag" style={{ color: c.edge, background: c.tint, borderColor: c.edge }}>
                            {catOf(it.category).label}
                          </span>
                          <span className={`cal-kind cal-kind--${it.kind.toLowerCase()}`}>{it.kind}</span>
                          {it.priority === 'Urgent' && <AlertTriangle size={13} className="cal-agenda-urgent" />}
                        </button>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        )}

        {/* ── TASKS VIEW ── */}
        {/* The Tasks view lived here: a flat list of every task, in a
            calendar. It was the Planner page rebuilt inside a date grid, and
            it answered "what is on my plate" without reference to when — the
            one question a calendar is not for. The day's tasks are in the
            rail, where they belong to a date. */}
      </main>

      {/* ── EDITOR ── */}
      {editing && (
        <>
          <div className="cal-scrim" onClick={() => setEditing(null)} />
          <aside className="cal-editor" role="dialog" aria-label={isNew ? 'New item' : 'Edit item'}>
            <header className="cal-editor-head">
              <span className="cal-editor-swatch" style={{ background: catOf(editing.category).edge }} />
              <input
                className="cal-editor-title"
                value={editing.title}
                autoFocus
                onChange={e => setEditing({ ...editing, title: e.target.value })}
                onKeyDown={e => { if (e.key === 'Enter') commit(); }}
                placeholder={editing.kind === 'Task' ? 'What needs doing?' : 'What is happening?'}
              />
              <button onClick={() => setEditing(null)} aria-label="Close"><X size={17} /></button>
            </header>

            <div className="cal-editor-body">
              <div className="cal-kindrow">
                {KINDS.map(k => (
                  <button
                    key={k}
                    className={editing.kind === k ? 'is-on' : ''}
                    onClick={() => setEditing({ ...editing, kind: k })}
                  >
                    {k}
                  </button>
                ))}
              </div>

              <div className="cal-field-grid">
                <label className="cal-field">
                  <span>Date</span>
                  <input
                    type="date"
                    value={editing.date}
                    onChange={e => setEditing({ ...editing, date: e.target.value || editing.date })}
                  />
                </label>

                <label className="cal-field">
                  <span>Start</span>
                  <input
                    type="time"
                    value={hhmm(editing.start)}
                    disabled={editing.allDay}
                    onChange={e => {
                      const [h, m] = e.target.value.split(':').map(Number);
                      if (!Number.isNaN(h)) setEditing({ ...editing, start: h * 60 + (m || 0) });
                    }}
                  />
                </label>

                <label className="cal-field">
                  <span>Duration</span>
                  <select
                    value={editing.duration}
                    disabled={editing.allDay}
                    onChange={e => setEditing({ ...editing, duration: Number(e.target.value) })}
                  >
                    {[15, 30, 45, 60, 90, 120, 180, 240, 480].map(m => (
                      <option key={m} value={m}>{m < 60 ? `${m} min` : `${m / 60} hour${m === 60 ? '' : 's'}`}</option>
                    ))}
                  </select>
                </label>

                <label className="cal-field">
                  <span>Category</span>
                  <select
                    value={editing.category}
                    onChange={e => setEditing({ ...editing, category: e.target.value })}
                  >
                    {CATEGORIES.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
                  </select>
                </label>

                <label className="cal-field">
                  <span>Priority</span>
                  <select
                    value={editing.priority}
                    onChange={e => setEditing({ ...editing, priority: e.target.value as Priority })}
                  >
                    {PRIORITIES.map(p => <option key={p} value={p}>{p}</option>)}
                  </select>
                </label>

                <label className="cal-field">
                  <span>Status</span>
                  <select
                    value={editing.status}
                    onChange={e => setEditing({ ...editing, status: e.target.value as Status })}
                  >
                    {(['Upcoming', 'In Progress', 'Completed', 'Cancelled'] as Status[]).map(s => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </label>
              </div>

              <SpringCheck
                className="cal-toggle-spring"
                label="All day / no fixed time"
                checked={editing.allDay}
                onChange={v => setEditing({ ...editing, allDay: v })}
                color="var(--text-primary, #fff)"
                fillColor="var(--text-primary, #fff)"
                checkColor="var(--bg-base, #0b0b0f)"
                boxSize={20}
                boxRadius={10}
                fontSize={14}
                strike="none"
              />

              <label className="cal-field">
                <span><MapPin size={12} strokeWidth={2} /> Location or link</span>
                <input
                  value={editing.location ?? ''}
                  onChange={e => setEditing({ ...editing, location: e.target.value })}
                  placeholder="Room 2, or a meeting URL"
                />
              </label>

              {/* Subtasks — the one thing the old Tasks page had that a plain
                  event does not, so it comes across with the tasks. */}
              <div className="cal-subs">
                <div className="cal-subs-head">
                  <span>Checklist</span>
                  <span>{editing.subtasks.filter(s => s.done).length}/{editing.subtasks.length}</span>
                </div>
                {editing.subtasks.map(s => (
                  <div key={s.id} className="cal-sub">
                    <SpringCheck
                      label=""
                      ariaLabel={s.done ? `Mark "${s.title}" not done` : `Mark "${s.title}" done`}
                      checked={s.done}
                      onChange={() => setEditing({
                        ...editing,
                        subtasks: editing.subtasks.map(x => (x.id === s.id ? { ...x, done: !x.done } : x)),
                      })}
                      color="var(--text-primary, #fff)"
                      fillColor={catOf(editing.category).edge}
                      checkColor="#0b0b0f"
                      boxSize={20}
                      boxRadius={10}
                      fontSize={14}
                      strike="none"
                    />
                    <input
                      className={s.done ? 'is-done' : ''}
                      value={s.title}
                      onChange={e => setEditing({
                        ...editing,
                        subtasks: editing.subtasks.map(x => (x.id === s.id ? { ...x, title: e.target.value } : x)),
                      })}
                    />
                    <button
                      onClick={() => setEditing({ ...editing, subtasks: editing.subtasks.filter(x => x.id !== s.id) })}
                      aria-label="Remove step"
                    >
                      <X size={13} />
                    </button>
                  </div>
                ))}
                <button
                  className="cal-sub-add"
                  onClick={() => setEditing({
                    ...editing,
                    subtasks: [...editing.subtasks, { id: `x${Date.now().toString(36)}`, title: '', done: false }],
                  })}
                >
                  <Plus size={13} strokeWidth={2.4} /> Add a step
                </button>
              </div>

              <label className="cal-field">
                <span>Notes</span>
                <textarea
                  rows={3}
                  value={editing.notes ?? ''}
                  onChange={e => setEditing({ ...editing, notes: e.target.value })}
                  placeholder="Anything worth remembering when this comes round."
                />
              </label>
            </div>

            <footer className="cal-editor-foot">
              <button className="cal-save" onClick={commit}>
                <Check size={15} strokeWidth={2.4} /> {isNew ? 'Add to calendar' : 'Save'}
              </button>
              {!isNew && (
                <button className="cal-danger" onClick={() => remove(editing.id)}>
                  <Trash2 size={15} /> Delete
                </button>
              )}
              <button className="cal-ghost" onClick={() => setEditing(null)}>Cancel</button>
            </footer>
          </aside>
        </>
      )}

      {/* ── EISENHOWER MATRIX ── */}
      {matrixOpen && (
        <>
          <div className="cal-scrim" onClick={() => setMatrixOpen(false)} />
          <div className="cal-matrix" role="dialog" aria-label="Eisenhower matrix">
            <header className="cal-matrix-head">
              <span><Sparkles size={15} /> Eisenhower Matrix · {rangeLabel}</span>
              <button onClick={() => setMatrixOpen(false)} aria-label="Close"><X size={16} /></button>
            </header>
            <div className="cal-matrix-grid">
              {([
                { key: 'do', title: 'Do first', note: 'Urgent + important', match: (i: CalItem) => i.priority === 'Urgent' },
                { key: 'plan', title: 'Schedule', note: 'Important, not urgent', match: (i: CalItem) => i.priority === 'High' },
                { key: 'deleg', title: 'Delegate', note: 'Urgent, not important', match: (i: CalItem) => i.priority === 'Medium' },
                { key: 'drop', title: 'Drop', note: 'Neither', match: (i: CalItem) => i.priority === 'Low' },
              ]).map(q => {
                const list = rangeItems.filter(i => q.match(i) && i.status !== 'Completed');
                return (
                  <section key={q.key} className={`cal-quad cal-quad--${q.key}`}>
                    <h4>{q.title}<small>{q.note}</small></h4>
                    {list.length === 0 && <p className="cal-empty">Empty.</p>}
                    {list.map(i => (
                      <button
                        key={i.id}
                        className="cal-quad-item"
                        onClick={() => { setMatrixOpen(false); openExisting(i); }}
                      >
                        <span className="cal-quad-dot" style={{ background: catOf(i.category).edge }} />
                        {i.title}
                      </button>
                    ))}
                  </section>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
