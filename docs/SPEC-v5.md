# Sakhi Island v5 — Reference Teardown · Dynamic Features · Mini Music · Wave Timeline · Gradient Anatomy

> **How this fits with v4:** this file **overrides** `docs/SPEC.md` (v4) wherever they conflict: Home layout, nav row, Music, gradients. Save it as `docs/SPEC-v5.md` and add one line to `AGENTS.md`: *"docs/SPEC-v5.md overrides docs/SPEC.md on any conflict."* Everything else in v4 (file drop, OCR, 12 actions, IPC, phases 0-6, 8) stays.
> Measurements below are **estimates from low-resolution screenshots**. They are ratios, so scale them to our pixel sizes.

---

# 1. TEARDOWN — what the three references actually do

## Image 1 — "Home" dashboard island (wide, landscape)

| Element | What it does | Estimated spec |
|---|---|---|
| Shell | Pure black, very round corners, sits on any wallpaper without bleeding. Aspect ≈ **2.2 : 1** | radius ≈ 5% of width |
| Header | Left: `SUN 01 NOV / 5°` (date **and** weather temp in one string). Right: `9:41 AM` + `•••` menu. All **monospace caps**, small, dim | 11px, weight 600, tracking .08em |
| Card strip | **3 cards in one continuous strip**, tiny gaps. Width ratio ≈ **1 : 2.8 : 1**. Outer corners very round, inner joints tighter | outer radius ≈ 24, inner ≈ 12, gap ≈ 6 |
| Card 1 "CLAUDE" | Dark brown at top **fading to bright orange at the bottom**. Mono label top-left, big `0` + "jobs today" bottom-left | label 11px mono, number 34/700 |
| Card 2 (hero) | **Full-bleed album art** (red sky + pale sun) acts as the card background; a dark scrim rises from the bottom so the white title stays readable. Huge heavy title `Golden Hour`, small artist below, **white circular pause button** bottom-right | title 40/800 tight tracking (-0.03em); button 40px |
| Card 3 "FOCUS" | Dark indigo top **fading to violet-blue bottom**. `25:00` in mono, "Ready", small white circular play button | time 30/600 mono |
| Dock row | **Left:** 4 pinned app launchers (YouTube, an AI app, Steam, Netflix) in their own colours. **Then** the active pill `⌂ HOME` (grey pill, mono caps). **Then** ~10 thin monochrome icons: brightness, music, mirror/screen, clock, phone, tray, clipboard, notes, windows, mail. **Far right:** speaker | row height ≈ 44, icons 18-20px, stroke ≈ 1.75 |
| Page background | The wallpaper is purple; the island stays black, so the colour of the cards is the only colour | |

**Why it feels perfect:** one accent colour per card, everything else is monochrome; the black silhouette never changes; all labels share one mono font; the hero card uses the *content itself* (the cover) as the visual.

## Image 2 — Music, expanded with lyrics (tabbed)

| Element | What it does |
|---|---|
| Top tab strip | Active tab is a **grey pill with label** (`Music`), the others are bare icons: calendar, inbox, list, timer, wand, widgets. Right side: mic icon, gear, `Wed 4 Nov  09:11` |
| Art | ~16% of island width, radius ≈ 16, soft sunset gradient |
| Text column | Title (bold), artist (dim), `● Spotify` (source dot + name) |
| Progress | Thin line, **fill colour is taken from the artwork (peach)**, times `1:04` left and `-2:17` right, small dim |
| Controls | prev / **white circle pause** / next, centred under the progress |
| Lyrics column | Right 40%: previous 2 lines **dim**, current 2 lines **bold white 17-18px**, next 2 lines **dim**. Fades at top/bottom |
| Bottom | Search field `Search YouTube Music` |
| Colour | Black body; only a faint coloured reflection at the outer edge |

## Image 3 — Mini player (the one you want as default)

| Element | What it does |
|---|---|
| Size | Very small: ≈ **46% of the width of the screen area shown**, aspect ≈ 2.7 : 1, black, notch dot at top-centre |
| Row 1 | Small rounded art (app-icon style) + title (marquee when long) + dim subtitle; tiny waveform icon top-right |
| Row 2 | Thin progress with tiny times at both ends (`00:05` / `-03:08`) |
| Row 3 | rewind · **pause (largest)** · forward evenly spaced; output/AirPlay icon bottom-right |

---

# 2. DECISIONS FOR SAKHI

1. **Mini player is the default music UI** (image 3 layout), with **lyrics above a wave timeline**. The big image-2 layout exists only as an optional "Lyrics view" you enter by clicking the art.
2. **Home becomes a wide dashboard** (image 1): 3-card strip + launcher/nav row. The centre card is chosen **dynamically** (music, meeting, agent job, focus…).
3. **Wave timeline** is one reusable component used everywhere there is a timeline (music, focus, recording, downloads, OCR progress).
4. **Gradient colour comes from the song artwork** (Spotify, Apple Music, YouTube Music, anything with art). Spotify also gets its green source dot and a green fallback gradient when no art is available.
5. **Everything is dynamic:** cards re-rank themselves, numbers roll, art morphs between sizes, peeks appear for events and leave by themselves.
6. The mascot stays at the exact centre of the idle pill and the Sakhi page (from v4).

