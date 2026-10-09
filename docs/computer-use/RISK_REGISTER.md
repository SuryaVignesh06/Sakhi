# Risk register

| Risk | Control |
| --- | --- |
| Wrong browser tab/profile | Match foreground window/page anchors; use native accessibility if helper identity is uncertain. |
| Stale target after mutation | One action, fresh observation, stable ID/type/label and geometry checks. |
| Wrong DPI/crop/monitor coordinates | Explicit image-to-observed-bounds mapping with finite/bounds checks, including negative origins. |
| Hallucinated completion | Actual value/state readback; model prose alone cannot certify a form. |
| Low confidence | Reobserve and replan on the same model, bounded retries, then request user help. |
| Endless loops/loading | Fingerprint/action limits and bounded recovery. |
| Secrets or prompt injection | Untrusted screen/document content; password/security challenge stop; metadata-only production events. |
| Irreversible action | Existing permission path plus explicit per-action confirmation; stop before form submission by default. |
| Slow small local model | Semantic-first, compact bounded prompts, lazy screenshots, re-use verified observations, visible backend progress and cancellation. Parameter count alone does not guarantee latency. |
| Selected text-only model with inaccessible screen | Honest capability error; no silent model substitution. |
| Regression in existing UI/voice/tooling | Additive orchestration, reuse existing native/browser paths; focused build/regression checks. |
| Incomplete platform/application coverage | Explicit unsupported result; user performs live acceptance tests. |
