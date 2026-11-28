import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Monitor, ArrowRight, Camera, Wifi, ScanLine } from 'lucide-react';
import { connect, storeToken, type PairingSession } from '../connect/api';
import { isPackaged, normaliseHost, probeHost, readConnectionCode, storedHost, storedPin, storeHost } from '../connect/host';
import ParticleOrb from '../components/originkit/ParticleOrb';
import QrScan, { readPairingLink } from './QrScan';
import { takePairLink } from './nativeSession';

/**
 * Sakhi Connect — the phone side.
 *
 * The QR on the desktop encodes a link with the computer's address and the
 * code. In the browser, the phone's camera app opens that link and lands here
 * with the code filled in. The installed app scans it itself (QrScan): the
 * camera app would open the link in the browser and pair the browser instead
 * — so one scan in the app sets both the computer and the code.
 *
 * Typing is the other route, for a phone whose camera is awkward.
 */

/** A code read by the scanner, carried across the reload that switches computer. */
const PENDING_CODE = 'sakhi.pair.pending';
/** Set when a typed address chose the computer, so the reload goes straight to the code. */
const HOST_CHOSEN = 'sakhi.pair.host-chosen';
function takePendingCode(): string {
  try {
    const c = sessionStorage.getItem(PENDING_CODE) ?? '';
    sessionStorage.removeItem(PENDING_CODE);
    return c;
  } catch { return ''; }
}

/** A scanned pairing link: remember the computer, then pair with its code. */
async function applyScannedLink(text: string, onSameHost: (code: string) => void): Promise<string | null> {
  const link = readPairingLink(text);
  if (!link) return 'That QR code is not a Sakhi pairing code.';
  if (!isPackaged()) return 'Pairing needs the Sakhi app: a browser page cannot make a secure connection to the computer.';
  if (storedPin()?.key === link.key && link.origins.includes(storedHost() ?? '')) { onSameHost(link.code); return null; }
  /* Whichever of the computer's addresses answers — and answers with the key
     that was on its screen. A machine that answers with any other key is not
     the one the camera was pointed at, and is not remembered. */
  /* All of its addresses at once, and patiently: a phone on a slow wifi takes
     longer than a couple of seconds to make its first connection, and gave up
     on a computer that was about to answer. The first right answer wins. */
  let wrongKey = false;
  const origin = await new Promise<string | null>((resolve) => {
    let left = link.origins.length;
    for (const candidate of link.origins) {
      void probeHost(candidate, 7000).then((found) => {
        if (found?.key === link.key) return resolve(candidate);
        if (found) wrongKey = true;
        if (--left === 0) resolve(null);
      });
    }
  });
  if (!origin) {
    return wrongKey
      ? 'A computer answered, but it is not the one that showed this code. Nothing was sent to it. Check the wifi and scan again.'
      : 'Found the code, but the computer did not answer. Check that this phone is on the same wifi.';
  }
  await storeHost(origin, link.key);
  try { sessionStorage.setItem(PENDING_CODE, link.code); } catch { /* typed again after the reload */ }
  /* The API address is read once, when the bundle loads. */
  window.location.reload();
  return null;
}

type Stage = 'enter' | 'found' | 'waiting' | 'done';

function deviceName(): string {
  const ua = navigator.userAgent;
  const platform =
    /iPhone/.test(ua) ? 'iPhone'
    : /iPad/.test(ua) ? 'iPad'
    : /Android/.test(ua) ? 'Android'
    : 'Phone';
  return `${platform}`;
}

function platformLabel(): string {
  const ua = navigator.userAgent;
  if (/Android/.test(ua)) return 'Android';
  if (/iPhone|iPad|iPod/.test(ua)) return 'iOS';
  return 'Mobile';
}

