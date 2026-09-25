import { useCallback, useEffect, useRef, useState } from 'react';
import { connect, type PhoneInput, type PhoneScreenMode } from '../connect/api';

/**
 * The phone mirroring itself for the laptop, and taking instructions back.
 *
 * ── Why the phone is the active side ────────────────────────────────────
 * The desktop mirror works because the desktop can run a native helper and
 * read its own framebuffer. Nothing on this side can do that. This is a web
 * app — a browser tab or a Capacitor WebView — and a web app has exactly one
 * way to obtain pixels of the device it runs on, `getDisplayMedia`, which
 * exists only where the platform chose to implement it and only after the
 * user answers a system prompt.
 *
 * So the laptop asks and this decides. Which is also the better consent
 * model: no setting on the desktop can turn a phone's screen on. The person
 * holding the phone answers the prompt, and revoking it stops the stream
 * immediately.
 *
 * ── The two modes, and why the weaker one still ships ───────────────────
 * 'display'  getDisplayMedia worked. This is the WHOLE phone.
 * 'app'      it did not — the common case on Android, where Chrome has never
 *            shipped it. The fallback paints the Sakhi page itself into a
 *            canvas and sends that.
 *
 * The fallback is genuinely less, and the panel on the laptop says so rather
 * than implying a full mirror. It is still worth having: driving the Sakhi
 * app on a phone from a laptop keyboard is the thing people actually want
 * most of the time, and in this mode taps DO land — the events are dispatched
 * into this document, which the page owns.
 *
 * In 'display' mode input is the other way round: the laptop can see other
 * apps and cannot touch them, because no web page may dispatch events outside
 * itself. `reachable` says which of the two is true so the UI can be honest
 * about it.
 */

export interface MirrorState {
  streaming: boolean;
  mode: PhoneScreenMode | null;
  /** Why it is not streaming. Null while it is. */
  reason: string | null;
  /** Whether input from the laptop can actually land. See above. */
  reachable: boolean;
}

const IDLE: MirrorState = { streaming: false, mode: null, reason: null, reachable: false };

/* Defaults the laptop overrides on the start request. Three frames a second
   is enough to follow a scroll and cheap enough to run over a phone's wifi
   without the fan coming on. */
const DEFAULTS = { fps: 3, quality: 55, width: 540 };

/**
 * Paint the current page into a canvas, without a DOM-rasterising library.
 *
 * The trick is an SVG <foreignObject> holding a clone of the document, drawn
 * as an image. It is the only way to get page pixels in a browser with no
 * extra dependency — and it has real limits: cross-origin images do not
 * paint, and external stylesheets are not inlined, so the result is the
 * page's structure and text rather than a pixel-perfect photograph.
 *
 * Good enough for its job. Someone driving their phone from a laptop needs to
 * see WHERE things are; they are looking at the phone's layout, not judging
 * its colour management.
 */
async function paintDocument(targetWidth: number, quality: number): Promise<{
  image: string; width: number; height: number;
} | null> {
  const w = Math.max(1, window.innerWidth);
  const h = Math.max(1, window.innerHeight);

  const clone = document.documentElement.cloneNode(true) as HTMLElement;

  /* Inline every stylesheet this page can read. A cross-origin sheet throws
     on .cssRules and is skipped — losing a font is better than losing the
     frame. */
  const css: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      for (const rule of Array.from(sheet.cssRules)) css.push(rule.cssText);
    } catch {
      /* cross-origin; nothing to take from it */
    }
  }

  const style = document.createElement('style');
  style.textContent = css.join('\n');
  clone.querySelector('head')?.appendChild(style);

  const serialised = new XMLSerializer().serializeToString(clone);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">` +
    `<foreignObject width="100%" height="100%">${serialised}</foreignObject></svg>`;

  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

  const img = new Image();
  const loaded = new Promise<boolean>((resolve) => {
    img.onload = () => resolve(true);
    img.onerror = () => resolve(false);
  });
  img.src = url;
  if (!(await loaded)) return null;

  const scale = Math.min(1, targetWidth / w);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);

  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  /* The page's own background, so a transparent body does not come out as a
     black rectangle on the laptop. */
  ctx.fillStyle = getComputedStyle(document.body).backgroundColor || '#000000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  return {
    image: canvas.toDataURL('image/jpeg', quality / 100),
    width: canvas.width,
    height: canvas.height,
  };
}

