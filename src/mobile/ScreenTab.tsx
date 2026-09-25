import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Keyboard as KeyboardIcon, MousePointer2, RefreshCw, ShieldAlert, X, ArrowLeft,
  ChevronUp, ChevronDown, CornerDownLeft, Delete, Maximize2, Minimize2,
} from 'lucide-react';
import { connect, ApiError, type ScreenInput } from '../connect/api';

/**
 * The laptop's screen, live, on the phone — and control of it.
 *
 * The image is drawn into a box that keeps the desktop's real aspect ratio
 * (letterboxed, never stretched), so a tap on the phone maps to the exact
 * point on the desktop it looks like it should. Coordinates are sent
 * normalised (0..1) and the desktop turns them into pixels against its own
 * resolution — the phone never needs to know how big the screen is.
 *
 * Frames are polled, not streamed: the phone always wants the newest frame and
 * none of the ones it missed while a previous request was in flight. One
 * request at a time, the next fired the moment the last resolves, is a simpler
 * and more current pipeline than a socket that buffers.
 */

/* Measured on a 2880×1800 desktop: quality 62 at 1280px is ~95KB a frame,
   quality 55 is ~70KB for no difference anyone can see on a phone. Since the
   loop holds one request in flight, every kilobyte is latency between frames,
   so the cheaper setting is the smoother one. */
const FRAME_QUALITY = 55;
/* Cap the capture width.
   Asking for more pixels than the phone can paint costs frame rate for nothing:
   every extra pixel is scaled and JPEG-encoded on the desktop and pushed over
   wifi. 1280 is past the point where a phone-sized mirror looks soft, and it is
   roughly four times less work than capturing at 1920. */
const MAX_FRAME_WIDTH = 1280;
/* Device pixel ratios of 3 are common and buy nothing visible here, so the
   request is capped at 2× the CSS size. */
const MAX_DPR = 2;

