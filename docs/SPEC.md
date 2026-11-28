# Sakhi Island & App Spec (v4)

## B1. Design tokens (`src/shared/tokens.css`)

```css
:root { color-scheme: dark light; }
[data-theme="dark"]  { color-scheme: dark; }
[data-theme="light"] { color-scheme: light; }

@property --g-low  { syntax: "<color>"; inherits: true; initial-value: #5a2a8a; }
@property --g-mid  { syntax: "<color>"; inherits: true; initial-value: #1d1030; }
@property --g-glow { syntax: "<color>"; inherits: true; initial-value: #5ac8fa; }
@property --accent { syntax: "<color>"; inherits: true; initial-value: #8ab4ff; }
@property --ring-angle { syntax: "<angle>"; inherits: false; initial-value: 0deg; }

:root {
  --font: "Inter", "Segoe UI Variable Display", system-ui, sans-serif;

  --ink:      light-dark(#f4f4f7, #000000);        /* ISLAND + APP BACKGROUND = PURE BLACK in dark */
  --ink-edge: light-dark(rgba(0,0,0,.08), rgba(255,255,255,.09));
  --ink-top:  light-dark(rgba(255,255,255,.95), rgba(255,255,255,.06));
  --shadow:   light-dark(rgba(30,30,60,.35), rgba(0,0,0,.9));

  --fg:   light-dark(#1c1c1e, #ffffff);
  --fg-2: light-dark(rgba(60,60,67,.66), rgba(235,235,245,.62));
  --fg-3: light-dark(rgba(60,60,67,.36), rgba(235,235,245,.32));
  --track:light-dark(rgba(0,0,0,.12), rgba(255,255,255,.14));

  /* simulated-glass controls */
  --g-fill:        light-dark(rgba(255,255,255,.72), rgba(255,255,255,.07));
  --g-fill-hover:  light-dark(#fff, rgba(255,255,255,.13));
  --g-fill-down:   light-dark(rgba(235,235,242,.9), rgba(255,255,255,.04));
  --g-sheen-top:   light-dark(rgba(255,255,255,.9), rgba(255,255,255,.13));
  --g-stroke:      light-dark(rgba(0,0,0,.075), rgba(255,255,255,.11));
  --g-hi:          light-dark(#fff, rgba(255,255,255,.22));
  --g-inner-shade: light-dark(rgba(60,60,100,.18), rgba(0,0,0,.55));
  --g-shadow:      light-dark(rgba(30,30,70,.22), rgba(0,0,0,.7));

  /* brand gradient (matches the Sakhi app ask-bar border) */
  --brand-1:#5ac8fa; --brand-2:#a78bfa; --brand-3:#ff7ab6;
  --brand: linear-gradient(90deg, var(--brand-1), var(--brand-2), var(--brand-3));

  /* card hues */
  --hue-agents:#ff8a4c; --hue-focus:#8b5cf6;
  --ok:#30d158; --warn:#ff9f0a; --danger:#ff453a;

  --sp-soft: ease; --sp-soft-d: 520ms; --sp-press: ease; --sp-press-d: 420ms;  /* set by spring.js */
}
```

## B2. Size table (FIXED. Use exactly these.)

| page | width x height | radius | notes |
|---|---|---|---|
| idle | 196 x 36 | 18 | mascot centered |
| dropzone | 300 x 64 | 32 | shown while a file is dragged over |
| compact | 340 x 48 | 24 | live activity |
| home | 560 x 240 | 36 | 3 cards |
| sakhi | 640 x 268 | 36 | + drawer height D when a result panel is open: 268 + D + 10 |
| drop | 560 x 264 | 36 | file card + action chips |
| music | 560 x 300 | 36 | |
| clipboard | 560 x 300 | 36 | |
| focus | 460 x 240 | 36 | |
| tray | 560 x 200 | 36 | |
| quick | 600 x 300 | 36 | volume / brightness / night light (Phase 9) |

Drawer heights D: `text`=180, `list`=220, `stats`=150, `watch`=170, `shot`=120.
Electron window = 760 x 520 (largest shell 640x(268+220+10)=498 plus padding), transparent, top-center.
Shell is horizontally centered in the window with `margin: 8px auto 0`.