export function PairScreen({ onPaired }: { onPaired: () => void }) {
  /* The packaged app has to be told where the desktop is before it can ask
     the desktop anything; the web client already knows, because the desktop
     is what served it. See connect/host.ts. */
  /* Until it is paired, the app always opens on "scan or type the code": a
     computer remembered from an earlier try may have a new address now, and
     the code screen alone had no way back to the scanner. Skipped only right
     after a scan or a typed code chose the computer (and reloaded). */
  const [needsHost, setNeedsHost] = useState(() => {
    if (!isPackaged()) return false;
    let chosen = false;
    try { chosen = sessionStorage.getItem(PENDING_CODE) !== null || sessionStorage.getItem(HOST_CHOSEN) === '1'; sessionStorage.removeItem(HOST_CHOSEN); } catch { /* storage off */ }
    return !storedHost() || !chosen;
  });
  /* Opened from the phone's camera: the link arrives with the app, not through
     the in-app scanner. Same handling as a scan. */
  const [linkError, setLinkError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const take = async () => {
      const link = await takePairLink();
      if (!link || !alive) return;
      const problem = await applyScannedLink(link, pairOnKnownHost);
      if (problem && alive) setLinkError(problem);
    };
    void take();
    const again = () => { void take(); };
    window.addEventListener('sakhiPairLink', again);
    return () => { alive = false; window.removeEventListener('sakhiPairLink', again); };
  }, []);

  if (needsHost) return <HostScreen onFound={() => setNeedsHost(false)} notice={linkError} />;

  return <PairFlow onPaired={onPaired} />;
}

/**
 * "Which computer?", asked once, in the packaged app only.
 *
 * The address is confirmed against the machine before it is stored, so a typo
 * fails here — next to the field that caused it — rather than as an
 * unexplained network error after the user has also typed a six-digit code.
 */
/** The computer is already the remembered one: go straight to its code screen with the code filled in. */
function pairOnKnownHost(code: string) {
  try { sessionStorage.setItem(PENDING_CODE, code); } catch { /* typed instead */ }
  window.location.reload();
}

function HostScreen({ onFound, notice }: { onFound: () => void; notice?: string | null }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [confirmed, setConfirmed] = useState<{ origin: string; key: string; fingerprint: string } | null>(null);
  const scanned = useCallback(async (text: string) => {
    setScanning(false);
    setBusy(true);
    const problem = await applyScannedLink(text, pairOnKnownHost);
    setBusy(false);
    if (problem) setError(problem);
  }, []);

  const submit = async () => {
    /* The code on the laptop carries its address; a bare address still works. */
    const typed = readConnectionCode(value);
    const origin = normaliseHost(typed ? typed.address : value);
    if (!origin) { setError('That is not the code on your laptop. It looks like BWB-482913.'); return; }
    if (typed) { try { sessionStorage.setItem(PENDING_CODE, typed.code); } catch { /* typed again after the reload */ } }

    setBusy(true);
    setError(null);
    const reachable = await probeHost(origin);
    setBusy(false);

    if (!reachable) {
      setError(
        `Nothing answered at ${origin}. Check that Sakhi is running on that computer, that "Connect phone" is open there, ` +
        'and that this phone is on the same wifi.'
      );
      return;
    }

    /* Typed, not scanned: the key came over the wifi, so it is not trusted
       yet. The person compares its fingerprint with the computer's screen. */
    if (!confirmed || confirmed.key !== reachable.key) { setConfirmed({ origin, ...reachable }); return; }

    await storeHost(origin, reachable.key);
    try { sessionStorage.setItem(HOST_CHOSEN, '1'); } catch { /* asked again after the reload */ }
    /* Reloaded rather than continued: the API base is read once, when the
       bundle loads, and every module that captured it is holding the old
       value. A reload is two seconds and leaves nothing half-configured. */
    window.location.reload();
    onFound();
  };

  return (
    <div className="mb-pair">
      <header className="mb-pair-brand">
        <span>SAKHI</span>
        <span>CONNECT</span>
      </header>

      <div className="mb-pair-body">
        <h1 className="mb-pair-title">Connect to your laptop</h1>
        <p className="mb-pair-sub">
          On the laptop open Sakhi → <strong>Phone Connection</strong>. Scan its QR code here, or type the code under it.
        </p>

        <button type="button" className="mb-btn mb-btn--primary mb-btn--wide mb-pair-scan-btn" disabled={busy} onClick={() => { setError(null); setScanning(true); }}>
          <ScanLine size={17} strokeWidth={1.6} /> {busy ? 'Connecting…' : 'Scan the QR code'}
        </button>

        <div className="mb-pair-or"><span>or type the code</span></div>

        {confirmed ? (
          <div className="mb-notice" role="alert" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
            <span>Check this matches the code on your computer's screen, exactly:</span>
            <strong style={{ fontFamily: 'ui-monospace, monospace', fontSize: 17, letterSpacing: '0.06em', textAlign: 'center' }}>{confirmed.fingerprint}</strong>
            <span>If it is different, stop — something on this wifi is pretending to be your computer.</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="mb-btn mb-btn--primary" disabled={busy} onClick={() => void submit()}>It matches</button>
              <button type="button" className="mb-btn" onClick={() => setConfirmed(null)}>It's different</button>
            </div>
          </div>
        ) : null}

        <input
          className="mb-pair-host"
          inputMode="text"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          aria-label="Code from your laptop"
          placeholder="Code, e.g. BWB-482913"
          value={value}
          onChange={(e) => { setValue(e.target.value); setError(null); }}
        />

        {error ?? notice ? <p className="mb-pair-error">{error ?? notice}</p> : null}

        <button
          type="button"
          className="mb-btn mb-btn--primary mb-btn--wide"
          disabled={!value.trim() || busy}
          onClick={() => void submit()}
        >
          {busy ? 'Connecting…' : 'Connect'} <ArrowRight size={15} strokeWidth={1.5} />
        </button>

        <p className="mb-pair-foot"><Wifi size={13} strokeWidth={1.5} /> Phone and laptop on the same wifi. You only do this once. · App 1.6</p>
      </div>
      {scanning ? <QrScan onResult={(t) => void scanned(t)} onClose={() => setScanning(false)} /> : null}
    </div>
  );
}