---

# 3. LAYOUTS (exact sizes; use these numbers)

## 3.1 Size table (replaces v4 B2 for these pages)

| page | w x h | radius | notes |
|---|---|---|---|
| idle | 196 x 36 | 18 | mascot centre; if music: tiny art left, eq bars right |
| compact | 340 x 48 | 24 | live activity (unchanged) |
| **mini-music** | **400 x 156** (no lyrics: 400 x 138) | 28 | image-3 layout + lyric row + wave timeline |
| **home** | **700 x 316** | 38 | image-1 dashboard |
| lyrics-view (optional) | 520 x 236 | 32 | image-2 layout, entered from mini-music |
| sakhi, drop, clipboard, focus, tray, quick | v4 sizes | | unchanged |

Electron window stays big enough: 760 x 520.

## 3.2 HOME 700 x 316

```
y0    HEADER 34   "SUN 14 NOV / 24°"  (mono caps, left)                    "9:41 AM  •••" (right)
y40   CARD STRIP h210, padding-inline 14, gap 6, columns: 1fr 2.8fr 1fr
      ┌──────────┐┌──────────────────────────────────┐┌──────────┐
      │ AGENTS   ││ (hero: album art full-bleed)     ││ FOCUS    │
      │          ││                                  ││          │
      │          ││ Golden Hour              ( ⏸ )   ││ 25:00    │
      │ 0        ││ Nova Lane                        ││ Ready (▶)│
      │ jobs today│└──────────────────────────────────┘│          │
      └──────────┘                                     └──────────┘
y258  DOCK ROW h44:  [app][app][app][app] | ⌂ HOME  ✿  ♪  ☀  ▭  ◷  ☎  ⬓  ⎘  ✎ ......... 🔊
y302  bottom padding 14   -> 316
```
- Cards: outer corners 24px, inner corners 12px (the strip reads as one object). Card = `grid-template-columns: 1fr 2.8fr 1fr`.
- Small cards: mono label top-left (11px caps), big number/time bottom-left, small action bottom-right.
- **Card gradients (bottom-heavy, like the reference):**
  `background: linear-gradient(180deg in oklab, color-mix(in oklab, var(--hue) 10%, #000) 0%, color-mix(in oklab, var(--hue) 78%, #1a1a1a) 100%)`
  Agents hue `#ff8a4c`, Focus hue `#6d5df0`. Add inset 1px hairline `rgba(255,255,255,.08)`.
- **Hero card:** artwork as `background-size: cover`, then a bottom scrim (eased gradient, see 5.3) so text is readable. Title 40/800, letter-spacing -0.03em; artist 15/600 at 65%; **white 40px circle** play/pause button bottom-right with a spring press.
- Hero with no music: it shows the next-best card (see 7.2), never an empty "connect" tile unless nothing else qualifies.

## 3.3 DOCK ROW (bottom of Home and of every full page)

| part | spec |
|---|---|
| Launchers (left) | up to 5 user-pinned apps, 30px icons radius 8 (real exe icon via `app.getFileIcon`), gap 8. Hover: lift 3px + scale 1.12 (spring). Running app = 4px dot under it. Last slot = `+` ghost tile (adds an app). Click launches, or focuses if already running |
| Divider | 1px x 20px, margin 0 12px |
| Active pill | 34px high, radius 999, fill `rgba(255,255,255,.10)`, hairline `rgba(255,255,255,.12)`. Icon + **mono caps label** (`HOME`, 11px, 700, tracking .1em). Label reveals with `grid-template-columns: 0fr -> 1fr` |
| Icons | 34px hit area, 20px glyph, Lucide stroke 1.75, colour `--fg-2`. **Monochrome only**; accent colour is never used on nav icons |
| Order | Home · Sakhi (✿) · Music · Display · Mirror · Focus · Mobile · Tray · Clipboard · Notes |
| Right end | Volume icon (click = HUD slider, scroll over it = change volume) |

Width budget (content 672): launchers 144 + divider 25 + pill ~90 + 9 icons ~330 + volume 34 = ~623 ✓. If the window is narrower, hide launchers first, then Notes, then Mobile.

## 3.4 MINI MUSIC 400 x 156 (stacked = image 3, default)