## B3. Wireframes (follow these exactly)

All pages share: **header** (34px) at top, **nav** (44px) at the bottom, 14px bottom padding, 16px side padding.

**Header (34px):** `[page title left, optional]   • •  Sat 14 Nov 2026  9:46 AM   [⋯ right]`. The two dots are 5px circles (`--fg-3`). Date text 12px/600 `--fg-2`.

**Nav (44px):** 7 icon buttons 34px, gap 4px. Order: Home, Sakhi, Music, Clipboard, Focus, Tray, Quick. Far right: volume. The ACTIVE one becomes a pill (accent 22% fill + 1px accent 34% ring) and reveals its label with `grid-template-columns: 0fr -> 1fr`.

### IDLE (196x36) — mascot at the exact center
```
┌────────────────────────────────────┐
│ ◦◦ (mic/cam-in-use dots)   ✿   9:46 │   ✿ = Sakhi flower mascot 18px, perfectly centered
└────────────────────────────────────┘
```
Mascot states: `idle` breathes (scale 1 -> 1.06, 3.2s ease-in-out), `listening` pulses with a waveform ring, `thinking` rotates slowly (8s linear), `done` pops once.

### DROPZONE (300x64) — appears when a file is dragged near the top-center
```
┌──────────────────────────────────────────────┐
│  ╭ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ╮  │  dashed hairline, accent glow
│              ✿   Drop to read                │  mascot centered, 22px
│  ╰ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ╯  │
└──────────────────────────────────────────────┘
```

### HOME (560x240)
```
y0   header 34
y44  ┌────────────┐ ┌────────────┐ ┌────────────┐   3 cards, height 124, gap 12
     │ Agents   ◔ │ │ Music    ♫ │ │ Focus    ▶ │   grid: repeat(3, minmax(0,1fr)), padding-inline 16
     │            │ │            │ │            │   card radius 22
     │ 0          │ │ Spotify    │ │ 25:00      │   big text 34/700 bottom-left (name+sub stack)
     │ jobs today │ │ Connect…   │ │ Ready      │   sub 12/500 white 65%
     └────────────┘ └────────────┘ └────────────┘
y182 nav 44
y226 bottom padding 14   => total 240
```
Card gradient: `linear-gradient(160deg, #0b0b0d 0%, color-mix(in srgb, var(--hue) 55%, #000) 100%)`, inset 1px hairline `rgba(255,255,255,.08)`. Agents = `--hue-agents` (orange-brown), Music = `--g-low` (song colour, default purple), Focus = `--hue-focus`. Ring on Agents: 36px conic progress (white on 20% white). Round play button on Focus: 36px white circle, purple triangle.

### SAKHI (640x268) — the main assistant page. Mascot centered.
```
y0    header 34
y34   mascot block 52:   ✿ (40px, centered, soft brand glow)   + tiny status text under? NO (keep clean)
y92   ask bar 48:  [+] [ Ask AI or tell it what to do…        ] [🎤] [〰]      [✕ 48px circle, only while typing/listening]
y152  ICON DOCK 44 (12 icons, grouped):   see | capture | system | modes | app
y204  (drawer area; height D when open, else 0)
y210  nav 44
y254  bottom padding 14   => 268
```
**Icon dock:** 12 buttons, 38px, radius 14 (`corner-shape: squircle` if supported). Gaps: 8px inside a group, 16px between groups, with a 1px divider centered in the 16px gap. Total ≈ 576px, fits in 608px content width. If container < 600px: switch to a 6x2 grid.
Groups: **See** [Read screen, Watch the screen] | **Capture** [Screenshot, Record screen, Clipboard] | **System** [Laptop health, Show desktop, Play/pause, Lock PC] | **Modes** [Away mode, Security] | **App** [Open Sakhi].
Behaviours: hover = gaussian magnification (neighbours up to 1.32x, sigma 46px) with ONE floating label under the dock; press = scale .88 then spring release; success = icon morphs to a check for 1s; toggles show tinted glass + glow ring + status dot.
**Ask bar:** pill radius 24, 1.5px gradient border `var(--brand)` (slow 8s rotate on focus), glass fill, placeholder "Ask AI or tell it what to do…". `+` opens attach menu (File, Screenshot, Clipboard). Enter sends. Drag-drop on the bar also attaches.

