# AGENTS.md — Sakhi widget rules (read before every task)

## Product
Sakhi = Windows desktop AI assistant (Electron). We are building:
1. "Sakhi Island": a pure-black dynamic-island widget at top-center of the screen.
2. The same visual language + gradient aura inside the main Sakhi app window.

## How to work
- Work on ONE phase at a time (docs/PHASES.md). Do not start the next phase.
- Layouts come from docs/SPEC.md. Use the EXACT pixel sizes there. Do not invent sizes.
- Build UI as plain web pages first (Vite, vanilla JS/TS, no framework) so it opens in a
  browser at http://localhost:5173/widget.html. Electron only loads these pages.
- All native features are called through window.sakhi (see SPEC.md "IPC contract").
  In the browser, window.sakhi is a MOCK (src/mock-bridge.js) returning fake data, so every
  screen can be tested without Electron.
- After each phase: run the app, take a screenshot at 1920x1080, compare to SPEC.md, fix
  mismatches, then write a short Walkthrough (what works, what is mocked, what is left).
- If something is unclear, make the simplest choice, write it under "Assumptions" in the
  Walkthrough, and continue. Do not ask long questions.

## Visual rules (GLASS_UI.md v2 — Background-Adaptive)
- Follow `GLASS_UI.md` (`glass()` / `<Glass>` / `.glass` classes in `src/shared/glass.css` and `src/shared/glass.js`) across every card, button, bar, dock, input, modal, tooltip, toast, and settings group.
- Supports `Liquid` theme (`frosted`, `clear` iOS with `#glass-liquid` refraction, `blur` One UI) with background-adaptive `--g-lum` luminance scrim/outline/shadow, and solid `#000` `Dark` theme.
- 4-part edge system on every glass surface (`0 0 0 1px var(--_outline)` + `::before` 1px gradient rim `z-index: -1` + inner top/bottom rim lights + inner luminosity `::after` `z-index: -2`).
- Never nest `backdrop-filter` inside `.glass` (use `.glass-inset`), and never put `opacity < 1`, `mask`, `filter`, or `clip-path` on ancestors between `.glass` and its background.
- Fonts and icons are bundled locally (Inter variable woff2, Lucide SVGs). No CDN links.
- Every icon-only button has aria-label. Targets >= 34px.

## Layout rules (these prevent the bugs we already had)
- `*{box-sizing:border-box}`. Grids use `repeat(N, minmax(0,1fr))`. Flex children that hold
  text get `min-width:0`. NEVER give cards fixed pixel widths. NEVER let content be wider than
  its parent. No horizontal scrollbars anywhere in the widget.
- Each page has a FIXED shell size from the SPEC.md size table. The page is a flex column:
  header (fixed) / body (flex:1) / nav (fixed, at the bottom, NOT position:absolute).
- Only `.shell` has `overflow:hidden`. Do not nest more overflow:hidden than needed.
- The Electron window must be bigger than the largest shell (shell + 48px each side).

## Motion rules
- Springs: copy `spring()` from docs/v3.md Part 3 into src/shared/spring.js verbatim.
- The shell morphs with the Web Animations API from its CURRENT rect (interruptible).
- Use ONE state object and ONE function `go(page)`. No scattered setTimeout chains.
  Every timer has an id and is cancelled when state changes.
- Only animate transform, opacity, and the shell's width/height/border-radius.
  Never `transition: all`. Never animate blur or box-shadow.
- prefers-reduced-motion: crossfade only.

## Local-only rules
- Text reading (files, screen) uses NO AI model: extractors + OCR (tesseract.js) + TTS
  (speechSynthesis). Only "Ask Sakhi about it" may call the chat model, and only on click.
- No cloud calls except the user's chosen chat model, LRCLIB lyrics and Open-Meteo weather.

## Known bugs — never reintroduce
1. Cards/nav clipped at the left/right edge  -> fixed pixel widths or window smaller than shell.
2. Big empty area at the bottom of the island -> nav was absolutely positioned / wrong height.
3. White square outline on window buttons (minimize) -> use :focus-visible, not :focus.
4. File drop gives undefined path -> use webUtils.getPathForFile(file) from preload.
5. Dragging a file onto the island does nothing -> window was click-through. Use setShape().
6. OCR is slow -> a new Tesseract worker per request. Create ONE worker at startup.
7. Island appears in its own screenshot -> collapse it and wait 250ms before capturing.
8. Hover flicker -> need hotzone + 80ms open delay + 320ms close grace.
9. Fonts/icons missing offline -> they must be bundled.

## v5 rules
- docs/SPEC-v5.md overrides docs/SPEC.md on any conflict (Home, nav row, Music, gradients).
- Music UI is the MINI player (400x156) by default. The big Lyrics view only opens by clicking the art.
- Every timeline uses WaveTimeline (src/shared/wave-timeline.js). Do not write a second progress bar.
- Gradient = 5 layers (base, eased wash, glow, leak, grain) + edge fade. The gradient must fade to pure
  #000 at the top edge and corners. Use eased() stops and `in oklab`. Never a 2-stop linear-gradient.
- Nav icons are monochrome. Accent colour only on: wave, progress, dots, cards.
- Labels/header/times use the mono font; titles/numbers use the display font. Bundle both locally.
- All state changes go through go() / peek(). No ad-hoc timers.

