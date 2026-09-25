import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronLeft, CornerDownLeft, Delete, Home, Keyboard, Loader2, MousePointerClick,
  ScreenShare, ScreenShareOff, Smartphone, AlertTriangle,
} from 'lucide-react';
import { connect, type Device, type PhoneFrame, type PhoneScreenStatus } from '../connect/api';
import './PhoneScreen.css';

/**
 * A paired phone's screen, on the laptop — and the controls that drive it.
 *
 * ── The asymmetry this component exists to make visible ─────────────────
 * The desktop mirror is a solved problem: a native helper reads the
 * framebuffer, and every pixel and every click works. This direction cannot
 * be that, because the phone client is a web app and a web app cannot read
 * its own device's framebuffer. It gets one of two things:
 *
 *   'display'  the whole phone, via the system screen-share prompt. Seen but
 *              not touched — no web page may dispatch events into another
 *              app, and no amount of code here changes that.
 *   'app'      the Sakhi app's own screen. Less to look at, and the one where
 *              taps and typing genuinely land.
 *
 * Those are real, permanent limits of the platform, not a to-do. So the panel
 * names the mode it is in and says plainly what can be done in it, rather
 * than offering controls that quietly do nothing.
 *
 * ── Polling, not streaming ──────────────────────────────────────────────
 * Same reasoning as the desktop mirror: frames are large and only the newest
 * one matters. A poll that skips a beat self-corrects; a stream that stalls
 * has to be noticed and rebuilt.
 */

/** Requested of the phone. It may deliver less, and says so if it does. */
const QUALITY = { fps: 4, quality: 60, width: 540 };

/** Slightly faster than the frame rate, so a new frame is never waited on. */
const POLL_MS = 200;