### DROP (560x264) — shown after a file is dropped
```
y0   header 34
y44  ┌────────────────────────────────────────────────────┐   file card, height 72, radius 20
     │ [thumb 56]  report.pdf                        [✕]  │   name 15/600 (ellipsis, min-width:0)
     │             PDF • 1.2 MB • 12 pages • today 9:41   │   meta 12/500 --fg-2
     └────────────────────────────────────────────────────┘
y128 action chips (wrap, 36px tall, gap 8, max 2 rows) — chips depend on file type (see FILES table)
y180 result preview, height 52: first 2 lines of extracted text (fade-out mask) + [Copy] [Speak] [Open full ▸]
y244 hint line "Esc to close"  (NO nav on this page)   => total 264
```

### MUSIC (560x300)
Header title "Music **Player**" (accent word). Body: art 64px radius 16 + title/artist + 5 sound bars (accent) right; lyric block 62px (prev dim / **current 18px bold white** / next dim, masked top+bottom); progress `0:14 ──── -3:01` (3px, 6px on hover, click to seek); controls prev / pause / next centered (gap 28); output chip `This PC` bottom-right. Background: AURA (below). No music playing -> "Nothing playing" + Connect button.

### CLIPBOARD (560x300)
Search field (36px) -> list of up to 5 visible rows (36px each, scroll inside list only): `[icon] text-preview(ellipsis)   [pin] [copy]`. Pinned items first. Click row = copy back. Footer: "Clear all" ghost button + "Pause" toggle.

### FOCUS (460x240)
Big ring timer 120px (accent progress), `25:00` 34/700 centered, presets chips `15 · 25 · 50`, round Start/Pause button 44px. Gradient = purple card hue.

### TRAY (560x200)
Horizontal shelf of file chips (thumb 56 + name 11px). Drag a chip OUT to drop into any app (Electron `startDrag`). Empty state: mascot + "Drop files here".

### QUICK (600x300) — Phase 9
Tab strip (weather chip, mic/volume, display, wifi, settings) + Night light switch + per-monitor Brightness and Extra dim sliders (accent fill, glowing thumb, `55%` right-aligned).

### COMPACT live activity (340x48)
`[accent icon + label]   • •   [timer]`. Used by: Reading (OCR running), Recording (red dot + time + stop), Watching (eye + pulse), Timer, Music (art 28 + title + bars).

## B4. AURA (gradient colour shade) — island AND app

One shared module `src/shared/aura.js` (+ `aura.css`) drives both windows.

