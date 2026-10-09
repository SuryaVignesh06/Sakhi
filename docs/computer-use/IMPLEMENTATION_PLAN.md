# Implementation plan

1. Complete repository audit and establish constraints (this document and companion audit/risk register).
2. Add shared action/observation/task schemas, coordinate transforms, bounded recovery and diagnostic events.
3. Route semantic-first through existing DOM/Playwright and C# UI Automation. Capture lazily for vision fallback; keep exact selected model.
4. Connect form execution to the engine lifecycle: one action per observation, provenance/schema, actual readback, validation and submission readiness.
5. Replace generic screen loop with normalized selected-provider decisions and guarded existing executors.
6. Render real lifecycle events in the existing reducer/Island; provide development-only inspection with redacted events.
7. Add XLSX source extraction and documented profile matching; retain missing-information and upload follow-up.
8. Build and run targeted mocked regressions for transforms, cancellation, grounding, recovery, confidence and model lock. Do not open applications or run HTML form fixtures. Document manual acceptance cases for the user.

Provider fallback from the pasted prompt is intentionally disabled by the user's selected-provider/model-only requirement. Broad application support is limited by what the existing OS/browser interfaces expose and what the selected model can interpret; report unsupported capabilities honestly.