function useFrames(deviceId: string | null, live: boolean) {
  const [frame, setFrame] = useState<PhoneFrame | null>(null);
  const [status, setStatus] = useState<PhoneScreenStatus | null>(null);

  useEffect(() => {
    if (!deviceId || !live) { setFrame(null); return; }

    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    /* Status is checked once a second, not on every frame: it changes rarely
       and its round trip should not sit between two frames. */
    let sinceStatus = 0;

    const tick = async () => {
      if (stopped) return;

      try {
        const next = await connect.phoneScreenFrame(deviceId);
        /* null is "no new frame right now", which the server distinguishes
           from an error. Keeping the last one on screen for a beat is better
           than blinking to black every time one is dropped. */
        if (next) setFrame(next);
      } catch {
        /* A failed poll is not worth reporting; the status line below is what
           tells the user whether the phone is actually there. */
      }

      sinceStatus += POLL_MS;
      if (sinceStatus >= 1000) {
        sinceStatus = 0;
        try { setStatus(await connect.phoneScreenStatus(deviceId)); } catch { /* as above */ }
      }

      if (!stopped) timer = setTimeout(tick, POLL_MS);
    };

    void tick();
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [deviceId, live]);

  return { frame, status };
}

export default function PhoneScreen({ phones }: { phones: Device[] }) {
  const [deviceId, setDeviceId] = useState<string | null>(phones[0]?.id ?? null);
  const [live, setLive] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [typing, setTyping] = useState(false);

  const stage = useRef<HTMLDivElement>(null);
  const { frame, status } = useFrames(deviceId, live);

  const phone = phones.find((p) => p.id === deviceId) ?? null;

  /**
   * Keep the selection in step with the list.
   *
   * Two cases, and the first one is why this cannot be left to the initial
   * state alone: the device list arrives from a fetch, so on the first render
   * `phones` is empty and there is nothing to select. Without the adoption
   * below the panel would sit on "no phone is paired" next to a page already
   * listing one.
   *
   * The second is the reverse — a phone unpaired or gone while being watched
   * must not leave this polling an id that no longer exists.
   */
  useEffect(() => {
    if (!deviceId) {
      if (phones.length) setDeviceId(phones[0].id);
      return;
    }
    if (!phones.some((p) => p.id === deviceId)) {
      setDeviceId(phones[0]?.id ?? null);
      setLive(false);
    }
  }, [phones, deviceId]);

  const start = useCallback(async () => {
    if (!deviceId) return;
    setStarting(true);
    setError(null);
    try {
      await connect.requestPhoneScreen(deviceId, 'start', QUALITY);
      setLive(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStarting(false);
    }
  }, [deviceId]);

  const stop = useCallback(async () => {
    setLive(false);
    if (!deviceId) return;
    try { await connect.requestPhoneScreen(deviceId, 'stop'); } catch { /* it will time out anyway */ }
  }, [deviceId]);

  /* Stop when the panel goes away. A phone left streaming to nobody keeps its
     screen-share indicator lit and its battery draining. */
  useEffect(() => () => { if (deviceId && live) void connect.requestPhoneScreen(deviceId, 'stop').catch(() => {}); },
    [deviceId, live]);

  /** Input only lands in the app mirror. See the note at the top. */
  const canDrive = live && frame?.mode === 'app';

  const send = useCallback(
    async (events: Parameters<typeof connect.phoneScreenInput>[1]) => {
      if (!deviceId || !canDrive) return;
      try { await connect.phoneScreenInput(deviceId, events); } catch { /* the next frame shows whether it landed */ }
    },
    [deviceId, canDrive],
  );

  /** Where in the frame the pointer is, as 0..1 — never in pixels. */
  const pointAt = (e: React.MouseEvent): { x: number; y: number } | null => {
    const img = stage.current?.querySelector('img');
    if (!img) return null;
    const r = img.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    };
  };

  return (
    <section className="ps-card">
      <div className="ps-head">
        <h2><Smartphone size={17} strokeWidth={1.6} /> Phone screen</h2>

        {phones.length > 1 && (
          <select
            className="ps-pick"
            value={deviceId ?? ''}
            onChange={(e) => { void stop(); setDeviceId(e.target.value); }}
            aria-label="Which phone"
          >
            {phones.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}

        {phone && (
          live ? (
            <button type="button" className="ps-btn is-stop" onClick={() => void stop()}>
              <ScreenShareOff size={14} /> Stop
            </button>
          ) : (
            <button
              type="button"
              className="ps-btn is-start"
              onClick={() => void start()}
              disabled={starting || !phone.online}
            >
              {starting ? <Loader2 size={14} className="ps-spin" /> : <ScreenShare size={14} />}
              {starting ? 'Asking…' : 'Mirror this phone'}
            </button>
          )
        )}
      </div>

      {!phone ? (
        <p className="ps-empty">
          No phone is paired yet. Use <b>Connect phone</b> from the account menu, then mirror it here.
        </p>
      ) : (
        <>
          {!phone.online && !live && (
            <p className="ps-note">
              <AlertTriangle size={13} />
              {phone.name} is offline. Open Sakhi on it and it will appear here.
            </p>
          )}

          {error && <p className="ps-note is-bad"><AlertTriangle size={13} />{error}</p>}

          {/* The phone's own answer, in its own words. Declining the prompt,
              a browser without screen capture and a phone that went away are
              three different problems, and only the phone can tell them
              apart — so this shows what it said rather than a guess. */}
          {live && status && !status.streaming && (
            <p className="ps-note">
              {status.reason ? <AlertTriangle size={13} /> : <Loader2 size={13} className="ps-spin" />}
              {status.reason ?? `Waiting for ${phone.name} to answer the screen prompt…`}
            </p>
          )}

          <div className="ps-stage" ref={stage}>
            {frame ? (
              <div className={`ps-phone ${canDrive ? 'is-live' : ''}`}>
                <img
                  src={frame.image}
                  alt={`The screen of ${phone.name}`}
                  draggable={false}
                  onClick={(e) => {
                    const p = pointAt(e);
                    if (p) void send([{ type: 'tap', x: p.x, y: p.y }]);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    const p = pointAt(e);
                    if (p) void send([{ type: 'longpress', x: p.x, y: p.y }]);
                  }}
                  onWheel={(e) => {
                    const p = pointAt(e as unknown as React.MouseEvent);
                    if (p) void send([{ type: 'scroll', x: p.x, y: p.y, dy: e.deltaY }]);
                  }}
                />
                {frame.mode === 'display' && (
                  <span className="ps-watch">Viewing only</span>
                )}
              </div>
            ) : live ? (
              <div className="ps-waiting">
                <Loader2 size={22} className="ps-spin" />
                <span>Waiting for the first frame…</span>
              </div>
            ) : (
              <div className="ps-waiting">
                <Smartphone size={26} strokeWidth={1.4} />
                <span>Mirror {phone.name} to see and drive it from here.</span>
              </div>
            )}
          </div>

          {/* ── What this mode can actually do ──────────────────────────
              Stated where the controls are, because the honest answer
              changes with the mode and a user cannot be expected to guess
              which one their phone landed in. */}
          {live && frame && (
            <p className={`ps-mode ${frame.mode === 'app' ? 'is-full' : ''}`}>
              {frame.mode === 'display' ? (
                <>
                  <ScreenShare size={13} />
                  Whole phone. It can be watched but not driven — a web app cannot
                  send taps into another app.
                </>
              ) : (
                <>
                  <MousePointerClick size={13} />
                  The Sakhi app on {phone.name}. Click, scroll and type here and it
                  happens there.
                </>
              )}
            </p>
          )}

          {canDrive && (
            <div className="ps-controls">
              <button type="button" onClick={() => void send([{ type: 'back' }])} title="Back">
                <ChevronLeft size={15} /> Back
              </button>
              <button type="button" onClick={() => void send([{ type: 'home' }])} title="Scroll to the top">
                <Home size={15} /> Top
              </button>
              <button
                type="button"
                className={typing ? 'is-on' : ''}
                onClick={() => setTyping((v) => !v)}
                title="Type into whatever the phone has focused"
              >
                <Keyboard size={15} /> Type
              </button>
              <button type="button" onClick={() => void send([{ type: 'key', key: 'Backspace' }])} title="Backspace">
                <Delete size={15} />
              </button>
              <button type="button" onClick={() => void send([{ type: 'key', key: 'Enter' }])} title="Enter">
                <CornerDownLeft size={15} />
              </button>
            </div>
          )}

          {canDrive && typing && (
            <input
              className="ps-type"
              autoFocus
              placeholder="Type here — it goes to whatever the phone has focused"
              onKeyDown={(e) => {
                /* Sent per keystroke rather than on submit: the point is to
                   watch the phone's own field fill in as you type. */
                if (e.key === 'Enter') { void send([{ type: 'key', key: 'Enter' }]); e.currentTarget.value = ''; return; }
                if (e.key === 'Backspace') { void send([{ type: 'key', key: 'Backspace' }]); return; }
                if (e.key.length === 1) void send([{ type: 'text', text: e.key }]);
              }}
              onChange={(e) => { e.currentTarget.value = ''; }}
            />
          )}
        </>
      )}
    </section>
  );
}
