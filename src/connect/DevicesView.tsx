import React, { useCallback, useEffect, useState } from 'react';
import { Monitor, Smartphone, Plus, ChevronRight, ShieldAlert, BellRing, Lock, QrCode, Wifi } from 'lucide-react';
import { connect, type Device, type RemoteAction } from './api';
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
  /* What a phone asked for that needs the owner's yes. A phone cannot approve
     its own request, so this page is where it is answered. */
  const [waiting, setWaiting] = useState<RemoteAction[]>([]);
  const [deciding, setDeciding] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [d, a, q] = await Promise.all([
        connect.devices(),
        connect.audit(40).catch(() => ({ entries: [] })),
        connect.actions(30).catch(() => ({ actions: [] as RemoteAction[] })),
      ]);
      setDevices(d.devices);
      setScopes(d.scopes);
      setAudit(a.entries);
      setWaiting((q?.actions ?? []).filter((x) => x.state === 'waiting_for_permission'));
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
    const t = setInterval(load, 4_000);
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

  const decide = async (action: RemoteAction, granted: boolean) => {
    setDeciding(action.id);
    try { await connect.confirmAction(action.id, granted); }
    catch (e) { setError((e as Error).message); }
    finally { setDeciding(null); void load(); }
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

  const phones = devices.filter((d) => !d.isHost);
  const online = phones.filter((d) => d.online).length;

  return (
    <div className="dv-wrap">
      <header className="dv-head">
        <div>
          <h1 className="dv-title">Phone connection</h1>
          <p className="dv-sub">
            Pair your phone to see and control this computer from anywhere on your Wi-Fi. It talks to
            this laptop directly, over an encrypted channel — nothing goes through a cloud.
          </p>
        </div>
        <button type="button" className="dv-primary" onClick={() => setPairing(true)}>
          <Plus size={16} strokeWidth={2} /> Connect phone
        </button>
      </header>

      {error ? <p className="dv-error">{error}</p> : null}

      <section className="dv-hero" aria-label="Connection status">
        <div className="dv-hero-state">
          <span className={`dv-hero-icon ${online ? 'is-on' : ''}`} aria-hidden="true">
            {online ? <Wifi size={22} strokeWidth={1.8} /> : <Smartphone size={22} strokeWidth={1.8} />}
          </span>
          <div>
            <b>{!phones.length ? 'No phone paired yet' : online ? `${online} of ${phones.length} ${phones.length === 1 ? 'phone' : 'phones'} connected` : `${phones.length} ${phones.length === 1 ? 'phone' : 'phones'} paired · none connected right now`}</b>
            <span>{!phones.length ? 'Pairing takes about a minute.' : online ? 'Live — changes here reach the phone immediately.' : 'Open Sakhi on the phone and it reconnects by itself.'}</span>
          </div>
          {!phones.length ? (
            <button type="button" className="dv-primary dv-hero-cta" onClick={() => setPairing(true)}>
              <QrCode size={16} strokeWidth={1.8} /> Show pairing code
            </button>
          ) : null}
        </div>

        {!phones.length ? (
          <ol className="dv-steps">
            <li><i>1</i><div><b>Open Sakhi on your phone</b><span>Tap “Pair with desktop”.</span></div></li>
            <li><i>2</i><div><b>Scan the code</b><span>Press Connect phone, then scan the QR or type the six digits.</span></div></li>
            <li><i>3</i><div><b>Confirm on both</b><span>Check the phone’s name here and choose what it may do.</span></div></li>
          </ol>
        ) : null}

        <ul className="dv-safety">
          <li><BellRing size={15} strokeWidth={1.7} /><span><b>Wrong PIN alerts.</b> If someone enters a wrong Sakhi PIN on this laptop, every paired phone is told — at once, or as soon as it reconnects.</span></li>
          <li><Lock size={15} strokeWidth={1.7} /><span><b>Locked means locked.</b> After five idle minutes Sakhi locks; paired phones cannot act on this computer until it is unlocked.</span></li>
        </ul>
      </section>

      {waiting.length ? (
        <section className="dv-waiting" aria-label="Waiting for your approval">
          <h2 className="dv-section">Waiting for your approval</h2>
          {waiting.map((a) => (
            <div key={a.id} className="dv-wait">
              <div>
                <b>{a.title}</b>
                <span>Asked by {devices.find((d) => d.id === a.originDeviceId)?.name ?? 'a paired phone'} · {new Date(a.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
              </div>
              <button type="button" className="dv-ghost" disabled={deciding === a.id} onClick={() => void decide(a, false)}>Deny</button>
              <button type="button" className="dv-primary" disabled={deciding === a.id} onClick={() => void decide(a, true)}>Approve</button>
            </div>
          ))}
        </section>
      ) : null}

      {phones.length ? <h2 className="dv-section">Your devices</h2> : null}

      <ul className="dv-list">
        {devices.map((d) => {
          const open = expanded === d.id;
          return (
            <li key={d.id} className="dv-item">
              <div className="dv-row">
                <span className={`dv-status ${d.online ? 'is-on' : ''}`} title={d.online ? 'Connected' : 'Not connected'} aria-hidden="true" />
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
                  {!d.isHost ? (
                    <div className="dv-chips">
                      {scopes.filter((s) => d.permissions[s.id] === true).slice(0, 5).map((s) => (
                        <span key={s.id} className={RISKY.has(s.id) ? 'is-risky' : ''}>{s.label}</span>
                      ))}
                      {scopes.filter((s) => d.permissions[s.id] === true).length > 5
                        ? <span>+{scopes.filter((s) => d.permissions[s.id] === true).length - 5} more</span> : null}
                      {!scopes.some((s) => d.permissions[s.id] === true) ? <span>No permissions</span> : null}
                    </div>
                  ) : null}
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
