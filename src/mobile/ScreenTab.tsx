import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Keyboard as KeyboardIcon, MousePointer2, RefreshCw, ShieldAlert, X, ArrowLeft,
  ChevronUp, ChevronDown, CornerDownLeft, Delete, Maximize2, Minimize2,
} from 'lucide-react';
import { connect, ApiError, type ScreenFocus, type ScreenInput } from '../connect/api';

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
 * none of the ones it missed. TWO requests are kept in flight — while one frame
 * crosses the wifi the laptop is already capturing the next — and each arrives
 * as a plain JPEG, not base64 inside JSON. A frame that turns up after a newer
 * one is dropped.
 *
 * Touch goes the other way through ONE ordered queue, so a tap and the letters
 * typed after it can never overtake each other. Tapping a text box on the
 * laptop opens the phone's keyboard by itself; what is typed is mirrored into
 * that box as it is typed, corrections included.
 */

/** Two requests in flight: one capturing on the laptop, one on the wifi. */
const PIPELINE = 2;

/**
 * Squash a queue of input into as few steps as possible without changing what
 * happens: wheel turns add up, consecutive text joins, and a pointer move that
 * is followed straight away by another move or a click is dropped.
 */
function coalesce(evs: ScreenInput[]): ScreenInput[] {
  const out: ScreenInput[] = [];
  for (const e of evs) {
    const last = out[out.length - 1];
    if (last?.type === 'wheel' && e.type === 'wheel') {
      out[out.length - 1] = { type: 'wheel', dx: (last.dx ?? 0) + (e.dx ?? 0), dy: (last.dy ?? 0) + (e.dy ?? 0) };
    } else if (last?.type === 'text' && e.type === 'text') {
      out[out.length - 1] = { type: 'text', text: last.text + e.text };
    } else if (last?.type === 'nudge' && e.type === 'nudge') {
      out[out.length - 1] = { type: 'nudge', dx: last.dx + e.dx, dy: last.dy + e.dy };
    } else if (last?.type === 'move' && (e.type === 'move' || e.type === 'click')) {
      out[out.length - 1] = e;
    } else {
      out.push(e);
    }
  }
  return out;
}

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
  /* The desktop's real size — what taps are measured against. The picture
     itself is drawn straight onto a canvas, not through React state, so a
     frame never re-renders the page (or the trackpad under it). */
  const [frame, setFrame] = useState<{ width: number; height: number } | null>(null);
  const [error, setError] = useState<{ message: string; scope?: boolean; unsupported?: boolean; avBlocked?: boolean; sac?: boolean; locked?: boolean } | null>(null);
  const [running, setRunning] = useState(true);
  const [fps, setFps] = useState(0);
  const [controlHint, setControlHint] = useState(true);
  const [kbdOpen, setKbdOpen] = useState(false);
  const kbdInput = useRef<HTMLInputElement>(null);
  /* The laptop text box the keyboard is typing into, when a tap found one. */
  const [field, setField] = useState<ScreenFocus | null>(null);
  /* Opened by a tap on a text box (not by the button): closes again when the
     next tap lands somewhere that is not one. */
  const kbdAuto = useRef(false);
  /* What the phone's box holds that the laptop already has — typing is sent
     as the difference, so corrections and autocorrect arrive as backspaces. */
  const typed = useRef('');
  /* A soft dot where the finger landed, so a tap reads as taken at once. */
  const [taps, setTaps] = useState<{ id: number; x: number; y: number }[]>([]);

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
  const canvas = useRef<HTMLCanvasElement>(null);
  const loopAlive = useRef(false);
  const lastCount = useRef({ n: 0, t: Date.now() });
  /* The desktop's real pixel ratio, kept in a ref so the touch math (below)
     reads the latest without being rebuilt on every frame. */
  const frameRef = useRef<{ width: number; height: number } | null>(null);
  useEffect(() => { frameRef.current = frame; }, [frame]);

  /* Ask for exactly the width the picture is actually PAINTED at. The image
     is letterboxed to the desktop's aspect ratio inside the box (object-fit:
     contain), so on a portrait phone the painted picture is only as wide as the
     box and much shorter — measuring the box's longer side asked for ~1900px
     to display ~740px, four times the work for no visible gain. */
  const wantWidth = () => {
    const box = wrap.current?.getBoundingClientRect();
    const bw = box?.width ?? 360;
    const bh = box?.height ?? 640;
    const fr = frameRef.current;
    const aspect = fr && fr.height > 0 ? fr.width / fr.height : 16 / 10;
    const paintedWidth = Math.min(bw, bh * aspect);
    const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
    return Math.min(MAX_FRAME_WIDTH, Math.max(240, Math.round(paintedWidth * dpr)));
  };

  /* ── drawing a frame ──
     Decoded off the main thread (createImageBitmap) and drawn onto the
     canvas. Frames can finish decoding out of order; an older one that lands
     after a newer one is dropped. */
  const drawnSeq = useRef(0);
  const [hasPicture, setHasPicture] = useState(false);
  const paint = useCallback(async (blob: Blob, sw: number, sh: number, seq: number) => {
    let img: ImageBitmap | HTMLImageElement;
    if (typeof createImageBitmap === 'function') {
      img = await createImageBitmap(blob);
    } else {
      const url = URL.createObjectURL(blob);
      img = new Image();
      img.src = url;
      try { await img.decode(); } finally { URL.revokeObjectURL(url); }
    }
    const c = canvas.current;
    if (!c || seq < drawnSeq.current) { if ('close' in img) img.close(); return; }
    drawnSeq.current = seq;
    if (c.width !== img.width || c.height !== img.height) { c.width = img.width; c.height = img.height; }
    c.getContext('2d')?.drawImage(img, 0, 0);
    if ('close' in img) img.close();
    const fr = frameRef.current;
    if (!fr || fr.width !== sw || fr.height !== sh) { frameRef.current = { width: sw, height: sh }; setFrame({ width: sw, height: sh }); }
    setHasPicture(true);
    const k = lastCount.current;
    k.n += 1;
    const now = Date.now();
    if (now - k.t >= 1000) { setFps(Math.round((k.n * 1000) / (now - k.t))); k.n = 0; k.t = now; }
  }, []);

  const failWith = (e: unknown) => {
    const err = e as ApiError & { body?: { code?: string; sac?: boolean } };
    setError({
      message: err.message ?? 'Lost the screen.',
      scope: err.body?.code === 'scope_remote',
      unsupported: err.body?.code === 'unsupported',
      avBlocked: err.body?.code === 'av_blocked',
      sac: err.body?.sac === true,
      locked: err.body?.code === 'locked',
    });
  };

  /* ── the stream ──
     One socket: the laptop sends a frame as soon as its screen changes and
     the phone says when it has drawn it, so frames never pile up on a slow
     link. Taps and typing go back up the same socket. */
  const sock = useRef<WebSocket | null>(null);
  const onFocusRef = useRef<(f: ScreenFocus) => void>(() => {});
  const openStream = useCallback(() => new Promise<boolean>((resolve) => {
    let ws: WebSocket;
    try { ws = connect.screenSocket(wantWidth()); } catch { resolve(false); return; }
    ws.binaryType = 'arraybuffer';
    let opened = false;
    ws.onopen = () => { opened = true; sock.current = ws; resolve(true); };
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        let m: { t?: string; focus?: ScreenFocus; code?: string; message?: string };
        try { m = JSON.parse(ev.data); } catch { return; }
        if (m.t === 'focus' && m.focus) onFocusRef.current(m.focus);
        else if (m.t === 'unlocked') setError(null);
        /* Locked stays connected: the picture comes back by itself on unlock. */
        else if (m.t === 'error') failWith(Object.assign(new Error(m.message ?? 'Lost the screen.'), { body: { code: m.code } }));
        return;
      }
      const buf = ev.data as ArrayBuffer;
      if (buf.byteLength <= 16) return;
      const dv = new DataView(buf);
      const seq = dv.getUint32(0, true), sw = dv.getUint32(4, true), sh = dv.getUint32(8, true);
      setError(null);
      void paint(new Blob([new Uint8Array(buf, 16)], { type: 'image/jpeg' }), sw, sh, seq)
        .catch(() => { /* a bad frame is skipped */ })
        .finally(() => { if (ws.readyState === 1) ws.send('{"t":"ack"}'); });
    };
    ws.onclose = () => {
      if (sock.current === ws) sock.current = null;
      if (!opened) resolve(false);
    };
    ws.onerror = () => { /* close follows */ };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [paint]);

  /* ── polling, for a laptop too old to stream ── */
  const jsonOnly = useRef(false);
  const fetchFrame = async (w: number): Promise<{ blob: Blob; width: number; height: number }> => {
    if (!jsonOnly.current) {
      try {
        const f = await connect.screenFrameJpeg(w, FRAME_QUALITY);
        const blob = await fetch(f.image).then((r) => r.blob());
        URL.revokeObjectURL(f.image);
        return { blob, width: f.width, height: f.height };
      } catch (e) {
        if ((e as ApiError).status !== 404) throw e;
        jsonOnly.current = true;
      }
    }
    const f = await connect.screenFrame(w, FRAME_QUALITY);
    return { blob: await fetch(f.image).then((r) => r.blob()), width: f.width, height: f.height };
  };
  const pollSeq = useRef(0);
  const poll = async () => {
    const worker = async () => {
      while (loopAlive.current) {
        const n = ++pollSeq.current;
        try {
          const f = await fetchFrame(wantWidth());
          if (!loopAlive.current) break;
          setError(null);
          await paint(f.blob, f.width, f.height, n);
        } catch (e) {
          if (!loopAlive.current) break;
          failWith(e);
          loopAlive.current = false;
          setRunning(false);
          break;
        }
      }
    };
    /* Two requests in flight, staggered: one capturing while one is on the wifi. */
    await Promise.all(Array.from({ length: PIPELINE }, (_, i) =>
      new Promise((r) => window.setTimeout(r, i * 45)).then(worker)));
  };

  /* Stream when the laptop can; keep the stream up through wifi blips; poll
     when it cannot. Paused, hidden or unmounted, everything stops. */
  useEffect(() => {
    if (!running) return;
    loopAlive.current = true;
    let stopped = false;
    let retry = 0;
    const start = async () => {
      if (stopped || document.hidden) return;
      const ok = await openStream();
      if (stopped) { sock.current?.close(); return; }
      if (ok) {
        sock.current?.addEventListener('close', () => {
          if (stopped || document.hidden) return;
          retry = window.setTimeout(() => void start(), 800);
        });
        return;
      }
      /* Refused or not there: an older laptop, or one that will say why on
         the HTTP route (no permission, locked, unsupported). */
      void poll();
    };
    void start();
    const onVis = () => {
      if (document.hidden) sock.current?.close();
      else if (!sock.current) { window.clearTimeout(retry); void start(); }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      stopped = true;
      loopAlive.current = false;
      window.clearTimeout(retry);
      document.removeEventListener('visibilitychange', onVis);
      sock.current?.close();
      sock.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, openStream]);

  /* Tell the laptop when the painted size changes (rotation, fullscreen). */
  useEffect(() => {
    const tell = () => { const s = sock.current; if (s && s.readyState === 1) s.send(JSON.stringify({ t: 'size', w: wantWidth() })); };
    tell();
    window.addEventListener('resize', tell);
    return () => window.removeEventListener('resize', tell);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame?.width, frame?.height, full]);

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

  /* ── input: one ordered queue ──
     With the stream up, input goes straight down its socket — in order, with
     no request round trip, and the "a text box has the caret" answer comes
     back on its own. Otherwise it goes through here, one request at a time,
     so a tap and the letters typed after it reach the laptop in exactly that
     order; whatever piles up while a request is out is squashed into the
     next one. */
  const queue = useRef<ScreenInput[]>([]);
  const pumping = useRef(false);
  const pump = useCallback(async () => {
    if (pumping.current) return;
    pumping.current = true;
    try {
      while (queue.current.length) {
        const batch = coalesce(queue.current.splice(0));
        try {
          const r = await connect.screenInput(batch);
          if (r?.focus) onFocusRef.current(r.focus);
        } catch { /* one lost batch is not worth stopping for */ }
      }
    } finally {
      pumping.current = false;
    }
  }, []);
  const send = useCallback((events: ScreenInput[]) => {
    const s = sock.current;
    if (s && s.readyState === 1 && !pumping.current && !queue.current.length) {
      s.send(JSON.stringify({ t: 'input', events: coalesce(events) }));
      return;
    }
    queue.current.push(...events);
    void pump();
  }, [pump]);

  const resetTyped = () => {
    typed.current = '';
    if (kbdInput.current) kbdInput.current.value = '';
  };

  /* A tap landed in a text box on the laptop: open the keyboard on it. The
     box was already focused (with no keyboard) during the tap itself — the one
     moment a phone allows it — so switching it to text now brings the keyboard
     up without a second tap. */
  onFocusRef.current = (f) => {
    if (f.editable) {
      setField(f);
      if (!kbdOpen) kbdAuto.current = true;
      setKbdOpen(true);
      /* Once the box is in text mode, focus it afresh: still within moments of
         the tap, which is when a phone lets a page raise the keyboard. */
      window.setTimeout(() => {
        const el = kbdInput.current;
        if (!el) return;
        refocusing.current = true;
        el.blur();
        el.focus({ preventScroll: true });
        refocusing.current = false;
      }, 40);
    } else {
      setField(null);
      if (kbdAuto.current) {
        kbdAuto.current = false;
        setKbdOpen(false);
        kbdInput.current?.blur();
      }
    }
  };

  /* Our own blur-then-focus (to raise the keyboard) must not read as the
     user putting the keyboard away. */
  const refocusing = useRef(false);

  /* ── the trackpad ──
     One finger moves the pointer; a tap clicks; a double tap right-clicks;
     two fingers scroll; press and hold, then move, drags. Moves are sent as
     small relative steps, gathered for a frame so the wire never floods. */
  const [dragging, setDragging] = useState(false);
  const pts = useRef(new Map<number, { x: number; y: number }>());
  const pad = useRef({ start: 0, moved: 0, most: 0, first: -1, lastTap: 0, tapTimer: 0, holdTimer: 0, drag: false });
  const acc = useRef({ dx: 0, dy: 0, wy: 0, timer: 0 });
  const flushPad = () => {
    const a = acc.current;
    a.timer = 0;
    const ev: ScreenInput[] = [];
    const dx = Math.round(a.dx), dy = Math.round(a.dy), wy = Math.round(a.wy);
    if (dx || dy) { ev.push({ type: 'nudge', dx, dy }); a.dx -= dx; a.dy -= dy; }
    if (wy) { ev.push({ type: 'wheel', dy: wy }); a.wy -= wy; }
    if (ev.length) send(ev);
  };
  const soon = () => { if (!acc.current.timer) acc.current.timer = window.setTimeout(flushPad, 24); };
  const onPadDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const st = pad.current;
    if (pts.current.size === 1) {
      st.start = Date.now(); st.moved = 0; st.most = 1; st.first = e.pointerId;
      window.clearTimeout(st.holdTimer);
      st.holdTimer = window.setTimeout(() => {
        if (st.moved < 8 && pts.current.size === 1) {
          st.drag = true; setDragging(true);
          send([{ type: 'button', down: true }]);
          try { navigator.vibrate?.(12); } catch { /* not supported */ }
        }
      }, 430);
    } else {
      st.most = Math.max(st.most, pts.current.size);
      window.clearTimeout(st.holdTimer);
    }
  };
  const onPadMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const p = pts.current.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const st = pad.current;
    st.moved += Math.abs(dx) + Math.abs(dy);
    if (pts.current.size >= 2) {
      /* Natural scrolling, counted from one finger only. */
      if (e.pointerId === st.first) { acc.current.wy += dy * 2.4; soon(); }
      return;
    }
    /* A little acceleration: slow strokes are precise, quick ones cross the screen. */
    const speed = Math.hypot(dx, dy);
    const gain = 1.6 + Math.min(2.4, speed * 0.09);
    acc.current.dx += dx * gain;
    acc.current.dy += dy * gain;
    soon();
  };
  const onPadUp = (e: React.PointerEvent<HTMLDivElement>) => {
    pts.current.delete(e.pointerId);
    const st = pad.current;
    window.clearTimeout(st.holdTimer);
    if (pts.current.size) return;
    flushPad();
    if (st.drag) {
      st.drag = false; setDragging(false);
      send([{ type: 'button', down: false }]);
      return;
    }
    const quick = Date.now() - st.start < 320;
    if (!quick || st.moved >= 12) return;
    if (st.most >= 2) { send([{ type: 'click', button: 'right' }]); return; }
    /* One tap clicks; a second tap close behind it makes it a right-click. */
    const now = Date.now();
    if (st.tapTimer && now - st.lastTap < 320) {
      window.clearTimeout(st.tapTimer);
      st.tapTimer = 0;
      send([{ type: 'click', button: 'right' }]);
      return;
    }
    st.lastTap = now;
    st.tapTimer = window.setTimeout(() => { st.tapTimer = 0; send([{ type: 'click' }]); }, 300);
  };

  const tapDot = (clientX: number, clientY: number) => {
    const r = imgBox.current?.getBoundingClientRect();
    if (!r) return;
    const id = Date.now() + Math.random();
    setTaps((t) => [...t.slice(-3), { id, x: clientX - r.left, y: clientY - r.top }]);
    window.setTimeout(() => setTaps((t) => t.filter((d) => d.id !== id)), 520);
  };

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
      if (p) {
        tapDot(e.clientX, e.clientY);
        /* Inside the tap — the only moment the phone lets a page take focus —
           focus the typing box (keyboard still hidden). If the laptop then
           reports a text box under the tap, it only has to be shown. */
        resetTyped();
        kbdInput.current?.focus({ preventScroll: true });
        send([{ type: 'click', x: p.x, y: p.y }]);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toNorm, send]);

  const typeKey = (key: string, mods?: string[]) => send([{ type: 'key', key, mods }]);

  /* Live typing: each change to the phone's box is sent as the difference —
     new letters as text, removed ones as backspaces — so the laptop's box
     always holds exactly what the phone shows, autocorrect included. */
  const onKbdInput = (e: React.FormEvent<HTMLInputElement>) => {
    const v = e.currentTarget.value;
    const prev = typed.current;
    let i = 0;
    while (i < prev.length && i < v.length && prev[i] === v[i]) i++;
    const ev: ScreenInput[] = [];
    for (let k = prev.length - i; k > 0; k--) ev.push({ type: 'key', key: 'backspace' });
    if (v.length > i) ev.push({ type: 'text', text: v.slice(i) });
    typed.current = v;
    if (ev.length) send(ev);
  };
  const onKbdKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') { e.preventDefault(); typeKey('enter'); resetTyped(); }
    else if (e.key === 'Backspace' && !e.currentTarget.value) { e.preventDefault(); typeKey('backspace'); }
  };
  const toggleKbd = () => {
    kbdAuto.current = false;
    setKbdOpen((v) => {
      if (!v) window.setTimeout(() => kbdInput.current?.focus({ preventScroll: true }), 0);
      else kbdInput.current?.blur();
      return !v;
    });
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
            Windows draws its lock screen on a protected desktop that no app is
            allowed to see or type into — so the mirror can't show it, and the
            PIN has to be entered at the laptop. The screen comes back here by
            itself the moment it's unlocked.
          </p>
          <div className="mb-screen-wait-dot" aria-hidden="true" />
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

  const aspect = frame && frame.height > 0 ? `${frame.width} / ${frame.height}` : '16 / 10';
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
          <button type="button" className="mb-icon-btn" onClick={() => setRunning((v) => !v)} aria-label={running ? 'Pause' : 'Resume'}>
            {running ? <X size={18} strokeWidth={1.5} /> : <RefreshCw size={18} strokeWidth={1.5} />}
          </button>
        </div>
      </header>

      {/* 1 · The screen, on top, at its own shape. Tap anything on it to click there. */}
      <div className="mb-screen-stage" ref={wrap} style={full ? undefined : { aspectRatio: aspect }}>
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
          <canvas ref={canvas} className="mb-screen-canvas" style={hasPicture ? undefined : { visibility: 'hidden' }} />
          {hasPicture ? null : <div className="mb-screen-wait">{running ? 'Connecting to the screen…' : 'Paused'}</div>}
          {taps.map((d) => <span key={d.id} className="mb-tap" style={{ left: d.x, top: d.y }} aria-hidden="true" />)}
        </div>
      </div>

      {/* 2 · The typing bar. Tap a text box on the screen and it types into
          that box, live, letter by letter. Always in the page, so a tap can
          focus it. */}
      <div className={`mb-sbar-wrap ${full ? 'is-hidden' : ''}`}>
        {kbdOpen ? (
          <div className="mb-screen-keys" onMouseDown={(e) => e.preventDefault()}>
            <button type="button" onClick={() => typeKey('escape')}>Esc</button>
            <button type="button" onClick={() => typeKey('tab')}>Tab</button>
            <button type="button" onClick={() => typeKey('left')} aria-label="Left">←</button>
            <button type="button" onClick={() => typeKey('up')} aria-label="Up"><ChevronUp size={15} /></button>
            <button type="button" onClick={() => typeKey('down')} aria-label="Down"><ChevronDown size={15} /></button>
            <button type="button" onClick={() => typeKey('right')} aria-label="Right">→</button>
            <button type="button" onClick={() => typeKey('a', ['ctrl'])}>Ctrl+A</button>
            <button type="button" onClick={() => typeKey('c', ['ctrl'])}>Ctrl+C</button>
            <button type="button" onClick={() => typeKey('v', ['ctrl'])}>Ctrl+V</button>
          </div>
        ) : null}
        <div className={`mb-sbar ${field ? 'has-field' : ''} ${kbdOpen ? 'is-typing' : ''}`}>
          <KeyboardIcon size={16} strokeWidth={1.6} className="mb-sbar-icon" />
          <input
            ref={kbdInput}
            className="mb-sbar-input"
            type={field?.password ? 'password' : 'text'}
            /* 'none' while idle: a tap on the screen can focus it without the
               keyboard jumping up; it becomes 'text' the moment typing is wanted. */
            inputMode={kbdOpen ? 'text' : 'none'}
            placeholder={field ? `Typing into ${field.name?.trim() || 'the text box'}` : `Type on ${desktopName}`}
            onPointerDown={() => { kbdAuto.current = false; setKbdOpen(true); }}
            onBlur={() => { if (!refocusing.current) setKbdOpen(false); }}
            onInput={onKbdInput}
            onKeyDown={onKbdKeyDown}
            autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
            enterKeyHint="enter"
          />
          <button type="button" className="mb-sbar-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => typeKey('backspace')} aria-label="Backspace">
            <Delete size={16} strokeWidth={1.6} />
          </button>
          <button type="button" className="mb-sbar-btn mb-sbar-enter" onMouseDown={(e) => e.preventDefault()} onClick={() => { typeKey('enter'); resetTyped(); }} aria-label="Enter">
            <CornerDownLeft size={16} strokeWidth={1.8} />
          </button>
        </div>
      </div>

      {/* 3 · The trackpad: a laptop's, on the phone — the surface, a scroll
          rail down its right edge, and the two click buttons under it. */}
      {!full ? (
        <div className="mb-pad-wrap">
          <div
            className={`mb-pad ${dragging ? 'is-dragging' : ''}`}
            onPointerDown={onPadDown}
            onPointerMove={onPadMove}
            onPointerUp={onPadUp}
            onPointerCancel={onPadUp}
            role="application"
            aria-label="Trackpad"
          >
            <span className="mb-pad-rail" aria-hidden="true" />
            <span className="mb-pad-hint">
              {dragging ? 'Dragging — lift to drop' : (
                <>
                  <MousePointer2 size={15} strokeWidth={1.6} />
                  <span>Slide to move · tap to click</span>
                  <span className="mb-pad-sub">two fingers to scroll · hold to drag</span>
                </>
              )}
            </span>
          </div>
          <div className="mb-pad-keys">
            <button type="button" onPointerDown={(e) => e.preventDefault()} onClick={() => send([{ type: 'click' }])} aria-label="Left click">Left</button>
            <button type="button" onPointerDown={(e) => e.preventDefault()} onClick={() => send([{ type: 'click', button: 'right' }])} aria-label="Right click">Right</button>
          </div>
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
