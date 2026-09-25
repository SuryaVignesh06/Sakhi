import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Monitor, ArrowRight, Camera, Wifi } from 'lucide-react';
import { connect, storeToken, type PairingSession } from '../connect/api';
import { isPackaged, normaliseHost, probeHost, storedHost, storeHost } from '../connect/host';

/**
 * Sakhi Connect — the phone side.
 *
 * There is no QR scanner in here, and that is the design rather than an
 * omission. The QR on the desktop encodes a URL; the phone's own camera app
 * opens it, which lands the user on this screen with the code already filled
 * in. A scanner built into a web page would need camera permission, a decoder
 * library, and a secure context the LAN does not have — to arrive at the same
 * place the camera reaches for free.
 *
 * The typed code is the other route, for a phone whose camera is awkward.
 */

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
  const [needsHost, setNeedsHost] = useState(() => isPackaged() && !storedHost());
  if (needsHost) return <HostScreen onFound={() => setNeedsHost(false)} />;

  return <PairFlow onPaired={onPaired} />;
}

/**
 * "Which computer?", asked once, in the packaged app only.
 *
 * The address is confirmed against the machine before it is stored, so a typo
 * fails here — next to the field that caused it — rather than as an
 * unexplained network error after the user has also typed a six-digit code.
 */
function HostScreen({ onFound }: { onFound: () => void }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const origin = normaliseHost(value);
    if (!origin) { setError('That does not look like an address.'); return; }

    setBusy(true);
    setError(null);
    const reachable = await probeHost(origin);
    setBusy(false);

    if (!reachable) {
      setError(
        `Nothing answered at ${origin}. Check that Sakhi is running on that computer ` +
        'and that this phone is on the same wifi.'
      );
      return;
    }

    storeHost(origin);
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
        <h1 className="mb-pair-title">Find your computer</h1>
        <p className="mb-pair-sub">
          Open Sakhi on your computer and choose <strong>Connect phone</strong>. The address
          is printed under the QR code.
        </p>

        <div className="mb-pair-scan">
          <Wifi size={17} strokeWidth={1.5} />
          <span>Both devices have to be on the same wifi. There is no cloud in between.</span>
        </div>

        <input
          className="mb-pair-host"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="192.168.1.20"
          value={value}
          onChange={(e) => { setValue(e.target.value); setError(null); }}
        />

        {error ? <p className="mb-pair-error">{error}</p> : null}

        <button
          type="button"
          className="mb-btn mb-btn--primary mb-btn--wide"
          disabled={!value.trim() || busy}
          onClick={() => void submit()}
        >
          {busy ? 'Looking…' : 'Continue'} <ArrowRight size={15} strokeWidth={1.5} />
        </button>

        <p className="mb-pair-foot">You only do this once. Sakhi remembers the computer.</p>
      </div>
    </div>
  );
}

function PairFlow({ onPaired }: { onPaired: () => void }) {
  /* The pairing URL fills this in, so a scan is one tap rather than six. */
  const prefill = new URLSearchParams(window.location.search).get('pair') ?? '';

  const [digits, setDigits] = useState(prefill.replace(/\D/g, '').slice(0, 6));
  const [stage, setStage] = useState<Stage>('enter');
  const [session, setSession] = useState<PairingSession | null>(null);
  const [desktop, setDesktop] = useState<{ name: string; platform: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(deviceName());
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

  /* Once this side has confirmed, watch for the desktop to do the same, then
     collect the token. */
  useEffect(() => {
    if (stage !== 'waiting' || !session) return;

    const tick = async () => {
      try {
        const { session: s } = await connect.readPairing(session.id);
        setSession(s);
        if (s.state === 'expired') { setError('That code expired. Ask the desktop for a new one.'); setStage('enter'); return; }
        if (s.state === 'cancelled') { setError('Pairing was cancelled on the desktop.'); setStage('enter'); return; }
        if (s.hostConfirmed && s.clientConfirmed) {
          const r = await connect.collect(session.id);
          storeToken(r.token, r.device);
          setStage('done');
          setTimeout(onPaired, 1400);
        }
      } catch {
        /* Keep polling; a single failed tick means nothing. */
      }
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

      {stage === 'done' ? (
        <div className="mb-pair-body mb-pair-centred">
          <div className="mb-pair-ok" />
          <h1 className="mb-pair-title">Connected</h1>
          <p className="mb-pair-sub">
            Your workspace is here. Tasks, projects and notes stay in step on their own.
          </p>
        </div>
      ) : stage === 'waiting' ? (
        <div className="mb-pair-body mb-pair-centred">
          <div className="mb-pair-spin" />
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

          <div className="mb-pair-scan">
            <Camera size={17} strokeWidth={1.5} />
            <span>Point your camera at the QR code on the screen — it opens this page with the code filled in.</span>
          </div>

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
    </div>
  );
}

export default PairScreen;
