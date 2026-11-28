# Universal Adaptive Glass UI — Master Prompt & Spec

> Paste **Part 1** into any AI coding tool (Claude, Cursor, v0, Lovable, etc.) as the system/design prompt.
> **Part 2 onward** is the reference spec the prompt relies on (code, tokens, rules).

---

## What this system is made of

Two signature effects, extracted from the reference images:

| Effect | Source image | Essence |
|---|---|---|
| **Prismatic Ring Glow** | Home icon button (dark pill, rainbow ring) | A thin dark-glass circle wrapped in a **chromatic-dispersion ring** (conic spectrum gradient with one bright specular hotspot) plus a warm **bloom** leaking outward. The icon itself is **brushed-metal white**, not flat. |
| **Adaptive Liquid Glass** | Apple sign-in card, cyan lens bar, "+ Button" | A translucent surface that **blurs, saturates, tints and refracts whatever is behind it**, with a **razor-thin specular edge**, inner light, and soft depth. The same component looks lilac on a light background and midnight-blue on a dark one. |

The core principle: **glass has no color of its own. It borrows from the backdrop, then a thin control layer guarantees legibility.**

---

# PART 1 — THE MASTER PROMPT (copy this)

```text
You are a senior UI engineer and motion designer. Build every interface using the
"Adaptive Liquid Glass + Prismatic Ring" design system described below. Follow it exactly.

GOAL
Every surface and icon must look native on ANY background (photo, video, gradient, flat
light, flat dark, busy pattern) and feel buttery smooth (60fps+, no jank, no flicker).

1) GLASS SURFACES (cards, bars, buttons, pills, sheets, tooltips)
- Build glass as a 7-layer stack, bottom to top:
  L1 backdrop-filter: blur + saturate + brightness (the backdrop is the material)
  L2 tint fill (very low alpha, driven by CSS variables, NOT hard-coded colors)
  L3 legibility scrim (invisible on easy backgrounds, strengthens on hard ones)
  L4 inner shading (soft top-light -> bottom-shade gradient)
  L5 specular edge (1px gradient border, bright at top-left and bottom-right, faint elsewhere)
  L6 inner glow / inset shadow (gives thickness)
  L7 ambient outer shadow (soft, large radius, low alpha) 
- Optional L1+: SVG displacement filter for edge refraction (Chromium only, progressive
  enhancement, must degrade gracefully to plain blur).
- Corners are continuous and generous: pills use border-radius: 999px, cards 24-32px.
  Nested glass uses concentric radii (inner radius = outer radius - padding).

2) ADAPTIVITY (the most important part)
- Never hard-code glass colors. Use CSS custom properties that change with a
  data-tone attribute: "dark" | "mid" | "light" | "vivid".
- Detect backdrop tone in this order:
  a) sample luminance under the element (canvas 16x16 downsample of image/video/canvas bg),
  b) else read a data-tone hint on the nearest background section,
  c) else fall back to CSS-only adaptivity (saturate + brightness + scrim) with tone "mid".
- Re-evaluate tone on: scroll (throttled via requestAnimationFrame), resize, theme change,
  background video time updates (every ~500ms), and route changes.
- Tone changes must TRANSITION (250-400ms ease) — never snap.
- Text/icon color is chosen from tone and must keep WCAG contrast >= 4.5:1 (3:1 for large
  text/icons). If contrast would fail, raise the scrim alpha before changing anything else.
- Support: prefers-color-scheme, prefers-reduced-motion, prefers-reduced-transparency,
  prefers-contrast: more, forced-colors. Provide a solid-surface fallback for each.

3) PRISMATIC RING ICON BUTTONS (every icon button, nav icon, FAB, avatar action)
- Structure: dark glass disc -> thin conic-gradient ring (2px) -> blurred bloom behind ring.
- Ring = conic-gradient with a spectrum (white-hot > amber > orange > magenta > blue > cyan >
  green > back to dark). Most of the ring is dark/dim; ONE hotspot is bright. This is what
  makes it look like light refracting through a glass edge instead of a rainbow border.
- Add a fine repeating-conic-gradient (dispersion stripes) at ~12% opacity over the ring.
- Bloom: same gradient, blurred 10-18px, mix-blend-mode: screen, clipped to the outside
  of the ring, strongest near the hotspot, opacity 0.55.
- The hotspot slowly orbits (one revolution per 8-12s, linear) using @property --ring-angle.
  On hover/focus speed up to 3s and raise bloom to 0.85. Pause when reduced-motion is on.
- Icons are BRUSHED METAL: vertical gradient #FFFFFF -> #B5B8C2 painted through a mask of the
  SVG icon, plus a 1px top inner highlight and a soft drop shadow. No flat fills.
- Icon sizes: 20/24/28px inside 44/52/60px discs. Hit target >= 44px.

4) MOTION
- Only animate transform, opacity, and CSS custom properties registered with @property.
  Never animate blur radius, box-shadow, width, height, or top/left.
- Easing: cubic-bezier(0.22, 1, 0.36, 1) for entrances, cubic-bezier(0.4, 0, 0.2, 1)
  for state changes. Spring-like press: scale(0.96) on :active, 180ms.
- Use will-change: transform only on elements that are actively animating; remove after.
- Limit live backdrop-filter surfaces to ~6 visible at once; merge neighbors into one
  glass container when possible (a nav bar is ONE glass pill, not 5 glass buttons).

5) PERFORMANCE & SAFETY
- backdrop-filter always paired with -webkit-backdrop-filter.
- Use contain: paint and isolation: isolate on glass components.
- Do not stack more than 2 nested backdrop-filters (the inner one gets no benefit).
- Provide @supports not (backdrop-filter: blur(1px)) fallback = solid rgba surface + border.

6) OUTPUT RULES
- Deliver: tokens.css, glass.css, ring.css, tone.js, and a demo page that shows the same
  components over: dark photo, bright photo, vivid gradient, flat white, flat black, and a
  split light/dark background.
- Use semantic HTML, real <button>s, visible focus rings (ring hotspot jumps to focus),
  aria-labels on icon-only buttons.
- Before finishing, self-check against the QA checklist in Part 7 and fix failures.
```

