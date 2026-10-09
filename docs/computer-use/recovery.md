# Recovery

`RecoveryEngine` classifies stale targets, invalid output, uncertain grounding and unverified changes for bounded same-model re-observation. Authentication/credits/security issues require the user; unsupported actions stop honestly. Per-error retries are capped at two with an overall cap between verified progress, plus the form's loading/stale/action limits.

`LoopDetector` compares stable action/target/input with semantic screen fingerprints. Random action IDs, changing confidence or reasons cannot hide a repeated action on an unchanged screen. Recovery emits backend events; it never silently switches provider or blindly replays a batch.

Loading waits use the cancellation signal. Fresh native/DOM anchors detect page changes, replaced fields, window movement and covered controls. A successful input result without fresh state verification does not certify completion. Missing receipt after Submit stops without another submission.

Timeout recovery applies to every native observation, including post-dropdown inspection. An image-capable selection can switch to Win32 screen capture without first calling the stalled UIA provider again. A text-only selection gets a smaller accessibility scan instead of another model. Interrupted actions are checked against the next real observation before another action is planned; interrupted submission requires an observed receipt or user verification.

The native C# controller is compiled once per source hash and loaded from a per-user temporary cache on subsequent operations. Native document search stops at the first visible document; repeated question-group reads share snapshot context, and dropdown discovery is restricted to the target window and its owned popups. Changing observation backends by itself never verifies input.

Dialogs or layouts without safe grounding can require user help. Report "I couldn't safely determine the next action" rather than continue indefinitely or claim completion.

`control_covered` and `control_offscreen` enter bounded fresh-observation recovery rather than immediately failing the whole form. A covered semantic control can receive a targeted visual replacement only through the selected image-capable model; unrelated accessible controls keep their trusted IDs/state. Persistent coverage stops before scrolling past that question. Invalid checkbox states are returned as decision feedback to the same selected model, with no input sent from the invalid plan. The decorative Electron glow window is disabled for native window interaction; the interactive Stop widget stays enabled.
