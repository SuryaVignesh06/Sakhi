# Action protocol

`ComputerAction` includes actionId, type, target ID/label or coordinates, confidence, reason, requiresConfirmation, plus literal value, keys, direction/amount or drag destination as appropriate. Model output is normalized by `SelectedComputerProvider`; unsupported actions, non-finite confidence and malformed input are rejected.

Types: CLICK, DOUBLE_CLICK, RIGHT_CLICK, MOVE_MOUSE, DRAG, SCROLL, TYPE, KEY_PRESS, HOTKEY, WAIT, SELECT, CHECK, UNCHECK, FOCUS_WINDOW, SWITCH_WINDOW, OPEN_URL, COPY, PASTE, SCREENSHOT, SUBMIT, BACK, FORWARD, UPLOAD.

| Action | Executor / constraint |
| --- | --- |
| TYPE/SELECT/CHECK/UNCHECK | Observed DOM/UIA field, exact value/state readback. TYPE replaces the field, never guesses current focus. |
| CLICK/SUBMIT | Observed semantic ID, or vision point bounded to the capture. Final/sensitive actions require authorization. |
| Double/right click, move, drag | Existing Windows C# pointer path, window/geometry/occlusion checks. |
| SCROLL | Observed panel, at most one viewport, then verify changed state. |
| Key/hotkey | Supported literal key codes, freshly checked observed focus. Enter/Delete/close shortcuts require confirmation. |
| Window focus/switch | Observed window ID and exact title, fresh target observation after switching. |
| OPEN_URL/BACK/FORWARD | Existing browser driver or guarded native browser navigation. New URLs must be explicit user-requested http/https addresses. |
| COPY/PASTE | Existing clipboard tool. Copy reads back; paste targets an observed field and verifies its value. |
| WAIT/SCREENSHOT | Bounded wait or new observation. Neither proves the goal completed. |
| UPLOAD | Form engine only, selected attachment IDs, DOM upload verification. Native/vision-only file inputs may require the user. |

Capabilities depend on the current driver; an unavailable gesture returns an explicit failure rather than an invented success. Completion requires explicit observed checks, or a form submission receipt. A sent input packet alone is not a completed task.
