import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Plus, Clock, CalendarDays, Check, Trash2 } from 'lucide-react';
import { connect, type CalEvent, type Task } from '../connect/api';
import type { useWorkspace } from '../connect/useWorkspace';

/**
 * The calendar, on the phone.
 *
 * The same workspace the desktop Calendar and Planner draw: a task with a time
 * is on its day here, an event is too. Adding one here puts it on the laptop's
 * calendar a second later. A month grid to find a day, the day's agenda under
 * it, and one field to add to it.
 */

type Ws = ReturnType<typeof useWorkspace>;

interface Entry {
  id: string;
  kind: 'task' | 'event';
  title: string;
  at: Date;
  end: Date | null;
  allDay: boolean;
  done: boolean;
  raw: Task | CalEvent;
}

const pad = (n: number) => String(n).padStart(2, '0');
const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d: Date, n: number) => { const c = new Date(d); c.setDate(c.getDate() + n); return c; };
const startOfWeek = (d: Date) => addDays(new Date(d.getFullYear(), d.getMonth(), d.getDate()), -((d.getDay() + 6) % 7));
const WEEKDAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const time = (d: Date) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

export default function MobileCalendar({ ws }: { ws: Ws }) {
  const [selected, setSelected] = useState(() => new Date());
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [clock, setClock] = useState(() => {
    const d = new Date(Date.now() + 3600_000);
    return `${pad(d.getHours())}:00`;
  });
  const [kind, setKind] = useState<'task' | 'event'>('task');
  const [error, setError] = useState<string | null>(null);

  const entries = useMemo<Entry[]>(() => {
    const out: Entry[] = [];
    for (const t of ws.tasks) {
      if (!t.dueAt) continue;
      out.push({ id: `t:${t.id}`, kind: 'task', title: t.title, at: new Date(t.dueAt), end: null, allDay: false, done: t.status === 'done', raw: t });
    }
    for (const e of ws.events) {
      out.push({ id: `e:${e.id}`, kind: 'event', title: e.title, at: new Date(e.startsAt), end: e.endsAt ? new Date(e.endsAt) : null, allDay: e.allDay, done: false, raw: e });
    }
    return out.sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.at.getTime() - b.at.getTime());
  }, [ws.tasks, ws.events]);

  const byDay = useMemo(() => {
    const m = new Map<string, Entry[]>();
    for (const e of entries) {
      const k = dayKey(e.at);
      const list = m.get(k);
      if (list) list.push(e); else m.set(k, [e]);
    }
    return m;
  }, [entries]);

  const cells = useMemo(() => {
    const start = startOfWeek(month);
    return Array.from({ length: 42 }, (_, i) => addDays(start, i));
  }, [month]);

  const today = dayKey(new Date());
  const selKey = dayKey(selected);
  const dayList = byDay.get(selKey) ?? [];
  const unscheduled = ws.tasks.filter((t) => !t.dueAt && t.status === 'open');

  const add = async () => {
    const name = title.trim();
    if (!name) return;
    const [h, m] = clock.split(':').map(Number);
    const at = new Date(selected.getFullYear(), selected.getMonth(), selected.getDate(), h || 0, m || 0);
    setError(null);
    try {
      if (kind === 'task') {
        const { task } = await connect.createTask({ title: name, dueAt: at.toISOString() });
        ws.apply({ entityType: 'task', entityId: task.id, operation: 'created', payload: task });
      } else {
        const { event } = await connect.createEvent({ title: name, startsAt: at.toISOString(), endsAt: new Date(at.getTime() + 3600_000).toISOString() });
        ws.apply({ entityType: 'calendar', entityId: event.id, operation: 'created', payload: event });
      }
      setTitle('');
      setAdding(false);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const toggle = (e: Entry) => {
    if (e.kind !== 'task') return;
    const t = e.raw as Task;
    connect.updateTask(t.id, { status: t.status === 'done' ? 'open' : 'done' })
      .then(({ task }) => ws.apply({ entityType: 'task', entityId: task.id, operation: 'updated', payload: task }))
      .catch(() => {});
  };

  const remove = (e: Entry) => {
    const id = e.raw.id;
    const p = e.kind === 'task' ? connect.deleteTask(id) : connect.deleteEvent(id);
    p.then(() => ws.apply({ entityType: e.kind === 'task' ? 'task' : 'calendar', entityId: id, operation: 'deleted', payload: { id } }))
      .catch(() => {});
  };

  const monthLabel = month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const selLabel = selKey === today ? 'Today'
    : selected.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });

  return (
    <div className="mb-page mb-cal">
      <header className="mb-page-head mb-cal-head">
        <h1>Calendar</h1>
        <button
          type="button"
          className="mb-cal-today"
          onClick={() => { const n = new Date(); setSelected(n); setMonth(new Date(n.getFullYear(), n.getMonth(), 1)); }}
        >
          Today
        </button>
      </header>

      <section className="mb-cal-month" aria-label={monthLabel}>
        <div className="mb-cal-nav">
          <button type="button" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} aria-label="Previous month">
            <ChevronLeft size={18} strokeWidth={1.6} />
          </button>
          <span>{monthLabel}</span>
          <button type="button" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} aria-label="Next month">
            <ChevronRight size={18} strokeWidth={1.6} />
          </button>
        </div>
        <div className="mb-cal-grid" role="grid">
          {WEEKDAYS.map((d, i) => <span key={`h${i}`} className="mb-cal-wd">{d}</span>)}
          {cells.map((d) => {
            const k = dayKey(d);
            const n = byDay.get(k)?.length ?? 0;
            return (
              <button
                key={k}
                type="button"
                className={[
                  'mb-cal-day',
                  d.getMonth() !== month.getMonth() ? 'is-out' : '',
                  k === today ? 'is-today' : '',
                  k === selKey ? 'is-sel' : '',
                ].join(' ')}
                onClick={() => setSelected(d)}
                aria-label={`${d.toDateString()}${n ? `, ${n} items` : ''}`}
              >
                <span>{d.getDate()}</span>
                {n ? <i className="mb-cal-dots">{Array.from({ length: Math.min(3, n) }).map((_, j) => <b key={j} />)}</i> : null}
              </button>
            );
          })}
        </div>
      </section>

      <div className="mb-cal-dayhead">
        <h2>{selLabel}</h2>
        <button type="button" className="mb-cal-add" onClick={() => setAdding((v) => !v)} aria-expanded={adding}>
          <Plus size={16} strokeWidth={1.8} /> Add
        </button>
      </div>

      {adding ? (
        <form className="mb-cal-form" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <input
            className="mb-cal-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={kind === 'task' ? 'What needs doing?' : 'What’s happening?'}
            autoFocus
            enterKeyHint="done"
          />
          <div className="mb-cal-form-row">
            <div className="mb-seg mb-cal-kind">
              <button type="button" className={kind === 'task' ? 'is-on' : ''} onClick={() => setKind('task')}>Task</button>
              <button type="button" className={kind === 'event' ? 'is-on' : ''} onClick={() => setKind('event')}>Event</button>
            </div>
            <label className="mb-cal-time">
              <Clock size={14} strokeWidth={1.6} />
              <input type="time" value={clock} onChange={(e) => setClock(e.target.value)} />
            </label>
            <button type="submit" className="mb-cal-save" disabled={!title.trim()}>Save</button>
          </div>
          {error ? <p className="mb-cal-error">{error}</p> : null}
        </form>
      ) : null}

      <ul className="mb-cal-agenda">
        {dayList.map((e) => (
          <li key={e.id} className={`mb-cal-item is-${e.kind} ${e.done ? 'is-done' : ''}`}>
            <span className="mb-cal-when">
              {e.allDay ? 'All day' : time(e.at)}
              {e.end && !e.allDay ? <small>{time(e.end)}</small> : null}
            </span>
            <span className="mb-cal-bar" aria-hidden="true" />
            <button
              type="button"
              className="mb-cal-body"
              onClick={() => toggle(e)}
              disabled={e.kind !== 'task'}
              aria-label={e.kind === 'task' ? `${e.done ? 'Reopen' : 'Complete'} ${e.title}` : e.title}
            >
              <span className="mb-cal-title">{e.title}</span>
              <span className="mb-cal-meta">
                {e.kind === 'task'
                  ? <>{e.done ? <Check size={12} strokeWidth={2} /> : null}{e.done ? 'Done' : 'Task'}</>
                  : <><CalendarDays size={12} strokeWidth={1.6} />Event</>}
              </span>
            </button>
            <button type="button" className="mb-cal-del" onClick={() => remove(e)} aria-label={`Delete ${e.title}`}>
              <Trash2 size={15} strokeWidth={1.5} />
            </button>
          </li>
        ))}
        {!dayList.length ? <li className="mb-empty">Nothing on this day.</li> : null}
      </ul>

      {selKey === today && unscheduled.length ? (
        <>
          <h2 className="mb-block-title">No date yet · {unscheduled.length}</h2>
          <ul className="mb-cal-agenda">
            {unscheduled.slice(0, 12).map((t) => (
              <li key={t.id} className="mb-cal-item is-task">
                <span className="mb-cal-when">—</span>
                <span className="mb-cal-bar" aria-hidden="true" />
                <button
                  type="button"
                  className="mb-cal-body"
                  onClick={() => connect.updateTask(t.id, { status: 'done' })
                    .then(({ task }) => ws.apply({ entityType: 'task', entityId: task.id, operation: 'updated', payload: task }))
                    .catch(() => {})}
                >
                  <span className="mb-cal-title">{t.title}</span>
                  <span className="mb-cal-meta">Tap to complete</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
