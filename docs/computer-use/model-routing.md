# Model routing

All Gemini, OpenAI, Anthropic, OpenRouter, Ollama and LM Studio transports use the existing Provider interface and bounded `completeText`. `SelectedComputerProvider` normalizes their output to the shared protocol. Native tools do not require model-native function calling.

The user's provider/model selection is immutable. Observation, quiz reasoning, form answers, recovery and general desktop decisions use that selection. No fallback to Astra, Sol, Mistral or another key is allowed. This explicitly overrides the pasted prompt's automatic provider-routing examples. Unsupported image input is reported only when pixels are needed; text-only models can operate semantic DOM/UIA controls.

Stored profile facts with exact semantic field matches can be filled deterministically without any model request. Explicit field details in the current request suppress this fast path. Missing personal facts cannot be invented, even by a high-confidence model.

Local image reading can combine observation and one answer/action in one request. Semantic observations avoid that image request entirely. All selected transports receive the shared system layer. Model requests have first-token, idle and total deadlines; cancelling the task aborts them. OpenRouter 402 token-budget retries retain the exact endpoint, key and model and retry only a rejected request with a smaller budget.

Small model names/parameter counts do not guarantee fast CPU inference. This engine reduces redundant reading; actual latency still depends on the chosen model/runtime/hardware and prompt size.
