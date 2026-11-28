# Sakhi Antigravity Build Phases (v4)

> Start every phase message with: **"Read AGENTS.md and docs/SPEC.md. Do only this phase."**

### PHASE 0 — Inspect (no edits)
```text
Read AGENTS.md and docs/SPEC.md. Do only this phase. DO NOT EDIT ANY FILE.
1. Find how the Sakhi Electron app is built (framework, bundler, main/preload/renderer folders).
2. Find the existing widget/island code and list every file.
3. List the bugs you see by reading the code: clipped cards, nav cut off, empty bottom space,
   window smaller than shell, file.path usage, click-through blocking drag-drop.
4. Find the Sakhi logo SVG (the 5-petal flower) and list its path.
5. Report: the folder plan for src/ (shared/, widget/, mock-bridge.js), the dev command, and
   which existing files to delete or replace. Wait for my approval.
```
**Accept:** a written report only.

### PHASE 1 — Island shell + Home (browser-first)
```text
Read AGENTS.md and docs/SPEC.md. Do only this phase.
Goal: pure-black island shell with Idle and Home pages, matching SPEC B2/B3 exactly.
Do:
1. Create the web page widget.html (Vite). Black page background. Island centered at top.
2. Copy spring() from docs/v3.md Part 3 verbatim into src/shared/spring.js. Create tokens.css (SPEC B1).
3. Build .shell and go(page) with the size table (SPEC B2). Morph with WAAPI from the CURRENT rect.
4. Build the header (dots + date/time) and the nav (7 icons + volume, active pill that reveals its label).
5. Build IDLE with the mascot centered (use the logo SVG, states: idle breathing).
6. Build HOME with 3 cards per the wireframe (Agents, Music, Focus). No fixed card widths.
7. Hover intent: 80ms open, 320ms close grace, Esc closes, double-click pins.
8. Create src/mock-bridge.js with the SPEC B7 methods returning fake data.
Do NOT: use backdrop-filter, fixed card widths, position:absolute for the nav, CDNs.
Verify: open http://localhost:5173/widget.html, screenshot at 1920x1080 for Idle and Home.
Acceptance:
- Home is exactly 560x240; three equal cards fully visible; nothing clipped on left/right.
- Nav is at the bottom inside the shell; all 8 icons visible; active pill label animates.
- No empty gap between nav and the bottom edge beyond 14px.
- Hovering in/out 30 times quickly never leaves a stuck state.
```

### PHASE 2 — Sakhi page (ask bar + icon dock + mascot)
```text
Read AGENTS.md and docs/SPEC.md. Do only this phase.
Goal: the SAKHI page (640x268) exactly per SPEC B3.
Do:
1. Mascot 40px centered with brand glow; states idle/listening/thinking.
2. Ask bar: gradient border (--brand), + / input / mic / waveform. Close circle appears when typing.
3. The 12-icon dock in 5 groups with dividers, 38px buttons, magnification, ONE floating label,
   press spring, success check morph, toggle styling for Away mode and Security. Lucide icons bundled locally.
4. Drawer mechanism: openDrawer(type) grows the shell by D+10 using the same go() morph and fades the panel in.
5. Put the glass-control CSS in src/shared/glass.css (simulated glass, dark + light).
Verify: screenshot Sakhi page; hover the dock; click each icon (mock) and show the success morph.
Acceptance: dock is one row of 12 icons inside 608px with no overflow; mascot is exactly centered
horizontally; toggles show ring + dot; no big labelled tiles anywhere.
```

