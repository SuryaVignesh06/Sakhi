# Desktop reliability update — 6 October 2026

The update covers voice responsiveness, model errors, direct screen control, and writing into an open Word document.

## Changes

- Voice recognition releases its processing lock before waiting for a model reply. The microphone can listen for a correction or stop command during a slow response. Recognition and speech requests have time limits. When Kokoro returns no audio, playback can use the system voice; cancellation stops it too.
- Ollama requests disable hidden thinking by default (`OLLAMA_THINK=true` restores it). Tool and image capabilities use runtime metadata. Empty context stores skip embedding, and concurrent project/book searches share model loading and query embeddings.
- OpenRouter errors inside HTTP 200 event streams now fail the request explicitly. Partial tool calls from a failed stream are discarded. Model metadata is cached and unsupported tool models are identified. The latest selection update keeps the exact selected provider and model through errors.
- Windows forms prefer native accessibility (and existing DOM control when safely matched). Text-only selected models can operate those controls. Screenshots and physical input handle inaccessible controls when the selected model supports images. No extension is required and no other model is substituted. See `docs/computer-use/architecture.md` for the shared engine added on 2026-10-07.
- General screen reading, clicking, and automation use the shared vision selection path. Missing accessibility targets can fall back to visual targeting. Typing no longer silently chooses an arbitrary focused control when no text box is found. A screen task that reaches its action limit reports itself as incomplete.
- Topic-writing requests in Word generate content and insert it at the cursor in the open document. Existing selected text is preserved, and the inserted range is read back. This action leaves the document unsaved. Writing into a visible editor also has a screen automation route.

## Verification

The frontend and backend builds passed. Across the focused provider/image/document-routing tests and existing agent/routing/task tests, 85 tests passed and 3 Chrome-profile-dependent cases were skipped. APIs and tool execution were mocked in these tests. PowerShell form-controller syntax was also checked.

Electron was not reopened. No HTML form, live microphone, Word session, or live model inference was tested. The local backend at port 3007 refused connections during the read-only health check, so actual API credentials and runtime connections remain unverified.

Free-model availability and quotas still depend on OpenRouter and its upstream providers: [streaming errors](https://openrouter.ai/docs/api-reference/streaming) and [limits](https://openrouter.ai/docs/api-reference/limits). Screen automation requires an available model that can read images; a text-only model cannot supply screen coordinates on its own.

## Follow-up: shared prompt and screen-reading delays

All conversation-model adapters now add the shared instructions in `server/src/providers/systemLayer.ts` at their request boundary: Ollama, LM Studio, OpenRouter, OpenAI, Gemini and Anthropic. Task-specific schemas remain in force, including reader-only vision tasks. The instructions prefer observed screen targets, direct clicks/typing, answering visible questions together, then scrolling; they prohibit unrelated resume-reading stages and browser-helper setup requests.

The screen-task runner no longer inventories and reviews the whole page before entering answers. It skips file extraction when no files were supplied and labels actual attachments without assuming they are resumes. Screens already transcribed by the visual reader are passed to the answer model as grounded controls and question text, avoiding another image-processing pass. The visual reader captures the current screen before input but reuses its inventory when the frame, window and native state are identical. After mutations it still performs a fresh readback, and it no longer substitutes requested values for unobserved input state. Unverified scrolling reports an incomplete task.

This follow-up was checked by backend TypeScript compilation only. No form tests, live model calls or GUI automation were run, and Electron remains stopped. Actual latency has not been measured; it still depends on the selected models, local hardware and runtime availability.

## Follow-up: Gemma stalled before the first input

Read-only diagnostics showed Ollama responding in 49–118 ms, with `gemma4:e2b` already loaded and reporting `size_vram: 0` (CPU execution). Its runtime metadata reports 5.1B total parameters and approximately 6.7 GB loaded. The machine has about 16 GB RAM with approximately 3 GB free at the time of inspection; two other CPU models were also resident with expiry dates centuries ahead. Recent Ollama logs showed calls lasting approximately 45–83 seconds. Connection latency and a cold model load were therefore not the main observed delay. No inference benchmark was run.

For a selected local model that supports vision, one compact screenshot request now reads the relevant questions, identifies the next one or two input targets, and chooses the answers. It avoids generating a full page inventory and a separate answer request before the first click. Subsequent screenshots reread previously observed fields and verify actual input state. Structured local output uses JSON mode, a smaller token budget and a 1440-pixel maximum capture edge. Screen generation has a 45-second first-token limit, a 15-second idle limit and a 75-second total limit; the separate answer path has a 60-second total limit. Progress distinguishes waiting for screen reading from selecting answers.

Ollama warm-ups are shared for concurrent requests for the same model, have a 60-second deadline, and start when a saved local selection is restored as well as when the picker changes. Switching releases a previous model explicitly warmed by this Sakhi instance after its active generations finish, and cancels its obsolete warm-up. The default resident period is five minutes instead of indefinite pinning; an explicit `OLLAMA_KEEP_ALIVE` setting remains respected. Models previously pinned by the old process require restarting Ollama once to clear those old allocations.

The full frontend/backend build passed, and all 12 focused provider checks passed using mocked requests, including loading, structured output and deadlines. PowerShell controller syntax also passed. No browser forms, screen input, live inference or Electron launch is part of this follow-up. CPU vision latency after the change remains unmeasured. The output and keep-alive options follow the [Ollama chat API](https://docs.ollama.com/api/chat) and [load/unload API](https://docs.ollama.com/api/generate).

## Follow-up: exact model selection and OpenRouter 402

The user's provider and model are now pinned to each turn with an isolated async request context. Provider adapters reject mismatched model calls before making a request. Screen reading, task generation, research reasoning and image drawing inherit that selection. Provider failures and offline detection no longer cause automatic cloud/local/model substitutions, and the old frontend runtime fallback was removed. Tasks with no model selection can resolve the configured default once and then keep it fixed.

OpenRouter HTTP 402 responses that explicitly state an affordable token allowance receive one retry with 90% of that allowance, provided it allows at least 128 tokens. The retry retains the exact endpoint, API key, model and messages. Other credit errors are reported directly; streaming failures are not replayed. This does not override provider quotas or create credits.

The OpenRouter catalog checked on 6 October lists `inclusionai/ling-3.1-flash` with zero prompt/completion pricing but only `text` input. The earlier vision selection code scanned other models and could pick Mistral first, causing a paid request the user had not selected. A text-only selection now produces an explicit capability error and leaves the model unchanged. Source: [OpenRouter model catalog](https://openrouter.ai/api/v1/models).

All 26 focused provider/agent checks passed with mocked model requests and tool execution. No live form or paid API calls were made for validation.
