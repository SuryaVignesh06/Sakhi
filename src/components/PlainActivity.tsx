import {
  AlertTriangle, AppWindow, Check, Clock, FileText, Globe, Keyboard, Lock, MessageSquare, Monitor, Music,
  Settings as Gear, ShieldCheck, Smartphone, X,
} from 'lucide-react';
import type { PlainLogItem, PlainLogTone } from '../api';
import './PlainActivity.css';

/**
 * What Sakhi did, as a list a person can read: one sentence per thing, the
 * day it happened, who it was for, and whether it went through. Shared by the
 * desktop Logs page and the phone's home screen. The words come from the
 * server (gateway/plainLog.ts); this only lays them out.
 */

const ICONS = {
  app: AppWindow, screen: Monitor, file: FileText, web: Globe, lock: Lock, phone: Smartphone,
  shield: ShieldCheck, music: Music, keyboard: Keyboard, gear: Gear, chat: MessageSquare, alert: AlertTriangle,
} as const;

export const TONE_WORD: Record<PlainLogTone, string> = {
  done: 'Done', blocked: 'Blocked', waiting: 'Needs you', failed: "Didn't work", info: 'Note',
};

const TONE_MARK: Record<PlainLogTone, typeof Check> = { done: Check, blocked: X, waiting: Clock, failed: AlertTriangle, info: ShieldCheck };

const dayKey = (iso: string) => new Date(iso).toDateString();

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
}

export function timeOf(iso: string): string {
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function PlainActivityRow({ item, onOpen }: { item: PlainLogItem; onOpen?: (item: PlainLogItem) => void }) {
  const Icon = ICONS[item.icon] ?? ShieldCheck;
  const Mark = TONE_MARK[item.tone];
  const body = (
    <>
      <span className="pa-icon" aria-hidden="true"><Icon size={16} strokeWidth={1.7} /></span>
      <span className="pa-text">
        <span className="pa-title">
          {item.title}
          {item.count > 1 ? <span className="pa-count">×{item.count}</span> : null}
        </span>
        {item.detail ? <span className="pa-detail">{item.detail}</span> : null}
        <span className="pa-meta">{item.who} · {timeOf(item.at)}</span>
      </span>
      {item.tone === 'info' ? <span /> : <span className={`pa-tone is-${item.tone}`}><Mark size={12} strokeWidth={2.4} aria-hidden="true" />{TONE_WORD[item.tone]}</span>}
    </>
  );
  return (
    <li className={`pa-row is-${item.tone}`}>
      {onOpen ? <button type="button" className="pa-row-btn" onClick={() => onOpen(item)}>{body}</button> : <div className="pa-row-btn">{body}</div>}
    </li>
  );
}

/** Rows grouped under "Today", "Yesterday", or the date. */
export function PlainActivityList({ items, onOpen, empty }: { items: PlainLogItem[]; onOpen?: (item: PlainLogItem) => void; empty?: string }) {
  if (!items.length) return <p className="pa-empty">{empty ?? 'Nothing has happened yet.'}</p>;
  const groups: { key: string; label: string; items: PlainLogItem[] }[] = [];
  for (const item of items) {
    const key = dayKey(item.at);
    const last = groups[groups.length - 1];
    if (last?.key === key) last.items.push(item);
    else groups.push({ key, label: dayLabel(item.at), items: [item] });
  }
  return (
    <div className="pa">
      {groups.map((g) => (
        <section key={g.key} className="pa-day">
          <h3 className="pa-day-label">{g.label}</h3>
          <ul className="pa-list">
            {g.items.map((item) => <PlainActivityRow key={item.id} item={item} onOpen={onOpen} />)}
          </ul>
        </section>
      ))}
    </div>
  );
}