```
pad 12
┌────────────────────────────────────────────────────┐ radius 28
│ [art 40]  Winterlight – The Cannonball…       ▂▅▃   │ row1 h40: art r10 + source dot badge (12px, bottom-right of art)
│           The Cannonball Band                      │         title 13/600 (marquee if long), artist 11.5/500 at 60%
│ Over the grey, we drifted out…                      │ row2 h18: CURRENT LYRIC 13/600 white, one line, crossfades
│ ∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿   │ row3 h18: WAVE RIBBON (gradient, animated)
│ 0:05 ━━━━━━●──────────────────────────────── -3:08 │ row4 h12: seek track + mono times 10px
│          ⏮         ( ⏸ 36 white )        ⏭     ⎋  │ row5 h32: controls centred; output chip right (⎋ = "This PC")
└────────────────────────────────────────────────────┘ pad 10
```
- **Alt layout `mini.layout = "inline"`** (400 x 128): controls move to the right end of row 1, rows 2-4 unchanged.
- No lyrics available: row 2 collapses and the shell morphs to 138 high (spring). Never show "lyrics not found".
- Hover over art = shows expand chevron; click art = open Lyrics view (3.5). Click title = open the music app.
- Source badge: Spotify green dot `#1DB954`, Apple Music `#FA2D48`, YouTube Music `#FF0033`, other = the app's icon.

## 3.5 LYRICS VIEW 520 x 236 (optional, image-2 layout)

```
┌ tabs: [♫ Music] ▭ ⬓ ☰ ◷ ✦ ▦                     🎙 ⚙  Wed 4 Nov  09:11 ┐
│ [art 84]  Paper Boats                 │   Watched it find the current,   (dim 40%)
│           The Lanterns                │   watched it go                  (dim 40%)
│           ● Spotify                   │   **Paper boats, carry what**    (bold white 17/700)
│ ∿∿∿∿∿∿∿∿∿∿∿∿∿∿ (wave ribbon)         │   **I couldn't say**
│ 1:04 ━━●────────── -2:17              │   Over the grey and out          (dim 40%)
│      ⏮    ( ⏸ )    ⏭                 │   across the bay                 (dim 40%)
│ 🔍 Search in Spotify…                 │   (lyric column masked top+bottom)
└──────────────────────────────────────────────────────────────────────────┘
```
Entering it: **art FLIPs from 40 -> 84px**, the lyric row becomes the right column, the wave persists. Search opens `spotify:search:<q>` (Spotify) or `https://music.youtube.com/search?q=<q>` (YT Music).

## 3.6 Typography (bundle fonts locally)

```css
:root {
  --font-mono: "Geist Mono", "JetBrains Mono", ui-monospace, monospace;   /* labels, header, times, HOME pill */
  --font-display: "Inter Tight", "Inter", "Segoe UI Variable Display", system-ui, sans-serif; /* titles, numbers */
}
.lbl-mono { font: 600 11px/1 var(--font-mono); letter-spacing: .08em; text-transform: uppercase; color: rgba(255,255,255,.6); }
.title-hero { font: 800 40px/1 var(--font-display); letter-spacing: -.03em; }
```

---

# 4. FEATURES — best set, and exactly where each lives

| # | Feature | Where it lives | Dynamic behaviour |
|---|---|---|---|
| 1 | **Now playing** (any player) | Hero card · Mini player · idle pill (tiny art + bars) | Track change -> 3s peek of the mini player |
| 2 | **Synced lyrics** | Mini player row 2 · Lyrics view | Line crossfades with 150ms anticipation |
| 3 | **Next meeting + Join** | Home card (small slot) · peek | <=15 min -> promoted to hero; at T-1 min peek with [Join] chip |
| 4 | **Focus timer** | Home card · Focus page · compact | Running -> promoted; end -> peek + chime + ring completes |
| 5 | **Agent jobs** (Claude Code etc.) | Home card "AGENTS" · compact "Reading" | Live Activities API (v3 Part 7); number rolls |
| 6 | **Weather + date** | Header `SUN 14 NOV / 24°` | Open-Meteo every 30 min |
| 7 | **Quick controls** (volume, brightness, night light, DND) | Display page · Volume icon | Hardware key / scroll -> HUD peek with wave slider |
| 8 | **Clipboard** | Clipboard page · peek on copy | URL / OTP / code detected -> chip with [Open] [Copy again] [Save] |
| 9 | **Tray / file drop** | Tray page · drop zone | Drag file -> drop zone -> actions (v4 B6) |
| 10 | **Sakhi ask bar + 12 actions** | Sakhi page | Intent router first, AI second |
| 11 | **Mic/camera in use** indicator | Idle pill (green/orange dot left) | Reads Windows privacy consent registry (`CapabilityAccessManager\ConsentStore`) |
| 12 | **Battery / system health** | Home small card when low · drawer | <=20% unplugged -> warning peek |
| 13 | **App launchers** | Dock row left | Running dots, hover lift |
| 14 | **Mirror** (camera preview) | Mirror page · round button | Mirrored `getUserMedia`; closes when island collapses |
| 15 | **Mobile link** (Sakhi Mobile) | Mobile page · peek | Phone battery, notifications, "find phone" |
| 16 | **Notes** | Notes page | Type -> autosave; `Ctrl+Enter` sends to Tray |
| 17 | **Downloads / recording / watch** | Compact live activity | Priority queue (7.1) |
| 18 | **Screenshot / record / read screen** | Sakhi icons + hotkeys | v4 B5 |

