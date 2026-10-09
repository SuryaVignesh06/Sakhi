import React, { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { X, Check, Smartphone, Monitor, RefreshCw, MonitorPlay, HardDrive, Copy, Camera, ScanLine, MousePointerClick } from 'lucide-react';
import { connect, type PairingSession } from './api';
import ParticleOrb from '../components/originkit/ParticleOrb';
import './SakhiConnect.css';

/**
 * Sakhi Connect — the desktop side of pairing.
 *
 * The QR carries a URL and nothing else. The phone's own camera opens it, so
 * there is no scanner to build and no library to ship; the six digits under it
 * are the same session by another route, for anyone whose camera is awkward or
 * who is on a phone that is not on the same wifi yet.
 *
 * Nothing is granted until both screens have been pressed. See
 * server/src/devices/pairing.ts for why the QR is safe to photograph.
 */

type Stage = 'waiting' | 'found' | 'confirming' | 'connected' | 'expired' | 'error';

export function SakhiConnect({ onClose }: { onClose: () => void }) {
  const [session, setSession] = useState<PairingSession | null>(null);
  const [stage, setStage] = useState<Stage>('waiting');
  const [error, setError] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [connectedName, setConnectedName] = useState<string | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  /* The two scopes a new phone does not get on its own. Deciding them here,
     on the desktop, while looking at the phone's name, is the same consent
     Manage asks for later — just asked once, at the moment it is relevant.
     Screen control is pre-ticked because seeing and driving this computer
     from the phone is what most people paired it for; files is not, because
     a deleted document does not come back. */
  const [allowScreen, setAllowScreen] = useState(true);
  const [allowFiles, setAllowFiles] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const opening = useRef<Promise<{ session: PairingSession }> | null>(null);

  const start = useCallback(async () => {
    setError(null);
    setStage('waiting');
    setConnectedName(null);
    try {
      opening.current ??= connect.openPairing();
      const { session: s } = await opening.current;
      setSession(s);
    } catch (e) {
      setError((e as Error).message);
      setStage('error');
      opening.current = null;
    }
  }, []);

  useEffect(() => { void start(); }, [start]);

  /* The QR is rendered from the URL the server built, which carries this
     machine's LAN address. As SVG, not a PNG: the old 480px bitmap was drawn
     into a ~190px box with nearest-neighbour scaling, which made modules of
     uneven width — the "glitching" code that phones struggled to read. Vector
     modules stay square at any size and DPI. */
  useEffect(() => {
    if (!session?.url) { setQr(null); return; }
    let cancelled = false;
    QRCode.toString(session.url, {
      type: 'svg',
      /* M, not Q: fewer, larger modules, which a phone camera locks onto
         faster from across a desk; and the standard four-module quiet zone. */
      errorCorrectionLevel: 'M',
      margin: 4,
      color: { dark: '#000000', light: '#FFFFFF' },
    })
      .then((svg) => { if (!cancelled) setQr(svg); })
      .catch(() => { if (!cancelled) setQr(null); });
    return () => { cancelled = true; };
  }, [session?.url]);

  const [copied, setCopied] = useState(false);
  const copyLink = async () => {
    if (!session?.url) return;
    try { await navigator.clipboard.writeText(session.url); setCopied(true); setTimeout(() => setCopied(false), 1600); } catch { /* clipboard blocked */ }
  };

  /* Polling, not a stream: this window is open for a few minutes at most and the
     phone has no token yet, so there is nothing to push it down. One small
     request a second for sixty seconds is the cheaper mechanism here. */
  useEffect(() => {
    if (!session || stage === 'connected') return;

    let failures = 0;
    const tick = async () => {
      try {
        let { session: s } = await connect.readPairing(session.id);
        setSession((prev) => {
          // Keep the encoded address stable even if network interface order changes.
          if (prev?.id === s.id) s = { ...s, url: prev.url };
          if (!prev) return s;
          if (
            prev.id === s.id &&
            prev.code === s.code &&
            prev.url === s.url &&
            prev.state === s.state &&
            prev.secondsRemaining === s.secondsRemaining &&
            prev.hostConfirmed === s.hostConfirmed &&
            prev.clientConfirmed === s.clientConfirmed &&
            Boolean(prev.claim) === Boolean(s.claim)
          ) {
            return prev;
          }
          return s;
        });
        setUnreachable(false);

        if (s.state !== 'completed' && (s.state === 'expired' || s.secondsRemaining === 0)) {
          /* A code that has run out is replaced, not mourned. The dialog is
             still open, so the person is still trying — give them a fresh QR
             the moment the old one dies instead of a button to press. A
             session the phone has already claimed is left alone: that one
             is waiting on people, not on the clock. */
          setStage('expired');
          return;
        }
        if (s.state === 'completed') {
          setStage('connected');
          setConnectedName(s.claim?.name ?? 'Your phone');
          return;
        }
        if (s.hostConfirmed && s.clientConfirmed) { setStage('confirming'); return; }
        if (s.claim) { setStage((prev) => (prev === 'waiting' ? 'found' : prev)); return; }
      } catch {
        /* One failed poll is noise; several in a row means the backend is
           gone, and a countdown that keeps ticking over a dead session would
           be lying. */
        failures += 1;
        if (failures >= 3) setUnreachable(true);
        return;
      }
      failures = 0;
    };

    pollRef.current = setInterval(tick, 1000);
    void tick();
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, [session?.id, stage, start]);

  /* A completed pairing returns to the dashboard on its own. The brief is
     explicit that the user should not be walked through onboarding they did
     not ask for. */
  useEffect(() => {
    if (stage !== 'connected') return;
    const t = setTimeout(onClose, 3200);
    return () => clearTimeout(t);
  }, [stage, onClose]);

  const approve = async () => {
    if (!session) return;
    try {
      const { session: s } = await connect.confirmPairing(session.id, 'host', {
        remote: allowScreen,
        files: allowFiles,
      });
      setSession(s);
      setStage('confirming');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const decline = async () => {
    if (session) await connect.cancelPairing(session.id).catch(() => {});
    onClose();
  };

  const seconds = session?.secondsRemaining ?? 0;
  const clock = `${Math.floor(Math.max(0, seconds) / 60)}:${String(Math.max(0, seconds) % 60).padStart(2, '0')}`;
  const orbState = stage === 'connected' ? 'done' : stage === 'found' || stage === 'confirming' ? 'active' : 'idle';

  return (
    <div className="sc-backdrop" role="dialog" aria-modal="true" aria-label="Connect your phone">
      <div className={`sc-panel ${stage === 'waiting' ? 'sc-panel--wide' : ''}`}>
        <button type="button" className="sc-close" onClick={onClose} aria-label="Close">
          <X size={18} strokeWidth={1.5} />
        </button>

        {stage !== 'waiting' ? (
          <div className="sc-hero">
            <ParticleOrb size={120} state={orbState} />
            <div className="sc-brand"><span>SAKHI</span><span>CONNECT</span></div>
          </div>
        ) : null}

        {stage === 'connected' ? (
          <ConnectedPanel name={connectedName ?? 'Your phone'} />
        ) : stage === 'expired' ? (
          <div className="sc-body sc-centred">
            <p className="sc-lead">That code expired.</p>
            <p className="sc-sub">Codes last five minutes. Generate a new one when you are ready.</p>
            <button type="button" className="sc-btn sc-btn--primary" onClick={() => { opening.current = null; void start(); }}>
              <RefreshCw size={15} strokeWidth={1.5} /> New code
            </button>
          </div>
        ) : stage === 'error' ? (
          <div className="sc-body sc-centred">
            <p className="sc-lead">Unable to start pairing.</p>
            <p className="sc-sub">{error}</p>
            <button type="button" className="sc-btn sc-btn--primary" onClick={start}>Try again</button>
          </div>
        ) : stage === 'found' && session?.claim ? (
          <div className="sc-body sc-centred">
            <p className="sc-eyebrow">Connect phone?</p>
            <div className="sc-device-card">
              <Smartphone size={20} strokeWidth={1.5} />
              <div>
                <div className="sc-device-name">{session.claim.name}</div>
                <div className="sc-device-meta">{session.claim.platform}</div>
              </div>
            </div>
            <p className="sc-sub">
              This device will be connected to your Sakhi workspace and will be able to
              control this computer.
            </p>
            <div className="sc-grants">
              <label className="sc-grant">
                <MonitorPlay size={16} strokeWidth={1.5} />
                <span>
                  <b>Live screen &amp; control</b>
                  <small>See this screen on the phone and tap, scroll and type on it.</small>
                </span>
                <input type="checkbox" checked={allowScreen} onChange={(e) => setAllowScreen(e.target.checked)} />
              </label>
              <label className="sc-grant">
                <HardDrive size={16} strokeWidth={1.5} />
                <span>
                  <b>Files</b>
                  <small>Browse, open and manage this computer's files from the phone.</small>
                </span>
                <input type="checkbox" checked={allowFiles} onChange={(e) => setAllowFiles(e.target.checked)} />
              </label>
              <p className="sc-grant-note">Change these any time under Manage.</p>
            </div>
            <div className="sc-actions">
              <button type="button" className="sc-btn" onClick={decline}>Cancel</button>
              <button type="button" className="sc-btn sc-btn--primary" onClick={approve}>Connect</button>
            </div>
          </div>
        ) : stage === 'confirming' ? (
          <div className="sc-body sc-centred">
            <div className="sc-pulse" aria-hidden="true" />
            <p className="sc-lead">Finishing up…</p>
            <p className="sc-sub">
              {session?.clientConfirmed ? 'Setting up the shared workspace.' : 'Waiting for the phone to confirm.'}
            </p>
          </div>
        ) : (
          <div className="sc-wide">
            <div className="sc-side">
              <ParticleOrb size={168} state={orbState} />
              <div className="sc-brand"><span>SAKHI</span><span>CONNECT</span></div>
              <ol className="sc-steps">
                <li><Camera size={15} strokeWidth={1.5} /><span>Open your phone’s camera</span></li>
                <li><ScanLine size={15} strokeWidth={1.5} /><span>Point it at the code and tap the link</span></li>
                <li><MousePointerClick size={15} strokeWidth={1.5} /><span>Press <b>Connect</b> on both screens</span></li>
              </ol>
              <p className="sc-hint">Both devices must be on the same wifi.</p>
            </div>

            <div className="sc-body">
              <p className="sc-lead">Scan to pair your phone</p>

              <div className="sc-qr-frame">
                {qr ? (
                  <div className="sc-qr" role="img" aria-label="Pairing QR code" dangerouslySetInnerHTML={{ __html: qr }} />
                ) : (
                  <div className="sc-qr-empty">
                    <p>No network address</p>
                    <span>Connect this computer to wifi, then use the code below.</span>
                  </div>
                )}
                <span className="sc-qr-corners" aria-hidden="true" />
              </div>

              <p className="sc-or">Or enter this code in the Sakhi app</p>
              <div className="sc-code" aria-label={`Pairing code ${session?.code ?? ''}`}>
                {(session?.code ?? '······').slice(0, 3)}
                <span className="sc-code-gap" />
                {(session?.code ?? '······').slice(3)}
              </div>

              <div className="sc-meta">
                <span className={seconds <= 15 ? 'sc-clock sc-clock--low' : 'sc-clock'}>
                  Code expires in {clock}
                </span>
                <span className={unreachable ? 'sc-waiting sc-waiting--down' : 'sc-waiting'}>
                  <span className="sc-dot" aria-hidden="true" />
                  {unreachable ? 'Backend unreachable' : 'Waiting for phone…'}
                </span>
              </div>

              {session?.url ? (
                <button type="button" className="sc-copy" onClick={() => void copyLink()}>
                  {copied ? <Check size={13} strokeWidth={2} /> : <Copy size={13} strokeWidth={1.5} />}
                  <code>{session.addresses?.[0]}:{session.port ?? 3008} · {session.fingerprint ?? ''}</code>
                  <span>{copied ? 'Copied' : 'Copy link'}</span>
                </button>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function ConnectedPanel({ name }: { name: string }) {
  return (
    <div className="sc-body sc-centred">
      <div className="sc-check"><Check size={22} strokeWidth={2} /></div>
      <p className="sc-eyebrow">Connected</p>

      <div className="sc-link">
        <div className="sc-link-node"><Smartphone size={18} strokeWidth={1.5} /><span>{name}</span></div>
        <div className="sc-link-line" aria-hidden="true" />
        <div className="sc-link-node"><Monitor size={18} strokeWidth={1.5} /><span>Sakhi Desktop</span></div>
      </div>

      <ul className="sc-synced">
        {['Tasks', 'Projects', 'Notes', 'Calendar'].map((x) => (
          <li key={x}><span>{x}</span><Check size={13} strokeWidth={2} /></li>
        ))}
      </ul>
      <p className="sc-sub">Last synced: just now</p>
    </div>
  );
}

export default SakhiConnect;
