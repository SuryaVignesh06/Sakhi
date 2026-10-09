import React, { useCallback, useEffect, useState } from 'react';
import { Monitor, Smartphone, Plus, ChevronRight, ShieldAlert } from 'lucide-react';
import { connect, type Device } from './api';
import { askPin } from '../security/PinPrompt';
import { trustApi } from '../security/trustApi';
import SakhiConnect from './SakhiConnect';
import './DevicesView.css';

/**
 * Connected devices, their permissions, and what they have done.
 *
 * Three things on one page because they are one subject: a device is a thing
 * you trust, the permissions are the shape of that trust, and the history is
 * how you check it was warranted. Splitting them across tabs would mean the
 * page that grants screen control never shows what was captured with it.
 */

const RISKY = new Set(['files', 'keyboard', 'mouse', 'screen', 'screenshot', 'remote']);

export function DevicesView() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [scopes, setScopes] = useState<{ id: string; label: string }[]>([]);
  const [audit, setAudit] = useState<{ id: string; kind: string; summary: string; deviceName: string | null; at: string }[]>([]);
  const [pairing, setPairing] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<Device | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [d, a] = await Promise.all([connect.devices(), connect.audit(40).catch(() => ({ entries: [] }))]);
      setDevices(d.devices);
      setScopes(d.scopes);
      setAudit(a.entries);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
    /* Ten seconds is slow enough to be free and fast enough that "Active now"
       is not a lie by the time the user has read it. The live stream carries
       presence too; this is the belt to that braces. */
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, [load]);

  const toggle = async (device: Device, scope: string, value: boolean) => {
    /* Letting a phone manage security — lock, guest mode, approving rules —
       is the owner's call. Once a PIN exists, switching it on takes the PIN. */
    let proof: string | undefined;
    if (scope === 'security' && value) {
      const protectedByPin = await trustApi.status().then((s) => s.protection).catch(() => false);
      if (protectedByPin) {
        proof = (await askPin({
          purpose: 'settings', title: 'Let this phone manage security', confirmLabel: 'Allow',
          detail: `${device.name} will be able to lock Sakhi, and — with your PIN entered on the phone — start Guest Voice Mode and approve rules.`,
        })) ?? undefined;
        if (!proof) return;
      }
    }
    /* Optimistic: a switch that waits on a round trip before moving feels
       broken, and a failure puts it back and says why. */
    setDevices((ds) => ds.map((d) => (d.id === device.id ? { ...d, permissions: { ...d.permissions, [scope]: value } } : d)));
    try {
      await connect.setPermissions(device.id, { [scope]: value }, proof);
    } catch (e) {
      setError((e as Error).message);
      void load();
    }
  };

  const revoke = async (device: Device) => {
    setConfirmRevoke(null);
    try {
      await connect.disconnect(device.id);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="dv-wrap">
      <header className="dv-head">
        <div>
          <h1 className="dv-title">Connected devices</h1>
          <p className="dv-sub">
            One Sakhi across every device you pair. Projects, tasks and notes stay in step
            automatically — there is nothing to sync by hand.
          </p>
        </div>
        <button type="button" className="dv-primary" onClick={() => setPairing(true)}>
          <Plus size={15} strokeWidth={1.5} /> Connect phone
        </button>
      </header>

      {error ? <p className="dv-error">{error}</p> : null}

      <ul className="dv-list">
        {devices.map((d) => {
          const open = expanded === d.id;
          return (
            <li key={d.id} className="dv-item">
              <div className="dv-row">
                <span className={`dv-status ${d.online ? 'is-on' : ''}`} aria-hidden="true" />
                <span className="dv-icon">
                  {d.kind === 'desktop'
                    ? <Monitor size={17} strokeWidth={1.5} />
                    : <Smartphone size={17} strokeWidth={1.5} />}
                </span>

                <div className="dv-identity">
                  <div className="dv-name">
                    {d.name}
                    {d.isHost ? <span className="dv-tag">This computer</span> : null}
                    {d.isSelf && !d.isHost ? <span className="dv-tag">This device</span> : null}
                  </div>
                  <div className="dv-meta">
                    {d.platform} · {d.online ? 'Active now' : lastSeen(d.lastSeenAt)}
                  </div>
                </div>

                <div className="dv-row-actions">
                  {!d.isHost ? (
                    <button
                      type="button"
                      className="dv-ghost"
                      onClick={() => setExpanded(open ? null : d.id)}
                      aria-expanded={open}
                    >
                      Manage
                      <ChevronRight size={14} strokeWidth={1.5} className={open ? 'dv-chev is-open' : 'dv-chev'} />
                    </button>
                  ) : null}
                  {!d.isHost ? (
                    <button type="button" className="dv-ghost dv-ghost--warn" onClick={() => setConfirmRevoke(d)}>
                      Disconnect
                    </button>
                  ) : null}
                </div>
              </div>

              {open ? (
                <div className="dv-perms">
                  <p className="dv-perms-head">What {d.name} may do on this computer</p>
                  {scopes.map((s) => {
                    const on = d.permissions[s.id] === true;
                    return (
                      <label key={s.id} className="dv-perm">
                        <span className="dv-perm-label">
                          {s.label}
                          {RISKY.has(s.id) ? (
                            <ShieldAlert size={12} strokeWidth={1.5} className="dv-perm-warn" aria-label="Sensitive" />
                          ) : null}
                        </span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={on}
                          aria-label={s.label}
                          className={`dv-switch ${on ? 'is-on' : ''}`}
                          onClick={() => toggle(d, s.id, !on)}
                        >
                          <span className="dv-knob" />
                        </button>
                      </label>
                    );
                  })}
                  <p className="dv-perms-note">
                    Typing and clicking always ask before they run, whatever is switched on here —
                    they go wherever the cursor happens to be.
                  </p>
                </div>
              ) : null}
            </li>
          );
        })}
        {!devices.length ? <li className="dv-empty">No devices yet.</li> : null}
      </ul>

      <section className="dv-audit">
        <h2 className="dv-audit-title">Action history</h2>
        {audit.length ? (
          <ul className="dv-audit-list">
            {audit.map((a) => (
              <li key={a.id}>
                <span className="dv-audit-time">{time(a.at)}</span>
                <span className="dv-audit-text">{a.summary}</span>
                <span className="dv-audit-src">{a.deviceName ?? '—'}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="dv-empty">Nothing yet.</p>
        )}
      </section>

      {pairing ? <SakhiConnect onClose={() => { setPairing(false); void load(); }} /> : null}

      {confirmRevoke ? (
        <div className="dv-backdrop" role="dialog" aria-modal="true">
          <div className="dv-confirm">
            <p className="dv-confirm-title">Disconnect {confirmRevoke.name}?</p>
            <p className="dv-confirm-body">
              It will stop being able to reach this workspace immediately, and will have to
              pair again. Nothing in your workspace is deleted.
            </p>
            <div className="dv-confirm-actions">
              <button type="button" className="dv-btn" onClick={() => setConfirmRevoke(null)}>Cancel</button>
              <button type="button" className="dv-btn dv-btn--danger" onClick={() => revoke(confirmRevoke)}>
                Disconnect
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function lastSeen(iso: string | null): string {
  if (!iso) return 'never connected';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (mins < 1) return 'Active just now';
  if (mins < 60) return `Active ${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `Active ${hours}h ago`;
  return `Last seen ${Math.round(hours / 24)}d ago`;
}

function time(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

export default DevicesView;