```css
.aura { position:absolute; inset:0; pointer-events:none; opacity:var(--aura, 0); transition: opacity 600ms ease;
  background:
    radial-gradient(90% 60% at 50% 118%, color-mix(in srgb, var(--g-glow) 55%, transparent) 0%, transparent 62%),
    linear-gradient(180deg, #000 0%, #000 16%, var(--g-mid) 62%, var(--g-low) 100%); }
.shell, .app { transition: --g-low 900ms ease, --g-mid 900ms ease, --g-glow 900ms ease, --accent 900ms ease; }
```
**Palette source priority:** playing song artwork (`paletteFromBitmap` from docs/v3.md Part 4) -> else brand gradient (cyan #5ac8fa / violet #a78bfa / pink #ff7ab6) -> user override in settings.
**Island:** aura opacity 1 on Music, 0.35 on Sakhi page (just a bottom glow), 0 on Home (cards have their own gradients).
**Sakhi app window (new):** background stays pure black. Add two aura layers behind everything:
1. bottom glow: `radial-gradient(70% 40% at 50% 112%, color-mix(in srgb,var(--g-glow) 42%, transparent), transparent 70%)`, opacity .55 (sits behind the floating dock)
2. top-right glow: `radial-gradient(40% 30% at 92% 0%, color-mix(in srgb,var(--g-low) 30%, transparent), transparent 70%)`, opacity .4 (behind the model chip)
Also: ask-bar gradient border = `--brand` (or song palette when music plays); the sidebar active "Chat" pill keeps the prismatic ring; mascot has a soft breathing glow in `--g-glow`. Light appearance: same layers at 40% opacity with lighter palette.
The main process broadcasts `theme:update {tokens}` to every window, so a song change recolours the island and the app together.

## B5. THE 12 ACTIONS — exact behaviour (no AI model unless stated)

| id | icon (Lucide) | click does | result UI | how (Electron/Node) |
|---|---|---|---|---|
| read-screen | `scan-text` | Collapse island -> capture screen -> region picker overlay (drag to select, Enter = whole screen, Esc = cancel) -> OCR | drawer `text` (180): text, [Copy] [Speak] [Search web] [Save .txt] | `desktopCapturer` + `sharp` crop + **tesseract.js** (one persistent worker) |
| watch-screen | `activity` | Pick region (or whole screen) + rule: "text appears / disappears / screen changes" | compact "Watching" + drawer `watch` (170) with rule editor + last event log | 1 fps capture, pixel-diff gate (>2% change, stable 300ms) then OCR, regex match, notify |
| screenshot | `camera` | Capture instantly (island collapses first) | drawer `shot` (120): thumbnail + [Copy] [Save] [Open folder]; auto-saved to Pictures/Sakhi | `desktopCapturer`, `clipboard.writeImage` |
| record-screen | `video` | Start recording (mic toggle) | compact: red dot + `00:12` + stop; on stop a toast with [Open] [Copy path] | renderer `getDisplayMedia` (main uses `session.setDisplayMediaRequestHandler`) + `MediaRecorder` -> Videos/Sakhi |
| clipboard | `clipboard-list` | Go to Clipboard page | list | poll `clipboard.readText/readImage` every 400ms, dedupe, keep 50, persist locally |
| laptop-health | `laptop` | Open drawer `stats` (150) | battery % + charging + health %, CPU %, RAM %, disk %, temp, network; mini bars | `systeminformation` |
| show-desktop | `monitor-up` | Toggle show desktop | icon flips; success check | PowerShell `(New-Object -ComObject Shell.Application).ToggleDesktop()` |
| play-pause | `circle-pause` / `circle-play` | Toggle current media | icon reflects state | PowerShell `(New-Object -ComObject WScript.Shell).SendKeys([char]179)` |
| lock-pc | `lock` | Lock Windows | none (brief check) | `rundll32.exe user32.dll,LockWorkStation` |
| away-mode (toggle) | `eye-off` | ON: mute volume, pause media, enable island Do-not-disturb, start an away log. OFF/return: show "While you were away" card (minutes away, clips copied, watch alerts) | tinted glass + ring | `powerMonitor.getSystemIdleTime()` for return detection |
| security (toggle, warn tone) | `shield-check` ON / `shield-off` OFF | ON: risky actions (record, watch, read outside user folders) ask an inline [Allow] [Deny] chip first. OFF: no prompts | label shows "Security on/off" | `guard(action)` wrapper in main |
| open-sakhi | `square-arrow-out-up-right` | Show + focus the main app window; island collapses | none | `mainWindow.show(); focus()` |

**Typed/voice commands (no AI):** the ask bar runs an intent router FIRST. Only if nothing matches does the text go to the chat model.
```js
const INTENTS = [
  [/\bread\b.*\b(screen|display)\b|\bocr\b/i,           "read-screen"],
  [/\bread\b.*\b(file|document|pdf|image|this)\b/i,     "read-file"],
  [/\bscreen ?shot\b/i,                                 "screenshot"],
  [/\brecord\b.*\bscreen\b/i,                           "record-screen"],
  [/\bclipboard\b/i,                                    "clipboard"],
  [/\b(battery|laptop|system) ?(health)?\b|\bcpu\b|\bram\b/i, "laptop-health"],
  [/\bshow desktop\b/i,                                 "show-desktop"],
  [/\b(play|pause|resume)\b/i,                          "play-pause"],
  [/\block\b/i,                                         "lock-pc"],
  [/\baway mode\b/i,                                    "away-mode"],
  [/\bwatch\b.*\bscreen\b/i,                            "watch-screen"],
  [/\bopen sakhi\b/i,                                   "open-sakhi"],
];
```
`read-file` uses the most recent file in the Drop/Tray; if none, it opens a file picker.

## B6. DRAG A FILE ONTO THE WIDGET — behaviour

1. User drags a file toward the top-center. The pill (always interactive) expands to DROPZONE (300x64) on `dragenter`.
2. On drop: get paths with `webUtils.getPathForFile(file)` (exposed by preload as `sakhi.file.pathFor`). Never use `file.path`.
3. Morph to DROP page. Show file card instantly (name, size, type, thumbnail), then run `sakhi.file.info(path)` and show chips.
4. Multiple files: first becomes the active file, all go to Tray.
5. Chips per kind (all local, no AI): 

| kind (by extension + magic bytes) | chips |
|---|---|
| image (png jpg jpeg webp bmp gif tiff) | **Read text (OCR)** · Copy image · Open |
| pdf | **Extract text** · **Read aloud** · Open · (scanned pdf detected -> "OCR pages") |
| docx · xlsx/csv · pptx · txt · md · json · code | **Extract text** · **Read aloud** · Open |
| audio | Play in island · Details · Open |
| video | Details · Open |
| zip | List contents · Extract here |
| folder | Size/count · Open |
| any | Add to Tray · **Ask Sakhi about it** (sends extracted text to the chat model; the only AI step) |

6. **Extraction pipeline (main process, `electron/extract.js`)** — return `{kind, text, meta, truncated}`; cap text at 200,000 chars; never block the UI (run in a worker thread or async with progress events):
   - txt/md/json/csv/code: read as UTF-8 (detect BOM / fallback win1252)
   - pdf: `pdfjs-dist` getTextContent per page; if < 20 chars per page average -> scanned: render first 5 pages with `@napi-rs/canvas` and OCR them
   - docx: `mammoth.extractRawText`
   - xlsx: `xlsx` (SheetJS) -> sheets to tab-separated text
   - pptx: unzip with `jszip`, read `ppt/slides/slideN.xml`, join `<a:t>` text
   - image: `sharp` preprocess -> tesseract OCR
   - html: `html-to-text`
7. **Read aloud (TTS, no AI):** renderer `speechSynthesis` using system voices. Split text into sentences (Chromium stops long utterances), highlight the current sentence in the preview, controls: pause/resume, speed 0.8-1.6x, voice picker, stop. Compact activity "Reading aloud" shows progress.

## B7. IPC contract (`window.sakhi`) — mock these in `src/mock-bridge.js`

```ts
sakhi.capture.screen(opts?: {region?:{x,y,w,h}}): Promise<{png:string /*base64*/, width:number, height:number}>
sakhi.ocr.image(png:string, langs?:string): Promise<{text:string, lines:{text:string,box:[number,number,number,number]}[], confidence:number}>
sakhi.file.pathFor(file: File): string
sakhi.file.info(path:string): Promise<{name:string,size:number,kind:string,pages?:number,mtime:number,thumb?:string}>
sakhi.file.extract(path:string, onProgress?:(p:number)=>void): Promise<{kind:string,text:string,truncated:boolean}>
sakhi.file.startDrag(path:string): void
sakhi.clipboard: { list(): Promise<Item[]>, copy(id), pin(id,on), remove(id), clear(), setPaused(on), onChange(cb) }
sakhi.sys: { health(): Promise<{battery:{percent,charging,healthPct?},cpu,ram,disk,tempC?,net:{down,up}}>,
             showDesktop(), lock(), playPause() }
sakhi.record: { start(opts:{mic:boolean}), stop(): Promise<{path:string}> }
sakhi.watch:  { start(rule:{region?,mode:"appears"|"disappears"|"changes",pattern?:string}), stop(), onEvent(cb) }
sakhi.mode:   { away(on:boolean), security(on:boolean) }
sakhi.app:    { openMain(), collapseIsland() }
sakhi.media:  { onTrack(cb), onTimeline(cb), control(cmd) }        // GSMTC in Electron
sakhi.theme:  { onUpdate(cb), set(tokens) }
sakhi.window: { setShape(rects:{x,y,width,height}[]), setFocusable(on:boolean) }
```
