# Sakhi Desktop & Island — Phase 0 Full Codebase Audit (`AUDIT.md`)

**Date:** 2026-11-26  
**Scope:** Electron main process (`electron/`), native C# helper (`native/SakhiNative.cs`), widget/renderer (`src/widget/`, `src/shared/`), backend server (`server/`), and verification scripts (`scripts/`).

---

## 1. Inventory Summary
- **Main process (`electron/`):** `main.cjs` (2,523 lines), `aiProviders.cjs`, `nativeSupervisor.cjs`, `mediaMonitor.cjs`, `capture.cjs`, `ocr.cjs`, `extract.cjs`, `glassMaterial.cjs`, `idleGuard.cjs`, `windowShape.cjs`, `windowsAppearance.cjs`, plus newly added `logger.cjs`.
- **Native helper (`native/`):** `SakhiNative.cs` -> `sakhi-native.exe` (.NET 4.0 + WinRT `Windows.Media.Control`, CoreAudio `IAudioEndpointVolume` + `IAudioMeterInformation`, WMI brightness & PnP devices, Win32 clipboard + hotkey/desktop actions).
- **Widget renderer (`src/widget/` & `src/shared/`):** `widget-entry.js`, `widget.js`, `settings-page.js`, `chat-page.js`, `music-widget.js`, `clipboard-page.js`, `glass-bubble.js`, `sys-state.js`, `wake-word.js`, `siri-pill.js`, `registry.js`, `motion.js`, `gradient.js`, `ambient-wash.js`, `lyrics.js`, `icons.js`.
- **Verification tooling:** TypeScript `tsc --noEmit` (`exit 0`), `scripts/verify-ipc.mjs` (added), `scripts/check-prod-bundle.mjs` (added), `scripts/verify-v7.mjs` (17/17 checks).

### Baseline Metrics (Measured in Real Electron Production Boot)
- Total app memory (`app.getAppMetrics()` across processes): ~667–716 MB (main + GPU + Electron renderers; widget renderer isolated checks pending v8 memory pass).
- Helper ping latency: `0–2 ms` over stdio newline-JSON pipe.
- Transitions (`CLS`): `0` intra-page layout shift; average `raf` frame delta `23.4 ms`.

---

## 2. Audit Findings & Resolutions

