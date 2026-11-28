import { useCallback, useEffect, useState } from 'react';
import { BatteryCharging, BatteryMedium, Lock, Unlock, Monitor, WifiOff } from 'lucide-react';
import { connect } from '../connect/api';
import type { PlainLogItem, PlainLogSummary } from '../api';
import { PlainActivityList, PlainActivityRow } from '../components/PlainActivity';
import { useDeviceStatus } from './useDeviceStatus';

/**
 * Seeing the laptop from the phone.
 *
 * The phone could start things on the laptop and watch a request it had just
 * sent, but had no way to answer the two questions people actually have when
 * they are away from it: "is my laptop okay?" and "what has Sakhi been doing
 * on it?". The glance strip answers the first (online, battery, Sakhi's lock,
 * what it is busy with now); the activity list answers the second, in the
 * same plain sentences the desktop Logs page uses.
 */

export function LaptopGlance({ online, busy, onOpen }: { online: boolean; busy?: string | null; onOpen: () => void }) {
  const { status } = useDeviceStatus(online, 15_000);
  const battery = status?.system?.battery ?? null;
  const locked = status?.sakhi?.locked;
  return (
    <button type="button" className="mb-glance-strip" onClick={onOpen} aria-label="Open the Laptop tab">
      <span className={`mb-gs-item ${online ? 'is-on' : 'is-off'}`}>
        {online ? <Monitor size={14} strokeWidth={1.6} /> : <WifiOff size={14} strokeWidth={1.6} />}
        {online ? 'Laptop online' : 'Laptop offline'}
      </span>
      {online && battery ? (
        <span className="mb-gs-item">
          {battery.charging ? <BatteryCharging size={14} strokeWidth={1.6} /> : <BatteryMedium size={14} strokeWidth={1.6} />}
          {Math.round(battery.percent)}%{battery.charging ? ' · charging' : ''}
        </span>
      ) : null}
      {online && locked !== undefined ? (
        <span className="mb-gs-item">
          {locked ? <Lock size={14} strokeWidth={1.6} /> : <Unlock size={14} strokeWidth={1.6} />}
          {locked ? 'Sakhi locked' : 'Sakhi unlocked'}
        </span>
      ) : null}
      {online && busy ? <span className="mb-gs-item is-busy"><span className="mb-gs-pulse" aria-hidden="true" />{busy}</span> : null}
    </button>
  );
}

export function ActivityCard({ online, full = false }: { online: boolean; full?: boolean }) {
  const [data, setData] = useState<{ items: PlainLogItem[]; summary: PlainLogSummary; limited: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(full);

  const load = useCallback(async () => {
    try { setData(await connect.activity(full ? 60 : 30)); setFailed(false); }
    catch { setFailed(true); }
  }, [full]);
  useEffect(() => {
    if (!online) return;
    void load();
    const t = window.setInterval(() => { if (!document.hidden) void load(); }, 15_000);
    return () => window.clearInterval(t);
  }, [online, load]);

  if (!online && !data) return null;
  const items = data?.items ?? [];
  const shown = expanded ? items : items.slice(0, 4);
  const s = data?.summary;

  return (
    <section className="mb-block mb-activity" aria-label="What Sakhi did">
      <header className="mb-activity-head">
        <h2 className="mb-block-title">What Sakhi did</h2>
        {s && s.done + s.blocked + s.waiting + s.failed > 0 ? (
          <span className="mb-activity-sum">
            {s.done} done{s.blocked ? ` · ${s.blocked} blocked` : ''}{s.waiting ? ` · ${s.waiting} need you` : ''}
          </span>
        ) : null}
      </header>
      {failed && !data ? <p className="pa-empty">Couldn't load the laptop's activity.</p>
        : !data ? <p className="pa-empty">Loading…</p>
        : expanded ? <PlainActivityList items={shown} empty="Nothing in the last two days." />
        : shown.length ? <ul className="pa-list">{shown.map((i) => <PlainActivityRow key={i.id} item={i} />)}</ul>
        : <p className="pa-empty">Nothing in the last two days.</p>}
      {data?.limited ? (
        <p className="mb-activity-note">
          Showing only what this phone asked for. To see everything Sakhi does on the laptop, turn on
          “Security controls” for this phone on the laptop (Phone Connection → Manage).
        </p>
      ) : null}
      {!full && items.length > 4 ? (
        <button type="button" className="mb-activity-more" onClick={() => setExpanded((v) => !v)}>
          {expanded ? 'Show less' : `Show all ${items.length}`}
        </button>
      ) : null}
    </section>
  );
}
