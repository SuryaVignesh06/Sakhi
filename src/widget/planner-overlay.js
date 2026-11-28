// src/widget/planner-overlay.js — Full-Screen Matte Glass Calendar & To-Do Page
import { icon } from '../shared/icons.js';

export const PLANNER_STORAGE_KEY = 'sakhi_calendar_todos_v1';

export const PLANNER_CATEGORIES = [
  { id: 'emerald', label: 'Focus',    hex: '#34d399' },
  { id: 'blue',    label: 'Work',     hex: '#38bdf8' },
  { id: 'purple',  label: 'Personal', hex: '#a855f7' },
  { id: 'rose',    label: 'Urgent',   hex: '#fb7185' },
  { id: 'amber',   label: 'Health',   hex: '#fbbf24' }
];

const COLOR_MAP = Object.fromEntries(PLANNER_CATEGORIES.map(c => [c.id, c.hex]));
const LABEL_MAP = Object.fromEntries(PLANNER_CATEGORIES.map(c => [c.id, c.label]));
const PRIORITY_ORDER = { urgent: 0, high: 1, normal: 2, low: 3 };
const PRIORITY_CYCLE = ['normal', 'high', 'urgent'];

export function calDateKey(y, m, d) {
  return `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function todayKey() {
  const n = new Date();
  return calDateKey(n.getFullYear(), n.getMonth(), n.getDate());
}

function normalizeTask(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const color = COLOR_MAP[raw.color] ? raw.color : 'emerald';
  const priority = ['urgent', 'high', 'normal', 'low'].includes(raw.priority) ? raw.priority : 'normal';
  const subtasks = Array.isArray(raw.subtasks)
    ? raw.subtasks.filter(s => s && typeof s.title === 'string').map(s => ({
        id: s.id || ('st_' + Math.random().toString(36).slice(2, 8)),
        title: s.title,
        done: Boolean(s.done)
      }))
    : [];
  return {
    id: String(raw.id || ('t_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5))),
    date: typeof raw.date === 'string' && raw.date ? raw.date : todayKey(),
    title: String(raw.title || 'Untitled Task'),
    startTime: typeof raw.startTime === 'string' ? raw.startTime : '',
    endTime: typeof raw.endTime === 'string' ? raw.endTime : '',
    color,
    priority,
    starred: Boolean(raw.starred),
    notes: typeof raw.notes === 'string' ? raw.notes : '',
    subtasks,
    done: Boolean(raw.done)
  };
}

export function loadPlannerTodos() {
  try {
    const raw = localStorage.getItem(PLANNER_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.map(normalizeTask).filter(Boolean);
      }
    }
  } catch {}
  const tk = todayKey();
  return [
    normalizeTask({
      id: 't1',
      date: tk,
      title: 'Morning Focus Block',
      startTime: '09:00',
      endTime: '11:00',
      color: 'emerald',
      priority: 'high',
      starred: true,
      notes: 'Deep work sprint — keep notifications muted.',
      subtasks: [
        { id: 'st1', title: 'Review top 3 priorities', done: true },
        { id: 'st2', title: 'Ship core milestone', done: false }
      ],
      done: false
    }),
    normalizeTask({
      id: 't2',
      date: tk,
      title: 'Design & Code Sync',
      startTime: '14:00',
      endTime: '14:45',
      color: 'blue',
      priority: 'normal',
      done: false
    }),
    normalizeTask({
      id: 't3',
      date: tk,
      title: 'Evening Planning',
      startTime: '18:00',
      endTime: '18:30',
      color: 'purple',
      priority: 'normal',
      done: false
    })
  ];
}

export function savePlannerTodos(list) {
  try { localStorage.setItem(PLANNER_STORAGE_KEY, JSON.stringify(list)); } catch {}
}

function fmtTime12(hhmm) {
  if (!hhmm || !hhmm.includes(':')) return hhmm || '';
  const [hh, mm] = hhmm.split(':').map(Number);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return hhmm;
  const ap = hh >= 12 ? 'PM' : 'AM';
  const h12 = ((hh + 11) % 12) + 1;
  return `${String(h12).padStart(2, '0')}:${String(mm).padStart(2, '0')} ${ap}`;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

function addDaysToKey(dateKeyStr, delta) {
  const d = new Date(dateKeyStr + 'T12:00:00');
  if (isNaN(d.getTime())) return todayKey();
  d.setDate(d.getDate() + delta);
  return calDateKey(d.getFullYear(), d.getMonth(), d.getDate());
}

let todos = loadPlannerTodos();
const initNow = new Date();

export const plannerState = {
  year: initNow.getFullYear(),
  month: initNow.getMonth(),
  selectedDate: calDateKey(initNow.getFullYear(), initNow.getMonth(), initNow.getDate()),
  smartView: 'day',       // 'day' | 'upcoming' | 'starred' | 'completed'
  statusFilter: 'all',    // 'all' | 'active' | 'done'
  categoryFilter: 'all',  // 'all' | colorId
  sortBy: 'time',         // 'time' | 'priority'
  searchQuery: '',
  expandedId: null,
  draftTitle: '',
  draftTime: '',
  draftPriority: 'normal',
  draftColor: 'emerald',
  modal: null             // null | task draft
};

export function hasOpenPlannerModal() {
  return Boolean(plannerState.modal);
}

export function closePlannerModal() {
  plannerState.modal = null;
}

export function getTodayTasksForHome() {
  const tk = todayKey();
  return todos
    .filter(t => t.date === tk)
    .map(t => ({ id: t.id, text: t.title, done: t.done }));
}

function getVisibleTasks() {
  let list = [...todos];
  if (plannerState.smartView === 'day') {
    list = list.filter(t => t.date === plannerState.selectedDate);
  } else if (plannerState.smartView === 'upcoming') {
    list = list.filter(t => !t.done);
  } else if (plannerState.smartView === 'starred') {
    list = list.filter(t => t.starred);
  } else if (plannerState.smartView === 'completed') {
    list = list.filter(t => t.done);
  }

  if (plannerState.categoryFilter !== 'all') {
    list = list.filter(t => t.color === plannerState.categoryFilter);
  }
  if (plannerState.statusFilter === 'active') {
    list = list.filter(t => !t.done);
  } else if (plannerState.statusFilter === 'done') {
    list = list.filter(t => t.done);
  }

  const q = plannerState.searchQuery.trim().toLowerCase();
  if (q) {
    list = list.filter(t =>
      t.title.toLowerCase().includes(q) ||
      (t.notes || '').toLowerCase().includes(q) ||
      (LABEL_MAP[t.color] || '').toLowerCase().includes(q) ||
      t.subtasks.some(s => s.title.toLowerCase().includes(q))
    );
  }

  list.sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    if (a.starred !== b.starred) return a.starred ? -1 : 1;
    if (plannerState.sortBy === 'priority') {
      const pa = PRIORITY_ORDER[a.priority] ?? 2;
      const pb = PRIORITY_ORDER[b.priority] ?? 2;
      if (pa !== pb) return pa - pb;
    }
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    return (a.startTime || '99:99').localeCompare(b.startTime || '99:99');
  });

  return list;
}

function renderTaskRow(item, showDateBadge) {
  const hex = COLOR_MAP[item.color] || '#34d399';
  const catLabel = LABEL_MAP[item.color] || 'Focus';
  const isExpanded = plannerState.expandedId === item.id;
  const subTotal = item.subtasks.length;
  const subDone = item.subtasks.filter(s => s.done).length;
  const timeText = item.startTime
    ? (item.endTime ? `${fmtTime12(item.startTime)} – ${fmtTime12(item.endTime)}` : fmtTime12(item.startTime))
    : '';

  return `
    <div class="planner-task-item matte-glass-inset ${item.done ? 'is-done' : ''} ${isExpanded ? 'is-expanded' : ''}" data-task-id="${esc(item.id)}" style="--ev-c:${hex};">
      <div class="planner-task-main" data-expand-id="${esc(item.id)}">
        <span class="planner-task-accent" aria-hidden="true"></span>
        <button type="button" class="planner-check-btn" data-toggle-id="${esc(item.id)}" aria-label="Toggle ${esc(item.title)}">
          ${item.done ? icon('check', { size: 12, strokeWidth: 2.6, color: '#03150c' }) : ''}
        </button>

        <div class="planner-task-body">
          <div class="planner-task-title-row">
            <span class="planner-task-title">${esc(item.title)}</span>
          </div>
          <div class="planner-task-badges">
            <span class="planner-mini-badge">
              <i style="width:6px;height:6px;border-radius:50%;background:${hex};display:inline-block;"></i>
              <span>${catLabel}</span>
            </span>
            ${item.priority === 'urgent' ? `<span class="planner-mini-badge is-prio-urgent">${icon('flag', { size: 9 })} Urgent</span>` : ''}
            ${item.priority === 'high' ? `<span class="planner-mini-badge is-prio-high">${icon('flag', { size: 9 })} High</span>` : ''}
            ${subTotal > 0 ? `<span class="planner-mini-badge">${icon('check-circle', { size: 9 })} ${subDone}/${subTotal}</span>` : ''}
            ${showDateBadge ? `<span class="planner-mini-badge">${icon('calendar', { size: 9 })} ${esc(item.date)}</span>` : ''}
            ${item.notes ? `<span class="planner-task-note-preview">${esc(item.notes)}</span>` : ''}
          </div>
        </div>

        <div class="planner-task-right">
          ${timeText ? `<span class="planner-task-time">${esc(timeText)}</span>` : ''}
          <button type="button" class="planner-icon-btn ${item.starred ? 'is-starred' : ''}" data-star-id="${esc(item.id)}" aria-label="${item.starred ? 'Unstar' : 'Star'} task" title="Pin / Star">
            ${icon('star', { size: 14, fill: item.starred ? '#fbbf24' : 'none' })}
          </button>
          <div class="planner-row-actions">
            <button type="button" class="planner-icon-btn" data-edit-id="${esc(item.id)}" aria-label="Edit task" title="Edit details">
              ${icon('edit', { size: 13 })}
            </button>
            <button type="button" class="planner-icon-btn" data-del-id="${esc(item.id)}" aria-label="Delete task" title="Delete task">
              ${icon('trash-2', { size: 13 })}
            </button>
          </div>
          <button type="button" class="planner-icon-btn" data-chevron-id="${esc(item.id)}" aria-label="Toggle task details" title="Steps & Notes">
            ${icon(isExpanded ? 'chevron-up' : 'chevron-down', { size: 14 })}
          </button>
        </div>
      </div>

      ${isExpanded ? `
        <div class="planner-task-details" data-details-for="${esc(item.id)}">
          <div class="planner-subtasks-list">
            ${item.subtasks.map(st => `
              <div class="planner-subtask-row ${st.done ? 'is-done' : ''}">
                <button type="button" class="planner-subtask-check" data-st-toggle="${esc(item.id)}::${esc(st.id)}" aria-label="Toggle step ${esc(st.title)}">
                  ${st.done ? icon('check', { size: 10, strokeWidth: 2.8, color: '#03150c' }) : ''}
                </button>
                <span class="planner-subtask-text">${esc(st.title)}</span>
                <button type="button" class="planner-icon-btn" style="width:24px;height:24px;" data-st-del="${esc(item.id)}::${esc(st.id)}" aria-label="Remove step">
                  ${icon('x', { size: 11 })}
                </button>
              </div>
            `).join('')}
            <div class="planner-subtask-add-row">
              <input type="text" class="planner-subtask-input" data-st-input="${esc(item.id)}" placeholder="+ Add a step and press Enter…" aria-label="Add subtask" />
            </div>
          </div>

          <textarea class="planner-notes-input" data-notes-input="${esc(item.id)}" placeholder="Add notes, links, or context…">${esc(item.notes)}</textarea>

          <div class="planner-detail-actions">
            <div class="planner-detail-btns">
              <button type="button" class="planner-action-chip is-focus" data-focus-task="${esc(item.id)}">
                ${icon('play', { size: 11, fill: '#6ee7b7', color: '#6ee7b7' })}
                <span>Start Focus</span>
              </button>
              <button type="button" class="planner-action-chip" data-tomorrow-id="${esc(item.id)}">
                ${icon('arrow-right', { size: 11 })}
                <span>Move +1 Day</span>
              </button>
              <button type="button" class="planner-action-chip" data-edit-id="${esc(item.id)}">
                ${icon('sliders', { size: 11 })}
                <span>Schedule &amp; Tags</span>
              </button>
            </div>
          </div>
        </div>
      ` : ''}
    </div>
  `;
}

export function renderPlannerOverlay({ accentColor = '#10b981' } = {}) {
  const tk = todayKey();
  const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const monthStr = monthNames[plannerState.month];
  const yearStr = plannerState.year;
  const dayNames = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

  const firstDay = new Date(plannerState.year, plannerState.month, 1);
  const startDay = (firstDay.getDay() + 6) % 7;
  const lastDate = new Date(plannerState.year, plannerState.month + 1, 0).getDate();
  const prevLastDate = new Date(plannerState.year, plannerState.month, 0).getDate();
  const prevYear = plannerState.month === 0 ? plannerState.year - 1 : plannerState.year;
  const prevMonth = plannerState.month === 0 ? 11 : plannerState.month - 1;
  const nextYear = plannerState.month === 11 ? plannerState.year + 1 : plannerState.year;
  const nextMonth = plannerState.month === 11 ? 0 : plannerState.month + 1;

  // Map date -> array of dot colors
  const dateDots = new Map();
  for (const t of todos) {
    if (!t.date) continue;
    if (!dateDots.has(t.date)) dateDots.set(t.date, []);
    const arr = dateDots.get(t.date);
    const col = COLOR_MAP[t.color] || '#34d399';
    if (arr.length < 3) arr.push(col);
  }

  const cells = [];
  for (let i = startDay - 1; i >= 0; i--) {
    const d = prevLastDate - i;
    const dk = calDateKey(prevYear, prevMonth, d);
    cells.push(`<button type="button" class="planner-day-cell is-dim ${dk === plannerState.selectedDate ? 'is-selected' : ''}" data-date="${dk}"><span>${d}</span></button>`);
  }
  for (let d = 1; d <= lastDate; d++) {
    const dk = calDateKey(plannerState.year, plannerState.month, d);
    const isT = dk === tk;
    const isS = dk === plannerState.selectedDate;
    const dots = dateDots.get(dk) || [];
    cells.push(`
      <button type="button" class="planner-day-cell ${isT ? 'is-today' : ''} ${isS ? 'is-selected' : ''}" data-date="${dk}">
        <span>${d}</span>
        ${dots.length ? `<span class="planner-day-dots">${dots.map(c => `<i style="background:${c};"></i>`).join('')}</span>` : ''}
      </button>
    `);
  }
  const totalSlots = cells.length > 35 ? 42 : 35;
  for (let t = 1; cells.length < totalSlots; t++) {
    const dk = calDateKey(nextYear, nextMonth, t);
    cells.push(`<button type="button" class="planner-day-cell is-dim ${dk === plannerState.selectedDate ? 'is-selected' : ''}" data-date="${dk}"><span>${t}</span></button>`);
  }

  const selDateObj = new Date(plannerState.selectedDate + 'T12:00:00');
  const selLabel = isNaN(selDateObj.getTime())
    ? plannerState.selectedDate
    : selDateObj.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  const selLongLabel = isNaN(selDateObj.getTime())
    ? plannerState.selectedDate
    : selDateObj.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });

  const dayAll = todos.filter(t => t.date === plannerState.selectedDate);
  const dayDone = dayAll.filter(t => t.done).length;
  const dayTotal = dayAll.length;
  const dayPct = dayTotal > 0 ? Math.round((dayDone / dayTotal) * 100) : 0;

  const visibleTasks = getVisibleTasks();
  const activeVisible = visibleTasks.filter(t => !t.done);
  const doneVisible = visibleTasks.filter(t => t.done);

  const ringCirc = 50.27; // 2 * pi * 8
  const ringOffset = (ringCirc * (1 - dayPct / 100)).toFixed(2);

  const viewCounts = {
    day: dayAll.filter(t => !t.done).length,
    upcoming: todos.filter(t => !t.done).length,
    starred: todos.filter(t => t.starred && !t.done).length,
    completed: todos.filter(t => t.done).length
  };

  const viewTitle = {
    day: 'To-do list',
    upcoming: 'All Upcoming',
    starred: 'Starred Tasks',
    completed: 'Completed Archive'
  }[plannerState.smartView] || 'To-do list';

  const safeAccent = /^#[0-9a-f]{6}$/i.test(accentColor) && accentColor.toLowerCase() !== '#000000'
    ? accentColor
    : '#10b981';

  // Modal HTML
  let modalHtml = '';
  const m = plannerState.modal;
  if (m) {
    const mDate = m.date || plannerState.selectedDate;
    const mParts = mDate.split('-').map(Number);
    const mY = Number.isFinite(m.calYear) ? m.calYear : (mParts[0] || plannerState.year);
    const mMo = Number.isFinite(m.calMonth) ? m.calMonth : (mParts[1] ? mParts[1] - 1 : plannerState.month);
    const mMonthStr = monthNames[mMo]?.slice(0, 3) || 'Month';
    const mFirst = new Date(mY, mMo, 1);
    const mStart = (mFirst.getDay() + 6) % 7;
    const mLast = new Date(mY, mMo + 1, 0).getDate();
    const mPrevLast = new Date(mY, mMo, 0).getDate();
    const mPrevY = mMo === 0 ? mY - 1 : mY;
    const mPrevM = mMo === 0 ? 11 : mMo - 1;
    const mNextY = mMo === 11 ? mY + 1 : mY;
    const mNextM = mMo === 11 ? 0 : mMo + 1;

    const mCells = [];
    for (let i = mStart - 1; i >= 0; i--) {
      const d = mPrevLast - i;
      const dk = calDateKey(mPrevY, mPrevM, d);
      mCells.push(`<button type="button" class="cal-mini-day is-dim ${dk === mDate ? 'is-selected' : ''}" data-modal-date="${dk}">${d}</button>`);
    }
    for (let d = 1; d <= mLast; d++) {
      const dk = calDateKey(mY, mMo, d);
      const isT = dk === tk;
      const isS = dk === mDate;
      const hasDot = dateDots.get(dk)?.[0];
      mCells.push(`
        <button type="button" class="cal-mini-day ${isT ? 'is-today' : ''} ${isS ? 'is-selected' : ''}" data-modal-date="${dk}">
          <span>${d}</span>
          ${hasDot ? `<i style="background:${hasDot};"></i>` : ''}
        </button>
      `);
    }
    const mSlots = mCells.length > 35 ? 42 : 35;
    for (let t = 1; mCells.length < mSlots; t++) {
      const dk = calDateKey(mNextY, mNextM, t);
      mCells.push(`<button type="button" class="cal-mini-day is-dim ${dk === mDate ? 'is-selected' : ''}" data-modal-date="${dk}">${t}</button>`);
    }

    modalHtml = `
      <div class="planner-modal-backdrop" id="planner-modal-backdrop" role="dialog" aria-modal="true" aria-label="${m.id ? 'Edit Task' : 'New Task'}">
        <div class="planner-modal-card matte-glass-card">
          <div class="planner-modal-cal matte-glass-inset">
            <div class="cal-mini-nav">
              <button type="button" class="cal-nav-btn" id="pl-modal-prev-m" aria-label="Previous month">${icon('chevron-left', { size: 12 })}</button>
              <span class="cal-mini-title">${mMonthStr} ${mY}</span>
              <button type="button" class="cal-nav-btn" id="pl-modal-next-m" aria-label="Next month">${icon('chevron-right', { size: 12 })}</button>
            </div>
            <div class="cal-mini-weekdays">${dayNames.map(d => `<span>${d}</span>`).join('')}</div>
            <div class="cal-mini-grid">${mCells.join('')}</div>
          </div>

          <div class="planner-modal-form">
            <div class="planner-modal-hdr">
              <h3>${m.id ? 'Edit Task' : 'Create New Task'}</h3>
              <button type="button" class="planner-icon-btn" id="pl-modal-close-x" aria-label="Close modal">${icon('x', { size: 15 })}</button>
            </div>
            <input type="text" class="planner-field" id="pl-modal-title" value="${esc(m.title)}" placeholder="Task title…" />
            <div class="planner-field-row">
              <input type="date" class="planner-field" id="pl-modal-date" value="${esc(mDate)}" aria-label="Date" />
              <input type="time" class="planner-field" id="pl-modal-start" value="${esc(m.startTime)}" aria-label="Start time" />
              <input type="time" class="planner-field" id="pl-modal-end" value="${esc(m.endTime)}" aria-label="End time" />
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
              <div class="planner-seg-group" id="pl-modal-prio-group">
                ${['normal', 'high', 'urgent'].map(p => `
                  <button type="button" class="planner-seg-btn ${m.priority === p ? 'active' : ''}" data-modal-prio="${p}">${p[0].toUpperCase() + p.slice(1)}</button>
                `).join('')}
              </div>
              <div class="planner-qa-dots" id="pl-modal-colors">
                ${PLANNER_CATEGORIES.map(c => `
                  <button type="button" class="planner-qa-dot ${m.color === c.id ? 'active' : ''}" data-modal-color="${c.id}" style="background:${c.hex};width:18px;height:18px;" title="${c.label}" aria-label="${c.label}"></button>
                `).join('')}
              </div>
            </div>
            <textarea class="planner-notes-input" id="pl-modal-notes" placeholder="Notes or checklist context…">${esc(m.notes || '')}</textarea>
            <div class="planner-modal-actions">
              ${m.id ? `<button type="button" class="planner-btn-del" id="pl-modal-del">Delete</button>` : ''}
              <button type="button" class="planner-pill-btn" id="pl-modal-cancel">Cancel</button>
              <button type="button" class="planner-pill-btn is-primary" id="pl-modal-save">${m.id ? 'Save Changes' : 'Add Task'}</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  return `
    <div class="planner-root" id="planner-root" data-hit="true" style="--planner-accent:${safeAccent};--planner-accent-2:#0ea5e9;width:100%;height:100%;display:flex;flex-direction:column;">
      <div class="planner-bottom-gradient" aria-hidden="true"></div>
      <div class="planner-noise-overlay" aria-hidden="true"></div>

      <div class="planner-shell">
        <!-- Top Header Bar -->
        <header class="planner-topbar">
          <div class="planner-topbar-left">
            <button type="button" class="planner-pill-btn" id="planner-back-home-btn" title="Back to Island Home">
              ${icon('chevron-left', { size: 15 })}
              <span>Home</span>
            </button>
            <div class="planner-heading-block">
              <h1 class="planner-main-title">${monthStr} ${yearStr}</h1>
              <span class="planner-main-sub">${esc(selLongLabel)}</span>
            </div>
            <button type="button" class="planner-pill-btn" id="planner-today-btn" title="Jump to Today">Today</button>
          </div>

          <div class="planner-search-wrap">
            <span class="planner-search-ico">${icon('search', { size: 14 })}</span>
            <input type="text" class="planner-search-input" id="planner-search-input" value="${esc(plannerState.searchQuery)}" placeholder="Search tasks, steps, notes…" aria-label="Search tasks" />
            ${plannerState.searchQuery
              ? `<button type="button" class="planner-search-clear" id="planner-search-clear" aria-label="Clear search">${icon('x', { size: 11 })}</button>`
              : `<span class="planner-kbd-hint">/</span>`}
          </div>

          <div class="planner-topbar-right">
            <div class="planner-ring-chip" title="Today's completion">
              <svg class="planner-ring-svg" viewBox="0 0 20 20" aria-hidden="true">
                <circle class="planner-ring-bg" cx="10" cy="10" r="8"></circle>
                <circle class="planner-ring-fg" cx="10" cy="10" r="8" stroke-dasharray="${ringCirc}" stroke-dashoffset="${ringOffset}"></circle>
              </svg>
              <span>${dayDone}/${dayTotal} done</span>
            </div>
            <button type="button" class="planner-pill-btn is-primary" id="planner-new-task-btn">
              ${icon('plus', { size: 14 })}
              <span>New Task</span>
            </button>
            <button type="button" class="planner-pill-btn planner-circle-btn" id="planner-close-btn" title="Close (Esc)" aria-label="Close Planner">
              ${icon('x', { size: 15 })}
            </button>
          </div>
        </header>

        <!-- Main Split Workspace -->
        <div class="planner-workspace-grid">
          <!-- Left Column: Matte Glass Calendar & Smart Lists -->
          <aside class="planner-left-col">
            <section class="planner-cal-card matte-glass-card" aria-label="Month Calendar">
              <div class="planner-cal-nav">
                <button type="button" class="planner-nav-circle" id="planner-prev-month" aria-label="Previous month">${icon('chevron-left', { size: 15 })}</button>
                <span class="planner-cal-month-title">${monthStr.slice(0, 3)} ${yearStr}</span>
                <button type="button" class="planner-nav-circle" id="planner-next-month" aria-label="Next month">${icon('chevron-right', { size: 15 })}</button>
              </div>
              <div class="planner-weekdays">
                ${dayNames.map(d => `<span>${d}</span>`).join('')}
              </div>
              <div class="planner-days-grid">
                ${cells.join('')}
              </div>
            </section>

            <section class="planner-sidebar-card matte-glass-card" aria-label="Views and Tags">
              <div class="planner-card-bottom-wash" aria-hidden="true"></div>
              <div>
                <div class="planner-sec-label">Views</div>
                <div class="planner-views-list">
                  <button type="button" class="planner-view-btn ${plannerState.smartView === 'day' ? 'active' : ''}" data-smart-view="day">
                    <span class="planner-view-left">${icon('calendar', { size: 14 })} <span>${plannerState.selectedDate === tk ? 'Today' : esc(selLabel)}</span></span>
                    <span class="planner-view-count">${viewCounts.day}</span>
                  </button>
                  <button type="button" class="planner-view-btn ${plannerState.smartView === 'upcoming' ? 'active' : ''}" data-smart-view="upcoming">
                    <span class="planner-view-left">${icon('list', { size: 14 })} <span>All Upcoming</span></span>
                    <span class="planner-view-count">${viewCounts.upcoming}</span>
                  </button>
                  <button type="button" class="planner-view-btn ${plannerState.smartView === 'starred' ? 'active' : ''}" data-smart-view="starred">
                    <span class="planner-view-left">${icon('star', { size: 14 })} <span>Starred</span></span>
                    <span class="planner-view-count">${viewCounts.starred}</span>
                  </button>
                  <button type="button" class="planner-view-btn ${plannerState.smartView === 'completed' ? 'active' : ''}" data-smart-view="completed">
                    <span class="planner-view-left">${icon('check-circle', { size: 14 })} <span>Completed</span></span>
                    <span class="planner-view-count">${viewCounts.completed}</span>
                  </button>
                </div>
              </div>

              <div>
                <div class="planner-sec-label">Categories</div>
                <div class="planner-tags-grid">
                  <button type="button" class="planner-tag-chip ${plannerState.categoryFilter === 'all' ? 'active' : ''}" data-cat-filter="all">All</button>
                  ${PLANNER_CATEGORIES.map(c => `
                    <button type="button" class="planner-tag-chip ${plannerState.categoryFilter === c.id ? 'active' : ''}" data-cat-filter="${c.id}">
                      <span class="planner-tag-dot" style="background:${c.hex};"></span>
                      <span>${c.label}</span>
                    </button>
                  `).join('')}
                </div>
              </div>

              <div class="planner-sidebar-footer">
                <span style="font-family:var(--font-mono);font-size:10.5px;color:rgba(255,255,255,0.45);">
                  ${todos.filter(t => !t.done).length} active total
                </span>
                ${todos.some(t => t.done) ? `
                  <button type="button" class="planner-clear-btn" id="planner-clear-done-btn">Clear Done</button>
                ` : ''}
              </div>
            </section>
          </aside>

          <!-- Right Column: Hero Matte Glass To-Do Workspace -->
          <main class="planner-todo-card matte-glass-card" aria-label="To-do workspace">
            <div class="planner-card-bottom-wash" aria-hidden="true"></div>

            <div class="planner-todo-hdr">
              <div class="planner-todo-title-wrap">
                <span class="planner-todo-icon">${icon('check', { size: 17 })}</span>
                <div>
                  <h2 class="planner-todo-heading">${viewTitle}</h2>
                  <span class="planner-todo-date-badge">
                    ${plannerState.smartView === 'day' ? esc(selLongLabel) : `${visibleTasks.length} matching task${visibleTasks.length === 1 ? '' : 's'}`}
                  </span>
                </div>
              </div>

              <div class="planner-todo-controls">
                <div class="planner-seg-group">
                  <button type="button" class="planner-seg-btn ${plannerState.statusFilter === 'all' ? 'active' : ''}" data-status-filter="all">All</button>
                  <button type="button" class="planner-seg-btn ${plannerState.statusFilter === 'active' ? 'active' : ''}" data-status-filter="active">Pending</button>
                  <button type="button" class="planner-seg-btn ${plannerState.statusFilter === 'done' ? 'active' : ''}" data-status-filter="done">Done</button>
                </div>
                <div class="planner-seg-group">
                  <button type="button" class="planner-seg-btn ${plannerState.sortBy === 'time' ? 'active' : ''}" data-sort-by="time">Time</button>
                  <button type="button" class="planner-seg-btn ${plannerState.sortBy === 'priority' ? 'active' : ''}" data-sort-by="priority">Priority</button>
                </div>
              </div>
            </div>

            <!-- Instant Inline Quick-Add Composer -->
            <div class="planner-quick-add">
              <span class="planner-qa-plus">${icon('plus', { size: 14 })}</span>
              <input type="text" class="planner-qa-input" id="planner-qa-input" value="${esc(plannerState.draftTitle)}" placeholder="Add a task for ${esc(selLabel)}… (Enter to add)" aria-label="Quick add task" />
              <div class="planner-qa-meta">
                <input type="time" class="planner-qa-time" id="planner-qa-time" value="${esc(plannerState.draftTime)}" aria-label="Task time" />
                <button type="button" class="planner-qa-prio-btn" id="planner-qa-prio" data-prio="${plannerState.draftPriority}" title="Cycle priority">
                  ${icon('flag', { size: 11 })}
                  <span>${plannerState.draftPriority[0].toUpperCase() + plannerState.draftPriority.slice(1)}</span>
                </button>
                <div class="planner-qa-dots">
                  ${PLANNER_CATEGORIES.map(c => `
                    <button type="button" class="planner-qa-dot ${plannerState.draftColor === c.id ? 'active' : ''}" data-qa-color="${c.id}" style="background:${c.hex};" title="${c.label}" aria-label="${c.label}"></button>
                  `).join('')}
                </div>
                <button type="button" class="planner-qa-submit" id="planner-qa-submit">Add</button>
              </div>
            </div>

            <!-- Task List -->
            <div class="planner-task-list" id="planner-task-list">
              ${visibleTasks.length ? `
                ${activeVisible.map(item => renderTaskRow(item, plannerState.smartView !== 'day')).join('')}
                ${doneVisible.length ? `
                  ${activeVisible.length ? `<div class="planner-section-divider">Completed (${doneVisible.length})</div>` : ''}
                  ${doneVisible.map(item => renderTaskRow(item, plannerState.smartView !== 'day')).join('')}
                ` : ''}
              ` : `
                <div class="planner-empty">
                  <div class="planner-empty-ico">${icon('sparkles', { size: 22 })}</div>
                  <h4>${plannerState.searchQuery ? 'No matching tasks' : (dayTotal > 0 && plannerState.statusFilter === 'active' ? 'All caught up!' : 'Nothing scheduled yet')}</h4>
                  <p>${plannerState.searchQuery ? 'Try clearing your search or category filter.' : 'Type above and press Enter to add your first task.'}</p>
                </div>
              `}
            </div>

            <!-- Bottom Progress Footer -->
            <div class="planner-todo-footer">
              <div class="planner-prog-meta">
                <span>${dayDone} OF ${dayTotal} COMPLETED</span>
                <span>${dayPct}%</span>
              </div>
              <div class="planner-prog-track">
                <div class="planner-prog-fill" style="width:${dayPct}%;"></div>
              </div>
            </div>
          </main>
        </div>
      </div>

      ${modalHtml}
    </div>
  `;
}