---

# PART 2 — DESIGN TOKENS

```css
@property --ring-angle { syntax: "<angle>"; inherits: false; initial-value: 0deg; }
@property --bloom      { syntax: "<number>"; inherits: true;  initial-value: 0.55; }

:root {
  /* geometry */
  --r-pill: 999px;
  --r-card: 28px;
  --edge: 1px;

  /* motion */
  --ease-out: cubic-bezier(0.22, 1, 0.36, 1);
  --ease-std: cubic-bezier(0.4, 0, 0.2, 1);
  --t-tone: 320ms;

  /* glass material defaults (tone "mid") */
  --glass-blur: 22px;
  --glass-sat: 1.8;
  --glass-bright: 1.04;
  --glass-fill: rgba(255, 255, 255, 0.10);
  --glass-scrim: rgba(0, 0, 0, 0.22);
  --glass-shade-top: rgba(255, 255, 255, 0.16);
  --glass-shade-bot: rgba(0, 0, 0, 0.14);
  --edge-hi: rgba(255, 255, 255, 0.55);
  --edge-lo: rgba(255, 255, 255, 0.08);
  --glass-shadow: 0 18px 50px -12px rgba(0, 0, 0, 0.45);
  --fg: #ffffff;
  --fg-dim: rgba(255, 255, 255, 0.72);
}

/* Tone presets: swapped by tone.js. Only variables change, never component CSS. */
[data-tone="dark"] {
  --glass-fill: rgba(255, 255, 255, 0.07);
  --glass-scrim: rgba(0, 0, 0, 0.10);
  --glass-bright: 1.15;
  --edge-hi: rgba(255, 255, 255, 0.40);
  --glass-shadow: 0 18px 50px -12px rgba(0, 0, 0, 0.70);
}
[data-tone="mid"] {
  --glass-fill: rgba(255, 255, 255, 0.10);
  --glass-scrim: rgba(0, 0, 0, 0.22);
}
[data-tone="light"] {
  --glass-fill: rgba(255, 255, 255, 0.22);
  --glass-scrim: rgba(35, 25, 70, 0.30);   /* keeps white text readable on pale bg */
  --glass-bright: 0.92;
  --glass-sat: 1.6;
  --edge-hi: rgba(255, 255, 255, 0.85);
  --glass-shadow: 0 18px 40px -14px rgba(60, 40, 120, 0.35);
}
[data-tone="vivid"] {
  --glass-fill: rgba(0, 0, 0, 0.26);        /* dark-tinted, like the Apple card */
  --glass-scrim: rgba(0, 0, 0, 0.18);
  --glass-sat: 2.0;
  --glass-bright: 1.0;
}

@media (prefers-contrast: more) {
  :root { --glass-scrim: rgba(0,0,0,.55); --edge-hi: #fff; --glass-blur: 30px; }
}
```

