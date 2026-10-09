# Debugging

The development chat includes a collapsible Computer Use debugger driven entirely by backend events: selected model, phase, proposed/executed action, confidence, retries and verification. Existing Dynamic Island progress shows observing/planning/clicking/typing/scrolling/verifying/waiting/final review/completion/failure. ScreenGlow uses its original leases.

`SAKHI_COMPUTER_DEBUG=true` enables the bounded in-memory `ComputerUseDebugger` trace on non-production servers. It records observation IDs, coordinate space/viewport, non-password element IDs/types/bounds, action IDs/types/coordinates and verification. It deliberately retains no screenshot pixels, input values or secrets. Screenshot inspection remains in the existing capture/model pathway rather than a second public debugger service.

A frozen reading phase can be isolated to native observation versus selected-model generation using emitted phases. Model completion timeouts are explicit. Inspect the exact selected model's image capability; a text-only model cannot interpret inaccessible pixels. Do not "fix" a failure by selecting a different provider automatically. Keep live user testing separate from mocked build checks.
