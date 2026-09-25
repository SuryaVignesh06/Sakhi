# Decisions

Resolutions to the three contradictions identified in the remediation
directive, Section 4. Each was proposed, argued against where the working tree
justified it, and confirmed before any code changed.

Superseded decisions stay in this file with their replacement linked. The
history is the point.

---

## A — Dashboard layout authority

**Status:** active · confirmed · origin: user

**Context.** The specification defines a header band (greeting, date, rotating
slogan, CPU%, memory%, matrix clock), then four project counters, then
Calendar / Today's Tasks / Currently Working On, then Analytics / Reminders /
Project List, then Project Overview / Time Tracker. The built dashboard leads
with four tiles, has no greeting, no CPU or memory readout, no calendar tile
and no today's-tasks tile, and buries the matrix clock inside the Time Tracker.

**Options considered.**

1. Specification wins — rebuild the dashboard to the specified layout.
2. Working tree wins — keep the built layout, amend the specification.

**Decision.** The specification wins. Implemented in Phase 10.

**Reason.** The tiles the built dashboard is missing are the ones carrying
daily utility: what is on today, what is due, what the machine is doing. The
built layout leads with counters, which are the least actionable thing on the
page.

**Consequence — the sequencing is stricter than "after the data exists".**
The specified tiles split three ways by source:

| Tile | Source | Available |
| --- | --- | --- |
| CPU %, memory % | `GET /system` | today |
| Greeting, date, slogan | none needed | today |
| Four project counters | `GET /projects` | Phase 0 |
| Calendar | `Event` model | **Phase 6** |
| Today's Tasks | `Event` + `Task` scheduling | **Phase 6** |

Phase 10 therefore has a hard dependency on Phase 6, not a soft one. The
calendar is frontend-only today (`src/CalendarView.tsx:185` reads
`localStorage`; there is no `Event` model and no event endpoints), so building
the Calendar and Today's Tasks tiles before Phase 6 would reproduce exactly the
Law 2 violation Phase 0 exists to remove.

**Also settled.** The counter row takes the specification's *Completed* label,
not the built *Ended Projects*.

---

## B — Visual system reconciliation

**Status:** active · confirmed · origin: user

**Context.** The dashboard direction calls for dark `#101010`, monochrome, thin
borders, large rounded cards, minimal gradient and glow. The broader UI system
describes dark translucent surfaces, ambient upper-left light and gradient
border shine. Both are written down; neither governs.

**Options considered.**

1. Enforced allowlist — split the two, strip translucency from structural chrome.
2. Document the split only — write the rule, leave existing declarations.
3. Keep glass on chrome — reject the monochrome direction for structural surfaces.

**Decision.** Enforced allowlist.

The monochrome token system governs **all structural surfaces** — cards,
panels, rails, tables, forms, menus, modals.

Translucency, ambient light and shine borders are permitted **only** in:

- `src/components/VoiceAgentOverlay.css`
- `src/DesktopWidget.css`
- `src/GlassSurface.css`
- the orb

These are deliberately not application chrome. Everything else is opaque token
surfaces. A `backdrop-filter` outside that allowlist is a review failure.

**Reason.** Three arguments, in descending weight.

*Measured scale.* There are **163** `backdrop-filter` declarations across
`src`. Only **8** sit on the four allowlisted surfaces. The remaining 155 are
structural chrome, concentrated in `index.css` (101), `ProjectsView.css` (12)
and `CalendarView.css` (11). This is not a documentation exercise.

*Performance.* Translucent chrome over an animated canvas asks the compositor
to re-blur a slice per surface per frame. The Projects grid gave every card its
own `blur(24px) saturate(180%)`; a flat tinted fill is indistinguishable at
card size and costs nothing.

*Consistency.* The dashboard, Settings and Projects have already been converted
to opaque token surfaces. Option 3 would require reverting that work.

**Consequence.** The rule is stated at the top of `src/design-system.css`.
Declarations are stripped opportunistically — as a file is touched for other
work, not as a separate sweep, so the change lands with something that
justifies re-testing it.

---

## C — Voice surface primacy

**Status:** active · confirmed · origin: user (reframed by agent, adopted)

**Context.** The directive proposed making the frameless widget the primary
system assistant and demoting the full-screen overlay to an opt-in focus mode,
on the stated grounds that two implementations exist and one should win.

**The premise did not hold.** Both surfaces are already thin renderers over a
single owner:

| File | Lines | Role |
| --- | --- | --- |
| `src/useVoiceCall.ts` | 507 | the state machine; one funnelled `setState` |
| `src/components/VoiceAgentOverlay.tsx` | 209 | props only; its two refs are scroll bookkeeping |
| `src/DesktopWidget.tsx` | 117 | one `useState` mirroring IPC |

`DesktopWidget.tsx` says so in its own header: *"State arrives over IPC from the
main window, which owns the actual call."* `VoiceAgentOverlay`'s `CallState`
union is documented as *"Mirrors the state machine in useVoiceCall."*

"Do not maintain two" was already satisfied. Declaring a primary surface would
not collapse a duplicate — it would be a UX judgement in architectural
clothing, and it risks pulling Phase 1 behaviour toward the widget when that
behaviour lives in neither surface and belongs in neither.

**Options considered.**

1. As written — widget primary, overlay demoted to focus mode.
2. Counter-proposal, machine stays client-side — ratify the current relationship.
3. Counter-proposal + server-side machine — ratify, and migrate the machine.

**Decision.** Option 3.

- **No surface is primary.** Widget is ambient presence; overlay is focus mode.
  Both remain pure projections. This is the relationship that already holds, so
  ratifying it costs nothing.
- **The state machine moves to `server/src/voice/state.ts` in Phase 1**,
  emitting every transition over the existing SSE stream.
- `useVoiceCall` becomes a subscriber and is substantially rewritten.
- The widget subscribes directly instead of being relayed through the main
  window over IPC.

**Reason.** The real architectural win available here is not primacy, it is
removing the IPC relay. The widget is a separate renderer process reached by
relay from the main window, and that relay is already a known failure point —
`DesktopWidget.tsx` carries a comment recording that the widget *"sat there
claiming to be idle while a tool was running"* because its state list had
drifted from the machine's. A server-side machine that both surfaces subscribe
to removes the class of bug, not the instance.

**Consequence.** Phase 1 is a rewrite of `useVoiceCall`, not an extension of
it. Budget accordingly.

---

## Related

- Ground-truth corrections that changed the size of Phases 1 and 6:
  [`FINDINGS.md`](FINDINGS.md)