---

# PART 3 — THE ADAPTIVE GLASS COMPONENT

```css
.glass {
  position: relative;
  isolation: isolate;
  contain: paint;
  color: var(--fg);
  border-radius: var(--r-card);

  /* L1 backdrop + L2 tint + L4 inner shading (stacked backgrounds) */
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-sat)) brightness(var(--glass-bright));
          backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-sat)) brightness(var(--glass-bright));
  background:
    linear-gradient(180deg, var(--glass-shade-top), transparent 35%, var(--glass-shade-bot)),
    var(--glass-fill);

  /* L6 inner glow + L7 ambient shadow */
  box-shadow:
    inset 0 1px 0 rgba(255,255,255,.30),
    inset 0 -1px 0 rgba(0,0,0,.18),
    inset 0 0 22px rgba(255,255,255,.05),
    var(--glass-shadow);

  transition:
    background-color var(--t-tone) var(--ease-std),
    box-shadow var(--t-tone) var(--ease-std);
}

.glass--pill { border-radius: var(--r-pill); }

/* L3 legibility scrim — sits under content, above the blur */
.glass::before {
  content: "";
  position: absolute; inset: 0;
  border-radius: inherit;
  background: var(--glass-scrim);
  opacity: .6;
  z-index: -1;
  transition: background var(--t-tone) var(--ease-std);
  pointer-events: none;
}

/* L5 specular edge — gradient border via mask, bright on two diagonal corners */
.glass::after {
  content: "";
  position: absolute; inset: 0;
  border-radius: inherit;
  padding: var(--edge);
  background: linear-gradient(135deg,
      var(--edge-hi) 0%,
      var(--edge-lo) 28%,
      var(--edge-lo) 72%,
      var(--edge-hi) 100%);
  -webkit-mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0);
          mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
          mask-composite: exclude;
  pointer-events: none;
}

/* Nested glass (button inside card): don't blur twice, just tint + edge */
.glass .glass {
  -webkit-backdrop-filter: none;
          backdrop-filter: none;
  background: linear-gradient(180deg, rgba(255,255,255,.10), rgba(0,0,0,.18));
  box-shadow: inset 0 1px 0 rgba(255,255,255,.25);
}

/* Fallbacks */
@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
  .glass { background: rgba(28, 28, 36, 0.88); }
}
@media (prefers-reduced-transparency: reduce) {
  .glass { -webkit-backdrop-filter: none; backdrop-filter: none; background: rgba(28,28,36,.94); }
}
@media (forced-colors: active) {
  .glass { border: 1px solid CanvasText; background: Canvas; }
  .glass::before, .glass::after { display: none; }
}
```

### Why this adapts to any background

1. **`saturate()` + `brightness()` inside the backdrop filter** — pulls the background's own hues up so the glass looks colored by what is behind it (the lilac on the light half, the blue on the dark half of the "+ Button" image).
2. **Low-alpha tint, not a color** — the fill is white/black at 7-26%, so it never fights the backdrop.
3. **Scrim** — an invisible safety net: on busy/bright backgrounds it darkens just enough for white text to hit 4.5:1.
4. **Tone variables transition**, so moving across a split background (like the "+ Button" image) shifts the glass smoothly instead of popping.
5. **Edge highlight is constant**: the eye reads "glass" from the rim, so the rim stays crisp regardless of tone.