export default function ScreenTab({ desktopName, onClose }: { desktopName: string; onClose?: () => void }) {
  const [frame, setFrame] = useState<{ image: string; width: number; height: number } | null>(null);
  const [error, setError] = useState<{ message: string; scope?: boolean; unsupported?: boolean; avBlocked?: boolean; sac?: boolean; locked?: boolean } | null>(null);
  const [running, setRunning] = useState(true);
  const [fps, setFps] = useState(0);
  const [controlHint, setControlHint] = useState(true);
  const [kbdOpen, setKbdOpen] = useState(false);
  const kbdInput = useRef<HTMLInputElement>(null);

  /* Fullscreen turns the phone into the monitor: browser chrome gone, and
     the orientation locked to landscape where the platform allows it, since
     a desktop is wider than it is tall and so is a phone on its side.
     Neither call is guaranteed — iOS Safari has no fullscreen API for
     documents, and orientation lock needs fullscreen first — so each is
     tried and its refusal ignored; the frame still fills whatever it gets. */
  const [full, setFull] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const toggleFull = useCallback(async () => {
    const root = stage.current;
    if (!root) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        /* Fullscreen only — no orientation lock. Locking to landscape while the
           phone is held portrait makes some Android WebViews render the pre-
           rotation viewport, so the frame is sized wrong and shows only a
           corner of the desktop. Letting the image letterbox to whatever
           orientation the user holds is correct in every case. */
        await root.requestFullscreen({ navigationUI: 'hide' });
      }
    } catch { /* not available here */ }
  }, []);
  useEffect(() => {
    const onChange = () => setFull(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const wrap = useRef<HTMLDivElement>(null);
  const imgBox = useRef<HTMLDivElement>(null);
  const loopAlive = useRef(false);
  const lastCount = useRef({ n: 0, t: Date.now() });
  /* The desktop's real pixel ratio, kept in a ref so the touch math (below)
     reads the latest without being rebuilt on every frame. */
  const frameRef = useRef<{ width: number; height: number } | null>(null);
  useEffect(() => { frameRef.current = frame ? { width: frame.width, height: frame.height } : null; }, [frame]);

  /* ── the frame loop ── */
  const loop = useCallback(async () => {
    if (loopAlive.current) return;
    loopAlive.current = true;
    while (loopAlive.current) {
      const box = wrap.current?.getBoundingClientRect();
      /* Ask for exactly the width the picture is actually PAINTED at.
         The image is letterboxed to the desktop's aspect ratio inside the box
         (object-fit: contain), so on a portrait phone the painted picture is
         only as wide as the box and much shorter — measuring the box's longer
         side instead asked for ~1900px to display ~740px, which is four times
         the scaling and encoding work for no visible gain, and was a real part
         of the lag. */
      const bw = box?.width ?? 360;
      const bh = box?.height ?? 640;
      const fr = frameRef.current;
      const aspect = fr && fr.height > 0 ? fr.width / fr.height : 16 / 10;
      const paintedWidth = Math.min(bw, bh * aspect);
      const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
      const w = Math.min(MAX_FRAME_WIDTH, Math.max(240, Math.round(paintedWidth * dpr)));
      try {
        const f = await connect.screenFrame(w, FRAME_QUALITY);
        if (!loopAlive.current) break;
        setFrame(f);
        setError(null);
        const c = lastCount.current;
        c.n += 1;
        const now = Date.now();
        if (now - c.t >= 1000) { setFps(Math.round((c.n * 1000) / (now - c.t))); c.n = 0; c.t = now; }
      } catch (e) {
        const err = e as ApiError & { body?: { code?: string } };
        setError({
          message: err.message ?? 'Lost the screen.',
          scope: err.body?.code === 'scope_remote',
          unsupported: err.body?.code === 'unsupported',
          avBlocked: err.body?.code === 'av_blocked',
          sac: (err.body as { sac?: boolean })?.sac === true,
          locked: err.body?.code === 'locked',
        });
        loopAlive.current = false;
        setRunning(false);
        break;
      }
    }
  }, []);

  useEffect(() => {
    if (running) void loop();
    return () => { loopAlive.current = false; };
  }, [running, loop]);

  /* ── mapping a touch to a normalised screen point ──
     The image is letterboxed inside its box (object-fit: contain), so the
     picture rarely fills the box edge to edge. Mapping against the box would
     put every tap in the wrong place by the width of the black bars. So the
     painted picture's own rectangle is reconstructed from the desktop's aspect
     ratio, and the tap is measured against THAT — and a tap that lands in a bar
     returns null rather than clamping to an edge. */
  const toNorm = useCallback((clientX: number, clientY: number): { x: number; y: number } | null => {
    const el = imgBox.current;
    const fr = frameRef.current;
    if (!el || !fr || fr.width <= 0 || fr.height <= 0) return null;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    const imgRatio = fr.width / fr.height;
    const boxRatio = r.width / r.height;
    let rw: number, rh: number, ox: number, oy: number;
    if (boxRatio > imgRatio) { rh = r.height; rw = rh * imgRatio; ox = (r.width - rw) / 2; oy = 0; }
    else { rw = r.width; rh = rw / imgRatio; ox = 0; oy = (r.height - rh) / 2; }
    const x = (clientX - r.left - ox) / rw;
    const y = (clientY - r.top - oy) / rh;
    if (x < -0.02 || x > 1.02 || y < -0.02 || y > 1.02) return null;
    return { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) };
  }, []);

  const send = useCallback((events: ScreenInput[]) => {
    connect.screenInput(events).catch(() => {});
  }, []);

  /* Tap = click. A drag scrolls (wheel) rather than dragging the mouse, which
     is what a touch surface trains a thumb to expect; a long-press is a
     right-click. Two-finger and precise dragging are deliberately left out of
     v1 — they are the part that needs a proper gesture layer. */
  const touch = useRef<{ x: number; y: number; t: number; moved: boolean; lastY: number; lastX: number; longTimer: number | null }>({
    x: 0, y: 0, t: 0, moved: false, lastY: 0, lastX: 0, longTimer: null,
  });

  const onDown = useCallback((e: React.PointerEvent) => {
    setControlHint(false);
    const p = toNorm(e.clientX, e.clientY);
    if (!p) return;
    const t = touch.current;
    t.x = e.clientX; t.y = e.clientY; t.lastX = e.clientX; t.lastY = e.clientY;
    t.t = Date.now(); t.moved = false;
    send([{ type: 'move', x: p.x, y: p.y }]);
    if (t.longTimer) window.clearTimeout(t.longTimer);
    t.longTimer = window.setTimeout(() => {
      const q = toNorm(t.lastX, t.lastY);
      if (q && !t.moved) { send([{ type: 'click', x: q.x, y: q.y, button: 'right' }]); t.moved = true; }
    }, 550);
  }, [toNorm, send]);

  const onMove = useCallback((e: React.PointerEvent) => {
    if (!e.buttons && e.pointerType === 'mouse') return;
    const t = touch.current;
    if (!t.t) return;
    const dyRaw = e.clientY - t.lastY;
    const dxRaw = e.clientX - t.lastX;
    if (Math.abs(e.clientX - t.x) + Math.abs(e.clientY - t.y) > 10) t.moved = true;
    if (Math.abs(dyRaw) > 2 || Math.abs(dxRaw) > 2) {
      /* Natural scrolling: dragging content up scrolls down. */
      send([{ type: 'wheel', dy: Math.round(dyRaw * 2), dx: Math.round(-dxRaw * 2) }]);
      t.lastX = e.clientX; t.lastY = e.clientY;
    }
  }, [send]);

  const onUp = useCallback((e: React.PointerEvent) => {
    const t = touch.current;
    if (t.longTimer) { window.clearTimeout(t.longTimer); t.longTimer = null; }
    const wasTap = !t.moved && Date.now() - t.t < 500;
    t.t = 0;
    if (wasTap) {
      const p = toNorm(e.clientX, e.clientY);
      if (p) send([{ type: 'click', x: p.x, y: p.y }]);
    }
  }, [toNorm, send]);

  const typeKey = (key: string, mods?: string[]) => send([{ type: 'key', key, mods }]);

  const onKbdInput = (e: React.FormEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    const v = el.value;
    if (v) { send([{ type: 'text', text: v }]); el.value = ''; }
  };
  const onKbdKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') { e.preventDefault(); typeKey('enter'); }
    else if (e.key === 'Backspace' && !e.currentTarget.value) { e.preventDefault(); typeKey('backspace'); }
  };

  if (error?.locked) {
    return (
      <div className="mb-page">
        <header className="mb-page-head">
          {onClose ? <button type="button" className="mb-back" onClick={onClose} aria-label="Back"><ArrowLeft size={18} strokeWidth={1.5} /></button> : null}
          <h1>Screen</h1>
        </header>
        <div className="mb-files-gate">
          <ShieldAlert size={28} strokeWidth={1.25} />
          <h2>{desktopName} is locked</h2>
          <p>
            Windows draws the lock screen on a protected desktop that no app is
            allowed to see or click — so mirroring and touch control both stop
            until the computer is signed in. Unlock it from the device card (or
            at the computer), then come back.
          </p>
          <button type="button" className="mb-btn mb-btn--primary" onClick={() => { setError(null); setRunning(true); }}>
            Check again
          </button>
        </div>
      </div>
    );
  }

  if (error?.scope || error?.unsupported || error?.avBlocked) {
    return (
      <div className="mb-page">
        <header className="mb-page-head">
          {onClose ? <button type="button" className="mb-back" onClick={onClose} aria-label="Back"><ArrowLeft size={18} strokeWidth={1.5} /></button> : null}
          <h1>Screen</h1>
        </header>
        <div className="mb-files-gate">
          <ShieldAlert size={28} strokeWidth={1.25} />
          {error.unsupported ? (
            <>
              <h2>Not available on this computer yet</h2>
              <p>Live screen mirroring runs on Windows for now. {desktopName} reported it can't do it.</p>
            </>
          ) : error.avBlocked && error.sac ? (
            <>
              <h2>Smart App Control is blocking the screen</h2>
              <p>
                {desktopName} has <b>Smart App Control</b> on, which stops Sakhi
                from reading the screen and ignores antivirus exclusions while
                it's on. Screen mirroring can only work with it turned off.
              </p>
              <ol className="mb-gate-steps">
                <li>On {desktopName}, open <b>Windows Security</b>.</li>
                <li>Go to <b>App &amp; browser control → Smart App Control</b>.</li>
                <li>Set it to <b>Off</b>. Windows can't switch it back on without a reinstall, so it's your call — everything else in Sakhi works without this.</li>
              </ol>
              <button type="button" className="mb-btn mb-btn--primary" onClick={() => { setError(null); setRunning(true); }}>Try again</button>
            </>
          ) : error.avBlocked ? (
            <>
              <h2>Your antivirus blocked the screen</h2>
              <p>
                Security software on {desktopName} stopped Sakhi from reading the
                screen. It's a false alarm on your own computer — add an
                exclusion for the Sakhi folder, then try again.
              </p>
              <ol className="mb-gate-steps">
                <li>On {desktopName}, open <b>Windows Security</b>.</li>
                <li>Go to <b>Virus &amp; threat protection → Manage settings</b>.</li>
                <li>Under <b>Exclusions</b>, add the <b>Sakhi</b> folder.</li>
              </ol>
              <button type="button" className="mb-btn mb-btn--primary" onClick={() => { setError(null); setRunning(true); }}>Try again</button>
            </>
          ) : (
            <>
              <h2>Screen control is off for this phone</h2>
              <p>On {desktopName}, open <b>Connect phone</b>, press <b>Manage</b> on this device, and switch on <b>Screen mirroring &amp; control</b>. Then come back here.</p>
              <button type="button" className="mb-btn mb-btn--primary" onClick={() => { setError(null); setRunning(true); }}>Check again</button>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={`mb-screen ${full ? 'is-full' : ''}`} ref={stage}>
      <header className="mb-screen-bar">
        {onClose ? (
          <button type="button" className="mb-icon-btn" onClick={onClose} aria-label="Close"><ArrowLeft size={18} strokeWidth={1.5} /></button>
        ) : null}
        <span className="mb-screen-title">{desktopName}</span>
        <span className="mb-screen-stat">{running ? `${fps} fps` : 'Paused'}</span>
        <div className="mb-screen-tools">
          <button type="button" className="mb-icon-btn" onClick={() => void toggleFull()} aria-label={full ? 'Exit full screen' : 'Full screen'} aria-pressed={full}>
            {full ? <Minimize2 size={18} strokeWidth={1.5} /> : <Maximize2 size={18} strokeWidth={1.5} />}
          </button>
          <button type="button" className="mb-icon-btn" onClick={() => setKbdOpen((v) => !v)} aria-label="Keyboard" aria-pressed={kbdOpen}>
            <KeyboardIcon size={18} strokeWidth={1.5} />
          </button>
          <button type="button" className="mb-icon-btn" onClick={() => setRunning((v) => !v)} aria-label={running ? 'Pause' : 'Resume'}>
            {running ? <X size={18} strokeWidth={1.5} /> : <RefreshCw size={18} strokeWidth={1.5} />}
          </button>
        </div>
      </header>

      <div className="mb-screen-stage" ref={wrap}>
        <div
          className="mb-screen-frame"
          ref={imgBox}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          role="application"
          aria-label={`${desktopName} screen`}
        >
          {frame ? <img src={frame.image} alt="" draggable={false} />
            : <div className="mb-screen-wait">{running ? 'Connecting to the screen…' : 'Paused'}</div>}
          {controlHint && frame ? (
            <div className="mb-screen-hint"><MousePointer2 size={14} /> Tap to click · drag to scroll · hold for right-click</div>
          ) : null}
        </div>
      </div>

      {kbdOpen ? (
        <div className="mb-screen-kbd">
          <div className="mb-screen-keys">
            <button type="button" onClick={() => typeKey('escape')}>Esc</button>
            <button type="button" onClick={() => typeKey('tab')}>Tab</button>
            <button type="button" onClick={() => typeKey('c', ['ctrl'])}>Ctrl+C</button>
            <button type="button" onClick={() => typeKey('v', ['ctrl'])}>Ctrl+V</button>
            <button type="button" onClick={() => typeKey('left')} aria-label="Left">←</button>
            <button type="button" onClick={() => typeKey('up')} aria-label="Up"><ChevronUp size={15} /></button>
            <button type="button" onClick={() => typeKey('down')} aria-label="Down"><ChevronDown size={15} /></button>
            <button type="button" onClick={() => typeKey('right')} aria-label="Right">→</button>
            <button type="button" onClick={() => typeKey('backspace')} aria-label="Backspace"><Delete size={15} /></button>
            <button type="button" onClick={() => typeKey('enter')} aria-label="Enter"><CornerDownLeft size={15} /></button>
          </div>
          <input
            ref={kbdInput}
            className="mb-screen-type"
            placeholder="Type to send keys to the laptop…"
            onInput={onKbdInput}
            onKeyDown={onKbdKeyDown}
            autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
            enterKeyHint="enter"
          />
        </div>
      ) : null}

      {error && !error.scope && !error.unsupported && !error.avBlocked ? (
        <div className="mb-notice mb-screen-err">
          <ShieldAlert size={14} strokeWidth={1.5} />
          <span>{error.message}</span>
          <button type="button" onClick={() => { setError(null); setRunning(true); }} aria-label="Retry"><RefreshCw size={13} /></button>
        </div>
      ) : null}
    </div>
  );
}