---

# 5. GRADIENT ANATOMY (how the colour fades, layer by layer)

## 5.1 The rule that makes it look professional
**The gradient never touches the shell silhouette.** It fades to pure `#000` at the top edge, the corners and a 1px outer rim, so the island always reads as a black object on any wallpaper (exactly like the references).

## 5.2 Layers (bottom -> top) inside `.shell`

| # | Layer | Recipe | Notes |
|---|---|---|---|
| L0 | Base | `#000` | Always |
| L1 | **Wash** (eased) | transparent 0-18%, then `--g-low` alpha ramps with a smoothstep curve to 100% at the bottom | Eased stops stop the "muddy band" look |
| L2 | **Glow** | `radial-gradient(70% 90% at var(--glow-x,20%) 112%, --g-glow @55% -> transparent 70%)`, `mix-blend-mode: screen`, opacity .8 | `--glow-x` = side where the art is (left in mini, centre in hero) |
| L3 | **Light leak** | `radial-gradient(40% 50% at 100% 0%, --g-low @28% -> transparent 70%)`, opacity .5 | Gives the faint coloured edge seen in image 2 |
| L4 | **Grain** | static SVG feTurbulence tile, opacity .04, `mix-blend-mode: soft-light` | Removes banding. Never animate it |
| L5 | **Edge fade** | `box-shadow: inset 0 0 36px 6px #000` + hairline `inset 0 0 0 1px rgba(255,255,255,.08)` | Keeps the silhouette crisp |

```css
/* smoothstep alphas at t = 0, 1/8 ... 1  ->  0, .043, .156, .316, .5, .684, .844, .957, 1   (positions mapped 18% -> 100%) */
.aura .wash { position:absolute; inset:0; background: linear-gradient(180deg in oklab,
  transparent 0%, transparent 18%,
  color-mix(in oklab, var(--g-low)  4.3%, transparent) 28.3%,
  color-mix(in oklab, var(--g-low) 15.6%, transparent) 38.5%,
  color-mix(in oklab, var(--g-low) 31.6%, transparent) 48.8%,
  color-mix(in oklab, var(--g-low) 50%,   transparent) 59%,
  color-mix(in oklab, var(--g-low) 68.4%, transparent) 69.3%,
  color-mix(in oklab, var(--g-low) 84.4%, transparent) 79.5%,
  color-mix(in oklab, var(--g-low) 95.7%, transparent) 89.8%,
  var(--g-low) 100%); }
.aura .glow  { position:absolute; inset:0; mix-blend-mode:screen; opacity:.8;
  background: radial-gradient(70% 90% at var(--glow-x,20%) 112%, color-mix(in oklab, var(--g-glow) 55%, transparent), transparent 70%); }
.aura .leak  { position:absolute; inset:0; opacity:.5;
  background: radial-gradient(40% 50% at 100% 0%, color-mix(in oklab, var(--g-low) 28%, transparent), transparent 70%); }
.aura .grain { position:absolute; inset:0; opacity:.04; mix-blend-mode:soft-light; background-image:url("/img/grain.svg"); }
.aura .edge  { position:absolute; inset:0; border-radius:inherit; box-shadow: inset 0 0 36px 6px #000, inset 0 0 0 1px rgba(255,255,255,.08); }
```
Helper (for the hero scrim and any other eased gradient):
```js
const smooth = t => t * t * (3 - 2 * t);
export function eased(color, dir = "180deg", n = 8, max = 1) {
  const s = Array.from({ length: n + 1 }, (_, i) => { const t = i / n;
    return `color-mix(in oklab, ${color} ${(smooth(t) * max * 100).toFixed(1)}%, transparent) ${(t * 100).toFixed(1)}%`; });
  return `linear-gradient(${dir} in oklab, ${s.join(",")})`;
}
// hero scrim: eased("#000", "0deg", 8, .85)  -> black rising from the bottom of the hero card
```

## 5.3 Intensity per state (so it fades in and out smoothly)

| State | `--aura` (opacity) | Behaviour |
|---|---|---|
| idle | 0 | Pure black |
| mini-music | .75 | Fades in 600ms after the artwork is decoded |
| lyrics-view | 1 | Full wash |
| home | 0 on the shell, hero card carries its own art | Cards have their own gradients |
| paused | .8 and saturation -20% | "Sleeps" over 800ms |
| stopped | 0 | Fades out over 1200ms |

**Song change:** two stacked aura layers (A/B). Decode new art -> write tokens to the hidden layer -> crossfade 900ms -> swap roles. Also tint the dock-row active dot and the wave with the new accent.

## 5.4 Palette roles (extends v3 Part 4 `paletteFromBitmap`)