---

# PART 4 — OPTIONAL EDGE REFRACTION (Chromium progressive enhancement)

This produces the "lens" bend you see at the edges of the cyan bar and the Apple card.

```html
<svg width="0" height="0" style="position:absolute" aria-hidden="true">
  <filter id="refract" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">
    <!-- soft low-frequency noise = gentle liquid wobble near edges -->
    <feTurbulence type="fractalNoise" baseFrequency="0.008 0.012" numOctaves="2" seed="7" result="n"/>
    <feGaussianBlur in="n" stdDeviation="2" result="nb"/>
    <feDisplacementMap in="SourceGraphic" in2="nb" scale="18" xChannelSelector="R" yChannelSelector="G"/>
  </filter>
</svg>
```

```css
@supports (backdrop-filter: url(#refract)) and (not (-webkit-hyphens: none)) {
  .glass--refract {
    backdrop-filter: url(#refract) blur(calc(var(--glass-blur) * .6))
                     saturate(var(--glass-sat)) brightness(var(--glass-bright));
  }
}
```

Rules: keep `scale` between 10 and 24; above that it looks like a heat haze. Safari/Firefox ignore it and fall back to normal blur — that is intended. For a true edge-only bend, replace the noise with a generated displacement map (neutral gray center, red/green gradients near the rim).

---

# PART 5 — PRISMATIC RING ICON BUTTON

### HTML
```html
<button class="ring-btn" aria-label="Home">
  <span class="ring-btn__bloom"></span>
  <span class="ring-btn__ring"></span>
  <span class="ring-btn__disc">
    <span class="ring-btn__icon" style="--icon: url('/icons/home.svg')"></span>
  </span>
</button>
```

### CSS
```css
.ring-btn {
  --size: 56px;
  --ring-w: 2px;
  --ring-angle: 0deg;
  --spectrum: conic-gradient(from var(--ring-angle),
      #ffffff   0deg,
      #ffe9a8  14deg,
      #ffb02e  32deg,
      #ff5a1f  58deg,
      #b8267a  86deg,
      #2f55ff 118deg,
      #1fd0ff 150deg,
      #2bd27a 176deg,
      #ffb02e 200deg,
      #ff3d2e 226deg,
      #1a1a22 252deg,       /* dark gap = what sells the "refracted light" look */
      #1a1a22 330deg,
      #ffffff 360deg);

  position: relative;
  display: inline-grid; place-items: center;
  width: var(--size); aspect-ratio: 1;
  border: 0; padding: 0; border-radius: 50%;
  background: none; cursor: pointer;
  isolation: isolate;
  -webkit-tap-highlight-color: transparent;
  transition: transform 180ms var(--ease-out);
  animation: ring-orbit 10s linear infinite;
}

/* the dark glass disc */
.ring-btn__disc {
  position: absolute; inset: var(--ring-w);
  border-radius: 50%;
  display: grid; place-items: center;
  background:
    radial-gradient(120% 120% at 30% 20%, rgba(255,255,255,.14), transparent 55%),
    linear-gradient(180deg, rgba(40,40,48,.92), rgba(14,14,18,.96));
  box-shadow:
    inset 0 1px 0 rgba(255,255,255,.22),
    inset 0 -6px 14px rgba(0,0,0,.45);
  z-index: 1;
}

/* the prismatic ring: conic gradient masked to a thin donut */
.ring-btn__ring {
  position: absolute; inset: 0; border-radius: 50%;
  padding: var(--ring-w);
  background: var(--spectrum);
  -webkit-mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0);
          mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor; mask-composite: exclude;
  z-index: 2;
}
/* dispersion micro-stripes */
.ring-btn__ring::after {
  content: ""; position: absolute; inset: 0; border-radius: 50%;
  background: repeating-conic-gradient(from var(--ring-angle),
      rgba(255,255,255,.0) 0 3deg, rgba(255,255,255,.35) 3deg 4deg);
  mix-blend-mode: overlay; opacity: .12;
}

/* outer bloom: same light, blurred, leaking outward */
.ring-btn__bloom {
  position: absolute; inset: -6px; border-radius: 50%;
  background: var(--spectrum);
  filter: blur(14px);
  opacity: var(--bloom);
  mix-blend-mode: screen;
  z-index: 0;
  transition: opacity 300ms var(--ease-std);
  /* keep the glow outside only, so the disc stays clean */
  -webkit-mask: radial-gradient(circle, transparent 58%, #000 66%);
          mask: radial-gradient(circle, transparent 58%, #000 66%);
}

/* brushed-metal icon */
.ring-btn__icon {
  width: calc(var(--size) * .44); aspect-ratio: 1;
  background: linear-gradient(180deg, #ffffff 0%, #d9dbe2 45%, #9fa3b0 100%);
  -webkit-mask: var(--icon) center / contain no-repeat;
          mask: var(--icon) center / contain no-repeat;
  filter: drop-shadow(0 1px 0 rgba(255,255,255,.35)) drop-shadow(0 3px 6px rgba(0,0,0,.55));
}

.ring-btn:hover  { --bloom: .85; animation-duration: 3s; }
.ring-btn:active { transform: scale(.96); }
.ring-btn:focus-visible { --bloom: 1; animation-duration: 2s; outline: 2px solid rgba(255,255,255,.8); outline-offset: 4px; }

@keyframes ring-orbit { to { --ring-angle: 360deg; } }

@media (prefers-reduced-motion: reduce) {
  .ring-btn { animation: none; }
}
```

