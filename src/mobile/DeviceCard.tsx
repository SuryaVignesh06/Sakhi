import React, { useEffect, useMemo, useState } from 'react';
import {
  Monitor, Lock, Unlock, Moon, RotateCcw, Power, Cpu, HardDrive,
  BatteryCharging, Battery, RefreshCw, X, AlertTriangle, MonitorPlay,
  Fingerprint, KeyRound, Hash,
} from 'lucide-react';
import { connect, ApiError, type PowerOperation, type RemoteAction, type UnlockMethod } from '../connect/api';
import { biometric } from './biometric';
import {
  formatBytes, formatUptime, rememberPowerIntent, stateExplanation,
  STATE_LABEL, useDeviceStatus,
} from './useDeviceStatus';

/**
 * The desktop, on the phone.
 *
 * Two rules run through this component.
 *
 * FIRST: a control is rendered only when the desktop has said it can do that
 * thing. The capability list comes from the machine itself — it knows whether
 * hibernation is configured; this phone does not — and an operation reported
 * unsupported becomes a disabled row carrying the machine's own reason, not a
 * hidden one and not a live button that fails on tap.
 *
 * SECOND: nothing here claims an outcome it has not seen. The card shows the
 * state the desktop reported while it was answering, and the state this phone
 * INFERRED once it stopped — labelled as such. See useDeviceStatus.
 */

const OPERATIONS: {
  operation: PowerOperation;
  label: string;
  icon: typeof Lock;
  /** Shown in the confirmation sheet. Absent means it runs on one tap. */
  confirm?: { title: string; body: string; verb: string };
}[] = [
  { operation: 'lock', label: 'Lock', icon: Lock },
  { operation: 'sleep', label: 'Sleep', icon: Moon },
  {
    operation: 'restart',
    label: 'Restart',
    icon: RotateCcw,
    confirm: {
      title: 'Restart your computer?',
      body: 'Applications will be asked to close. Anything unsaved may be lost.',
      verb: 'Restart',
    },
  },
  {
    operation: 'shutdown',
    label: 'Shut down',
    icon: Power,
    confirm: {
      title: 'Shut down your computer?',
      body:
        'Applications will be asked to close and anything unsaved may be lost. ' +
        'Sakhi runs on that computer, so this phone will lose its connection to it.',
      verb: 'Shut down',
    },
  },
];

const ACTION_FOR: Record<PowerOperation, string> = {
  lock: 'power.lock',
  sleep: 'power.sleep',
  hibernate: 'power.hibernate',
  restart: 'power.restart',
  shutdown: 'power.shutdown',
  wake: 'power.wake',
  cancel: 'power.cancel',
};

/**
 * How the phone can sign the laptop in.
 *
 * The laptop has three: fingerprint, PIN, password. The phone offers the same
 * three. PIN and password are typed here and sent once. Fingerprint is the
 * phone's own sensor releasing a PIN or password it keeps in its secure store
 * — the laptop's reader cannot be pressed from a distance, so the phone's
 * stands in for it. The first fingerprint use asks which credential to keep.
 */
type UnlockWay = 'fingerprint' | 'pin' | 'password';

