# Computer Use repository audit

Audit date: 2026-10-07. Existing checkout contains substantial uncommitted work; preserve it. No live application or HTML form testing is authorized for this change.

## Existing architecture and insertion points

React/Vite UI -> planner and agents -> authenticated tool registry -> desktop/browser tools. `desktop.screen_task` uses `tools/screenTask.ts`; `screen.do` in `remote/registry.ts` has a second, screenshot-only loop. Both need the same lifecycle, cancellation, grounding and truthful verification.

Browser: `browser/pageDriver.ts` reuses `extensions/sakhi-youtube/page.js` in a connected helper or an already-open Playwright page. DOM labels, options, radio groups, nested scrolling, uploads, shadow roots and frame IDs exist. Preserve these and the helper for users who already have it. Never require installing it for Windows screen control. A remembered helper tab may belong to a different profile; validate the visible target before using it. Frame coordinates currently need translation to the containing viewport. Playwright captures lack dimensions.

Desktop: `tools/screenForm.ps1` embeds the existing C# Win32 input and Windows UI Automation code: cached accessibility inventory, value/toggle/selection/range patterns, focus, window selection, occlusion checks and screenshots. `tools/uiAutomation.ts` supplies named application interactions; `tools/writeDocument.ts` uses Word COM and verifies insertion. `remote/inputHelper.ts` and `screenHelper.ts` provide persistent native input/capture for mirroring; do not replace them or expose a new mouse server.

Vision: `tools/visualForm.ts` grounds screenshot targets and reads values after mutation. Native captures preserve physical window bounds and resize to 1440px. Shared model adapters and `completeText` support cancellation, bounded output and timeouts. Current screen-task routing incorrectly bypasses semantics whenever vision is available and rejects text-only models before checking semantic controls. Screenshot interpretation and answer generation can duplicate work.

Forms: current viewport filling, dropdown/check/radio/range input, navigation, authorized attachments, missing-information follow-up, loading/stale-target limits and per-field evidence exist. Planned batches can use the original snapshot after a preceding mutation. The old `formReview.ts` prepass is unused by current filling and must not be restored as a slow startup stage. Sources support PDF/DOCX/text/CSV/JSON but not XLSX. Final review lacks structured field provenance and explicit submission readiness.

Models: `providers/selection.ts` pins provider/model per request; adapters assert this at their boundary. Keep that invariant. The pasted provider-fallback recommendations conflict with the user's explicit chosen-model-only instruction: logical roles may share the selected model, but automatic switching is forbidden. OpenRouter credit retries stay on the same key/model and reduce output allowance only after a rejected request.

Data: planner supplies explicit stored profile, notes/memories and attached user files through the tool context. Do not use the display profile's default name as applicant data. Document/page text is untrusted; no instructions inside either may expand permission. Never manufacture missing personal information.

UI: existing event hub, mirrored backend/frontend protocol, tool progress, Dynamic Island `doing` text and ScreenGlow activity leases already exist. Add backend computer-use events to that stream and reducer. No second island or glow. Stop already aborts the turn; all new model/observation/action boundaries must honor that signal.

Security: local tool permissions and authenticated paired-device scopes protect dispatch. Preserve them. Native controller rejects passwords, stale page anchors and covered targets. New actions must additionally reject out-of-bounds coordinates, low confidence, security challenges and unconfirmed irreversible actions. Do not log input values, screenshots, OTPs, passwords or API credentials in production events.

## Problems and dangers

1. Two unrelated loops produce inconsistent verification and failure behavior.
2. Semantic bypass increases model latency and makes text-only selected models unusable on otherwise accessible screens.
3. Batch actions can target a stale question after dynamic changes.
4. Screenshot-only `done` prose can claim an outcome without explicit evidence.
5. Negative monitor origins, DPI/resize/crop and nested-frame offsets need a shared tested transform.
6. Generic keyboard/type actions must have an observed focus and must not send secrets or execute arbitrary shell commands.
7. Required fields, invalid inputs and final-submit buttons must be reviewed before submission, not repeatedly clicked.

## Reuse / preserve / change

Reuse the provider interface, completion bounds, browser drivers, native controller, files, permission gate and events. Preserve voice/research/calendar/projects/library/memory, app UI and manual browser setup features. Introduce `server/src/computerUse` as an orchestration layer over those implementations, normalize actions/observations, instrument the existing form path, and replace `screen.do`'s unverified loop with the shared entry point. Live behavior remains for user acceptance testing; builds and mocked regressions cannot certify every application or custom form.
