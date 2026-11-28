# Workflow and glass polish — 29 October 2026

The finish stays in `src/ui-rules.css` and uses the existing GlassSurface renderer.

## Changes

- Settings overlays the current workspace. Closing it preserves the page instance, selection, and scroll state. Navigation from Settings still opens the requested destination.
- Workspace changes use a short opacity transition. The app's animation setting and system reduced-motion preference disable it.
- Button presses use independent scale so existing placement transforms remain intact. Native window buttons retain their icon feedback.
- Form fields reuse the underlying material instead of adding a blur filter for every input.
- Browser previews have a static, restrained backdrop. Electron continues using its local desktop capture.
- Cached desktop pixels follow window movement through compositor transforms, without React updates or screen capture per frame. Alignment checks pause while hidden and only measure layout after movement or resize.
- Reduced transparency skips refractive renderer instances. Removed material hosts no longer accumulate entries in visibility state.
- Idle hero animation is disabled; live activity feedback remains driven by actual state.

## Validation

- `npm run build:web`: TypeScript and production build.
- `node scripts/test-workflow-polish.mjs`: Settings preserves the Calendar DOM instance; browser glass backdrop; Agents and Chat; document widths at 375, 640, and 860 pixels; reduced motion; eight-surface refraction budget; reduced-transparency rendering; renderer errors.
- `node scripts/test-glass-ui.mjs`: glass material, desktop alignment, theme cycling and persistence across windows, clock, media layout, playback and seeking.
- `node scripts/test-ui-layout.mjs`: activity filtering and refresh, dark/light themes, narrow layouts, window-control commands, widget placement at four corners and limited screen space.
- `node scripts/test-feedback-ui.mjs`: cross-window colors, saved preferences, waveform feedback, reading overlay, idle clearing, and lightweight overlay loading.
- Visually reviewed the generated Chat and Agents screenshots in `.test-temp/`.

The browser suites use isolated API fixtures. They do not validate live model responses, phone pairing, hardware voice input, actual Windows desktop compositing, or physical display contrast. Native appearance and frame timing still need an interactive Windows check. The production build retains existing large-chunk warnings.

On this machine, browser tests use `PLAYWRIGHT_BROWSERS_PATH=C:/Users/surya/AppData/Local/ms-playwright` and require local loopback access.