### PHASE 3 — Drag a file onto the widget + local extraction
```text
Read AGENTS.md and docs/SPEC.md (B5, B6). Do only this phase.
Do:
1. DROPZONE state: on dragenter over the pill/hotzone expand to 300x64 with dashed accent ring and centered mascot. On dragleave return.
2. DROP page (560x264) per the wireframe: file card, type-based chips (SPEC B6 table), preview with Copy/Speak/Open full.
3. electron/extract.js with the pipeline in B6 (txt/md/json/csv/code, pdf, docx, xlsx, pptx, html, image-OCR).
   Install: pdfjs-dist, mammoth, xlsx, jszip, html-to-text, sharp, tesseract.js, @napi-rs/canvas.
4. Expose sakhi.file.* in preload using webUtils.getPathForFile. In the browser mock, return a sample text.
5. Read aloud: src/shared/tts.js using speechSynthesis with sentence chunking, sentence highlight, pause/resume, speed.
6. Intent router in the ask bar (SPEC B5): "read this file" -> use latest dropped file.
Acceptance: dropping a .pdf, .docx, .png and .txt each shows correct chips; Extract text fills the
preview; Read aloud speaks and highlights sentences; Esc closes; no AI call is made anywhere.
```

### PHASE 4 — Read screen + OCR (no AI)
```text
Read AGENTS.md and docs/SPEC.md (B5 read-screen). Do only this phase.
Do:
1. electron/ocr.js: create ONE persistent tesseract.js worker at app start (languages configurable, default "eng"; bundle traineddata in assets/tessdata; offline). Preprocess with sharp: grayscale, normalize, 2x upscale when region height < 1000px.
2. electron/capture.js: collapse the island, wait 250ms, desktopCapturer.getSources with thumbnailSize = display.size * scaleFactor, return PNG.
3. Region picker: a fullscreen transparent overlay window (crosshair, drag to select, dim outside, Enter = whole screen, Esc = cancel).
4. Read screen flow: capture -> picker -> OCR -> island shows compact "Reading…" (spinner dots) -> drawer `text` with Copy / Speak / Search web / Save .txt.
5. Make "Extract text" for images reuse the same OCR path.
Acceptance: selecting a region of this Markdown file on screen returns readable text in under 3 seconds
after the worker is warm; the island never appears in the capture; Esc cancels cleanly.
```

### PHASE 5 — The other actions
```text
Read AGENTS.md and docs/SPEC.md (B5). Do only this phase.
Implement: screenshot (+ save to Pictures/Sakhi, copy to clipboard, thumbnail drawer), record-screen
(MediaRecorder, compact activity with red dot + timer + stop), clipboard history page (poll 400ms,
dedupe, 50 items, pin, search, persist locally), laptop-health drawer (systeminformation),
show-desktop, play-pause, lock-pc, open-sakhi. Each uses the window.sakhi API (real in Electron, mock in browser).
Acceptance: every one of the 12 icons does something visible; failures show a shake + red tint; successes show the check morph.
```

### PHASE 6 — Modes + Watch the screen
```text
Read AGENTS.md and docs/SPEC.md (B5). Do only this phase.
1. Away mode toggle: mute, pause media, DND, start away log; on return (idle time resets) show the "While you were away" card.
2. Security toggle: guard(action) in main; when ON, record/watch/read-outside-user-folders show an inline [Allow] [Deny] chip.
3. Watch the screen: region + rule UI in the `watch` drawer; 1fps loop with pixel-diff gate, OCR only on change, regex rules, event log, compact "Watching" activity with pulse, notification sound on match.
Acceptance: a rule "text appears: Build succeeded" fires within 2 seconds of the text appearing; CPU stays low when the screen is static.
```

### PHASE 7 — Aura gradients (island + Sakhi app) + Music page
```text
Read AGENTS.md and docs/SPEC.md (B3 Music, B4). Do only this phase.
1. Copy paletteFromBitmap() from docs/v3.md Part 4 into a Worker (src/shared/palette.worker.js).
2. src/shared/aura.js + aura.css; main process broadcasts theme:update to ALL windows.
3. Music page per wireframe: GSMTC track/timeline via sakhi.media, synced lyrics from LRCLIB, controls, output chip.
4. Apply the aura to the island (opacity per page) AND to the Sakhi app window (bottom glow + top-right glow behind the model chip, gradient ask-bar border, mascot glow). Keep the app background pure black.
5. Fix the white focus rectangle on window buttons: use :focus-visible, and -webkit-app-region:no-drag on the buttons.
Acceptance: switching between 6 different album covers recolours island and app together over ~900ms; white text stays readable; no gradient on Home page; app stays black underneath.
```