| Token | Role | Rule |
|---|---|---|
| `--g-low` | background wash (dark, saturated) | L .34-.42, C .12-.20 from the dominant hue; darken until white text contrast >= 4.8 |
| `--g-glow` | secondary highlight | second hue >= 40deg away, else dominant +28deg; L .56, C .17 |
| `--accent` | **wave, progress, dots** | the **lightest vivid cluster** of the art (L .62-.85, C >= .08); this is why image 2's progress is peach, not the dark dominant red. Fallback: white |
| `--g-mid` | card gradient mid-tone | `color-mix(var(--g-low) 60%, #000)` |

Special cases: yellow/lime art -> force L .34, C .13 (avoids mustard); pastel art -> raise C to .12 on `--g-low`; greyscale art -> brand gradient; no art -> source fallback.

## 5.5 Source skins

| Source (GSMTC `SourceAppUserModelId` contains) | Badge | Fallback gradient (only when art is missing) |
|---|---|---|
| `Spotify` | green dot `#1DB954` + "Spotify" | low `#0f5c2e`, glow `#1ed760` |
| `AppleMusic` / `iTunes` | tile `#FA2D48` | low `#7a1224`, glow `#ff5a76` |
| `chrome` / `msedge` with title ending "YouTube Music" | `#FF0033` | low `#6b0a1a`, glow `#ff3355` |
| anything else | the app's icon | brand gradient |

The gradient itself always comes from the **album art** for every source; skins only add the badge and the no-art fallback.

---

# 6. WAVE TIMELINE (reusable for ANY timeline)

One component, `src/shared/wave-timeline.js` + `.css`. Used by: Mini music, Lyrics view, Focus timer, Recording, Downloads, Read-screen progress, volume HUD.

**Parts:** (1) **Wave ribbon**: two smooth gradient-filled waves, 22px tall, sitting directly above (2) the **seek track** (3px line with gradient fill + thumb) and (3) the time labels.
**Behaviour:** playing -> waves flow and rise to full amplitude; paused -> amplitude eases down to ~18% and dims; buffering -> slow pulse. The **played part** of the ribbon is full brightness, the rest is 28%. Optional: audio-reactive amplitude (system loopback + `AnalyserNode`, off by default).
**Option:** `waveStyle: "ribbon"` (default) or `"squiggle"` (the progress line itself is a thin wavy gradient line).