function PairFlow({ onPaired }: { onPaired: () => void }) {
  /* The pairing URL fills this in, so a scan is one tap rather than six. */
  const [prefill] = useState(() => new URLSearchParams(window.location.search).get('pair') || takePendingCode());

  const [digits, setDigits] = useState(prefill.replace(/\D/g, '').slice(0, 6));
  const [stage, setStage] = useState<Stage>('enter');
  const [session, setSession] = useState<PairingSession | null>(null);
  const [desktop, setDesktop] = useState<{ name: string; platform: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(deviceName());
  const [scanning, setScanning] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const claim = useCallback(async (code: string, asName: string) => {
    setBusy(true);
    setError(null);
    try {
      const r = await connect.claim(code, { name: asName, kind: 'mobile', platform: platformLabel() });
      setSession(r.session);
      setDesktop(r.desktop);
      setStage('found');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);

  /* A scanned code goes straight through. The user asked for this by pointing
     their camera at the screen; making them press Continue as well is a step
     that carries no information. */
  const autoRan = useRef(false);
  useEffect(() => {
    if (autoRan.current || prefill.length !== 6) return;
    autoRan.current = true;
    void claim(prefill, deviceName());
  }, [prefill, claim]);

  const scanned = async (text: string) => {
    setScanning(false);
    const problem = await applyScannedLink(text, (code) => { setDigits(code); void claim(code, name); });
    if (problem) setError(problem);
  };

  /* Once this side has confirmed, watch for the desktop to do the same, then
     collect the token. */
  useEffect(() => {
    if (stage !== 'waiting' || !session) return;
    let polling = false;
    let completed = false;
    const tick = async () => {
      if (polling || completed) return;
      polling = true;
      try {
        const { session: s } = await connect.readPairing(session.id);
        setSession(s);
        if (s.state === 'expired') { setError('That code expired. Ask the desktop for a new one.'); setStage('enter'); return; }
        if (s.state === 'cancelled') { setError('Pairing was cancelled on the desktop.'); setStage('enter'); return; }
        if (s.state === 'confirmed') {
          const r = await connect.collect(session.id);
          await storeToken(r.token, r.device);
          completed = true;
          setStage('done');
          setTimeout(onPaired, 1400);
        }
      } catch {
        /* Keep polling; a single failed tick means nothing. */
      } finally { polling = false; }
    };

    pollRef.current = setInterval(tick, 1000);
    void tick();
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, [stage, session?.id, onPaired]);

  const confirm = async () => {
    if (!session) return;
    setBusy(true);
    try {
      await connect.confirmPairing(session.id, 'client');
      setStage('waiting');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mb-pair">
      <header className="mb-pair-brand">
        <span>SAKHI</span>
        <span>CONNECT</span>
      </header>
      <div className="mb-pair-orb">
        <ParticleOrb size={132} state={stage === 'done' ? 'done' : stage === 'waiting' || stage === 'found' ? 'active' : 'idle'} />
      </div>

      {stage === 'done' ? (
        <div className="mb-pair-body mb-pair-centred">
          <h1 className="mb-pair-title">Connected</h1>
          <p className="mb-pair-sub">
            Your workspace is here. Tasks, projects and notes stay in step on their own.
          </p>
        </div>
      ) : stage === 'waiting' ? (
        <div className="mb-pair-body mb-pair-centred">
          <h1 className="mb-pair-title">Waiting for the desktop</h1>
          <p className="mb-pair-sub">
            {session?.hostConfirmed
              ? 'Setting up the shared workspace.'
              : `Press Connect on ${desktop?.name ?? 'your computer'} to finish.`}
          </p>
        </div>
      ) : stage === 'found' && desktop ? (
        <div className="mb-pair-body">
          <p className="mb-pair-eyebrow">Desktop found</p>
          <div className="mb-pair-card">
            <Monitor size={20} strokeWidth={1.5} />
            <div>
              <div className="mb-pair-name">{desktop.name}</div>
              <div className="mb-pair-meta">{desktop.platform} · Available now</div>
            </div>
          </div>

          <label className="mb-pair-field">
            <span>This device will appear as</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value.slice(0, 40))}
              placeholder="My phone"
              autoCapitalize="words"
            />
          </label>

          <p className="mb-pair-sub">
            Connecting lets Sakhi use this computer on your behalf — opening apps, browsing,
            and reading the screen. You choose exactly what, afterwards, in Devices.
          </p>

          <div className="mb-pair-actions">
            <button type="button" className="mb-btn" onClick={() => { setStage('enter'); setSession(null); }}>
              Cancel
            </button>
            <button
              type="button"
              className="mb-btn mb-btn--primary"
              disabled={busy}
              onClick={async () => {
                /* Renaming after the claim means re-claiming under the new
                   name, so the desktop's prompt shows what the user typed. */
                if (session && name !== session.claim?.name) {
                  await claim(session.code, name);
                }
                await confirm();
              }}
            >
              Connect
            </button>
          </div>
        </div>
      ) : (
        <div className="mb-pair-body">
          <h1 className="mb-pair-title">Connect a desktop</h1>
          <p className="mb-pair-sub">
            On your computer, open Sakhi and choose <strong>Connect phone</strong>.
          </p>

          {isPackaged() || typeof navigator.mediaDevices?.getUserMedia === 'function' ? (
            <button type="button" className="mb-btn mb-btn--primary mb-btn--wide mb-pair-scan-btn" disabled={busy} onClick={() => { setError(null); setScanning(true); }}>
              <ScanLine size={17} strokeWidth={1.6} /> Scan the QR code
            </button>
          ) : (
            <div className="mb-pair-scan">
              <Camera size={17} strokeWidth={1.5} />
              <span>Point your camera at the QR code on the screen — it opens this page with the code filled in.</span>
            </div>
          )}

          <div className="mb-pair-or"><span>or enter the code</span></div>

          <input
            className="mb-pair-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="000000"
            maxLength={6}
            value={digits}
            onChange={(e) => { setDigits(e.target.value.replace(/\D/g, '').slice(0, 6)); setError(null); }}
          />

          {error ? <p className="mb-pair-error">{error}</p> : null}

          <button
            type="button"
            className="mb-btn mb-btn--primary mb-btn--wide"
            disabled={digits.length !== 6 || busy}
            onClick={() => claim(digits, name)}
          >
            {busy ? 'Looking…' : 'Continue'} <ArrowRight size={15} strokeWidth={1.5} />
          </button>

          <p className="mb-pair-foot">Both devices need to be on the same wifi.</p>
        </div>
      )}
      {scanning ? <QrScan onResult={(t) => void scanned(t)} onClose={() => setScanning(false)} /> : null}
    </div>
  );
}

export default PairScreen;
