# Answer and screen execution layer

Form reasoning is separate from control selection. Every configured provider
(Gemini, OpenAI, Anthropic, OpenRouter, Ollama and LM Studio) uses its existing
selected model and text transport. Native tool calling is not required.

`answerLayer.ts` creates a question catalog from the current DOM, Windows UIA
or grounded visual controls. Models return question references and answer
values, for example:

```json
{"answers":[{"questionId":"q1","answer":"Surya"},{"questionId":"q2","answer":"4"}]}
```

The layer validates question membership and option availability before any
input. It compiles answers into text, dropdown and explicit checkbox/radio
states. The form executor retains those desired states, reads the screen
after each operation, rebinds changed IDs only through unique matching
semantics, verifies the result, and stops if the form document changes.
Already-correct values are checked without sending redundant input events.

On Windows, `applicationPerception.ts` runs local Windows OCR and pixel
analysis when native semantics are missing. `pixelControls.ts` finds standard
outlined text boxes, radio circles and checkbox squares, reads their actual
values/states and maps image geometry through the display scale and monitor
origin. The selected reasoning model receives questions and answer labels;
it does not calculate click coordinates. A cropped OCR pass recovers isolated
option digits. Text-only models can use these application observations too.
Native DOM/UIA remains preferred. Unsupported custom widget styles retain the
selected model's image-perception fallback; ambiguous targets are rejected.

The screenshot reader accepts answers separately from observed controls.
It caches observations only, never action plans. Empty legacy plans flow to
the answer reasoner instead of terminating execution. Models that cannot
follow a batch JSON schema receive one focused question and may return a
plain literal answer. Completion follows application-verified state.

Legacy action JSON remains supported. Unknown targets trigger bounded
reobservation with feedback. Shared `targetLayer.ts` supplies short observed
references for general desktop actions and resolves unique compatible labels.
Repeated option labels cannot be redirected across questions. Ambiguous or
inaccessible controls still require fresh observation rather than a guessed
click. Existing cancellation, personal-fact and sensitive-action rules remain
in the executor.

Validation: answer-layer, screen-task, computer-use, visual-form and provider
regression tests; `scripts/test-real-model-form.mjs` runs a real selected local
model through the production browser input bridge on a disposable form.
Model reasoning latency and correctness still depend on the selected model;
the execution layer does not make an arbitrary model infallible.

`scripts/test-real-model-visual-form.mjs` checks Gemma reasoning on a real
screenshot-only form with application-owned pixel input and readback.
`scripts/test-application-perception.mjs` checks OCR, text/radio/checkbox input,
DPI and negative monitor coordinates, including a text-only local provider.