/* ─── APPLYING WHAT THE LAPTOP SENDS ──────────────────────────────────── */

/**
 * Turn one normalised instruction into something the page actually does.
 *
 * Coordinates are 0..1 of the frame, which maps onto the viewport whichever
 * way the phone is held. `elementFromPoint` is what makes a tap land on the
 * control that is drawn there rather than on whatever React thinks is on top.
 */
function applyInput(e: PhoneInput) {
  const w = window.innerWidth;
  const h = window.innerHeight;

  const at = (x: number, y: number) =>
    document.elementFromPoint(Math.round(x * w), Math.round(y * h)) as HTMLElement | null;

  switch (e.type) {
    case 'tap': {
      const el = at(e.x, e.y);
      if (!el) return;
      /* Focus first: tapping a text field from the laptop has to leave the
         caret there, or the keystrokes that follow go nowhere. */
      el.focus?.();
      el.click();
      break;
    }

    case 'longpress': {
      const el = at(e.x, e.y);
      el?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      break;
    }

    case 'scroll': {
      /* Scroll whatever is under the pointer if it can scroll, and the window
         otherwise — which is what makes a wheel over a list scroll the list
         rather than the page behind it. */
      const el = at(e.x, e.y);
      let node: HTMLElement | null = el;
      while (node && node !== document.body) {
        const style = getComputedStyle(node);
        const scrolls = /auto|scroll/.test(style.overflowY) && node.scrollHeight > node.clientHeight;
        if (scrolls) { node.scrollTop += e.dy; return; }
        node = node.parentElement;
      }
      window.scrollBy(0, e.dy);
      break;
    }

    case 'text': {
      const el = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
      if (!el || !('value' in el)) return;

      /* Writing .value directly does not tell React anything happened, so the
         controlled input snaps back on the next render. Going through the
         prototype's own setter and then firing a bubbling `input` is what
         React's synthetic event system is actually listening for. */
      const proto = el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      setter?.call(el, `${el.value ?? ''}${e.text}`);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      break;
    }

    case 'key': {
      const el = (document.activeElement as HTMLElement | null) ?? document.body;

      if (e.key === 'Backspace') {
        const input = el as HTMLInputElement;
        if ('value' in input && typeof input.value === 'string') {
          const proto = el instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          setter?.call(input, input.value.slice(0, -1));
          input.dispatchEvent(new Event('input', { bubbles: true }));
          return;
        }
      }

      for (const kind of ['keydown', 'keyup'] as const) {
        el.dispatchEvent(new KeyboardEvent(kind, { key: e.key, bubbles: true, cancelable: true }));
      }
      break;
    }

    case 'back':
      window.history.back();
      break;

    case 'home':
      window.scrollTo(0, 0);
      break;
  }
}

/* ─── THE HOOK ────────────────────────────────────────────────────────── */

