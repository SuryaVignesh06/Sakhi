# Model-independent screen control

Sakhi's desktop engine now captures the target window, reads it through Windows accessibility and local Windows OCR, and gives the selected model text plus short control references. A text-only Ollama or LM Studio model can choose a click or fill operation without receiving screenshots. Model quality still determines planning quality; support is not a guarantee that every model can operate every interface.

The application owns coordinate conversion, target validation, input dispatch and post-action reading. Accessibility targets take precedence over overlapping pixel targets. Standard outlined fields and choices use the existing pixel detector. Remaining OCR lines become `ocr-text` click locations, not inferred editable fields. Before acting on a pixel target, Sakhi reads it again and rejects changed windows, documents or bounds. Completion still requires observable checks. Existing gateway approvals and password protections remain in effect.

Windows OCR may report boxes relative to a deskewed image. Sakhi now rotates these boxes back into original screenshot coordinates before field detection or desktop scaling, following Microsoft's [TextAngle documentation](https://learn.microsoft.com/en-us/uwp/api/windows.media.ocr.ocrresult.textangle).

Unlabeled icons, unsupported controls and OCR failures can require a vision-capable model. The desktop fallback asks for this explicitly without switching the selected provider. Screenshot input is sent only when the selected model reports image support. Native OCR currently requires Windows; connected browser semantics remain available through the existing browser driver.

## Public architecture references

- [OpenAI computer-use integration](https://developers.openai.com/api/docs/guides/tools-computer-use-integration): an application-controlled loop receives model actions, executes them and returns observations/screenshots.
- [Google Antigravity browser command](https://www.antigravity.google/docs/commands/browser/): browser automation through Chrome DevTools MCP, including inspection, interaction and screenshots.

These are documented integration patterns, not a reconstruction of proprietary internals. Sakhi's local OCR layer makes readable screen information available to text-only reasoning models.

## Verification

Run the focused unit tests from `server`:

```powershell
node --import ./src/__tests__/isolate.mjs --import tsx --test src/__tests__/local-screen.test.ts src/__tests__/computer-use.test.ts src/__tests__/screen-direct.test.ts src/__tests__/pixel-controls.test.ts
```

Run the screenshot integration fixture from the repository root with Playwright Chromium installed:

```powershell
node --import ./server/src/__tests__/isolate.mjs --import tsx scripts/test-local-screen.mjs
```

This fixture uses real screenshot OCR and browser pointer/keyboard events with a deterministic text-only test planner. It checks a scaled capture with a negative monitor origin, field input, an OCR text click and fresh text verification. It does not measure a real local model's reasoning quality or native Windows input injection.

## Feedback, scrolling and performance

Settings → Appearance → Accent color now persists the selected palette and updates the desktop listening waveform and screen-reading glow across windows. Default follows the corresponding custom outline colors. The glow stops rendering while idle, honors reduced motion, and limits active painting to 30 frames per second. Overlay windows load separately from the main application; the 3D voice orb loads only when needed.

Browser form scrolling waits for layout to settle instead of using fixed delays, supports nested scrolling panels, and avoids moving fields already fully visible. Already-completed answers in overlapping viewports no longer count as failed repeated actions. Native scrolling uses overlapping viewport steps; screenshot-only browser scrolling verifies changes using readable text. OCR reuses successful results for identical captures, and the action loop consumes its verified post-action observation without an immediate duplicate read.

Additional regression fixtures (from the repository root):

```powershell
node --import ./server/src/__tests__/isolate.mjs --import tsx scripts/test-form-scrolling.mjs
node scripts/test-feedback-ui.mjs
```

The UI fixture requires a production build and Playwright Chromium. The form fixture filled and verified 12 fields on a full page and in a nested panel, including cancellation coverage. With its deterministic test planner, these took approximately 3.9 and 2.5 seconds respectively; real model response time is additional. The feedback fixture verifies live cross-window colors, persistence, custom outlines, canvas rendering, reduced motion, idle clearing and overlay bundle isolation. The focused suite including `screen-task.test.ts` passed 95 tests, and the production frontend/backend build passed. Native Windows scrolling has not been exercised end to end against a live external application in this update.

## Glass theme

Appearance now offers Light, Dark, Glass and System. The sidebar toggle cycles Dark → Light → Glass. Glass is a separate saved palette, with translucent deep-blue panels, rounded controls, stronger text contrast and frosted surfaces. The desktop widget remains dark in all themes and reveals smoked glass on hover or keyboard focus. Its launcher, input and clock use explicit contrasting colors. Windows acrylic supplies the main window's native backdrop where supported. The widget frosts a local desktop snapshot refreshed when Glass is selected, the widget moves, or it is hovered/focused (at most once every 1.8 seconds); this snapshot is not a live video feed. Older systems retain the CSS material fallback.

The clock uses bounded second-hand angles without wraparound animation. Chat waveforms resolve CSS variables through the browser (including nested fallbacks), and recording waves use the selected feedback palette. Empty accessibility results now trigger a screenshot retry before reporting capture failure. This does not bypass protected windows or make arbitrary icon-only interfaces readable to text-only models. Nvidia HTTP 503 responses are an upstream provider availability problem, separate from screen access.

`node scripts/test-glass-ui.mjs` checks a production build through an isolated local preview: Glass material, three-theme cycling, persistence, cross-window sync, and a ticking clock. `node scripts/test-feedback-ui.mjs` checks feedback colors and motion. Screen-task tests cover the empty-accessibility capture retry.

The reference media layout uses large artwork on the left and track details, elapsed/total timeline and transport controls on the right. The title uses the installed SF Pro / Segoe UI Variable / Segoe UI stack; no font file is extracted from a screenshot. Pausing preserves the expanded player. Browser fixtures check geometry at normal and narrow widths plus playback and keyboard seeking using a synthetic desktop backdrop and artwork.

The supplied button material is shared through `src/components/ui/supplied-glass.css`: original inset shadows, 28px backdrop blur, diagonal 7px-blurred highlights and responsive inset-based rings. `LiquidGlassButton.tsx` provides the native button version, used for Chat navigation. Demo body layout and global class names are scoped out; highlights affect decorative material rather than text, and overlays ignore pointer events. Desktop glass remains hover/focus activated.

Native acrylic requires a material-capable BrowserWindow at construction, with a transparent backing color. Theme changes use the same surface; unsupported Windows versions keep the CSS fallback. Run `node_modules/electron/dist/electron.exe scripts/test-native-glass.cjs`; append `--app` to inspect the built app over controlled stripes. The compositor screenshots confirmed desktop blur after a Dark-to-Glass transition and through the actual built sidebar/composer. This is Windows acrylic with custom glass styling, not Apple's proprietary renderer.

