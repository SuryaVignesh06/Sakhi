<USER_REQUEST>
# Sakhi Desktop Layer (v3) — Island · Dock · Control Center · Song-Gradient Theme Engine

> Built from your reference screenshots: quick-settings tab strip with red sliders, music player with a song-coloured gradient and synced lyrics, the compact "Reading" live activity, and the Home bento cards.
> Windows 11 first. Electron renderer + a small native helper (C#/Rust/N-API) for the OS calls.

**Core ideas**
1. **Island (top)** = solid ink shell that morphs between states. The *song gradient* lives inside it as an "aura" layer. No glass on the shell (same rule as v2).
2. **Dock (bottom)** = your replacement taskbar: rounded, floating, Apple-style zoom. It uses *wallpaper-sampled glass* (a pre-blurred copy of your wallpaper aligned behind the bar), so it looks like real frosted glass at zero runtime cost.
3. **Theme engine** = one palette extractor that feeds the island aura, the dock indicators, sliders, nav accent, and (optionally) the Windows accent colour.
4. **Live Activities** = any app or agent (like Claude Code) pushes a status to the island over a local API.
5. **Everything is springs, interruptible, and config-driven** from one JSON file.

---

# PART 1 — MASTER PROMPT (copy this)

```text
You are a senior Windows desktop engineer + motion designer. Build "Sakhi Desktop Layer":
a top Dynamic Island, a bottom floating Dock that replaces the taskbar, a theme engine that
derives gradients from the playing song, and a settings window. Apple-level smoothness is the
acceptance bar. Follow this spec exactly.

═══ A. ARCHITECTURE ═══
- Electron app, 3 frameless transparent always-on-top windows: ISLAND (top-center),
  DOCK (bottom-center, tall enough for zoom headroom), SETTINGS (normal window).
- A native helper (C#/Rust/N-API) exposes Windows APIs over IPC (table in Part 8).
- One config file (sakhi.config.json) is the single source of truth; every module reads it
  and hot-reloads on change. The Settings window edits it with live preview.
- Click-through everywhere except over the visible island/dock/hotzones
  (setIgnoreMouseEvents(true,{forward:true}) toggled from the renderer).
- Hide island + dock automatically when SHQueryUserNotificationState reports fullscreen/D3D.
- SAFETY: if the native taskbar was auto-hidden, ALWAYS restore it on quit, crash, and via
  an emergency hotkey (Ctrl+Alt+Shift+T). Never leave the user without a taskbar.

═══ B. SURFACE RULES ═══
- ISLAND shell: solid "ink" (#050506 dark / #F4F4F7 light), hairline edge, soft shadow.
  Never backdrop-filter. Colour comes from the AURA layer inside it (song gradient).
- Controls (buttons, tabs, chips, nav pills, sliders) use the glass-control system from v2
  (simulated glass: fill + sheen + hairline + top specular + inner shade). Dark + light tokens.
- DOCK: wallpaper-sampled glass. Main process pre-blurs the current wallpaper once
  (blur 30, saturation 1.5) to a cached image at screen resolution; the dock bar shows it
  as a background aligned to screen coordinates, plus a tint and a hairline. Re-generate on
  wallpaper change. No runtime blur filters on animating elements.

═══ C. ISLAND ═══
States: idle pill -> compact live activity -> expanded page.
Expanded header: two sensor dots left of centre, centred "Sun 1 Nov 2026  9:41 AM", "..." menu
right, optional page title left (e.g. "Music Player" where the word "Player" is accent
coloured). Bottom nav: icon tabs, the ACTIVE tab becomes an accent-tinted pill that reveals its
label with a spring (grid-template-columns 0fr -> 1fr). Volume/chevron at the far right.
Pages (auto-sized to their content height; width per page):
  HOME    bento cards: Claude Code (jobs today + progress ring, orange->brown gradient),
          Music (source/connect state, red gradient from song), Focus (25:00 + round play
          button, purple gradient).
  QUICK   top icon tab strip: weather chip (20 deg), mouse/pointer, media, clipboard, volume,
          timer, pen/notes, DISPLAY (active, accent underline), Wi-Fi, device/phone, gallery,
          settings gear. Display tab: Night light switch, then one card per monitor with
          Brightness slider (value %) and Extra dim slider (0-100%).
  MUSIC   artwork 64px rounded, title/artist, sound-bars on the right, lyric block (previous
          line dim, CURRENT line bold white, next line dim), progress with 0:14 / -3:01,
          controls prev / pause / next, output chip ("This PC"), full song-gradient aura.
  CHAT / TIMER / TRAY / CLIPBOARD / NOTES  = pages from the v2 spec (Sakhi AI bar + 12-icon dock,
          focus timer, file shelf, clipboard history, quick notes).
Compact live activity (e.g. "Reading"): [accent icon + label] ... [two pulsing dots] ... [timer].
Auto-size: measure the active pane's height at the target width and morph the shell to it;
re-measure with ResizeObserver (rAF-debounced) when content changes.
Hover intent: 80ms open, 320ms close grace, double-click pins, Esc closes, hotkey Alt+Space.

═══ D. SONG-GRADIENT ENGINE ═══
- On every track change: decode artwork (img.decode()), extract a palette in OKLCH in a worker,
  produce tokens: --g-low (saturated, bottom), --g-mid, --g-glow (secondary highlight),
  --accent (readable on ink). Enforce white-text contrast >= 4.5:1 on --g-low and --g-mid.
- Tokens are @property <color> values on the island element, TRANSITIONED 900ms so gradients
  glide between songs. Greyscale artwork falls back to the default accent (#FF3B30 family).
- Aura recipe (like the reference): ink at the top (0-16%), fading into --g-mid (~62%) and
  --g-low (100%), plus a soft radial highlight of --g-glow rising from the bottom centre.
- Same tokens drive: slider fills, active nav pill, progress bar, dock indicator dots, dock
  hover glow, optional Windows accent colour, optional wallpaper tint.

═══ E. DOCK (taskbar replacement) ═══
- Floating rounded bar (squircle radius 24-28px), 10px above the screen edge, centred.
- Items: pinned apps (read the user's taskbar pins), running apps, a separator, then
  Downloads/Folders stack, and a Trash/Recycle Bin at the end.
- Apple-style zoom: gaussian magnification (sigma ~70px, max 1.7x), icons grow upward from the
  bottom edge, neighbours slide apart, the bar widens to follow. Each icon scale is a SPRING
  integrated per frame in rAF (stiffness 320, damping 28) - not CSS transitions.
  Use transforms only (translate3d + scale). Cache layout; no reads inside the loop.
- Running dot under active apps (accent), launch bounce (3 decaying hops), label tooltip that
  glides between icons, right-click = jump list/context menu (Close, Pin/Unpin, New window).
- Drag to reorder with FLIP, drag out to unpin with a poof.
- Options: position (bottom/left/right), size, magnification amount, auto-hide (slide away
  with a spring when a window overlaps; reveal on edge hover), reserve work area via AppBar,
  show labels, show running dots, per-monitor.
- Hover bar -> subtle accent glow follows the cursor (radial-gradient, transform only).

═══ F. MOTION ═══
- Springs everywhere (spring() helper -> CSS linear()). Shell 260/26, soft 180/24, press 620/26.
- Interruptible morphs: read the current rect, cancel, restart from it.
- Only the island shell and the dock bar width may animate layout properties; both are
  contain: layout paint and live in their own transparent window.
- Lyric change: previous line slides up + dims, new line rises in (translateY 10px -> 0,
  blur 4px -> 0, 380ms). Artwork swap: decode first, then crossfade + scale .96 -> 1.
- prefers-reduced-motion: crossfades only, no magnification, no bounce.
- Budget: <= 8ms per frame for 120Hz. No blur animation. No layout reads in rAF.

═══ G. WINDOWS POLISH ═══
- Rounded corners + Mica/Acrylic for the Settings window via DWM attributes.
- Optional: desktop widgets at HWND_BOTTOM, hide desktop icons on double-click, live wallpaper
  via WorkerW parenting (or integrate Lively / Wallpaper Engine instead of building it).

═══ H. DELIVERABLES ═══
sakhi.config.json, tokens.css, spring.js, palette.js, island/ (index.html, island.css, island.js,
pages/*), dock/ (index.html, dock.css, dock.js), native/ (helper + IPC contract), main.js,
settings/ (live-preview UI). Then run the Part 10 QA checklist and fix every failure.
```

---

# PART 2 — CONFIG (`sakhi.config.json`)

```json
{
  "theme": {
    "mode": "auto",                 // "dark" | "light" | "auto" (follow OS / sunset)
    "accentSource": "song",         // "song" | "wallpaper" | "fixed"
    "accentFixed": "#ff3b30",
    "syncWindowsAccent": false,
    "reducedMotion": "auto"
  },
  "island": {
    "enabled": true,
    "monitor": "primary",
    "hotkey": "Alt+Space",
    "autoCollapseMs": 4000,
    "pages": ["home", "quick", "music", "chat", "timer", "tray", "clipboard", "notes"],
    "showSecondsInClock": false,
    "liveActivities": { "port": 47821, "token": "CHANGE_ME" },
    "hideInFullscreen": true
  },
  "dock": {
    "enabled": true,
    "position": "bottom",           // bottom | left | right
    "iconSize": 48,
    "magnification": 1.7,
    "sigma": 70,
    "radius": 26,
    "marginFromEdge": 10,
    "autoHide": "overlap",          // off | always | overlap
    "reserveWorkArea": false,
    "showRunningDots": true,
    "showLabels": true,
    "hideNativeTaskbar": true,
    "pinned": "fromWindowsTaskbar"  // or an explicit array of exe/lnk paths
  },
  "quick": { "weather": { "provider": "open-meteo", "units": "metric" } },
  "lyrics": { "provider": "lrclib", "enabled": true }
}
```
(Strip the `//` comments if your parser is strict JSON, or use JSON5.)

---

# PART 3 — TOKENS & SPRINGS

```css
@property --g-low  { syntax: "<color>"; inherits: true; initial-value: #8a1c1c; }
@property --g-mid  { syntax: "<color>"; inherits: true; initial-value: #3a1014; }
@property --g-glow { syntax: "<color>"; inherits: true; initial-value: #ff5a4a; }
@property --accent { syntax: "<color>"; inherits: true; initial-value: #ff453a; }
@property --ring-angle { syntax: "<angle>"; inherits: false; initial-value: 0deg; }

:root {
  color-scheme: light dark;
  --font: "SF Pro Display","Segoe UI Variable Display",Inter,system-ui,sans-serif;

  --ink:      light-dark(#f4f4f7, #050506);
  --ink-edge: light-dark(rgba(0,0,0,.08), rgba(255,255,255,.09));
  --ink-top:  light-dark(rgba(255,255,255,.95), rgba(255,255,255,.06));
  --shell-shadow: light-dark(rgba(30,30,60,.35), rgba(0,0,0,.85));

  --fg:   light-dark(#1c1c1e, #ffffff);
  --fg-2: light-dark(rgba(60,60,67,.66), rgba(235,235,245,.64));
  --fg-3: light-dark(rgba(60,60,67,.36), rgba(235,235,245,.32));
  --track: light-dark(rgba(0,0,0,.12), rgba(255,255,255,.14));

  /* glass-control tokens (same as v2) */
  --g-fill:       light-dark(rgba(255,255,255,.72), rgba(255,255,255,.075));
  --g-fill-hover: light-dark(#fff, rgba(255,255,255,.135));
  --g-sheen-top:  light-dark(rgba(255,255,255,.9), rgba(255,255,255,.14));
  --g-stroke:     light-dark(rgba(0,0,0,.075), rgba(255,255,255,.12));
  --g-hi:         light-dark(#fff, rgba(255,255,255,.24));
  --g-inner-shade:light-dark(rgba(60,60,100,.18), rgba(0,0,0,.55));
  --g-shadow:     light-dark(rgba(30,30,70,.22), rgba(0,0,0,.65));

  /* module hues for Home cards */
  --hue-code:  #ff8a4c;   --hue-focus: #8b5cf6;   /* music uses the song tokens */

  /* dock glass */
  --dock-tint:   light-dark(rgba(255,255,255,.34), rgba(16,16,22,.40));
  --dock-edge:   light-dark(rgba(255,255,255,.75), rgba(255,255,255,.16));
  --dock-shadow: light-dark(rgba(30,30,70,.30), rgba(0,0,0,.55));

  --sp-soft: ease; --sp-soft-d: 520ms; --sp-press: ease; --sp-press-d: 420ms;
}
```

```js
// spring.js — real spring physics -> CSS linear() easing (shared by island + dock)
export function spring({ stiffness = 180, damping = 24, mass = 1, precision = 0.0015 } = {}) {
  const w0 = Math.sqrt(stiffness / mass), z = damping / (2 * Math.sqrt(stiffness * mass));
  const pts = [], dt = 1 / 90; let t = 0, calm = 0;
  while (t < 5) {
    const x = z < 1
      ? 1 - Math.exp(-z * w0 * t) * (Math.cos(w0 * Math.sqrt(1 - z*z) * t) + (z * w0 / (w0 * Math.sqrt(1 - z*z))) * Math.sin(w0 * Math.sqrt(1 - z*z) * t))
      : 1 - Math.exp(-w0 * t) * (1 + w0 * t);
    pts.push(x); calm = Math.abs(1 - x) < precision ? calm + 1 : 0; if (calm > 10) break; t += dt;
  }
  pts[pts.length - 1] = 1;
  return { duration: Math.round(t * 1000), easing: `linear(${pts.map(p => p.toFixed(4)).join(",")})` };
}
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches, flat = { duration: 160, easing: "ease-out" };
export const SP = {
  shell: reduced ? flat : spring({ stiffness: 260, damping: 26 }),
  soft:  reduced ? flat : spring({ stiffness: 180, damping: 24 }),
  press: reduced ? flat : spring({ stiffness: 620, damping: 26 }),
};
export function applySprings(r = document.documentElement) {
  r.style.setProperty("--sp-soft", SP.soft.easing);   r.style.setProperty("--sp-soft-d", SP.soft.duration + "ms");
  r.style.setProperty("--sp-press", SP.press.easing); r.style.setProperty("--sp-press-d", SP.press.duration + "ms");
}
```

---

# PART 4 — SONG-GRADIENT ENGINE (`palette.js`)

Run it in a Worker with `OffscreenCanvas` so track changes never cost a frame.

```js
/* OKLab helpers (Björn Ottosson) */
const lin = c => ((c /= 255) <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
const gam = x => Math.round(Math.min(1, Math.max(0, x <= .0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - .055)) * 255);
function toOklab(r, g, b) {
  r = lin(r); g = lin(g); b = lin(b);
  const l = Math.cbrt(.4122214708*r + .5363325363*g + .0514459929*b),
        m = Math.cbrt(.2119034982*r + .6806995451*g + .1073969566*b),
        s = Math.cbrt(.0883024619*r + .2817188376*g + .6299787005*b);
  return [.2104542553*l + .7936177850*m - .0040720468*s,
          1.9779984951*l - 2.4285922050*m + .4505937099*s,
          .0259040371*l + .7827717662*m - .8086757660*s];
}
function fromOklch(L, C, h) {                       // h in degrees -> [r,g,b] 0-255 (clamped to sRGB)
  const a = C * Math.cos(h * Math.PI / 180), b = C * Math.sin(h * Math.PI / 180);
  const l = (L + .3963377774*a + .2158037573*b) ** 3,
        m = (L - .1055613458*a - .0638541728*b) ** 3,
        s = (L - .0894841775*a - 1.2914855480*b) ** 3;
  return [gam( 4.0767416621*l - 3.3077115913*m + .2309699292*s),
          gam(-1.2684380046*l + 2.6097574011*m - .3413193965*s),
          gam(-.0041960863*l - .7034186147*m + 1.7076147010*s)];
}
const css = ([r, g, b]) => `rgb(${r} ${g} ${b})`;
const relLum = ([r, g, b]) => .2126 * lin(r) + .7152 * lin(g) + .0722 * lin(b);
const contrastWhite = rgb => 1.05 / (relLum(rgb) + .05);

/* main: ImageBitmap -> theme tokens */
export function paletteFromBitmap(bmp) {
  const N = 24, cv = new OffscreenCanvas(N, N), cx = cv.getContext("2d", { willReadFrequently: true });
  cx.drawImage(bmp, 0, 0, N, N);
  const d = cx.getImageData(0, 0, N, N).data, bins = Array.from({ length: 12 }, () => ({ w: 0, L: 0, C: 0, h: 0, x: 0, y: 0 }));
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 200) continue;
    const [L, a, b] = toOklab(d[i], d[i + 1], d[i + 2]), C = Math.hypot(a, b);
    if (C < .035 || L < .12 || L > .96) continue;                 // ignore near-grey / near-black / near-white
    const h = (Math.atan2(b, a) * 180 / Math.PI + 360) % 360, k = Math.floor(h / 30) % 12, w = C * C;   // chroma-weighted
    const o = bins[k]; o.w += w; o.L += L * w; o.C += C * w; o.x += Math.cos(h * Math.PI / 180) * w; o.y += Math.sin(h * Math.PI / 180) * w;
  }
  const ranked = bins.filter(b => b.w > 0).sort((a, b) => b.w - a.w);
  if (!ranked.length) return fallback();                           // greyscale artwork
  const hueOf = o => (Math.atan2(o.y, o.x) * 180 / Math.PI + 360) % 360;
  const p = ranked[0], h1 = hueOf(p), C1 = p.C / p.w;
  const s = ranked.find(o => { const dh = Math.abs(((hueOf(o) - h1 + 540) % 360) - 180); return dh > 40; });
  const h2 = s ? hueOf(s) : (h1 + 28) % 360;

  const C = Math.min(.2, Math.max(.12, C1 * 1.15));                // vivid but not neon
  let low = fromOklch(.40, C, h1), mid = fromOklch(.25, C * .8, h1);
  for (let L = .40; contrastWhite(low) < 4.8 && L > .2; L -= .02) low = fromOklch(L, C, h1);   // keep white text readable
  return {
    "--g-low":  css(low),
    "--g-mid":  css(mid),
    "--g-glow": css(fromOklch(.56, .17, h2)),
    "--accent": css(fromOklch(.70, .19, h1)),                      // readable on ink for sliders/nav/dots
  };
}
const fallback = () => ({ "--g-low": "#7a1d1d", "--g-mid": "#35101a", "--g-glow": "#ff5a4a", "--accent": "#ff453a" });
```

```js
// island.js — apply on track change (decode first, then swap, so nothing flashes)
async function onTrack(t) {
  const img = new Image(); img.src = t.artUrl; await img.decode();
  const tokens = await worker.palette(await createImageBitmap(img));
  artEl.src = t.artUrl;                                            // swap art + tokens together
  for (const [k, v] of Object.entries(tokens)) shell.style.setProperty(k, v);   // @property transitions glide
  dock.postMessage({ type: "accent", accent: tokens["--accent"] });             // dock dots / glow follow
}
```

```css
/* the aura: an opaque layer inside the solid shell */
.shell { transition: --g-low 900ms ease, --g-mid 900ms ease, --g-glow 900ms ease, --accent 900ms ease; }
.aura { position: absolute; inset: 0; pointer-events: none; opacity: var(--aura, 0); transition: opacity 600ms ease;
  background:
    radial-gradient(90% 60% at 50% 118%, color-mix(in srgb, var(--g-glow) 55%, transparent) 0%, transparent 62%),
    linear-gradient(180deg, var(--ink) 0%, var(--ink) 16%, var(--g-mid) 62%, var(--g-low) 100%); }
.shell[data-page="music"] { --aura: 1; }
.shell[data-page="home"]  { --aura: 0; }      /* cards carry their own gradients */
```

---

# PART 5 — ISLAND

### 5.1 Morph with auto-sizing (extends the v2 `go()`)

```css
.stage { position: absolute; top: 0; left: 50%; translate: -50% 0; container-type: inline-size; }
.pane  { position: absolute; inset: 0 0 auto 0; }           /* height = content height, so we can measure it */
```
```js
import { SP, applySprings } from "./spring.js"; applySprings();
const WIDTH = { idle: 188, compact: 330, home: 460, quick: 540, music: 460, chat: 640, timer: 460, tray: 560, clipboard: 520, notes: 520 };
const FIXED_H = { idle: 34, compact: 46 };
let state = "idle", anim = null, ro = null;

function measure(name) {                                     // content height at the target width
  const w = Math.min(WIDTH[name], innerWidth - 24);
  stage.style.width = w + "px";
  const h = FIXED_H[name] ?? paneFor(name).offsetHeight + NAV_H;     // NAV_H = bottom nav + header
  return { w, h, r: name === "idle" ? 17 : name === "compact" ? 23 : 36 };
}
function go(name) {
  state = name;
  const to = measure(name);
  const from = shell.getBoundingClientRect(), fromR = parseFloat(getComputedStyle(shell).borderTopLeftRadius) || 0;
  anim?.cancel();
  Object.assign(shell.style, { width: to.w + "px", height: to.h + "px", borderRadius: to.r + "px" });
  shell.dataset.state = name; shell.dataset.page = name;
  panes.forEach(p => p.classList.toggle("is-on", p.dataset.for.split(" ").includes(name)));
  anim = shell.animate(
    [{ width: from.width + "px", height: from.height + "px", borderRadius: fromR + "px" },
     { width: to.w + "px",       height: to.h + "px",        borderRadius: to.r + "px" }],
    { duration: SP.shell.duration, easing: SP.shell.easing });
  ro?.disconnect(); ro = new ResizeObserver(() => requestAnimationFrame(() => go(state))); ro.observe(paneFor(name));
}
```
Hover intent, pin, Esc and hotkey are identical to v2.

### 5.2 Header + bottom nav (active pill reveals its label)

```html
<header class="hdr">
  <div class="hdr-title">Music <b>Player</b></div>
  <div class="hdr-mid"><i class="dot"></i><i class="dot"></i><span id="datetime">Sun 1 Nov 2026 &nbsp;9:41 AM</span></div>
  <button class="gbtn gbtn--round" style="--size:28px" aria-label="More"><svg class="ico"><use href="#i-more"/></svg></button>
</header>
<nav class="nav" role="tablist">
  <button class="nv on" data-go="home"><svg class="ico"><use href="#i-home"/></svg><span class="lbl"><span>Home</span></span></button>
  <button class="nv" data-go="quick"><svg class="ico"><use href="#i-sun"/></svg><span class="lbl"><span>Display</span></span></button>
  <button class="nv" data-go="music"><svg class="ico"><use href="#i-music"/></svg><span class="lbl"><span>Music</span></span></button>
  <!-- chat, timer, tray, clipboard, notes … then: -->
  <button class="nv nv--end" aria-label="Volume"><svg class="ico"><use href="#i-volume"/></svg></button>
</nav>
```
```css
.hdr { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; padding: 12px 16px 0; font: 600 12px var(--font); color: var(--fg-2); }
.hdr-title { font: 700 13px var(--font); color: var(--fg); } .hdr-title b { color: var(--accent); }
.hdr-mid { display: flex; gap: 8px; align-items: center; } .hdr .dot { width: 5px; height: 5px; border-radius: 50%; background: var(--fg-3); }
.hdr button { justify-self: end; }

.nav { display: flex; align-items: center; gap: 4px; padding: 10px 12px 12px; }
.nv { display: flex; align-items: center; height: 34px; min-width: 34px; padding: 0 9px; border: 0; border-radius: 999px; cursor: pointer;
  background: none; color: var(--fg-2); transition: background-color 200ms, color 200ms, transform var(--sp-press-d) var(--sp-press); }
.nv:active { transform: scale(.9); }
.nv .lbl { display: grid; grid-template-columns: 0fr; transition: grid-template-columns var(--sp-soft-d) var(--sp-soft); }
.nv .lbl > span { overflow: hidden; min-width: 0; white-space: nowrap; font: 600 13px var(--font); padding-left: 0; }
.nv.on { color: var(--accent); background: color-mix(in srgb, var(--accent) 22%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 34%, transparent); }
.nv.on .lbl { grid-template-columns: 1fr; } .nv.on .lbl > span { padding-left: 8px; }
.nv--end { margin-left: auto; }
```

### 5.3 HOME bento cards

```css
.bento { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; padding: 12px 14px 0; }
.card { position: relative; height: 112px; padding: 12px 14px; border-radius: 22px; overflow: hidden; color: #fff;
  background: linear-gradient(160deg, color-mix(in srgb, var(--hue) 10%, #0b0b0e) 0%, color-mix(in srgb, var(--hue) 55%, #0b0b0e) 100%);
  box-shadow: inset 0 0 0 1px rgba(255,255,255,.08), inset 0 1px 0 rgba(255,255,255,.12);
  transition: transform var(--sp-press-d) var(--sp-press); cursor: pointer; }
.card:active { transform: scale(.97); }
.card small { font: 600 11px var(--font); color: rgba(255,255,255,.62); }
.card .big { position: absolute; left: 14px; bottom: 12px; font: 700 34px/1 var(--font); letter-spacing: -.02em; }
.card .sub { position: absolute; left: 14px; bottom: 12px; font: 500 12px var(--font); color: rgba(255,255,255,.65); }
.card--code { --hue: var(--hue-code); } .card--music { --hue: var(--g-low); } .card--focus { --hue: var(--hue-focus); }
.ring { position: absolute; right: 12px; top: 10px; width: 36px; height: 36px; border-radius: 50%;
  background: conic-gradient(#fff calc(var(--p) * 1%), rgba(255,255,255,.2) 0); -webkit-mask: radial-gradient(circle, transparent 58%, #000 60%); mask: radial-gradient(circle, transparent 58%, #000 60%); }
.card .round-play { position: absolute; right: 12px; top: 10px; width: 36px; height: 36px; border-radius: 50%; background: #fff; color: var(--hue-focus); display: grid; place-items: center; }
```

### 5.4 QUICK page: tab strip, switch, sliders

```css
.qtabs { display: flex; align-items: center; gap: 4px; padding: 14px 16px 0; }
.qtabs button { position: relative; width: 34px; height: 34px; border: 0; background: none; color: var(--fg-2); border-radius: 10px; cursor: pointer; transition: color 200ms, transform var(--sp-press-d) var(--sp-press); }
.qtabs button:active { transform: scale(.88); }
.qtabs button.on { color: var(--accent); }
.qtabs button.on::after { content: ""; position: absolute; left: 20%; right: 20%; bottom: -3px; height: 2px; border-radius: 2px; background: var(--accent); box-shadow: 0 0 8px var(--accent); }
.qtabs .gear { margin-left: auto; }

/* iOS-style switch with spring knob */
.switch { --on: 0; position: relative; width: 44px; height: 26px; border: 0; border-radius: 999px; cursor: pointer; background: var(--track); transition: background-color 220ms; }
.switch::after { content: ""; position: absolute; top: 3px; left: 3px; width: 20px; height: 20px; border-radius: 50%; background: #fff;
  box-shadow: 0 2px 6px rgba(0,0,0,.4); transform: translateX(calc(var(--on) * 18px)); transition: transform var(--sp-press-d) var(--sp-press), width 160ms; }
.switch[aria-checked="true"] { --on: 1; background: var(--accent); } .switch:active::after { width: 24px; }

/* sliders: accent fill + glowing thumb */
.mon { margin: 12px 16px 14px; padding: 12px 14px 8px; border-radius: 16px; box-shadow: inset 0 0 0 1px var(--g-stroke); background: var(--g-fill); }
.mon h4 { margin: 0 0 8px; font: 600 14px var(--font); } .row { display: grid; grid-template-columns: 1fr auto; row-gap: 2px; font: 500 12px var(--font); color: var(--fg-2); }
.row output { font-variant-numeric: tabular-nums; }
.slider { --p: 55%; grid-column: 1 / -1; -webkit-appearance: none; appearance: none; width: 100%; height: 22px; margin: 0; background: none; cursor: pointer; }
.slider::-webkit-slider-runnable-track { height: 4px; border-radius: 2px; background: linear-gradient(90deg, var(--accent) var(--p), var(--track) var(--p)); }
.slider::-webkit-slider-thumb { -webkit-appearance: none; width: 14px; height: 14px; margin-top: -5px; border-radius: 50%; background: #fff;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 55%, transparent), 0 2px 6px rgba(0,0,0,.5);
  transition: transform var(--sp-press-d) var(--sp-press); }
.slider:active::-webkit-slider-thumb { transform: scale(1.3); }
```
```js
// slider wiring: instant visuals, rate-limited OS writes (brightness/DDC is slow)
export function bindSlider(input, out, apply) {
  let last = 0, pending = null;
  const paint = () => { input.style.setProperty("--p", input.value + "%"); out.textContent = input.value + "%"; };
  input.addEventListener("input", () => {
    paint(); pending = +input.value;
    const now = performance.now();
    if (now - last > 40) { last = now; apply(pending); pending = null; }
    else clearTimeout(input._t), input._t = setTimeout(() => pending != null && apply(pending), 60);   // trailing write
  });
  paint();
}
```

### 5.5 MUSIC page: lyrics, progress, controls

```css
.mp { display: grid; gap: 10px; padding: 14px 18px 0; }
.mp-top { display: flex; align-items: center; gap: 14px; }
.mp-art { width: 64px; height: 64px; border-radius: 16px; box-shadow: 0 10px 22px -10px rgba(0,0,0,.7), 0 0 0 1px rgba(255,255,255,.1); }
.mp-title { font: 700 16px var(--font); color: #fff; } .mp-artist { font: 500 13px var(--font); color: rgba(255,255,255,.62); }
.bars { margin-left: auto; display: flex; gap: 2px; align-items: center; height: 24px; }       /* the red sound-bars */
.bars i { width: 3px; height: 100%; border-radius: 2px; background: var(--accent); transform-origin: center; animation: eq 900ms ease-in-out infinite alternate; animation-delay: calc(var(--k) * -110ms); }
@keyframes eq { from { transform: scaleY(.2); } to { transform: scaleY(1); } }

.lyrics { height: 62px; overflow: hidden; position: relative; mask: linear-gradient(180deg, transparent 0, #000 22%, #000 78%, transparent 100%); }
.lyrics ol { margin: 0; padding: 0; list-style: none; transform: translateY(var(--ly, 0px)); transition: transform var(--sp-soft-d) var(--sp-soft); }
.lyrics li { height: 26px; line-height: 26px; font: 600 14px var(--font); color: rgba(255,255,255,.4); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  transition: color 300ms, font-size 300ms, opacity 300ms; }
.lyrics li.cur { font: 700 18px/26px var(--font); color: #fff; }

.prog { display: grid; grid-template-columns: auto 1fr auto; gap: 10px; align-items: center; font: 500 11px var(--font); color: rgba(255,255,255,.6); font-variant-numeric: tabular-nums; }
.prog .bar { height: 3px; border-radius: 2px; background: rgba(255,255,255,.22); position: relative; cursor: pointer; transition: height 160ms; }
.prog .bar:hover { height: 6px; } .prog .bar i { position: absolute; inset: 0 auto 0 0; width: var(--t, 0%); background: #fff; border-radius: inherit; }
.ctrls { display: flex; align-items: center; justify-content: center; gap: 28px; }
.ctrls .gbtn { background-color: transparent; box-shadow: none; color: #fff; }       /* ghost on the aura */
```
```js
// synced lyrics (LRC) from LRCLIB; step the current line from the media timeline
let lines = [], idx = -1;
export async function loadLyrics(t) {
  const q = new URLSearchParams({ artist_name: t.artist, track_name: t.title, album_name: t.album, duration: Math.round(t.duration) });
  const r = await fetch("https://lrclib.net/api/get?" + q); if (!r.ok) return (lines = []);
  const j = await r.json();
  lines = (j.syncedLyrics || "").split("\n").map(l => { const m = l.match(/^\[(\d+):(\d+\.\d+)\]\s*(.*)/); return m && { t: +m[1] * 60 + +m[2], s: m[3] }; }).filter(Boolean);
  ol.innerHTML = lines.map(l => `<li>${l.s || "♪"}</li>`).join(""); idx = -1;
}
export function tickLyrics(pos) {                              // call from the media timeline (<= 10Hz is enough)
  let i = lines.findIndex(l => l.t > pos) - 1; if (i < 0) i = lines.length ? (lines[lines.length - 1].t <= pos ? lines.length - 1 : -1) : -1;
  if (i === idx) return; idx = i;
  [...ol.children].forEach((li, k) => li.classList.toggle("cur", k === i));
  ol.style.setProperty("--ly", `${-Math.max(0, i - 1) * 26}px`);   // keep prev / CURRENT / next visible
}
```

### 5.6 Compact live activity ("Reading")

```css
.live { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; height: 46px; padding: 0 16px; font: 600 14px var(--font); }
.live .ico-wrap { display: flex; align-items: center; gap: 8px; color: var(--act, var(--accent)); }
.live .dots { display: flex; gap: 6px; } .live .dots i { width: 5px; height: 5px; border-radius: 50%; background: var(--act, var(--accent)); animation: pulse 1.1s ease-in-out infinite; }
.live .dots i:nth-child(2) { animation-delay: .18s; }
.live time { justify-self: end; color: var(--fg-2); font-variant-numeric: tabular-nums; }
@keyframes pulse { 50% { transform: scale(.55); opacity: .45; } }
```
Priority: **error > running > done**. When a higher-priority activity arrives, the shell morphs to *compact*. When it finishes, it flashes a check for 1.2s, then returns to the previous state.

---

# PART 6 — DOCK (taskbar replacement)

### 6.1 Markup & glass (wallpaper-sampled)

```html
<div class="dock-root" id="root">                        <!-- transparent window, e.g. 1400x180, bottom-center -->
  <div class="bar" id="bar">
    <div class="bar-bg"></div><div class="bar-glow"></div>
    <div class="items" id="items"></div>
  </div>
  <div class="tip" id="tip"></div>
</div>
```
```css
.dock-root { position: fixed; inset: 0; }
.bar { position: absolute; left: 50%; bottom: 10px; height: 64px; width: 400px; translate: -50% 0; border-radius: 26px; overflow: hidden; contain: layout paint;
  box-shadow: 0 0 0 1px var(--dock-edge), inset 0 1px 0 var(--dock-edge), 0 24px 44px -18px var(--dock-shadow); }
@supports (corner-shape: squircle) { .bar { corner-shape: squircle; border-radius: 40px; } }
/* pre-blurred wallpaper, aligned to SCREEN coordinates so it matches what is actually behind the bar */
.bar-bg { position: absolute; inset: 0;
  background: linear-gradient(var(--dock-tint), var(--dock-tint)), var(--wp-blur) no-repeat;
  background-size: auto, var(--sw) var(--sh);
  background-position: 0 0, calc(var(--bx) * -1) calc(var(--by) * -1); }
.bar-glow { position: absolute; inset: 0; pointer-events: none; opacity: 0; transition: opacity 220ms;
  background: radial-gradient(120px 60px at var(--mx, 50%) 100%, color-mix(in srgb, var(--accent) 38%, transparent), transparent 70%); }
.bar:hover .bar-glow { opacity: 1; }
.items { position: absolute; left: 0; bottom: 8px; height: 48px; width: 100%; }
.item { position: absolute; left: 0; bottom: 0; width: 48px; height: 48px; transform-origin: bottom left; will-change: transform; cursor: pointer; }
.item img { width: 100%; height: 100%; display: block; filter: drop-shadow(0 4px 6px rgba(0,0,0,.35)); pointer-events: none; }
.item.run::after { content: ""; position: absolute; left: 50%; bottom: -7px; width: 4px; height: 4px; margin-left: -2px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 6px var(--accent); }
.sep { position: absolute; bottom: 4px; width: 1px; height: 40px; background: var(--dock-edge); }
.tip { position: absolute; bottom: 92px; left: 0; padding: 5px 11px; border-radius: 10px; font: 600 12px var(--font); color: var(--fg);
  background: var(--dock-tint); box-shadow: 0 0 0 1px var(--dock-edge); opacity: 0; pointer-events: none; transition: opacity 120ms; }
```
Main process (once per wallpaper change):
```js
// main.js — pre-blur the wallpaper at screen resolution (sharp), then hand the file URL to the dock window
const sharp = require("sharp");
async function buildWallpaperBlur(path, { width, height }) {
  const out = app.getPath("userData") + "/wp-blur.jpg";
  await sharp(path).resize(width, height, { fit: "cover" }).blur(30).modulate({ saturation: 1.5, brightness: 1.0 }).jpeg({ quality: 82 }).toFile(out);
  return out;
}
// renderer: root.style.setProperty("--wp-blur", `url("file:///${out}")`); --sw/--sh = screen size; --bx/--by = bar's screen x/y
```

### 6.2 Zoom: per-icon springs in rAF (transforms only)

```js
const BASE = 48, GAP = 8, PAD = 14, K = 320, C = 28;
const cfg = { mag: 1.7, sigma: 70 };
let items = [], S = [], mouse = null, raf = 0, last = 0;

export function mount(list) {                                    // list = [{id, icon, running, pinned, sep?}]
  itemsEl.innerHTML = ""; items = list.map(d => {
    const el = Object.assign(document.createElement("div"), { className: "item" + (d.running ? " run" : "") });
    if (d.sep) { el.className = "sep"; } else el.innerHTML = `<img src="${d.icon}" alt="" draggable="false">`;
    el.dataset.id = d.id; el.dataset.label = d.label || ""; itemsEl.appendChild(el); return el;
  });
  S = items.map(() => ({ s: 1, v: 0, t: 1 })); tick(performance.now());
}
const pitch = BASE + GAP;
function targets() {
  items.forEach((el, i) => {
    const c = PAD + i * pitch + BASE / 2;                        // BASE-layout centre: stable (no feedback loop)
    const d = mouse == null ? 1e9 : mouse - c;
    S[i].t = 1 + (cfg.mag - 1) * Math.exp(-(d * d) / (2 * cfg.sigma * cfg.sigma));
  });
}
function tick(now) {
  const dt = Math.min(0.032, (now - last) / 1000 || 0.016); last = now;
  targets(); let moving = false;
  for (const o of S) {                                           // semi-implicit Euler spring
    o.v += (-K * (o.s - o.t) - C * o.v) * dt; o.s += o.v * dt;
    if (Math.abs(o.v) > 0.002 || Math.abs(o.s - o.t) > 0.0008) moving = true;
  }
  const baseW = items.length * pitch - GAP;
  const total = S.reduce((a, o) => a + BASE * o.s + GAP, -GAP);
  const barW = total + PAD * 2, left = (rootW - barW) / 2;       // rootW = window width; bar stays centred
  bar.style.width = barW + "px";
  bar.style.setProperty("--bx", left + winX + "px");             // screen-space x for the wallpaper alignment
  let x = PAD;
  items.forEach((el, i) => { const s = S[i].s; el.style.transform = `translate3d(${x}px,0,0) scale(${s})`; x += BASE * s + GAP; });
  raf = moving || mouse != null ? requestAnimationFrame(tick) : 0;
}
bar.addEventListener("pointermove", e => { if (e.pointerType !== "mouse") return;
  const r = bar.getBoundingClientRect(); mouse = e.clientX - r.left;       // note: measured in bar space
  bar.style.setProperty("--mx", mouse + "px"); if (!raf) raf = requestAnimationFrame(tick); });
bar.addEventListener("pointerleave", () => { mouse = null; if (!raf) raf = requestAnimationFrame(tick); });

/* launch bounce: three decaying hops */
export const bounce = el => el.animate(
  [{ transform: el.style.transform }, { transform: el.style.transform.replace("translate3d(", "translate3d(").replace(/\)$/, ")") + " translateY(-26px)", offset: .25 },
   { transform: el.style.transform, offset: .5 }, { transform: el.style.transform + " translateY(-12px)", offset: .7 }, { transform: el.style.transform }],
  { duration: 900, easing: "cubic-bezier(.3,.7,.4,1)" });
```
Notes: the bar width is the *only* layout property written per frame (one element, `contain: layout paint`). If you want zero layout, replace it with a fixed-width bar and let the end icons overflow by <= 37px.

### 6.3 Behaviours to implement

| Behaviour | How |
|---|---|
| Pinned apps | Read `%AppData%\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\*.lnk`; resolve targets; `app.getFileIcon()` for icons |
| Running apps | Native `EnumWindows` filtered by visible, no owner, not `WS_EX_TOOLWINDOW`, not cloaked (`DWMWA_CLOAKED`) |
| Activate / minimise | `ShowWindow(SW_RESTORE)` + `SetForegroundWindow`; click on active app minimises |
| Auto-hide on overlap | Poll `GetForegroundWindow` + `GetWindowRect` at 10Hz (native, throttled); slide dock down with the shell spring when it intersects |
| Reserve work area | Register an AppBar (`ABM_NEW`, `ABM_QUERYPOS`, `ABM_SETPOS`) only if `reserveWorkArea` is true |
| Hide native taskbar | `SHAppBarMessage(ABM_SETSTATE, ABS_AUTOHIDE)`; **restore on quit/crash + emergency hotkey** |
| Reorder | Pointer-drag with FLIP; the dragged icon follows the cursor, others spring aside |
| Unpin | Drag out of the bar -> "poof" (scale to 0 + opacity, 220ms) |
| Context menu | Custom menu (glass-control styling); entries: window list, New window, Pin/Unpin, Close |
| Hover tooltip | One `.tip` element gliding with the soft spring (not one per icon) |
| Multi-monitor | One dock window per display or primary only, from config |

**If you just want the style without building a dock:** tools like Windhawk (Windows 11 Taskbar Styler), RoundedTB and TranslucentTB can round and tint the native taskbar, but they cannot give you real icon magnification. The magnifying dock must be a replacement.

---

# PART 7 — LIVE ACTIVITIES (Claude Code, builds, downloads, timers…)

Local API (bind to `127.0.0.1` only, require `Authorization: Bearer <token>` from config):

```http
POST   /activity        { "id":"cc-42", "app":"Claude Code", "title":"Reading", "icon":"asterisk",
                          "accent":"#ff8a4c", "state":"running", "progress":0.38,
                          "timer":{"startedAt":1730000000000}, "priority":5 }
PATCH  /activity/cc-42  { "title":"Writing", "progress":0.6 }
POST   /activity/cc-42/done   { "message":"3 files changed" }
DELETE /activity/cc-42
```
Example hook (any CLI/agent can call it):
```bash
curl -s -X POST http://127.0.0.1:47821/activity -H "Authorization: Bearer $SAKHI_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"id":"cc-1","app":"Claude Code","title":"Reading","icon":"asterisk","accent":"#ff8a4c","state":"running"}'
```
Rules: one compact activity visible at a time (highest priority); others become a stack count dot. Home's "Claude Code" card shows *jobs today* and the ring shows the active job's progress.

---

# PART 8 — WINDOWS API MAP (what powers each feature)

| Feature | API / approach |
|---|---|
| Now playing, controls, timeline | WinRT `GlobalSystemMediaTransportControlsSessionManager` (title, artist, album, art, position, `TryTogglePlayPauseAsync`) |
| Synced lyrics | LRCLIB `GET /api/get` (artist, track, album, duration) -> `syncedLyrics` (LRC) |
| Volume | Core Audio `IAudioEndpointVolume`; per-app `ISimpleAudioVolume` |
| Output device ("This PC" chip) | `IMMDeviceEnumerator` (listing); switching the default device uses the undocumented `IPolicyConfig`, so isolate it in the helper |
| Brightness (laptop) | WMI `WmiMonitorBrightnessMethods.WmiSetBrightness` |
| Brightness (external) | DDC/CI VCP 0x10 via `SetMonitorBrightness` (dxva2) |
| Extra dim | Click-through topmost black overlay window per monitor, opacity = slider |
| Night light | Warm-tint overlay or `SetDeviceGammaRamp` (the OS Night Light toggle is not reliably scriptable) |
| Weather chip | Open-Meteo (no API key) |
| Wi-Fi | WinRT `Windows.Devices.WiFi` or `netsh wlan show interfaces` |
| Clipboard history | `AddClipboardFormatListener` (native) or poll `clipboard` at 500ms |
| Window list / activate | `EnumWindows`, `DwmGetWindowAttribute(DWMWA_CLOAKED)`, `SetForegroundWindow` |
| Fullscreen detection | `SHQueryUserNotificationState` (busy / D3D fullscreen) |
| Native taskbar hide | `SHAppBarMessage` + `ABM_SETSTATE` / `ABS_AUTOHIDE` |
| Rounded corners / Mica | `DwmSetWindowAttribute`: `DWMWA_WINDOW_CORNER_PREFERENCE` (round), `DWMWA_SYSTEMBACKDROP_TYPE` (Mica / Acrylic) - or Electron `backgroundMaterial` |
| Accent sync (optional) | `HKCU\...\Explorer\Accent` + `DwmColorizationColor`, then broadcast `WM_SETTINGCHANGE` |
| Live wallpaper (optional) | `WorkerW` parenting (the Lively approach) |
| Hide desktop icons (optional) | Toggle visibility of the desktop `SysListView32` |

---

# PART 9 — BUILD ORDER (so an AI tool doesn't drown)

1. **Foundation**: config loader + hot reload, tokens.css, spring.js, transparent window + click-through plumbing.
2. **Island shell**: morph `go()`, idle/compact/pages skeleton, hover intent, hotkey.
3. **Theme engine**: palette worker + aura + `@property` transitions (test with 10 very different covers).
4. **Pages**: Music (GSMTC + lyrics) -> Home -> Quick (volume, brightness, night light) -> others.
5. **Live Activities API** + compact state.
6. **Dock**: static bar -> wallpaper glass -> zoom springs -> running apps -> pins -> context menu -> reorder -> auto-hide.
7. **Native taskbar swap** (with the restore safety nets).
8. **Settings window** with live preview, theme import/export, presets (Minimal / Studio / Gaming).
9. **Polish pass**: reduced-motion, high-contrast, DPI/multi-monitor, 120Hz profiling.

---

# PART 10 — QA CHECKLIST

**Gradient / theme**
- [ ] 10 different covers (red, blue, yellow, pastel, black/white, greyscale, photo, neon, brown, green): the aura is attractive and white text stays >= 4.5:1
- [ ] Track change glides colours over ~900ms; no flash; art and tokens swap together
- [ ] Greyscale cover falls back cleanly; accent is readable on ink in dark and light mode

**Island**
- [ ] idle -> compact -> pages -> idle with rapid hover in/out x50: no stuck state, motion is interruptible
- [ ] Auto-size is correct for 1 vs 3 monitors on the Quick page (re-measures live)
- [ ] Active nav pill label reveals/hides smoothly; tabs reachable by keyboard
- [ ] Sliders: thumb follows instantly, OS writes are rate-limited (no lag, no jitter)
- [ ] Lyrics advance in sync (within ~200ms) and scroll with a spring

**Dock**
- [ ] Magnification is fluid at 120Hz with 20+ icons; no layout reads in rAF; neighbours slide apart
- [ ] Bar glass matches the wallpaper behind it at any position (aligned), light + dark tint look right
- [ ] Launch bounce, running dots, tooltip glide, reorder, unpin poof all work
- [ ] Auto-hide on overlap and edge reveal are smooth; fullscreen apps hide everything

**Safety**
- [ ] Native taskbar is restored on normal quit, forced kill (watchdog) and the emergency hotkey
- [ ] Live Activities API only listens on 127.0.0.1 and requires the token

**Accessibility**
- [ ] Reduced motion = crossfade only, no magnification; high-contrast and forced-colors handled
- [ ] Every icon-only control has an aria-label; focus rings visible; targets >= 40px

---

*Remember: **solid island with a song-coloured aura, glass only on controls, wallpaper-sampled glass for the dock, springs for everything, and always restore the taskbar.*** and add these kind of actions add this kind of actions too like if darg a file to the widget based on the file like it should work ask sakhi read the file like it should be able to read the text on the screen with out any ai model and make it have those kind of gradient color sahde in the sakhi app too not only in the desktop widget and in the whole app not only to the desktop widget to the whole app update things perfectly the shades and also coming to the app curved corners make it less curverd you made it more curved and referecnec check the images and cood this and check everything perfectly if not built then built it and check agian
</USER_REQUEST>
<ADDITIONAL_METADATA>
The current local time is: 2026-11-14T01:27:46+05:30.

The user has uploaded 4 image(s):
- C:/Users/surya/.gemini/antigravity/brain/e6b85ec2-95d5-4113-b927-4b58e611e6ac/.user_uploaded/media_1794599566127_46c861e5.jpg
- C:/Users/surya/.gemini/antigravity/brain/e6b85ec2-95d5-4113-b927-4b58e611e6ac/.user_uploaded/media_1794599827721_ede45bd7.png
- C:/Users/surya/.gemini/antigravity/brain/e6b85ec2-95d5-4113-b927-4b58e611e6ac/.user_uploaded/media_1794599831658_194dbf90.png
- C:/Users/surya/.gemini/antigravity/brain/e6b85ec2-95d5-4113-b927-4b58e611e6ac/.user_uploaded/media_1794599834607_7865a50a.png
You can embed these images in an artifact if you need the USER to review them.
</ADDITIONAL_METADATA>