export function usePhoneMirror(enabled: boolean): MirrorState {
  const [state, setState] = useState<MirrorState>(IDLE);

  const stream = useRef<MediaStream | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const video = useRef<HTMLVideoElement | null>(null);
  /* Read inside the capture loop, which is created once — state would be
     captured stale there. */
  const running = useRef(false);

  const report = useCallback((next: MirrorState) => {
    setState(next);
    void connect
      .pushPhoneScreenStatus({ streaming: next.streaming, mode: next.mode, reason: next.reason })
      .catch(() => { /* the laptop infers a stop from the frames drying up */ });
  }, []);

  const stop = useCallback((reason: string | null) => {
    running.current = false;
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    video.current = null;
    report({ streaming: false, mode: null, reason, reachable: false });
  }, [report]);

  const start = useCallback(async (opts: { fps: number; quality: number; width: number }) => {
    if (running.current) return;

    const fps = opts.fps || DEFAULTS.fps;
    const quality = opts.quality || DEFAULTS.quality;
    const width = opts.width || DEFAULTS.width;

    let mode: PhoneScreenMode = 'app';

    /* Try for the real thing first. Where it exists this is the whole phone;
       where it does not, the catch is the ordinary path, not an error. */
    try {
      const media = navigator.mediaDevices as MediaDevices | undefined;
      if (media?.getDisplayMedia) {
        const s = await media.getDisplayMedia({ video: { frameRate: fps }, audio: false });
        stream.current = s;
        mode = 'display';

        const v = document.createElement('video');
        v.srcObject = s;
        v.muted = true;
        v.playsInline = true;
        await v.play().catch(() => {});
        video.current = v;

        /* Ending the share from the system UI must stop this, not leave a
           frozen last frame sitting on the laptop. */
        s.getVideoTracks()[0]?.addEventListener('ended', () => {
          stop('Screen sharing was ended on the phone.');
        });
      }
    } catch (e) {
      const err = e as { name?: string };
      if (err?.name === 'NotAllowedError') {
        report({
          streaming: false,
          mode: null,
          reason: 'The screen-sharing prompt was declined on the phone.',
          reachable: false,
        });
        return;
      }
      /* Anything else — unsupported, no secure context, a WebView with no
         implementation — falls through to the app-only mirror below. */
    }

    running.current = true;
    report({
      streaming: true,
      mode,
      reason: null,
      /* Whole-phone frames can be seen but not touched: a web page cannot
         dispatch events into another app. The app mirror is the reverse. */
      reachable: mode === 'app',
    });

    const interval = Math.round(1000 / Math.min(8, Math.max(1, fps)));

    const tick = async () => {
      if (!running.current) return;

      try {
        if (mode === 'display' && video.current && video.current.videoWidth) {
          const v = video.current;
          const scale = Math.min(1, width / v.videoWidth);
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(v.videoWidth * scale);
          canvas.height = Math.round(v.videoHeight * scale);
          canvas.getContext('2d')?.drawImage(v, 0, 0, canvas.width, canvas.height);

          await connect.pushPhoneFrame({
            image: canvas.toDataURL('image/jpeg', quality / 100),
            width: canvas.width,
            height: canvas.height,
            mode: 'display',
          });
        } else {
          const painted = await paintDocument(width, quality);
          if (painted) {
            await connect.pushPhoneFrame({ ...painted, mode: 'app' });
          }
        }
      } catch {
        /* A dropped frame is not a reason to tear the session down — the
           phone may simply have been backgrounded for a moment. */
      }

      if (running.current) timer.current = setTimeout(tick, interval);
    };

    void tick();
  }, [report, stop]);

  /* The laptop's requests arrive on the device stream, which useWorkspace
     re-dispatches as a window event. Listened for here rather than threaded
     through MobileApp's props: nothing else in the app needs to know that
     mirroring exists. */
  useEffect(() => {
    if (!enabled) return;

    const onControl = (ev: Event) => {
      const detail = (ev as CustomEvent).detail as
        | { command?: string; payload?: { fps?: number; quality?: number; width?: number } }
        | undefined;
      if (!detail?.command) return;

      if (detail.command === 'screen.start') {
        void start({
          fps: detail.payload?.fps ?? DEFAULTS.fps,
          quality: detail.payload?.quality ?? DEFAULTS.quality,
          width: detail.payload?.width ?? DEFAULTS.width,
        });
      } else if (detail.command === 'screen.stop') {
        stop(null);
      } else if (detail.command === 'screen.input') {
        const events = ((ev as CustomEvent).detail?.payload?.events ?? []) as PhoneInput[];
        for (const e of events) {
          try { applyInput(e); } catch { /* one bad event must not drop the batch */ }
        }
      }
    };

    window.addEventListener('sakhi:device.control', onControl);
    return () => {
      window.removeEventListener('sakhi:device.control', onControl);
      /* Unmounting stops the capture. A stream left running would keep the
         phone's screen-share indicator lit with nothing reading it. */
      running.current = false;
      if (timer.current) clearTimeout(timer.current);
      stream.current?.getTracks().forEach((t) => t.stop());
    };
  }, [enabled, start, stop]);

  return state;
}