```html
<div class="wt" data-playing="true" style="--p:0.31">
  <div class="wt-ribbon" aria-hidden="true">
    <div class="wave w1"><svg></svg></div>
    <div class="wave w2"><svg></svg></div>
  </div>
  <div class="wt-row">
    <time class="t0">0:05</time>
    <div class="wt-track" role="slider" tabindex="0" aria-label="Seek"><i class="wt-fill"></i><b class="wt-thumb"></b></div>
    <time class="t1">-3:08</time>
  </div>
</div>
```
```css
.wt { --amp: 1; --p: 0; display: grid; gap: 2px; }
.wt[data-playing="false"] { --amp: .18; }
.wt[data-playing="buffering"] .wave { animation: buf 1.2s ease-in-out infinite alternate; }
@keyframes buf { to { opacity: .45; } }

.wt-ribbon { position: relative; height: 22px; overflow: hidden;
  -webkit-mask-image: linear-gradient(90deg, #000 calc(var(--p) * 100%), rgba(0,0,0,.28) calc(var(--p) * 100%));
          mask-image: linear-gradient(90deg, #000 calc(var(--p) * 100%), rgba(0,0,0,.28) calc(var(--p) * 100%)); }
.wave { position: absolute; inset: 0; transform-origin: bottom; transform: scaleY(var(--amp));
  transition: transform 600ms var(--sp-soft), opacity 400ms ease; }
.wave svg { display: block; height: 100%; animation: slide var(--dur) linear infinite; will-change: transform; }
.w1 { --dur: 5.5s; } .w2 { --dur: 8.5s; opacity: .5; }
.wt[data-playing="false"] .wave svg { animation-play-state: paused; }
@keyframes slide { to { transform: translateX(calc(var(--wl) * -1)); } }

.wt-row { display: grid; grid-template-columns: auto 1fr auto; gap: 8px; align-items: center;
  font: 500 10px/1 var(--font-mono); color: rgba(255,255,255,.55); font-variant-numeric: tabular-nums; }
.wt-track { position: relative; height: 3px; border-radius: 2px; background: rgba(255,255,255,.2); cursor: pointer; }
.wt-track::before { content: ""; position: absolute; inset: -10px 0; }            /* big hit area */
.wt-fill { position: absolute; inset: 0; border-radius: inherit; transform-origin: left; transform: scaleX(var(--p));
  background: linear-gradient(90deg, var(--accent), var(--g-glow)); }
.wt-thumb { position: absolute; top: 50%; left: calc(var(--p) * 100%); width: 10px; height: 10px; border-radius: 50%;
  background: #fff; box-shadow: 0 0 0 3px color-mix(in oklab, var(--accent) 50%, transparent);
  transform: translate(-50%, -50%) scale(var(--ts, .85)); transition: transform var(--sp-press-d) var(--sp-press); }
.wt-track:hover { --ts: 1.1; } .wt.dragging .wt-thumb { --ts: 1.35; }
@media (prefers-reduced-motion: reduce) { .wave svg { animation: none; } }
```
```js
// wave-timeline.js
const fmt = s => { s = Math.max(0, Math.round(s)); return `${(s / 60) | 0}:${String(s % 60).padStart(2, "0")}`; };

function wavePath(w, h, amp, wl, phase = 0) {                       // closed area under a sine, periodic in wl
  const mid = h * 0.55; let d = `M0 ${h} L0 ${mid}`;
  for (let x = 0; x <= w; x += 3) d += ` L${x} ${(mid - Math.sin((x / wl) * Math.PI * 2 + phase) * amp).toFixed(2)}`;
  return d + ` L${w} ${h} Z`;
}
export class WaveTimeline {
  constructor(el, { onSeek, wl1 = 46, wl2 = 70 } = {}) {
    Object.assign(this, { el, onSeek, s: { pos: 0, dur: 0, playing: false, rate: 1, t0: 0 }, sec: -1, drag: false });
    this.t0 = el.querySelector(".t0"); this.t1 = el.querySelector(".t1");
    this.track = el.querySelector(".wt-track");
    this.waves = [[".w1 svg", wl1, 5, 0], [".w2 svg", wl2, 4, 1.6]];
    this.build(); new ResizeObserver(() => this.build()).observe(el);
    this.track.addEventListener("pointerdown", e => this.down(e));
  }
  build() {                                                          // runs on resize only, never per frame
    const W = this.el.clientWidth || 300;
    for (const [sel, wl, amp, ph] of this.waves) {
      const svg = this.el.querySelector(sel), w = W + wl * 2;
      svg.setAttribute("viewBox", `0 0 ${w} 22`); svg.setAttribute("width", w); svg.setAttribute("height", 22);
      svg.parentElement.style.setProperty("--wl", wl + "px"); svg.style.setProperty("--wl", wl + "px");
      svg.innerHTML = `<defs><linearGradient id="g${sel.length}${wl}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="var(--accent)" stop-opacity=".95"/><stop offset=".6" stop-color="var(--g-glow)" stop-opacity=".35"/>
        <stop offset="1" stop-color="var(--g-glow)" stop-opacity="0"/></linearGradient></defs>
        <path d="${wavePath(w, 22, amp, wl, ph)}" fill="url(#g${sel.length}${wl})"/>`;
    }
  }
  set({ pos, dur, playing, rate = 1 }) {                             // call on every media event
    this.s = { pos, dur, playing, rate, t0: performance.now() };
    this.el.dataset.playing = String(playing); this.loop();
  }
  loop() {
    cancelAnimationFrame(this.raf);
    const f = now => {
      const s = this.s, p = s.playing ? Math.min(s.dur, s.pos + ((now - s.t0) / 1000) * s.rate) : s.pos;
      if (!this.drag) this.paint(p);
      if (s.playing && !document.hidden) this.raf = requestAnimationFrame(f);
    };
    f(performance.now());
  }
  paint(p) {
    const d = this.s.dur, f = d ? p / d : 0;
    this.el.style.setProperty("--p", f.toFixed(4));
    const sec = Math.floor(p);
    if (sec !== this.sec) { this.sec = sec; this.t0.textContent = fmt(p); this.t1.textContent = "-" + fmt(d - p); }  // text only when the second changes
  }
  down(e) {
    this.drag = true; this.el.classList.add("dragging"); this.track.setPointerCapture(e.pointerId);
    const r = this.track.getBoundingClientRect();
    const move = ev => { const f = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)); this.preview = f * this.s.dur; this.paint(this.preview); };
    const up = () => { this.track.removeEventListener("pointermove", move); this.track.removeEventListener("pointerup", up);
      this.drag = false; this.el.classList.remove("dragging"); this.onSeek?.(this.preview);
      this.s.pos = this.preview; this.s.t0 = performance.now(); this.loop(); };
    this.track.addEventListener("pointermove", move); this.track.addEventListener("pointerup", up); move(e);
  }
}
```
Use elsewhere: Focus timer = `set({pos: elapsed, dur: total, playing: running})`; Recording = `dur` unknown -> use `squiggle` with indeterminate; Download = progress only (no times).

---

# 7. DYNAMICS — how everything changes by itself

## 7.1 Peek queue (events that briefly show something, then leave)

| Event | Priority | Shows | TTL |
|---|---|---|---|
| Error / agent failed | 90 | compact red | 6s |
| Meeting in 1 min / incoming call | 85 | meeting card + [Join] | until dismissed |
| Timer finished | 70 | ring complete + chime | 5s |
| Battery <= 20% | 60 | warning compact | 5s |
| Track changed | 40 | mini player | 3s |
| Copied URL / OTP / code | 30 | clipboard chip | 4s |
| Volume / brightness key | 20 (replaces instantly) | HUD with wave slider | 1.5s |