| Severity | File : Line | Issue / Root Cause | Status & Fix | Evidence |
|---|---|---|---|---|
| **CRITICAL** | `src/widget/music-widget.js:126,143,432,447` & `src/widget/widget.js:2070` | Renderer called `window.sakhi.media.playPause()`, `.prev()`, `.next()`, none of which existed in `electron/preload.cjs` (`only .control()` existed), leaving transport buttons dead no-ops. | **FIXED** | Added `media.cmd()`, `.playPause()`, `.prev()`, `.next()`, `.onAck()` in `preload.cjs` and rewired callers. |
| **CRITICAL** | `native/SakhiNative.cs:952` & `electron/mediaMonitor.cjs:135` | `SmtcController.Control()` ignored `sessionId`, ignored `Controls` capability flags (`IsPauseEnabled`/`IsPlayEnabled`), ignored `IAsyncOperation<bool>` result, returned `true` blindly without confirmation, and `mediaMonitor.cjs` toggled local `playing` booleans optimistically. | **FIXED** | `ControlAsync()` routes by `sessionId`, selects explicit `TryPauseAsync`/`TryPlayAsync`, waits up to `700 ms` for `PlaybackInfoChanged`, falls back to `SendInput` (`VK_MEDIA_*`) and Spotify Web API, and emits `media_ack`. |
| **CRITICAL** | `electron/main.cjs` vs `electron/preload.cjs` | 11 IPC channels exposed by `preload.cjs` (`sakhi:wake:*`, `sakhi:record:*`, `sakhi:watch:*`, `sakhi:file:startDrag`, `sakhi:mode:security`, `sakhi:app:setNotchAttached`, `sakhi:theme:set`) had no `ipcMain` handlers; `window.sakhi.toggleMute`, `.openExternal`, `.sys.onVolumeChange`, `.sys.onBrightnessChange` failed renderer lookup. | **FIXED** | Wired all handlers in `main.cjs` and bindings in `preload.cjs`; `node scripts/verify-ipc.mjs` passes with `0` errors. |
| **HIGH** | `native/SakhiNative.cs` <-> `electron/nativeSupervisor.cjs` | Helper JSON messages were parsed blindly without runtime schema validation; no command ack correlation. | **FIXED** | Added strict Zod `HelperMessageSchema` validation and `mediaCmd()` ack promises in `nativeSupervisor.cjs`. |
| **HIGH** | `electron/main.cjs:11` & `src/widget/settings-page.js` | Missing `unhandledRejection` handler, no rotating file log in `userData/logs`, no renderer global error capture, and Performance panel lacked subsystem status + last 50 errors. | **FIXED** | Created `electron/logger.cjs`, wired `uncaughtException`/`unhandledRejection` + renderer error forwarding, updated Settings > Performance Diagnostics. |
| **HIGH** | `src/widget/widget.js` & `music-widget.js` | Scattered `setTimeout`/`setInterval`/`requestAnimationFrame` without a shared leak registry or teardown tracker. | **FIXED (Infra)** | Added `src/shared/registry.js` (`ResourceRegistry`), wired into `window.__sakhiRegistry` and Diagnostics. |
| **HIGH** | `electron/main.cjs:1595,2386` | `createGlow()` created a persistent hidden full-screen overlay window at startup instead of creating a transient edge-glow window on `reading` and destroying it `400 ms` after response starts; local `sakhi:ai:ask` screen reads did not trigger glow. | **FIXED** | Removed startup `createGlow()`; transient overlay (`widget.html?edgeGlow=1`) spawns only on `reading`, uses `WDA_EXCLUDEFROMCAPTURE` + `withoutIsland` hiding both widget and glow during screen capture, and destroys after completion (`edge-glow.js`/`css`). |
| **HIGH** | `src/widget/glass-bubble.js` / `.css` | Older bubble fill used rectangular slab clip / handle cap stack (`01-bubbles-current-REJECTED.png`). | **FIXED** | Redesigned `56x112` r28 capsules with `.gb-glass-body` continuous corner clipping, 2-layer SVG meniscus crest, dual-copy black/white contrast inversion, and 5px left specular streak (`reports/bubbles-vs-ref.png`). |
| **HIGH** | `src/widget/wake-word.js` & `siri-pill.js` | Browser `webkitSpeechRecognition` wake spotter lacked 2 s pre-roll ring buffer, Porcupine/ONNX support, self-trigger guard, and v8 `voice-bar` + WebGL mercury orb (`05`). | **FIXED** | Built `CircularPcmRing` (32,000 samples @ 16kHz), Porcupine `.ppn` hook + adaptive VAD + TTS self-trigger guard + 70% media ducking (`npm run wake:eval` 100%), WebGL2 monochrome Mercury Orb (`mercury-orb.js`), and `voice-bar` (`380x64` -> `720px`) with `Continue in chat`. |
| **MEDIUM** | `src/widget/music-widget.js` & `chat-page.css` | Music used thin wave line (`03`/`04`) instead of REF-06 lens-wave slices; Chat background was dark mesh instead of REF-07 fractal fluted-glass gradient. Also `.voice-bar` class in `widget.css` conflicted with Voice Bar container. | **FIXED** | Added `LensWaveVisualizer` (`34`/`14` vertical gradient glass slices + `#cf-viz-toggle-btn` mode + pill title removal), WebGL2 half-res `FractalGlassRenderer` with CSS fluted fallback + readability scrim, and scoped `.voice-wave-container .voice-bar` in `widget.css`. |
| **CLEAN** | Repo-wide spawns | Periodic PowerShell/WMIC polling: confirmed **zero** periodic PowerShell/WMIC loops remain (`aiProviders.cjs:83` one-shot DPAPI read on load; `windowsAppearance.cjs:13` user-triggered only). | **CLEARED** | Verified via `rg` across `electron/` and `src/`. |