### Adapting the ring to the background
- On **dark** backgrounds: bloom `screen` blend at 0.55 (as in the reference).
- On **light** backgrounds: `screen` disappears on white, so switch to `mix-blend-mode: normal` with bloom opacity 0.35 and add a darker disc (`rgba(14,14,18,.96)` stays) so the ring still pops.

```css
[data-tone="light"] .ring-btn__bloom { mix-blend-mode: normal; --bloom: .35; }
```

### Ring inside a glass pill (nav item, as in image 1)
```css
.nav-pill { display:flex; align-items:center; gap:14px; padding:6px 22px 6px 6px; }
.nav-pill .label { font: 600 28px/1 "Inter", system-ui, sans-serif; letter-spacing:-.02em; }
```
Use two concentric outer rims on the pill (a second `box-shadow: 0 0 0 6px rgba(255,255,255,.04)`) to recreate the layered border seen in the reference.

---

# PART 6 — TONE DETECTION (`tone.js`)

```js
// Adaptive tone engine: sets data-tone on every .glass / .ring-btn based on what's behind it.
const TONES = [
  { name: "dark",  max: 0.28 },
  { name: "mid",   max: 0.58 },
  { name: "light", max: 1.01 },
];

const cv  = document.createElement("canvas");
cv.width = cv.height = 16;
const ctx = cv.getContext("2d", { willReadFrequently: true });

const lum = ({ r, g, b }) => {
  const f = (c) => { c /= 255; return c <= .03928 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; };
  return .2126 * f(r) + .7152 * f(g) + .0722 * f(b);
};

function sampleUnder(el, src) {
  // src = <img> | <video> | <canvas> that is the visible background (same-origin or CORS-enabled)
  const r  = el.getBoundingClientRect();
  const s  = src.getBoundingClientRect();
  const nw = src.videoWidth || src.naturalWidth || src.width;
  const nh = src.videoHeight || src.naturalHeight || src.height;
  if (!nw || !nh) return null;

  // object-fit: cover mapping
  const scale = Math.max(s.width / nw, s.height / nh);
  const ox = (s.width  - nw * scale) / 2;
  const oy = (s.height - nh * scale) / 2;
  const sx = (r.left - s.left - ox) / scale, sy = (r.top - s.top - oy) / scale;
  const sw = r.width / scale,               sh = r.height / scale;

  try {
    ctx.drawImage(src, Math.max(0, sx), Math.max(0, sy), Math.max(1, sw), Math.max(1, sh), 0, 0, 16, 16);
    const d = ctx.getImageData(0, 0, 16, 16).data;
    let L = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) { L += lum({ r: d[i], g: d[i+1], b: d[i+2] }); n++; }
    return L / n;
  } catch { return null; } // tainted canvas (no CORS)
}

function toneFor(el, bg) {
  let L = bg ? sampleUnder(el, bg) : null;
  if (L == null) {
    const hint = el.closest("[data-tone-hint]")?.dataset.toneHint;   // fallback (b)
    return hint || "mid";                                           // fallback (c)
  }
  return TONES.find(t => L < t.max).name;
}

export function initAdaptiveGlass({ bg = null, selector = ".glass, .ring-btn" } = {}) {
  const els = [...document.querySelectorAll(selector)];
  let raf = 0;
  const run = () => {
    raf = 0;
    for (const el of els) {
      const t = toneFor(el, bg);
      if (el.dataset.tone !== t) el.dataset.tone = t;   // CSS transitions handle the smoothing
    }
  };
  const queue = () => { if (!raf) raf = requestAnimationFrame(run); };

  addEventListener("scroll", queue, { passive: true });
  addEventListener("resize", queue);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", queue);
  if (bg instanceof HTMLVideoElement) setInterval(queue, 500);
  queue();
}
```