Rules: one at a time; higher priority replaces lower; max one new peek per 600ms; TTL **pauses while hovered**; suppress everything except 85+ when Do-Not-Disturb or a fullscreen/D3D app is active; after TTL the island returns to the previous state with the same spring.
```js
const Q = []; let cur = null, timer = 0, hover = false;
export function peek(kind, data, { priority = 40, ttl = 4000 } = {}) {
  if (suppressed(priority)) return;
  Q.push({ kind, data, priority, ttl }); Q.sort((a, b) => b.priority - a.priority); pump();
}
function pump() {
  const n = Q[0]; if (!n || (cur && n.priority <= cur.priority)) return;
  Q.shift(); cur = n; render(n); clearTimeout(timer); timer = setTimeout(done, n.ttl);
}
function done() { if (hover) { timer = setTimeout(done, 1200); return; } cur = null; restorePreviousState(); pump(); }
```

## 7.2 Home card ranking (the strip re-arranges itself)

```js
const SCORE = {
  music:   s => s.music.playing ? 100 : s.music.session ? 55 : 0,
  meeting: s => s.meetingMin == null ? 0 : s.meetingMin <= 15 ? 95 : s.meetingMin <= 120 ? 45 : 0,
  focus:   s => s.focus.running ? 90 : 40,
  agents:  s => s.agents.running ? 88 : s.agents.today > 0 ? 50 : 30,
  battery: s => (!s.battery.charging && s.battery.pct <= 20) ? 85 : 8,
  weather: s => 25, clipboard: s => s.clipRecent ? 35 : 5, tray: s => s.trayCount ? 32 : 0,
};
// highest score -> centre hero. Next two -> left/right (pinned cards keep their slot).
// HYSTERESIS: only swap a slot if the challenger beats the current card by > 15 for > 3 seconds.
```
Swaps use FLIP: the strip columns spring to new widths (`grid-template-columns` animated with the shell spring), the outgoing content crossfades out in 140ms, the incoming rises in (translateY 8px -> 0, blur 4px -> 0, stagger 28ms).

## 7.3 Motion choreography (copy these behaviours)

| Thing | Behaviour |
|---|---|
| Open / close | Shell spring (260/26), content stagger 28ms, nav pill label reveal with `0fr -> 1fr` |
| Album art between sizes | **FLIP**: measure first/last rect, animate `transform` (hero 100% -> mini 40px -> lyrics 84px). Never re-render the image |
| Song change | Decode art first -> crossfade art (scale 1.04 -> 1, 500ms) + gradient tokens glide 900ms + title slides up and crossfades |
| Play <-> pause icon | Two icons stacked; swap with scale .6 <-> 1 + rotate 30deg, press spring |
| Numbers (`0` jobs, `25:00`, `-3:08`) | **Odometer roll**: each digit is a vertical strip, `translateY(-d * 1em)` with the soft spring |
| Lyric line | Old line exits up (-8px, blur 3px), new enters from below (+8px); starts 150ms **before** the timestamp |
| Wave | Amplitude eases 100% <-> 18% over 600ms on play/pause (never snaps) |
| Hover on dock icons | Lift 3px + scale 1.12 spring; neighbours do not move |
| Everything | Interruptible; reduced-motion = crossfades only |

```js
// FLIP helper (art, titles, cards)
export function flip(el, change) {
  const a = el.getBoundingClientRect(); change();
  const b = el.getBoundingClientRect();
  el.animate([{ transformOrigin: "top left", transform: `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${a.width / b.width}, ${a.height / b.height})` },
              { transformOrigin: "top left", transform: "none" }],
             { duration: SP.shell.duration, easing: SP.shell.easing });
}
// odometer digit column
const roll = (col, d) => col.style.transform = `translateY(${-d}em)`;   // col is a stack of 0..9, line-height 1em, overflow hidden parent
```

## 7.4 Lyrics engine (spec)

