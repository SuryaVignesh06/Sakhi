import React, { useCallback, useEffect, useState } from 'react';
import { Lock, CheckCircle2, Loader2, ScanFace, Fingerprint, Hash, ArrowLeft } from 'lucide-react';
import { connect } from '../connect/api';
import { biometric } from './biometric';
import './AppLockOverlay.css';

interface AppLockOverlayProps {
  deviceId: string;
  desktopName?: string;
  onUnlocked: () => void;
}

/**
 * The phone's own lock, set from the laptop.
 *
 * Three ways back in — face, fingerprint, PIN — matching Windows Hello. The
 * PIN is a full keyboard field because a Hello PIN may hold letters and
 * symbols. Face and fingerprint are the phone's biometric releasing the PIN it
 * keeps for this lock (the first use asks for the PIN once to keep).
 */
type Way = 'choose' | 'pin' | 'enroll';

/* Separate from the laptop-unlock credential, so the two never overwrite. */
const bioKey = (deviceId: string) => `applock-${deviceId}`;

export default function AppLockOverlay({ deviceId, desktopName = 'Laptop', onUnlocked }: AppLockOverlayProps) {
  const [way, setWay] = useState<Way>('choose');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [shake, setShake] = useState(false);
  const [done, setDone] = useState(false);
  const [bio, setBio] = useState<{ available: boolean; reason?: string; saved: boolean } | null>(null);

  useEffect(() => {
    void (async () => {
      const a = await biometric.available();
      setBio({ ...a, saved: a.available ? await biometric.has(bioKey(deviceId)) : false });
    })();
  }, [deviceId]);

  const fail = (message: string) => {
    setError(message);
    setShake(true);
    setTimeout(() => setShake(false), 500);
  };

  const verify = useCallback(async (code: string): Promise<boolean> => {
    if (code.length < 4) { fail('Your PIN is at least 4 characters.'); return false; }
    setSubmitting(true);
    setError(null);
    try {
      await connect.unlockDevice(deviceId, code);
      setDone(true);
      setTimeout(onUnlocked, 500);
      return true;
    } catch (e) {
      fail((e as Error).message || 'Incorrect PIN. Please try again.');
      setPin('');
      return false;
    } finally {
      setSubmitting(false);
    }
  }, [deviceId, onUnlocked]);

  const biometricUnlock = async () => {
    if (!bio?.available || submitting) return;
    setError(null);
    if (!bio.saved) { setPin(''); setWay('enroll'); return; }
    try {
      const cred = await biometric.load(bioKey(deviceId), 'Sakhi');
      if (!cred) { setBio({ ...bio, saved: false }); setWay('enroll'); return; }
      const ok = await verify(cred.secret);
      if (!ok) { await biometric.forget(bioKey(deviceId)); setBio({ ...bio, saved: false }); }
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const submitPin = async () => {
    if (way === 'enroll') {
      /* Check the PIN is right before keeping it behind the biometric. */
      try {
        await biometric.save(bioKey(deviceId), { method: 'pin', secret: pin });
        setBio((b) => (b ? { ...b, saved: true } : b));
      } catch (e) {
        setError((e as Error).message);
        return;
      }
    }
    await verify(pin);
  };

  const bioHint = bio === null ? 'Checking…'
    : !bio.available ? (/sakhi app/i.test(bio.reason ?? '') ? 'In the Sakhi app' : 'Not set up on this phone')
    : bio.saved ? 'Tap to unlock' : 'Set up once with your PIN';

  return (
    <div className="app-lock-overlay" role="dialog" aria-modal="true" aria-label="App Lock">
      <div className={`app-lock-card ${shake ? 'has-error' : ''}`}>
        <div className="app-lock-icon-wrap">
          {done ? <CheckCircle2 size={32} color="#10b981" /> : <Lock size={32} strokeWidth={1.8} />}
        </div>

        <h1 className="app-lock-title">{done ? 'Unlocked' : 'Sakhi Locked'}</h1>
        <p className="app-lock-subtitle">
          {done ? 'Welcome back to your workspace.'
            : way === 'choose' ? `Locked from ${desktopName}. Use your face, fingerprint or PIN.`
            : way === 'enroll' ? 'Enter your PIN once — it will be kept behind your face / fingerprint.'
            : 'Enter your PIN. Letters, numbers and symbols all work.'}
        </p>

        {error && <div className="app-lock-error">{error}</div>}

        {way === 'choose' ? (
          <div className="app-lock-ways">
            <button type="button" className="app-lock-way" onClick={() => void biometricUnlock()} disabled={!bio?.available || submitting}>
              <ScanFace size={24} strokeWidth={1.5} />
              <span>Face</span>
              <small>{bioHint}</small>
            </button>
            <button type="button" className="app-lock-way" onClick={() => void biometricUnlock()} disabled={!bio?.available || submitting}>
              <Fingerprint size={24} strokeWidth={1.5} />
              <span>Fingerprint</span>
              <small>{bioHint}</small>
            </button>
            <button type="button" className="app-lock-way" onClick={() => { setPin(''); setError(null); setWay('pin'); }} disabled={submitting}>
              <Hash size={24} strokeWidth={1.5} />
              <span>PIN</span>
              <small>Letters &amp; numbers</small>
            </button>
          </div>
        ) : (
          <form
            onSubmit={(e) => { e.preventDefault(); void submitPin(); }}
            style={{ width: '100%' }}
          >
            <input
              type="password"
              className="app-lock-text-input"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder="PIN"
              inputMode="text"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              autoComplete="current-password"
              autoFocus
              disabled={submitting || done}
            />
            <button type="submit" className="app-lock-submit-btn" disabled={submitting || pin.length < 4}>
              {submitting ? <Loader2 size={18} className="animate-spin" /> : way === 'enroll' ? 'Save & unlock' : 'Unlock'}
            </button>
            <button type="button" className="app-lock-alt-toggle" onClick={() => { setWay('choose'); setPin(''); setError(null); }}>
              <ArrowLeft size={14} /> Other ways
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
