# Findings

Things noticed that were **not** fixed where they were found, per the working
protocol's scope discipline. Each carries a file and line so it can be picked
up by the phase that owns it.

Two kinds of entry:

- **Ground truth** — corrections to the remediation directive's own §2, found
  while confirming it against the working tree. These change phase sizing.
- **Observed** — incidental problems found during a phase, deferred.

---

## Ground truth corrections

### GT-1 · Barge-in exists — Phase 1 scope shrinks

Directive §2.3 lists "No barge-in" among what is missing entirely. It is built
and on by default.

`src/useVoiceCall.ts`

- `bargeIn = true` in the options destructure (line ~127), held in `bargeRef`.
- On speech start while speaking: `out.current?.stop()`, buffer trimmed to a
  0.25s pre-roll, `setState('interrupted')`, re-sync after 220ms (lines ~324).
  The comment explains the trim: *"The buffer at this instant is mostly
  loudspeaker echo, so it is cut back to a short pre-roll — enough to keep the
  first syllable, not enough to transcribe Sakhi."*
- A raised threshold while speaking, so only a clearly present voice
  interrupts: `v.sensitivity = speakingNow.current && bargeRef.current ?
  BARGE_SENSITIVITY : 1` (line ~354).

Echo cancellation is already on the capture constraints in both
`src/speech.ts:49` and `src/useMicLevel.ts:43`
(`echoCancellation: true, noiseSuppression: true`).

**What §6.2 actually still needs:** a *measured* latency budget against the
200ms requirement, the `tts.interrupted` event carrying the character offset
reached, and explicit discard semantics for the unspoken queue. Instrumentation
and events — not construction.

---

### GT-2 · Sentence-level synthesis exists; synchronisation does not

Directive §2.3 lists "No sentence-level TTS synchronisation". Half of this is
built.

- `server/src/audio/tts.ts` already splits on sentences via
  `TextSplitterStream`, and its header records why: streaming the whole reply at
  once *"is what made speech stutter"* once a reply ran to several sentences.
- `src/useVoiceCall.ts:22` — *"Speech starts at the model's first full sentence
  instead of"* waiting for the complete reply.

**What §6.4 actually still needs:** the UI half only — `tts.segment_started`
and `tts.segment_completed` events carrying the sentence index, the
fixed-height scrolling transcript region, and the `text` / `text-3` highlight.

---

### GT-3 · Inactivity timeout — confirmed absent

No timeout of the shape §6.3 describes exists in `useVoiceCall.ts` or
`VoiceAgentOverlay.tsx`. The directive is correct. Builds as specified: a
derived predicate over the state machine, never a component `setTimeout`.

---

### GT-4 · Calendar is frontend-only — Phase 6 scope grows

Directive §11.1 asks whether the calendar week grid holds frontend-only state.
**It does.**

- `src/CalendarView.tsx:185` — `localStorage.getItem(STORE_KEY)`
- `src/CalendarView.tsx:325` — `localStorage.setItem(STORE_KEY, ...)`
- Zero `model Event` in `server/prisma/schema.prisma`
- No event endpoints; the single `/events'` route match is the SSE stream

This is a finished-looking surface over no persistence. Phase 6 is a from-scratch
foundation, not a gap-fill, and Decision A's Phase 10 tiles depend on it.

---

## Observed during Phase 0

### OBS-1 · `Project` has no status field

`server/prisma/schema.prisma` — `Project` carries `createdAt`, `updatedAt` and
`archivedAt`, but no status enum. Active vs. archived is derivable from
`archivedAt`; anything finer is not.

Consequence for the dashboard: *Total*, *Ended* and *Running* map honestly onto
count / archived / active. **Pending has no source at all** and is empty-stated
rather than mapped onto `Task.status`, which describes tasks, not projects.

Owner: whichever phase introduces project lifecycle state. Not invented here.

### OBS-2 · `Task` has no project relation

`server/prisma/schema.prisma` — `Task` relates to `Conversation`, not
`Project`. So per-project task progress cannot be computed, and the dashboard's
"Currently Working On" card has no source for its progress bar.

Blocks: a real progress figure on the active-project card; per-project task
rollups anywhere. Likely owner: Phase 6, which already touches `Task`
scheduling.

### OBS-3 · `src/components/Chat/` is a second, fabricating chat implementation

Ten files under `src/components/Chat/` implement a complete parallel chat UI
branded **"Eva OS"**. `App.tsx:42` imported `ChatPage` and never rendered it —
the import was the only reference anywhere, so the whole directory is dead.
The unused import has been removed; the files have not been deleted.

Why it matters beyond tidiness — it contains the repository's worst Law 1
violation, in `hooks/useChat.ts:118`:

```ts
replyText = `Eva AI: Received "${textToSend.trim()}". Local & cloud LLM services synchronized.`;
```

A fabricated assistant reply, invented entirely in the renderer, asserting that
services are synchronised. `StatusBar.tsx:15` likewise hardcodes
`Eva Event Bus: Active`.

It also carries the wrong product name across eleven strings, and is a second
implementation of a surface that `src/ChatView.tsx` already owns — prohibited
outright by the directive's final section.

**Recommendation: delete the directory.** Not done unilaterally because nothing
in this tree is committed yet, so a deletion is unrecoverable. Needs a yes.

### OBS-4 · Automations surface admits its own engine is absent

`src/App.tsx:799` — `title="The automation engine isn't running yet"`. Honest,
and consistent with Law 4, so it is left as-is. Phase 7 owns it.