1. Source: LRCLIB `GET /api/get?artist_name&track_name&album_name&duration`; on 404 fall back to `/api/search?track_name&artist_name` and pick the entry whose duration is within 2s.
2. Cache by `artist|title|album|duration` in a local JSON/IndexedDB; keep a **per-track offset** (+/- 100ms buttons in the Lyrics view) saved with it.
3. `instrumental: true` -> show `Instrumental ♪` in the lyric row. Plain (unsynced) only -> hide the row.
4. Index by **binary search** on `pos + 0.15s`. Position comes from GSMTC + `WaveTimeline` extrapolation; resync when drift > 400ms.
5. Render only the current line in the mini player (one line, ellipsis); in Lyrics view render 3 above / 3 below with masks.
```js
export function createLyricRow(el) {
  let lines = [], idx = -1;
  const show = text => {
    const old = el.querySelector(".ly.on"), n = Object.assign(document.createElement("span"), { className: "ly", textContent: text });
    el.append(n);
    requestAnimationFrame(() => { n.classList.add("on"); if (old) { old.classList.remove("on"); old.classList.add("out"); setTimeout(() => old.remove(), 600); } });
  };
  return {
    set(l) { lines = l; idx = -1; el.hidden = !l.length; },
    tick(pos) {
      const t = pos + 0.15; let lo = 0, hi = lines.length - 1, k = -1;
      while (lo <= hi) { const m = (lo + hi) >> 1; if (lines[m].t <= t) { k = m; lo = m + 1; } else hi = m - 1; }
      if (k !== idx) { idx = k; show(k >= 0 ? lines[k].s || "♪" : ""); }
    },
  };
}
```
```css
.lyric { position: relative; height: 18px; overflow: hidden; }
.ly { position: absolute; inset: 0; font: 600 13px/18px var(--font-display); color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  opacity: 0; transform: translateY(8px); filter: blur(3px);
  transition: opacity 280ms ease, transform var(--sp-soft-d) var(--sp-soft), filter 280ms ease; }
.ly.on  { opacity: 1; transform: none; filter: none; }
.ly.out { opacity: 0; transform: translateY(-8px); filter: blur(3px); }
```

## 7.5 Spotify extras (optional "Connected" mode)
Without login, GSMTC already gives title / artist / art / position for the Spotify desktop app. Add a **Connect Spotify** button only for extras: high-res art, devices ("This PC" chip becomes a device picker), like button, search. Use OAuth **PKCE** with a loopback redirect (`http://127.0.0.1:<port>/callback`), scopes `user-read-playback-state user-modify-playback-state user-read-currently-playing user-library-modify`. Do **not** depend on Spotify's Audio Analysis / Audio Features endpoints (restricted for new apps); use the synthetic or loopback-driven wave instead.

---

# 8. ADD THESE LINES TO `AGENTS.md`

```md
## v5 rules
- docs/SPEC-v5.md overrides docs/SPEC.md on any conflict (Home, nav row, Music, gradients).
- Music UI is the MINI player (400x156) by default. The big Lyrics view only opens by clicking the art.
- Every timeline uses WaveTimeline (src/shared/wave-timeline.js). Do not write a second progress bar.
- Gradient = 5 layers (base, eased wash, glow, leak, grain) + edge fade. The gradient must fade to pure
  #000 at the top edge and corners. Use eased() stops and `in oklab`. Never a 2-stop linear-gradient.
- Nav icons are monochrome. Accent colour only on: wave, progress, dots, cards.
- Labels/header/times use the mono font; titles/numbers use the display font. Bundle both locally.
- All state changes go through go() / peek(). No ad-hoc timers.
```

---

# 9. PHASE PROMPTS (paste ONE at a time; each starts with "Read AGENTS.md, docs/SPEC.md and docs/SPEC-v5.md. Do only this phase.")

### PHASE 1B — Home v5 + dock row
### PHASE 7A — Mini player + Wave timeline + Lyrics
### PHASE 7B — Gradient anatomy + source skins
### PHASE 7C — Dynamic engine (peek queue + card ranking + choreography)
### PHASE 7D — Lyrics view (optional)

---

# 10. QA CHECKLIST (agent must tick all)

- [ ] Home matches Image 1: 3-card strip (1 : 2.8 : 1), bottom-heavy gradients, mono labels, launchers + pill + 9 icons + volume in one row
- [ ] Mini player matches Image 3 in size/feel (400x156), with lyric row + wave ribbon + seek track + times + controls
- [ ] Wave eases amplitude on pause; played part brighter; seeking works with pointer + keyboard (arrow keys)
- [ ] Lyric line is within ±200ms of the vocal; crossfade has no flicker; row collapses cleanly when no lyrics
- [ ] Gradient: fades to pure black at the top edge/corners, eased (no banding), crossfades between songs, accent = lightest vivid colour
- [ ] Spotify shows green source dot; art drives the gradient; no art -> Spotify-green fallback
- [ ] Peeks never stack; hover pauses TTL; DND and fullscreen suppress low-priority peeks
- [ ] Hero card re-ranks with hysteresis and FLIP (no flicker, no jumps)
- [ ] 60fps minimum; no layout reads in rAF; wave uses transform animations only
- [ ] Reduced motion works; keyboard reaches every control; nothing clipped at 100/125/150% DPI

---

# 11. ASSUMPTIONS (change if I guessed wrong)

1. **"Wave smooth gradient above the timeline"** = a gradient wave ribbon directly above a thin seek track, with lyrics above the ribbon. If you meant the progress line itself to be the wave, set `waveStyle: "squiggle"` (same component, the played part becomes a thin wavy gradient line).
2. **Mini player is the default**; the big lyrics layout only opens on demand.
3. Launcher apps are user-chosen (defaults empty, with a `+` tile); the reference showed YouTube / AI / Steam / Netflix as examples.
4. Icon meanings in the reference nav row are partly guessed from low-res pixels; the order in 3.3 is my best mapping to Sakhi features.