### PHASE 8 — Electron integration
```text
Read AGENTS.md. Do only this phase.
1. Island BrowserWindow: 760x520, transparent, frameless, alwaysOnTop('screen-saver'), top-center of the active display, skipTaskbar, hasShadow:false.
2. Use win.setShape([...]) so only the shell region is interactive (idle: 300x40 around the pill; open: full shell rect). Outside the shape is click-through and drag-drop works inside it. If setShape is unavailable, create a small 320x24 transparent drop-catcher window at the top and expand the island on its dragenter.
3. Hotkey Alt+Space toggles the island; setFocusable(true) only while the ask-bar input is focused.
4. Wire every sakhi.* method to real Node code. Remove mock usage when running in Electron.
5. Handle display-metrics-changed and multi-monitor re-centering; hide the island when a fullscreen app is active.
Acceptance: widget is centered at the top; nothing is clipped at any DPI scale (100/125/150%); dragging a PDF from Explorer onto the pill works.
```

### PHASE 9 — Quick page + polish + QA
```text
Read AGENTS.md and docs/SPEC.md. Do only this phase.
1. Quick page (volume, brightness, night light, extra dim) per SPEC B3.
2. Reduced-motion, high-contrast, keyboard navigation (Tab order, Esc, arrow keys on dock).
3. Run the QA checklist below; fix every failure; write the final Walkthrough.
```

---

# QA CHECKLIST (the agent must tick every line)

**Looks**
- [ ] Island is pure black; no wallpaper bleed; hairline edge visible
- [ ] Home: 3 equal cards, fully visible; matches the reference gradients (orange-brown / song colour / purple)
- [ ] Nav is inside the shell at the bottom; active pill reveals its label
- [ ] Sakhi page: mascot is horizontally centered; ask bar has the cyan-violet-pink border; 12 icons in one row
- [ ] Sakhi app window: black base + subtle bottom glow + top-right glow + gradient ask-bar border

**Features**
- [ ] Drop PDF / DOCX / PNG / TXT on the pill: correct chips; text extracted without any AI call
- [ ] "Read this file" typed in the ask bar works via the intent router
- [ ] Read screen: region select -> OCR text -> Copy / Speak / Save
- [ ] Watch screen rule fires on matching text; idle CPU stays low
- [ ] Screenshot, Record, Clipboard, Health, Show desktop, Play/pause, Lock, Away, Security, Open Sakhi all respond

**Smoothness**
- [ ] Morphs are interruptible; hover in/out x50 is clean; 60fps minimum
- [ ] No transition: all; no backdrop-filter on shell or controls; no layout reads inside rAF

**Robustness**
- [ ] No horizontal scrollbar; nothing clipped at 100/125/150% DPI
- [ ] Works offline (fonts, icons, OCR language data bundled)
- [ ] The island never appears inside its own screenshot / OCR

---

# ASSUMPTIONS TO CONFIRM (change if I guessed wrong)

1. **Away mode** = mute + pause media + do-not-disturb + "while you were away" summary.
2. **Security** = confirmation gate for risky Sakhi actions (shield on = asks first, shield off = no prompts).
3. **Watch the screen** = local text/change monitor with notification rules (no AI).
4. **Laptop health** = battery %, battery health, CPU, RAM, disk, temp, network.
5. OCR languages default to English; add more (e.g. Telugu, Hindi) by dropping their `.traineddata` files into `assets/tessdata` and listing them in settings.
6. The browser-first workflow is for testing in Antigravity; Electron wraps the same pages in Phase 8.