**Usage**
```html
<img id="bg" src="/bg.jpg" crossorigin="anonymous" style="position:fixed;inset:0;width:100%;height:100%;object-fit:cover">
<script type="module">
  import { initAdaptiveGlass } from "./tone.js";
  initAdaptiveGlass({ bg: document.getElementById("bg") });
</script>
```

For pure-CSS backgrounds (gradients) where canvas sampling isn't possible, tag the section: `<section data-tone-hint="vivid">`.

**Anti-flicker rule:** add hysteresis — only change tone if luminance crosses a threshold by more than 0.04, otherwise glass can flutter at a boundary.

---

# PART 7 — QA CHECKLIST (run before shipping)

**Look**
- [ ] Rim highlight is visible but never thicker than 1px
- [ ] Glass shows the background's color (not gray) on vivid backgrounds
- [ ] Ring has a dark gap and one bright hotspot (not a uniform rainbow)
- [ ] Icons look metallic, with a subtle top highlight and soft shadow

**Adaptivity** — test the same component over all of these:
- [ ] Dark photo • [ ] Bright photo • [ ] Vivid gradient • [ ] Flat white • [ ] Flat black • [ ] Split light/dark
- [ ] Text contrast >= 4.5:1 on every one (check with devtools)
- [ ] Tone transition is smooth, no snapping or flicker

**Smoothness**
- [ ] 60fps while scrolling over video background (Performance tab)
- [ ] Only transform/opacity/@property animate
- [ ] <= 6 simultaneous backdrop-filter layers

**Accessibility**
- [ ] `prefers-reduced-motion`, `prefers-reduced-transparency`, `prefers-contrast`, `forced-colors` all handled
- [ ] Icon-only buttons have aria-labels; focus ring clearly visible
- [ ] Hit targets >= 44px

---

# PART 8 — QUICK TROUBLESHOOTING

| Symptom | Cause | Fix |
|---|---|---|
| Glass looks flat gray | Missing `saturate()` | Keep `saturate(1.6-2.0)` in backdrop filter |
| Text hard to read on light bg | Scrim too weak | Raise `--glass-scrim` alpha (light tone) before touching text color |
| Ring looks like a cheap rainbow border | No dark gap, too many stops | Keep 60% of the ring dark, one hotspot |
| Bloom invisible on white page | `screen` blend vanishes on light | Use the light-tone override (normal blend, 0.35) |
| Jank when scrolling | Too many blur layers / animating blur | Merge into one container; never animate blur radius |
| Edge highlight looks thick/ugly | Border + shadow both used | Use only the masked gradient edge (`::after`) |
| Tone flickers at boundary | No hysteresis | Add a 0.04 luminance dead-zone |
| Safari ignores glass | Missing prefix | Add `-webkit-backdrop-filter` |

---

*Core rule to remember: **the backdrop is the material, the scrim is the guarantee, the rim is the identity.***
