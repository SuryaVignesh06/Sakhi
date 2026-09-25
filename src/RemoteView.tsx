import React, { useCallback, useEffect, useState } from 'react';
import {
  AppWindow, RefreshCw, X, Chrome, Monitor, Smartphone,
  Lock, Unlock, KeyRound, BellRing, MessageSquare, Clipboard, Check, Loader2,
} from 'lucide-react';
import {
  fetchWindows, closeDesktopWindow, closeDesktopApp, type DesktopWindow,
} from './api';
import { connect, type Device } from './connect/api';
import { apiUrl } from './api';
import PhoneScreen from './components/PhoneScreen';
import './RemoteView.css';

interface LockInfo {
  locked: boolean;
  hasPasskey: boolean;
  lockedAt: string | null;
}

/**
 * Remote — the desktop side of Sakhi Connect.
 *
 * Controls both sides in one place:
 * 1. Open windows on this computer (close window / close app).
 * 2. Paired mobile devices with remote control, passkey app lock, ringing, and alerts.
 */
export default function RemoteView() {
  const [windows, setWindows] = useState<DesktopWindow[] | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [busy, setBusy] = useState<Record<number, boolean>>({});
  const [menuFor, setMenuFor] = useState<number | null>(null);

  // Mobile Device Controls & Lock state
  const [locks, setLocks] = useState<Record<string, LockInfo>>({});
  const [feedbacks, setFeedbacks] = useState<Record<string, string>>({});
  const [passkeyModal, setPasskeyModal] = useState<{ deviceId: string; deviceName: string; autoLock?: boolean } | null>(null);
  const [alertModal, setAlertModal] = useState<{ deviceId: string; deviceName: string } | null>(null);

  const [inputPasskey, setInputPasskey] = useState('');
  const [inputAlert, setInputAlert] = useState('');
  const [actionLoading, setActionLoading] = useState(false);
  /* The Sakhi browser helper: whether Sakhi can work inside pages in the
     user's own browser ("open the first video", "click Subscribe"). */
  const [helper, setHelper] = useState<{ connected: boolean; browsers: { browser: string; tab: { title: string } | null }[] } | null>(null);

  const load = useCallback(async () => {
    const [w] = await Promise.all([fetchWindows()]);
    setWindows(w);
    fetch(apiUrl('/api/browser-bridge')).then((r) => r.json()).then(setHelper).catch(() => setHelper(null));

    try {
      const d = await connect.devices();
      setDevices(d.devices);

      // Load lock status for each paired phone
      const phoneList = d.devices.filter((dev) => dev.kind !== 'desktop' && !dev.isSelf);
      for (const p of phoneList) {
        connect.getDeviceLockStatus(p.id).then((st) => {
          setLocks((prev) => ({ ...prev, [p.id]: st }));
        }).catch(() => {});
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => { void fetchWindows().then(setWindows); }, 5000);
    return () => clearInterval(t);
  }, [load]);

  const showFeedback = (deviceId: string, msg: string) => {
    setFeedbacks((prev) => ({ ...prev, [deviceId]: msg }));
    setTimeout(() => {
      setFeedbacks((prev) => {
        const next = { ...prev };
        delete next[deviceId];
        return next;
      });
    }, 4000);
  };

  const closeWindow = async (w: DesktopWindow) => {
    setBusy((b) => ({ ...b, [w.pid]: true })); setMenuFor(null);
    try { await closeDesktopWindow(w.pid); } catch { /* ignore */ }
    setTimeout(() => { setBusy((b) => ({ ...b, [w.pid]: false })); void load(); }, 700);
  };

  const closeApp = async (w: DesktopWindow) => {
    setBusy((b) => ({ ...b, [w.pid]: true })); setMenuFor(null);
    try { await closeDesktopApp(w.process); } catch { /* ignore */ }
    setTimeout(() => { setBusy((b) => ({ ...b, [w.pid]: false })); void load(); }, 700);
  };

  // Mobile Lock / Unlock
  const handleToggleLock = async (phone: Device) => {
    const current = locks[phone.id];
    if (current?.locked) {
      // Unlock
      setActionLoading(true);
      try {
        await connect.unlockDevice(phone.id);
        setLocks((prev) => ({
          ...prev,
          [phone.id]: { ...(prev[phone.id] ?? { hasPasskey: true, lockedAt: null }), locked: false },
        }));
        showFeedback(phone.id, 'Mobile app unlocked.');
      } catch (e) {
        showFeedback(phone.id, (e as Error).message || 'Failed to unlock');
      } finally {
        setActionLoading(false);
      }
    } else {
      // If no passkey configured yet, prompt to set one first
      if (!current?.hasPasskey) {
        setPasskeyModal({ deviceId: phone.id, deviceName: phone.name, autoLock: true });
        return;
      }

      setActionLoading(true);
      try {
        await connect.lockDevice(phone.id);
        setLocks((prev) => ({
          ...prev,
          [phone.id]: { ...(prev[phone.id] ?? { hasPasskey: true, lockedAt: null }), locked: true },
        }));
        showFeedback(phone.id, 'Mobile app locked with passkey protection.');
      } catch (e) {
        showFeedback(phone.id, (e as Error).message || 'Failed to lock');
      } finally {
        setActionLoading(false);
      }
    }
  };

  // Save Passkey
  const handleSavePasskey = async () => {
    if (!passkeyModal || inputPasskey.trim().length < 4) return;
    setActionLoading(true);
    try {
      await connect.setDevicePasskey(passkeyModal.deviceId, inputPasskey.trim());
      if (passkeyModal.autoLock) {
        await connect.lockDevice(passkeyModal.deviceId, inputPasskey.trim());
        setLocks((prev) => ({
          ...prev,
          [passkeyModal.deviceId]: { hasPasskey: true, locked: true, lockedAt: new Date().toISOString() },
        }));
        showFeedback(passkeyModal.deviceId, 'Passkey set & mobile app locked.');
      } else {
        setLocks((prev) => ({
          ...prev,
          [passkeyModal.deviceId]: { ...(prev[passkeyModal.deviceId] ?? { locked: false, lockedAt: null }), hasPasskey: true },
        }));
        showFeedback(passkeyModal.deviceId, 'Passkey updated successfully.');
      }
      setPasskeyModal(null);
      setInputPasskey('');
    } catch (e) {
      alert((e as Error).message || 'Could not set passkey');
    } finally {
      setActionLoading(false);
    }
  };

  // Ring Phone
  const handleRingPhone = async (phone: Device) => {
    try {
      await connect.controlDevice(phone.id, 'ring', { message: 'Laptop is ringing this device' });
      showFeedback(phone.id, `Audible chime sent to ${phone.name}.`);
    } catch (e) {
      showFeedback(phone.id, (e as Error).message || 'Could not ring phone');
    }
  };

  // Send Alert
  const handleSendAlert = async () => {
    if (!alertModal || !inputAlert.trim()) return;
    setActionLoading(true);
    try {
      await connect.controlDevice(alertModal.deviceId, 'alert', { message: inputAlert.trim() });
      showFeedback(alertModal.deviceId, 'Alert notification sent to phone.');
      setAlertModal(null);
      setInputAlert('');
    } catch (e) {
      alert((e as Error).message || 'Could not send alert');
    } finally {
      setActionLoading(false);
    }
  };

  // Send Clipboard to Phone
  const handleSendClipboard = async (phone: Device) => {
    try {
      let text = '';
      if (navigator.clipboard) {
        text = await navigator.clipboard.readText().catch(() => '');
      }
      if (!text) {
        text = window.prompt('Enter text to copy to mobile clipboard:') || '';
      }
      if (!text) return;

      await connect.controlDevice(phone.id, 'clipboard', { text });
      showFeedback(phone.id, 'Text sent to mobile clipboard.');
    } catch (e) {
      showFeedback(phone.id, (e as Error).message || 'Could not send clipboard');
    }
  };

  const isBrowser = (p: string) => /chrome|msedge|brave|firefox|opera/i.test(p);
  const phones = devices.filter((d) => d.kind !== 'desktop' && !d.isSelf);


  return (
    <div className="remote-view">
      <div className="remote-grid">
        {/* The phone's own screen, on this laptop. First in the grid because
            it is the one thing here you cannot do from the phone itself —
            everything below is this computer, seen from this computer. */}
        <div className="remote-span" id="phone-screen">
          <PhoneScreen phones={phones} />
        </div>

        {/* Windows on this machine */}
        <section className="remote-card">
          <div className="remote-card-head">
            <h2><AppWindow size={17} strokeWidth={1.6} /> Open on this computer</h2>
            <button type="button" className="remote-refresh" onClick={() => void load()} aria-label="Refresh">
              <RefreshCw size={15} strokeWidth={1.6} />
            </button>
          </div>
          {windows === null ? (
            <p className="remote-empty">Looking…</p>
          ) : windows.length === 0 ? (
            <p className="remote-empty">Nothing with a window is open.</p>
          ) : (
            <ul className="remote-list">
              {windows.map((w) => (
                <li key={w.pid} className={`remote-row ${busy[w.pid] ? 'is-busy' : ''}`}>
                  <span className="remote-ico">
                    {isBrowser(w.process) ? <Chrome size={18} strokeWidth={1.5} /> : <Monitor size={18} strokeWidth={1.5} />}
                  </span>
                  <span className="remote-text">
                    <span className="remote-app">{w.app}</span>
                    <span className="remote-name">{w.title}</span>
                  </span>
                  {menuFor === w.pid ? (
                    <span className="remote-menu">
                      <button type="button" onClick={() => void closeWindow(w)}>Close window</button>
                      <button type="button" className="is-strong" onClick={() => void closeApp(w)}>Close app</button>
                      <button type="button" onClick={() => setMenuFor(null)}>Cancel</button>
                    </span>
                  ) : (
                    <button type="button" className="remote-x" disabled={busy[w.pid]} onClick={() => setMenuFor(w.pid)} aria-label={`Close ${w.app}`}>
                      <X size={17} strokeWidth={1.8} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {helper ? (
            <p className="remote-fine remote-helper">
              <span className={`remote-dot ${helper.connected ? 'is-on' : ''}`} aria-hidden="true" />
              {helper.connected ? (
                <>Browser helper connected in {[...new Set(helper.browsers.map((b) => b.browser))].join(', ')} — Sakhi can click, type, search and read in the page in front.</>
              ) : (
                <>Browser helper not connected. To let Sakhi work inside pages in your own browser (“open the first video”), open <b>chrome://extensions</b>, turn on Developer mode, and <b>Load unpacked</b> the <b>extensions/sakhi-youtube</b> folder — or press ↻ on it if it is already there.</>
              )}
            </p>
          ) : null}
        </section>

        {/* Paired phones & Mobile Remote Control */}
        <section className="remote-card">
          <div className="remote-card-head">
            <h2><Smartphone size={17} strokeWidth={1.6} /> Paired phones & Mobile control</h2>
          </div>
          {phones.length === 0 ? (
            <p className="remote-empty">
              No phone is paired yet. Use <b>Connect phone</b> from the account menu, then control this computer — or your mobile device — from here.
            </p>
          ) : (
            <ul className="remote-list">
              {phones.map((d) => {
                const lock = locks[d.id];
                const feedback = feedbacks[d.id];

                return (
                  <li key={d.id} className="remote-phone-card">
                    <div className="remote-phone-head">
                      <span className="remote-ico"><Smartphone size={20} strokeWidth={1.6} /></span>
                      <span className="remote-text">
                        <span className="remote-app">{d.name}</span>
                        <span className="remote-name">{d.online ? 'Online' : 'Offline'} · {d.platform}</span>
                      </span>

                      <div className="remote-badges-wrap">
                        {lock?.locked ? (
                          <span className="remote-badge is-locked">
                            <Lock size={12} /> App Locked
                          </span>
                        ) : (
                          <span className="remote-badge is-unlocked">
                            <Unlock size={12} /> Unlocked
                          </span>
                        )}
                        <span className={`remote-dot ${d.online ? 'is-on' : ''}`} aria-hidden="true" />
                      </div>
                    </div>

                    {/* Remote Controls */}
                    <div className="remote-ctrl-group">
                      <button
                        type="button"
                        className={`remote-ctrl-btn ${lock?.locked ? 'is-success' : 'is-warn'}`}
                        onClick={() => void handleToggleLock(d)}
                        disabled={actionLoading}
                        title={lock?.locked ? 'Unlock mobile app' : 'Lock mobile app behind passkey'}
                      >
                        {lock?.locked ? <Unlock size={13} /> : <Lock size={13} />}
                        <span>{lock?.locked ? 'Unlock App' : 'Lock App'}</span>
                      </button>

                      <button
                        type="button"
                        className="remote-ctrl-btn"
                        onClick={() => setPasskeyModal({ deviceId: d.id, deviceName: d.name })}
                        disabled={actionLoading}
                        title="Set or update passkey"
                      >
                        <KeyRound size={13} />
                        <span>{lock?.hasPasskey ? 'Change Passkey' : 'Set Passkey'}</span>
                      </button>

                      <button
                        type="button"
                        className="remote-ctrl-btn"
                        onClick={() => void handleRingPhone(d)}
                        disabled={actionLoading}
                        title="Play audible chime and vibrate on phone"
                      >
                        <BellRing size={13} />
                        <span>Ring Phone</span>
                      </button>

                      <button
                        type="button"
                        className="remote-ctrl-btn"
                        onClick={() => setAlertModal({ deviceId: d.id, deviceName: d.name })}
                        disabled={actionLoading}
                        title="Send notification message to phone screen"
                      >
                        <MessageSquare size={13} />
                        <span>Send Alert</span>
                      </button>

                      <button
                        type="button"
                        className="remote-ctrl-btn"
                        onClick={() => void handleSendClipboard(d)}
                        disabled={actionLoading}
                        title="Send clipboard text to phone"
                      >
                        <Clipboard size={13} />
                        <span>Clipboard</span>
                      </button>
                    </div>

                    {feedback && <div className="remote-phone-feedback">{feedback}</div>}
                  </li>
                );
              })}
            </ul>
          )}
          <p className="remote-fine">
            Control your mobile phone right from this laptop: lock the app behind a secure passkey so it cannot be accessed without the PIN, ring your device with sound & vibration, or send alerts.
          </p>
        </section>
      </div>

      {/* Passkey Setup Modal */}
      {passkeyModal && (
        <div className="remote-modal-backdrop" role="dialog" aria-modal="true">
          <div className="remote-modal-card">
            <div className="remote-modal-head">
              <h3><KeyRound size={18} color="#38bdf8" /> Set Mobile Passkey</h3>
              <button
                type="button"
                className="remote-modal-close"
                onClick={() => { setPasskeyModal(null); setInputPasskey(''); }}
              >
                <X size={18} />
              </button>
            </div>
            <p className="remote-modal-desc">
              Choose a secure 4-8 digit passkey for <b>{passkeyModal.deviceName}</b>. When locked from this laptop, the mobile app cannot be opened without entering this passkey.
            </p>
            <input
              type="password"
              className="remote-modal-input"
              value={inputPasskey}
              onChange={(e) => setInputPasskey(e.target.value)}
              placeholder="Enter 4-8 digit passkey (e.g. 1234)"
              autoFocus
              maxLength={8}
            />
            <div className="remote-modal-actions">
              <button
                type="button"
                className="remote-modal-btn is-cancel"
                onClick={() => { setPasskeyModal(null); setInputPasskey(''); }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="remote-modal-btn is-primary"
                onClick={() => void handleSavePasskey()}
                disabled={actionLoading || inputPasskey.trim().length < 4}
              >
                {actionLoading ? <Loader2 size={14} className="animate-spin" /> : 'Save Passkey'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Send Alert Modal */}
      {alertModal && (
        <div className="remote-modal-backdrop" role="dialog" aria-modal="true">
          <div className="remote-modal-card">
            <div className="remote-modal-head">
              <h3><MessageSquare size={18} color="#38bdf8" /> Send Message to Phone</h3>
              <button
                type="button"
                className="remote-modal-close"
                onClick={() => { setAlertModal(null); setInputAlert(''); }}
              >
                <X size={18} />
              </button>
            </div>
            <p className="remote-modal-desc">
              Send an instant alert banner to <b>{alertModal.deviceName}</b>:
            </p>
            <input
              type="text"
              className="remote-modal-input"
              value={inputAlert}
              onChange={(e) => setInputAlert(e.target.value)}
              placeholder="e.g. Please bring my headphones"
              autoFocus
              maxLength={120}
            />
            <div className="remote-modal-actions">
              <button
                type="button"
                className="remote-modal-btn is-cancel"
                onClick={() => { setAlertModal(null); setInputAlert(''); }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="remote-modal-btn is-primary"
                onClick={() => void handleSendAlert()}
                disabled={actionLoading || !inputAlert.trim()}
              >
                {actionLoading ? <Loader2 size={14} className="animate-spin" /> : 'Send to Phone'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