export function mountPlannerOverlay(containerEl, callbacks = {}) {
  if (!containerEl) return;
  const { onBackHome, onClose, onStartFocus, onTodosChanged, getAccentColor } = callbacks;

  const rerender = (focusSelector = null) => {
    const accentColor = typeof getAccentColor === 'function' ? getAccentColor() : '#10b981';
    containerEl.innerHTML = renderPlannerOverlay({ accentColor });
    bindEvents();
    if (focusSelector) {
      requestAnimationFrame(() => {
        const el = containerEl.querySelector(focusSelector);
        if (el) {
          el.focus();
          if (typeof el.setSelectionRange === 'function' && typeof el.value === 'string') {
            el.setSelectionRange(el.value.length, el.value.length);
          }
        }
      });
    }
  };

  const commitTodos = () => {
    savePlannerTodos(todos);
    if (typeof onTodosChanged === 'function') onTodosChanged(getTodayTasksForHome());
  };

  const openModal = (existing = null) => {
    plannerState.modal = existing
      ? { ...existing, calYear: undefined, calMonth: undefined }
      : {
          id: '',
          title: '',
          date: plannerState.selectedDate,
          startTime: plannerState.draftTime || '10:00',
          endTime: '11:00',
          color: plannerState.draftColor || 'emerald',
          priority: plannerState.draftPriority || 'normal',
          notes: ''
        };
    rerender('#pl-modal-title');
  };

  const addQuickTask = () => {
    const inp = containerEl.querySelector('#planner-qa-input');
    const title = (inp?.value || plannerState.draftTitle || '').trim();
    if (!title) {
      inp?.focus();
      return;
    }
    const timeVal = containerEl.querySelector('#planner-qa-time')?.value || plannerState.draftTime || '';
    const newTask = normalizeTask({
      id: 't_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      date: plannerState.selectedDate,
      title,
      startTime: timeVal,
      endTime: '',
      color: plannerState.draftColor || 'emerald',
      priority: plannerState.draftPriority || 'normal',
      done: false
    });
    todos.unshift(newTask);
    plannerState.draftTitle = '';
    plannerState.draftTime = '';
    if (plannerState.smartView === 'completed') plannerState.smartView = 'day';
    commitTodos();
    rerender('#planner-qa-input');
  };

  function bindEvents() {
    containerEl.querySelector('#planner-back-home-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      onBackHome?.();
    });
    containerEl.querySelector('#planner-close-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      onClose?.();
    });
    containerEl.querySelector('#planner-today-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const n = new Date();
      plannerState.year = n.getFullYear();
      plannerState.month = n.getMonth();
      plannerState.selectedDate = calDateKey(n.getFullYear(), n.getMonth(), n.getDate());
      plannerState.smartView = 'day';
      rerender();
    });
    containerEl.querySelector('#planner-new-task-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      openModal(null);
    });

    // Search
    const searchEl = containerEl.querySelector('#planner-search-input');
    searchEl?.addEventListener('input', (e) => {
      plannerState.searchQuery = e.target.value;
      rerender('#planner-search-input');
    });
    containerEl.querySelector('#planner-search-clear')?.addEventListener('click', (e) => {
      e.stopPropagation();
      plannerState.searchQuery = '';
      rerender('#planner-search-input');
    });

    // Month nav & calendar day clicks
    containerEl.querySelector('#planner-prev-month')?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (plannerState.month === 0) { plannerState.month = 11; plannerState.year--; }
      else plannerState.month--;
      rerender();
    });
    containerEl.querySelector('#planner-next-month')?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (plannerState.month === 11) { plannerState.month = 0; plannerState.year++; }
      else plannerState.month++;
      rerender();
    });
    containerEl.querySelectorAll('.planner-day-cell[data-date]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const dk = btn.getAttribute('data-date');
        if (!dk) return;
        plannerState.selectedDate = dk;
        plannerState.smartView = 'day';
        const pts = dk.split('-').map(Number);
        if (pts.length === 3) {
          plannerState.year = pts[0];
          plannerState.month = pts[1] - 1;
        }
        rerender();
      });
    });

    // Smart views & filters
    containerEl.querySelectorAll('[data-smart-view]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        plannerState.smartView = btn.getAttribute('data-smart-view') || 'day';
        rerender();
      });
    });
    containerEl.querySelectorAll('[data-cat-filter]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        plannerState.categoryFilter = btn.getAttribute('data-cat-filter') || 'all';
        rerender();
      });
    });
    containerEl.querySelectorAll('[data-status-filter]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        plannerState.statusFilter = btn.getAttribute('data-status-filter') || 'all';
        rerender();
      });
    });
    containerEl.querySelectorAll('[data-sort-by]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        plannerState.sortBy = btn.getAttribute('data-sort-by') || 'time';
        rerender();
      });
    });
    containerEl.querySelector('#planner-clear-done-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      todos = todos.filter(t => !t.done);
      commitTodos();
      rerender();
    });

    // Quick add composer
    const qaInput = containerEl.querySelector('#planner-qa-input');
    qaInput?.addEventListener('input', (e) => { plannerState.draftTitle = e.target.value; });
    qaInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addQuickTask();
      }
    });
    containerEl.querySelector('#planner-qa-time')?.addEventListener('change', (e) => {
      plannerState.draftTime = e.target.value;
    });
    containerEl.querySelector('#planner-qa-prio')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = PRIORITY_CYCLE.indexOf(plannerState.draftPriority);
      plannerState.draftPriority = PRIORITY_CYCLE[(idx + 1) % PRIORITY_CYCLE.length];
      rerender('#planner-qa-input');
    });
    containerEl.querySelectorAll('[data-qa-color]').forEach(dot => {
      dot.addEventListener('click', (e) => {
        e.stopPropagation();
        plannerState.draftColor = dot.getAttribute('data-qa-color') || 'emerald';
        rerender('#planner-qa-input');
      });
    });
    containerEl.querySelector('#planner-qa-submit')?.addEventListener('click', (e) => {
      e.stopPropagation();
      addQuickTask();
    });

    // Task rows actions
    containerEl.querySelectorAll('[data-toggle-id]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-toggle-id');
        todos = todos.map(t => t.id === id ? { ...t, done: !t.done } : t);
        commitTodos();
        rerender();
      });
    });
    containerEl.querySelectorAll('[data-star-id]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-star-id');
        todos = todos.map(t => t.id === id ? { ...t, starred: !t.starred } : t);
        commitTodos();
        rerender();
      });
    });
    containerEl.querySelectorAll('[data-edit-id]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-edit-id');
        const found = todos.find(t => t.id === id);
        if (found) openModal(found);
      });
    });
    containerEl.querySelectorAll('[data-del-id]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-del-id');
        todos = todos.filter(t => t.id !== id);
        if (plannerState.expandedId === id) plannerState.expandedId = null;
        commitTodos();
        rerender();
      });
    });
    containerEl.querySelectorAll('[data-expand-id]').forEach(row => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        const id = row.getAttribute('data-expand-id');
        plannerState.expandedId = plannerState.expandedId === id ? null : id;
        rerender();
      });
    });
    containerEl.querySelectorAll('[data-chevron-id]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-chevron-id');
        plannerState.expandedId = plannerState.expandedId === id ? null : id;
        rerender();
      });
    });

    // Subtasks, notes & detail actions
    containerEl.querySelectorAll('[data-st-toggle]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const [tid, sid] = (btn.getAttribute('data-st-toggle') || '').split('::');
        todos = todos.map(t => t.id !== tid ? t : {
          ...t,
          subtasks: t.subtasks.map(s => s.id === sid ? { ...s, done: !s.done } : s)
        });
        commitTodos();
        rerender();
      });
    });
    containerEl.querySelectorAll('[data-st-del]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const [tid, sid] = (btn.getAttribute('data-st-del') || '').split('::');
        todos = todos.map(t => t.id !== tid ? t : {
          ...t,
          subtasks: t.subtasks.filter(s => s.id !== sid)
        });
        commitTodos();
        rerender();
      });
    });
    containerEl.querySelectorAll('[data-st-input]').forEach(inp => {
      inp.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const tid = inp.getAttribute('data-st-input');
        const txt = inp.value.trim();
        if (!txt) return;
        todos = todos.map(t => t.id !== tid ? t : {
          ...t,
          subtasks: [...t.subtasks, { id: 'st_' + Date.now().toString(36), title: txt, done: false }]
        });
        commitTodos();
        rerender(`[data-st-input="${tid}"]`);
      });
    });
    containerEl.querySelectorAll('[data-notes-input]').forEach(area => {
      area.addEventListener('input', (e) => {
        const tid = area.getAttribute('data-notes-input');
        const val = e.target.value;
        todos = todos.map(t => t.id === tid ? { ...t, notes: val } : t);
        commitTodos();
      });
    });
    containerEl.querySelectorAll('[data-tomorrow-id]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-tomorrow-id');
        todos = todos.map(t => t.id === id ? { ...t, date: addDaysToKey(t.date, 1) } : t);
        commitTodos();
        rerender();
      });
    });
    containerEl.querySelectorAll('[data-focus-task]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-focus-task');
        const found = todos.find(t => t.id === id);
        onStartFocus?.(found || null);
      });
    });

    // Modal events
    if (plannerState.modal) {
      const syncDraft = () => {
        const m = plannerState.modal;
        if (!m) return;
        const t = containerEl.querySelector('#pl-modal-title');
        const d = containerEl.querySelector('#pl-modal-date');
        const s = containerEl.querySelector('#pl-modal-start');
        const e = containerEl.querySelector('#pl-modal-end');
        const n = containerEl.querySelector('#pl-modal-notes');
        if (t) m.title = t.value;
        if (d && d.value) m.date = d.value;
        if (s) m.startTime = s.value;
        if (e) m.endTime = e.value;
        if (n) m.notes = n.value;
      };
      const closeModal = () => {
        plannerState.modal = null;
        rerender();
      };
      containerEl.querySelector('#planner-modal-backdrop')?.addEventListener('click', (e) => {
        if (e.target.id === 'planner-modal-backdrop') closeModal();
      });
      containerEl.querySelector('#pl-modal-close-x')?.addEventListener('click', closeModal);
      containerEl.querySelector('#pl-modal-cancel')?.addEventListener('click', closeModal);
      containerEl.querySelector('#pl-modal-prev-m')?.addEventListener('click', (e) => {
        e.stopPropagation();
        syncDraft();
        const y = Number.isFinite(plannerState.modal.calYear) ? plannerState.modal.calYear : plannerState.year;
        const mo = Number.isFinite(plannerState.modal.calMonth) ? plannerState.modal.calMonth : plannerState.month;
        if (mo === 0) { plannerState.modal.calMonth = 11; plannerState.modal.calYear = y - 1; }
        else { plannerState.modal.calMonth = mo - 1; plannerState.modal.calYear = y; }
        rerender();
      });
      containerEl.querySelector('#pl-modal-next-m')?.addEventListener('click', (e) => {
        e.stopPropagation();
        syncDraft();
        const y = Number.isFinite(plannerState.modal.calYear) ? plannerState.modal.calYear : plannerState.year;
        const mo = Number.isFinite(plannerState.modal.calMonth) ? plannerState.modal.calMonth : plannerState.month;
        if (mo === 11) { plannerState.modal.calMonth = 0; plannerState.modal.calYear = y + 1; }
        else { plannerState.modal.calMonth = mo + 1; plannerState.modal.calYear = y; }
        rerender();
      });
      containerEl.querySelectorAll('.cal-mini-day[data-modal-date]').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          syncDraft();
          const dk = btn.getAttribute('data-modal-date');
          if (!dk) return;
          plannerState.modal.date = dk;
          const pts = dk.split('-').map(Number);
          if (pts.length === 3) {
            plannerState.modal.calYear = pts[0];
            plannerState.modal.calMonth = pts[1] - 1;
          }
          rerender();
        });
      });
      containerEl.querySelectorAll('[data-modal-prio]').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          syncDraft();
          plannerState.modal.priority = btn.getAttribute('data-modal-prio') || 'normal';
          rerender();
        });
      });
      containerEl.querySelectorAll('[data-modal-color]').forEach(dot => {
        dot.addEventListener('click', (e) => {
          e.stopPropagation();
          syncDraft();
          plannerState.modal.color = dot.getAttribute('data-modal-color') || 'emerald';
          rerender();
        });
      });
      containerEl.querySelector('#pl-modal-del')?.addEventListener('click', (e) => {
        e.stopPropagation();
        todos = todos.filter(t => t.id !== plannerState.modal.id);
        plannerState.modal = null;
        commitTodos();
        rerender();
      });
      containerEl.querySelector('#pl-modal-save')?.addEventListener('click', (e) => {
        e.stopPropagation();
        syncDraft();
        const m = plannerState.modal;
        const title = (m.title || '').trim();
        if (!title) {
          containerEl.querySelector('#pl-modal-title')?.focus();
          return;
        }
        if (m.id) {
          todos = todos.map(t => t.id === m.id ? normalizeTask({ ...t, ...m, title }) : t);
        } else {
          todos.unshift(normalizeTask({ ...m, id: 't_' + Date.now().toString(36), title, done: false }));
        }
        plannerState.selectedDate = m.date || plannerState.selectedDate;
        const pts = plannerState.selectedDate.split('-').map(Number);
        if (pts.length === 3) {
          plannerState.year = pts[0];
          plannerState.month = pts[1] - 1;
        }
        plannerState.modal = null;
        commitTodos();
        rerender();
      });
    }
  }

  rerender();
  return { rerender };
}