export function DeviceCard({ desktopId, desktopName, onMirror }: { desktopId: string; desktopName: string; onMirror?: () => void }) {
  const { status, state, inferredFrom, reachable, loading, refresh } = useDeviceStatus(true);
  const [pending, setPending] = useState<PowerOperation | null>(null);
  const [asking, setAsking] = useState<(typeof OPERATIONS)[number] | null>(null);
  const [showUnlock, setShowUnlock] = useState(false);
  const [unlockWay, setUnlockWay] = useState<UnlockWay | null>(null);
  /* Fingerprint with nothing saved yet: which credential to keep behind it. */
  const [enrolling, setEnrolling] = useState<UnlockMethod | null>(null);
  const [unlockPw, setUnlockPw] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [unlockErr, setUnlockErr] = useState<{ message: string; code?: string } | null>(null);
  const [unlockGate, setUnlockGate] = useState<{ supported: boolean; helper: boolean; sac: boolean } | null>(null);
  const [bio, setBio] = useState<{ available: boolean; reason?: string; saved: boolean } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  /* Check what unlock needs BEFORE offering the credential box, so a machine
     that can't unlock yet (no helper / Smart App Control on) says so up front
     rather than swallowing a typed secret. Null gate = still checking. */
  const openUnlock = () => {
    setUnlockPw(''); setUnlockErr(null); setUnlockGate(null); setUnlockWay(null); setEnrolling(null); setShowUnlock(true);
    connect.unlockStatus()
      .then(setUnlockGate)
      .catch(() => setUnlockGate({ supported: true, helper: false, sac: false }));
    void (async () => {
      const a = await biometric.available();
      setBio({ ...a, saved: a.available ? await biometric.has(desktopId) : false });
    })();
  };

  /* Send one credential to the desktop and close on success. */
  const submit = async (method: UnlockMethod, secret: string): Promise<{ ok: boolean; code?: string }> => {
    setUnlocking(true);
    setUnlockErr(null);
    try {
      await connect.unlock(secret, method);
      setShowUnlock(false);
      setUnlockPw('');
      /* Give LogonUI a beat to sign in before we re-read the state, so the card
         flips from Locked to Online rather than briefly showing both. */
      setTimeout(() => refresh(), 1200);
      return { ok: true };
    } catch (e) {
      const err = e as ApiError & { body?: { code?: string } };
      setUnlockErr({ message: err.message ?? 'Unlock failed.', code: err.body?.code });
      return { ok: false, code: err.body?.code };
    } finally {
      setUnlocking(false);
    }
  };

  /* Fingerprint: release what the phone keeps, or — the first time — keep it. */
  const fingerprintUnlock = async () => {
    if (unlocking) return;
    setUnlockErr(null);
    try {
      if (bio?.saved) {
        const cred = await biometric.load(desktopId, desktopName);
        if (!cred) { setBio((b) => (b ? { ...b, saved: false } : b)); return; }
        const r = await submit(cred.method, cred.secret);
        /* A rejected credential is a stale one (the PIN changed): drop it so
           the next fingerprint tap re-asks rather than failing forever. */
        if (!r.ok && r.code === 'rejected') { await biometric.forget(desktopId); setBio((b) => (b ? { ...b, saved: false } : b)); }
      } else {
        setUnlockWay('fingerprint');
      }
    } catch (e) {
      setUnlockErr({ message: (e as Error).message || 'Fingerprint check was cancelled.' });
    }
  };

  const enrollAndUnlock = async () => {
    if (!enrolling || !unlockPw || unlocking) return;
    setUnlockErr(null);
    try {
      await biometric.save(desktopId, { method: enrolling, secret: unlockPw });
      setBio((b) => (b ? { ...b, saved: true } : b));
    } catch (e) {
      setUnlockErr({ message: (e as Error).message || 'Could not save that behind your fingerprint.' });
      return;
    }
    await submit(enrolling, unlockPw);
  };

  const forgetFingerprint = async () => {
    await biometric.forget(desktopId);
    setBio((b) => (b ? { ...b, saved: false } : b));
    setUnlockWay(null);
  };

  useEffect(() => {
    if (showUnlock && unlockWay === 'fingerprint' && bio?.saved) void fingerprintUnlock();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showUnlock, unlockWay]);

  /* The password box is shown only once we know the helper is there; otherwise
     it's setup guidance. A failed attempt that comes back needs_helper flips
     back to setup too. */
  const showSetup = (unlockGate !== null && unlockGate.supported && !unlockGate.helper) || unlockErr?.code === 'needs_helper';
  const showUnsupported = unlockGate !== null && !unlockGate.supported;

  const doUnlock = async () => {
    if (!unlockPw || unlocking) return;
    if (unlockWay === 'fingerprint') return enrollAndUnlock();
    await submit(unlockWay === 'pin' ? 'pin' : 'password', unlockPw);
  };

  const capabilities = status?.power?.capabilities ?? [];
  const capabilityOf = useMemo(
    () => (op: PowerOperation) => capabilities.find((c) => c.operation === op),
    [capabilities]
  );

  const info = status?.system ?? null;
  const explanation = stateExplanation(state, inferredFrom);

  /**
   * Why an operation cannot be offered right now.
   *
   * Unreachable counts as unsupported: there is nothing listening to receive
   * the request, which is a more complete answer than a button that spins.
   */
  const blockedFor = (operation: PowerOperation): string | null => {
    if (!reachable) return 'Sakhi cannot reach your computer right now.';
    const capability = capabilityOf(operation);
    if (capability && !capability.supported) {
      return capability.reason ?? 'That is not available on this computer.';
    }
    return null;
  };

  /* Deduplicated: when the machine is unreachable every button is blocked for
     the same reason, and saying it four times reads as a fault in the app. */
  const blockedReasons = useMemo(
    () => [...new Set(OPERATIONS.map((op) => blockedFor(op.operation)).filter(Boolean) as string[])],
    [reachable, capabilities]
  );

  const run = async (operation: PowerOperation) => {
    setAsking(null);
    setProblem(null);
    setPending(operation);
    try {
      /* `confirmed: true` because the confirmation already happened, here, on
         the device holding the machine's fate. Sending it again through the
         desktop's high-risk gate would ask the same person the same question
         twice, on a screen they are not looking at. */
      const { action } = await connect.runAction(ACTION_FOR[operation], {}, { confirmed: true });
      const settled = await settle(action);

      if (settled.state === 'failed') {
        setProblem(settled.error ?? 'That did not work.');
        return;
      }
      /* Recorded only on a state that means the request was accepted. An
         action that failed must not leave this phone believing the computer
         is off. */
      const expected = settled.result?.expectedState;
      if (typeof expected === 'string') {
        rememberPowerIntent(operation, expected as never);
      }
    } catch (e) {
      /* A shutdown is the one case where losing the connection means it
         WORKED: the server that would have answered is the thing being
         switched off. Anything else that throws is a real problem. */
      if (operation === 'shutdown' || operation === 'restart' || operation === 'sleep') {
        rememberPowerIntent(operation, operation === 'shutdown' ? 'powered_off' : operation === 'restart' ? 'restarting' : 'sleeping');
      } else {
        setProblem((e as Error).message);
      }
    } finally {
      setPending(null);
    }
  };

  return (
    <section className="mb-device">
      <header className="mb-device-head">
        <span className="mb-device-icon"><Monitor size={18} strokeWidth={1.5} /></span>
        <div className="mb-device-id">
          <span className="mb-device-name">{status?.desktop?.name ?? desktopName}</span>
          <span className="mb-device-os">{info?.osName ?? (loading ? 'Checking…' : '—')}</span>
        </div>
        <span className={`mb-state mb-state--${state}`}>
          <span className="mb-state-pip" aria-hidden="true" />
          {STATE_LABEL[state]}
        </span>
      </header>

      {explanation ? <p className="mb-device-why">{explanation}</p> : null}

      {status?.systemReason ? (
        <p className="mb-device-why">{status.systemReason}</p>
      ) : info ? (
        <>
          <dl className="mb-stats">
            <Stat
              icon={Cpu}
              label="CPU"
              value={info.cpu.usage === null ? '—' : `${info.cpu.usage}%`}
              bar={info.cpu.usage}
              sub={`${info.cpu.cores} cores`}
            />
            <Stat
              icon={Cpu}
              label="RAM"
              value={`${info.memory.usedPercent}%`}
              bar={info.memory.usedPercent}
              sub={`${formatBytes(info.memory.usedBytes)} / ${formatBytes(info.memory.totalBytes)}`}
            />
            {info.disks[0] ? (
              <Stat
                icon={HardDrive}
                label="Disk"
                value={`${info.disks[0].usedPercent}%`}
                bar={info.disks[0].usedPercent}
                sub={`${formatBytes(info.disks[0].freeBytes)} free`}
              />
            ) : null}
            {info.battery ? (
              <Stat
                icon={info.battery.charging ? BatteryCharging : Battery}
                label="Battery"
                value={`${info.battery.percent}%`}
                bar={info.battery.percent}
                sub={
                  info.battery.charging
                    ? 'Charging'
                    : info.battery.minutesRemaining
                      ? `${Math.floor(info.battery.minutesRemaining / 60)}h ${info.battery.minutesRemaining % 60}m left`
                      : 'On battery'
                }
              />
            ) : null}
          </dl>

          <p className="mb-device-foot">
            Up {formatUptime(info.uptimeSeconds)}
            {info.gpus[0] ? ` · ${info.gpus[0]}` : ''}
            <button type="button" className="mb-refresh" onClick={refresh} aria-label="Refresh">
              <RefreshCw size={12} strokeWidth={1.5} />
            </button>
          </p>
        </>
      ) : null}

      {problem ? (
        <div className="mb-notice">
          <AlertTriangle size={14} strokeWidth={1.5} />
          <span>{problem}</span>
          <button type="button" onClick={() => setProblem(null)} aria-label="Dismiss"><X size={13} /></button>
        </div>
      ) : null}

      {status?.powerReason ? (
        <p className="mb-device-why">{status.powerReason}</p>
      ) : (
        <>
          {/* Reasons above the controls, not inside them. A phone has no
              hover, so a tooltip on a disabled button is a reason nobody can
              ever read — and an unexplained grey button is exactly the thing
              that makes a remote tool feel broken rather than honest. */}
          {/* Unreachable is already said once, in the explanation above. */}
          {blockedReasons.length && reachable ? (
            <p className="mb-device-why">{blockedReasons.join(' ')}</p>
          ) : null}

          <div className="mb-power">
            {OPERATIONS.map((op) => {
              /* When the machine is already locked, the Lock slot flips to
                 Unlock in the same place. It cannot dismiss the lock screen —
                 Windows only takes the password at the machine itself — so
                 tapping it explains how to get back in and offers Mirror &
                 control, rather than pretending to unlock. */
              const lockedSlot = op.operation === 'lock' && state === 'locked';
              const blocked = lockedSlot ? null : blockedFor(op.operation);
              const Icon = lockedSlot ? Unlock : op.icon;
              return (
                <button
                  key={op.operation}
                  type="button"
                  className={`mb-power-btn ${lockedSlot ? 'is-on' : ''} ${pending === op.operation ? 'is-busy' : ''}`}
                  disabled={Boolean(blocked) || pending !== null || loading}
                  aria-label={lockedSlot ? 'Unlock — how to get back in' : blocked ? `${op.label} — unavailable. ${blocked}` : op.label}
                  onClick={() => (lockedSlot ? openUnlock() : op.confirm ? setAsking(op) : void run(op.operation))}
                >
                  <Icon size={17} strokeWidth={1.5} />
                  <span>{lockedSlot ? 'Unlock' : op.label}</span>
                </button>
              );
            })}
          </div>

          {onMirror ? (
            <button type="button" className="mb-mirror-btn" onClick={onMirror} disabled={state === 'sleeping' || state === 'powered_off'}>
              <MonitorPlay size={16} strokeWidth={1.5} />
              <span>Mirror &amp; control screen</span>
            </button>
          ) : null}

          {/* Said plainly because the alternative is a button that looks broken.
              Windows will not let any app dismiss the lock screen or wake a
              sleeping machine — those need the password and the power button.
              Mirror & control is the way to keep using the computer remotely
              without locking it. */}
          <p className="mb-device-fine">
            {state === 'locked'
              ? 'Your computer is locked. Unlock it here with your fingerprint, PIN or password (needs the one-time unlock helper installed on the computer), or use Mirror & control.'
              : 'Sleep is one-way from here — Windows only wakes at the machine. Locking can be undone with Unlock if the unlock helper is installed; otherwise use Mirror & control to keep working remotely.'}
          </p>
        </>
      )}

      {showUnlock ? (
        <div className="mb-sheet" role="dialog" aria-modal="true" aria-label="Unlock your computer">
          <div className="mb-sheet-panel">
            {unlockGate === null && !unlockErr ? (
              <>
                <h3>Unlock {desktopName}</h3>
                <p>Checking what this computer needs…</p>
                <div className="mb-sheet-actions">
                  <button type="button" onClick={() => setShowUnlock(false)}>Cancel</button>
                </div>
              </>
            ) : showUnsupported ? (
              <>
                <h3>Not available here</h3>
                <p>Remote unlock runs on Windows for now.</p>
                <div className="mb-sheet-actions">
                  <button type="button" onClick={() => setShowUnlock(false)}>Close</button>
                  {onMirror ? (
                    <button type="button" onClick={() => { setShowUnlock(false); onMirror(); }}>Mirror instead</button>
                  ) : null}
                </div>
              </>
            ) : showSetup ? (
              <>
                <h3>One-time setup needed</h3>
                <p>
                  Windows only lets a program with system rights type into the
                  lock screen, so remote unlock needs a small helper installed on{' '}
                  {desktopName} once. On that computer, right-click{' '}
                  <b>scripts/install-unlock-helper.ps1</b> and choose{' '}
                  <b>Run with PowerShell</b> (accept the admin prompt), then come
                  back and try again.
                </p>
                {unlockGate?.sac ? (
                  <p className="mb-device-why" style={{ color: 'var(--danger, #ff6b6b)' }}>
                    Smart App Control is on, which blocks the helper (and the fast
                    screen mirror). Turn it off first: Windows Security → App &amp;
                    browser control → Smart App Control → Off.
                  </p>
                ) : null}
                <div className="mb-sheet-actions">
                  <button type="button" onClick={() => setShowUnlock(false)}>Close</button>
                  {onMirror ? (
                    <button type="button" onClick={() => { setShowUnlock(false); onMirror(); }}>Mirror instead</button>
                  ) : null}
                </div>
              </>
            ) : unlockWay === null ? (
              <>
                <h3>Unlock {desktopName}</h3>
                <p>Sign in the same three ways as at the keyboard.</p>
                <div className="mb-unlock-ways">
                  <button
                    type="button"
                    className="mb-unlock-way"
                    onClick={() => { if (bio?.available) { setUnlockWay('fingerprint'); void fingerprintUnlock(); } }}
                    disabled={!bio?.available || unlocking}
                    aria-disabled={!bio?.available}
                  >
                    <Fingerprint size={20} strokeWidth={1.5} />
                    <span>Fingerprint</span>
                    <small>
                      {bio === null ? 'Checking…'
                        : !bio.available ? (bio.reason ?? 'Not available on this phone')
                        : bio.saved ? 'Touch the sensor to sign in' : 'Set up once with your PIN or password'}
                    </small>
                  </button>
                  <button type="button" className="mb-unlock-way" onClick={() => { setUnlockPw(''); setUnlockErr(null); setUnlockWay('pin'); }} disabled={unlocking}>
                    <Hash size={20} strokeWidth={1.5} />
                    <span>PIN</span>
                    <small>Your Windows Hello PIN</small>
                  </button>
                  <button type="button" className="mb-unlock-way" onClick={() => { setUnlockPw(''); setUnlockErr(null); setUnlockWay('password'); }} disabled={unlocking}>
                    <KeyRound size={20} strokeWidth={1.5} />
                    <span>Password</span>
                    <small>Your account password</small>
                  </button>
                </div>
                {unlockErr && unlockErr.code !== 'needs_helper' ? (
                  <p className="mb-device-why" style={{ color: 'var(--danger, #ff6b6b)' }}>{unlockErr.message}</p>
                ) : null}
                <div className="mb-sheet-actions">
                  <button type="button" onClick={() => setShowUnlock(false)} disabled={unlocking}>Cancel</button>
                  {bio?.saved ? (
                    <button type="button" onClick={() => void forgetFingerprint()} disabled={unlocking}>Forget saved</button>
                  ) : null}
                </div>
              </>
            ) : unlockWay === 'fingerprint' && bio?.saved ? (
              <>
                <h3>Unlock {desktopName}</h3>
                <p>{unlocking ? 'Signing in on your computer…' : 'Confirm your fingerprint on this phone.'}</p>
                {unlockErr && unlockErr.code !== 'needs_helper' ? (
                  <p className="mb-device-why" style={{ color: 'var(--danger, #ff6b6b)' }}>{unlockErr.message}</p>
                ) : null}
                <div className="mb-sheet-actions">
                  <button type="button" onClick={() => setUnlockWay(null)} disabled={unlocking}>Back</button>
                  <button type="button" className="is-danger" onClick={() => void fingerprintUnlock()} disabled={unlocking}>Try again</button>
                </div>
              </>
            ) : unlockWay === 'fingerprint' && !enrolling ? (
              <>
                <h3>Set up fingerprint unlock</h3>
                <p>
                  Your phone will keep one credential behind its fingerprint and
                  type it on the computer for you. It stays in this phone’s secure
                  storage — it is never saved on the computer or on Sakhi.
                </p>
                <div className="mb-unlock-ways is-two">
                  <button type="button" className="mb-unlock-way" onClick={() => { setUnlockPw(''); setEnrolling('pin'); }}>
                    <Hash size={20} strokeWidth={1.5} /><span>Keep my PIN</span>
                  </button>
                  <button type="button" className="mb-unlock-way" onClick={() => { setUnlockPw(''); setEnrolling('password'); }}>
                    <KeyRound size={20} strokeWidth={1.5} /><span>Keep my password</span>
                  </button>
                </div>
                <div className="mb-sheet-actions">
                  <button type="button" onClick={() => setUnlockWay(null)}>Back</button>
                </div>
              </>
            ) : (
              <>
                <h3>{unlockWay === 'fingerprint' ? 'Set up fingerprint unlock' : `Unlock ${desktopName}`}</h3>
                <p>
                  {(unlockWay === 'fingerprint' ? enrolling : unlockWay) === 'pin'
                    ? 'Enter your Windows Hello PIN.'
                    : 'Enter your Windows sign-in password.'}{' '}
                  {unlockWay === 'fingerprint'
                    ? 'You’ll confirm your fingerprint, then it signs you in and is kept for next time.'
                    : 'It’s sent straight to your computer to sign in and is never saved.'}
                </p>
                <input
                  className="mb-screen-type"
                  type="password"
                  inputMode={(unlockWay === 'fingerprint' ? enrolling : unlockWay) === 'pin' ? 'numeric' : 'text'}
                  value={unlockPw}
                  onChange={(e) => setUnlockPw(e.currentTarget.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void doUnlock(); }}
                  placeholder={(unlockWay === 'fingerprint' ? enrolling : unlockWay) === 'pin' ? 'PIN' : 'Sign-in password'}
                  autoComplete={(unlockWay === 'fingerprint' ? enrolling : unlockWay) === 'pin' ? 'one-time-code' : 'current-password'}
                  autoFocus
                  disabled={unlocking}
                />
                {unlockErr && unlockErr.code !== 'needs_helper' ? (
                  <p className="mb-device-why" style={{ color: 'var(--danger, #ff6b6b)' }}>{unlockErr.message}</p>
                ) : null}
                <div className="mb-sheet-actions">
                  <button type="button" onClick={() => { setUnlockWay(null); setEnrolling(null); }} disabled={unlocking}>Back</button>
                  <button
                    type="button"
                    className="is-danger"
                    onClick={() => void doUnlock()}
                    disabled={!unlockPw || unlocking}
                  >
                    {unlocking ? 'Unlocking…' : unlockWay === 'fingerprint' ? 'Save & unlock' : 'Unlock'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      ) : null}

      {asking ? (
        <div className="mb-sheet" role="dialog" aria-modal="true" aria-label={asking.confirm!.title}>
          <div className="mb-sheet-panel">
            <h3>{asking.confirm!.title}</h3>
            <p>{asking.confirm!.body}</p>
            <div className="mb-sheet-actions">
              <button type="button" onClick={() => setAsking(null)}>Cancel</button>
              <button type="button" className="is-danger" onClick={() => void run(asking.operation)}>
                {asking.confirm!.verb}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function Stat({
  icon: Icon, label, value, sub, bar,
}: {
  icon: typeof Cpu;
  label: string;
  value: string;
  sub: string;
  /** 0–100, or null when the platform would not say. No bar is drawn then. */
  bar: number | null;
}) {
  return (
    <div className="mb-stat">
      <dt><Icon size={13} strokeWidth={1.5} />{label}</dt>
      <dd>
        <span className="mb-stat-value">{value}</span>
        <span className="mb-stat-bar" aria-hidden="true">
          {bar === null ? null : <i style={{ width: `${Math.max(0, Math.min(100, bar))}%` }} />}
        </span>
        <span className="mb-stat-sub">{sub}</span>
      </dd>
    </div>
  );
}

/**
 * Waits for an action to reach a terminal state.
 *
 * Polled, and deliberately not read off the device stream: a shutdown takes
 * that stream with it, and a promise waiting on an event that can no longer
 * arrive never settles. Polling fails — which is the signal the caller wants.
 */
async function settle(action: RemoteAction, timeoutMs = 12_000): Promise<RemoteAction> {
  const deadline = Date.now() + timeoutMs;
  let current = action;

  while (!['completed', 'failed', 'cancelled'].includes(current.state)) {
    if (Date.now() > deadline) return current;
    await new Promise((r) => setTimeout(r, 400));
    const { actions } = await connect.actions(5);
    current = actions.find((a) => a.id === action.id) ?? current;
  }
  return current;
}

export default DeviceCard;
