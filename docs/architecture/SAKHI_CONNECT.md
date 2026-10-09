# Sakhi Connect

Written for: whoever works on this next, including future-you.

One Sakhi, several devices, one workspace. The phone is where you say what you
want; the desktop is where things happen; the workspace is the same on both.

---

## The shape of it

```
  Phone  ──────────────┐
                       │   HTTP + SSE over your own wifi
  Desktop UI ──────────┤
                       ▼
              Sakhi backend (:3007)
                       │
     ┌─────────────────┼──────────────────┐
     ▼                 ▼                  ▼
  Workspace       Sync log          Action registry
  store           (incremental)     (what the OS can be asked to do)
     │                 │                  │
     └────────► SQLite ◄──────────────────┘
```

There is no cloud. The desktop that holds the SQLite file **is** the workspace,
and the phone is a client of it. That follows from the app being local-first:
there is no account to hang a workspace off, so the machine that already owns
the data owns it.

The practical consequence: **both devices must be on the same wifi**, and the
desktop must be running. That is stated in the UI rather than discovered.

---

## Pairing

| Step | Who | What happens |
|---|---|---|
| 1 | Desktop | Opens a session: an id, six digits, 60 seconds. |
| 2 | Phone | Claims the code — by scanning the QR, or typing it. Grants nothing. |
| 3 | Both | Each confirms, naming the other device. |
| 4 | Phone | Collects a token, once. It is erased from the row as it is handed over. |

**The QR carries no credential.** It encodes
`http://<lan-ip>:5173/?m=1&pair=<code>` — a URL the phone's own camera opens,
which is why there is no scanner in the app and no decoder library in the
bundle. Someone who photographs the screen gets a code that is useless without
the user pressing Connect on the desktop, and useless entirely after a minute.

Tokens are stored as SHA-256. The table is not a list of working credentials,
and revocation clears both the hash and a `revokedAt` stamp — two independent
reasons a disconnected device stops working, because a security property
resting on one boolean being read correctly everywhere is a property resting on
a code review.

There are no JWTs. Every authenticated request looks the device up, which costs
one indexed read and buys revocation that takes effect on the very next
request.

---

## Sync

Devices never exchange databases.

1. Read a snapshot once; remember the sequence number it came with.
2. Hold a stream open. Each change arrives as one record, carrying the entity
   itself — so applying it costs no round trip.
3. On reconnect, ask for everything after the last sequence number seen.

Step 3 is the one that matters. A phone in a pocket, a laptop asleep, a wifi
drop mid-sentence — all the same case, all one small range request.

`seq` is a database autoincrement, so ordering is total and assigned by the one
writer. `eventId` is unique, so a delivery retried after a dropped socket
inserts nothing the second time and a flaky network cannot duplicate a task.

**There is no "Sync now" button, and there should never be one.**

### What the log carries

Workspace entities only: projects, tasks, notes, calendar events. Remote
actions are deliberately *not* in it — they are short-lived exchanges between
two devices with their own channel. Logging them meant a reconnecting phone
replayed *action created, state queued* over the finished state it had just
fetched, and three cancelled actions came back as three cards claiming Sakhi
was still working.

### Conflicts

Every entity carries a `version`. An update may pass the version it read; if
the row has moved on, the write is refused with `409` and **both sides** come
back so the client can show the conflict. Newer data is never destroyed
silently. Callers with nothing to conflict with — a voice command — pass no
version and write unconditionally.

---

## Commands

One sentence in, one thing done.

```
  "create a project called PackCheck India and add a note about OCR"
            │
            ├── fast patterns ────► plan          (no model, no round trip)
            │
            └── model ────────────► plan          (what, never how)
                                      │
                                      ▼
                              validate + execute   (deterministic)
```

**The model decides WHAT, never HOW.** It emits named intents with fields. It
never emits a command, a path, or anything executed as written — the executor
looks each intent up in a table and runs code that was already there. A model
that hallucinates a capability gets a rejected plan, not a shell.

Anything that turns out to be ordinary conversation is handed to the existing
chat pipeline, which already knows how to reason, use tools and stream. The
phone is not given a second, lesser assistant.

### Compound commands work

"Create a project called Smart Waste and add a note saying the goal is to
redistribute surplus food" is two steps, and the note lands in the project the
first step just created. Steps share a running context, which is also what
makes "add a task to it" resolve.

### Ambiguity is asked about, not guessed

Two projects match what you said? You get a question. Filing a note under the
wrong project is invisible until you go looking for it.

### The planner budget

Planning sits in front of every command, so a provider that never answers would
hang it. The budget is a **stall guard, not a latency target**, and it is far
more generous for a local runtime (60s) than a hosted one (15s). A model on
your own GPU takes tens of seconds for this prompt where a hosted one takes
two, and cutting it off at a cloud-shaped deadline does not make it faster — it
just silently demotes every command to chat and nothing you asked for happens.
That regression is why the numbers are split.

---

## Desktop actions

Declared once in `server/src/remote/registry.ts`, nowhere else. Adding a
capability means adding an entry — not touching the planner, the permission
gate, the queue, or the phone.

Each action declares its name, title, permission scope, risk, parameters and
executor. Parameters are validated and coerced before anything runs; unknown
keys are dropped rather than passed through.

```
queued → planning → waiting_for_permission → executing → completed
                                                  ↑    ↘ failed
                                  waiting_for_input    ↘ cancelled
```

**An executor may stop and ask.** It throws `NeedsInput(param, question,
choices)` before doing anything, the row parks in `waiting_for_input` with the
question stored in `prompt`, the phone renders the choices, and
`POST /actions/:id/answer { value }` writes the answer into the params and runs
the action again from the top. The answer must be one of the ids that were
offered — the phone picks from a list the desktop wrote, it does not supply
values of its own.

Every transition is written and pushed, so the phone's card shows state that
exists rather than an animation timed to look plausible. The progress bar is
indeterminate on purpose: the executor reports named steps, not percentages,
and a bar that pretends to know how far along it is would be making it up.

**Terminal states are final.** Without that guard, Stop pressed during setup
did nothing visible — the cancel was written and the run loop wrote `executing`
straight over it a moment later.

**Interrupted actions are closed out on boot.** `planning` and `executing` are
in-process states; a row still in one when the server starts belongs to a
process that is gone. Left alone it shows forever as a card saying Sakhi is
working, with a Stop button that stops nothing.

---

## Browser profiles

"Open YouTube" used to start Playwright's own Chromium: signed out, no
history, none of the user's accounts — a guest browser. That is the right
tool when the assistant has to *read the page back*, and the wrong one when
the person just wanted their YouTube in their Chrome.

So `browser.open`, `browser.search` and `browser.playVideo` take a `profile`,
and **ask for it when it is missing** — always, even with one profile, because
"it opened in the wrong account" is invisible until something is missing.
`server/src/remote/browserProfiles.ts` reads each installed browser's
`Local State` (Chrome, Edge, Brave — the same JSON their own profile pickers
use) and opens a URL with `--profile-directory=<dir>`, which the browser
honours whether or not it is already running. The assistant's automated
Chromium stays on the list as the last choice, `sakhi`.

```
GET /browser/profiles     [{ id: "chrome:Profile 1", name, email, lastUsed, … }]
```

**Playing a video in a real profile means the page cannot be driven**, so the
YouTube search is resolved server-side instead: the results page embeds its
data as JSON and the first `videoRenderer` is the first video the person
would have seen. The chosen profile then opens `watch?v=` directly. Media
keys from the phone work on it from there, as with anything else playing.

## Files

The laptop's disk, browsable from the phone. `/api/connect/files/*`, module
`server/src/remote/files.ts`, phone UI `src/mobile/FilesTab.tsx`.

```
GET    /files/roots                     drives + Home, Desktop, Documents, Downloads, OneDrive…
GET    /files/list?path=&hidden=1       one folder's entries, folders first
GET    /files/stat?path=
GET    /files/search?path=&q=           name search under a folder; bounded (60 hits, 4000 dirs, 4s)
GET    /files/content?path=&download=1  the bytes; Range supported so video scrubs; token may be ?token=
POST   /files/upload?path=&name=        raw body, up to 512MB, refuses to overwrite unless &overwrite=1
POST   /files/mkdir     { path, name }
POST   /files/rename    { path, name }
DELETE /files?path=                     Recycle Bin / Trash where the OS has one, rm otherwise
```

**It is a browser, not a tool.** No model is involved; the phone asks for the
folder the user tapped and gets it. That is why nothing here is sandboxed to a
folder — the gate is the `files` scope, which a new phone does not have and
only the desktop can switch on (Devices → Manage → File access).

Listings are not audited, because a person browsing would drown the action
history. Every download, upload, rename, folder and delete is.

The phone's viewer shows what a browser can render itself — images, video,
audio, PDF, text (first 512KB) — and offers **Download**, **Open in browser**
and **Open on laptop** (`system.openFile`) for the rest.

---

## Screen mirroring & control

The laptop's screen, live on the phone, with tap-to-click and a soft keyboard.
`/api/connect/screen/*`, behind the `remote` scope (off by default, desktop
grants it). Module `server/src/remote/agent.ts`, phone UI
`src/mobile/ScreenTab.tsx` (opened from the device card on Home).

```
GET  /screen/frame?w=&q=     one JPEG of the primary screen, scaled to w, quality q
POST /screen/input           { events: [ move | click | wheel | key | text ] }
```

Coordinates are **normalised 0..1** and the cursor is positioned with an
**absolute** `mouse_event` (`MOUSEEVENTF_ABSOLUTE`), which maps 0..65535 across
the primary monitor regardless of display resolution or scaling. This is the
fix for "taps do nothing": the old path multiplied 0..1 by the real pixel
resolution and fed that to `SetCursorPos`, which uses the process's
DPI-*virtualised* space — so on a display at 125/150% scale every tap landed
well past where it should, usually off-screen. Absolute positioning needs no
screen-size lookup and is correct on every display. The frame is letterboxed to
the desktop's real ratio (never stretched); the phone reconstructs the painted
picture's rectangle so a tap in a letterbox bar is dropped, not clamped.

The `remote` scope is itself "screen mirroring **plus** mouse/keyboard control",
so a device granted it drives input inside the mirror; the standalone
`mouse`/`keyboard` scopes gate the assistant's own control, a separate axis.

## Remote unlock

Signing in to the Windows lock screen from the phone — by fingerprint, PIN or
password, the same three the laptop has. `/api/connect/power/unlock*`, behind
the `power` scope. Module `server/src/remote/power/unlock.ts`; phone UI is
the Unlock slot in `src/mobile/DeviceCard.tsx`.

```
GET  /power/unlock/status    { supported, helper }         is it possible, is the helper installed
POST /power/unlock           { method: pin|password, secret } attempt sign-in; 409 needs_helper, 401 rejected
```

**The lock screen shows whichever method was used last.** After a fingerprint
sign-in that is a screen with no text field at all, and typing a password into
it does nothing — which is what the first version did. The helper is now told
which method the secret is for and steers the screen first: *Sign-in options*
→ the PIN or Password tile → the field, found by name through UI Automation
on the secure desktop (Narrator works on the sign-in screen for the same
reason), then types. A numeric PIN submits itself; Enter is pressed only while
the lock screen is still there, so it cannot land on the desktop afterwards.

**Fingerprint is the phone's, not the laptop's.** The laptop's reader needs a
finger on it; nothing remote can press it. What the phone can do is keep the
PIN or password in its own hardware-backed store and release it only after
its own biometric check — `SakhiBiometric.java` in the Android app, an
AES key in the Keystore that requires a strong biometric for every use, the
cipher unlocked inside `BiometricPrompt`. The first fingerprint tap asks
which credential to keep; after that it is touch-and-open. The secret is
never on the server and never in the browser client, which is why the option
only lights up in the packaged app.

A locked session runs LogonUI on the **secure desktop** (`WinSta0\Winlogon`),
which a normal user-level process — the Sakhi server — cannot type into. Only a
**LocalSystem** process in the interactive session can. So real unlock needs a
one-time privileged helper: `scripts/unlock-helper/SakhiUnlock.cs`, installed as
a service by `scripts/install-unlock-helper.ps1` (admin). The server hands the
password to it over the loopback pipe `\\.\pipe\sakhi_unlock`; the password is
never stored or logged. Without the helper the route returns `needs_helper` and
the phone offers to install it. **Experimental**, and Smart App Control blocks
the unsigned helper until turned off.

**Why capture is per-request, not a stream.** Windows Defender's script
scanner blocks a long-lived PowerShell that loops grabbing the screen — that is
the shape of a screen-recording RAT — and also blocks any script that both
captures the screen and synthesises input. So each frame is one short-lived
capture that writes a JPEG to a temp file and prints only the dimensions (the
same shape as the existing screenshot tool, which the AV allows), and each
click/keypress is its own small process using the same `mouse_event` /
`keybd_event` pattern as the desktop's click tool. The cost is frame rate — a
few frames a second, not video. Smooth video would need a signed helper the AV
trusts; that is deliberately left for later.

Windows only for now; other platforms return `501` and the phone says so.

## Media

What is playing on the laptop and control of it, behind the `media` scope (on
by default — it changes nothing you cannot change back). Module
`server/src/remote/media.ts`, phone UI `src/mobile/MediaBar.tsx` (appears on
Home only while something is playing).

```
GET  /media/now              title, artist, app, status, position, duration
POST /media/:op              playpause | play | pause | next | previous | volumeup | volumedown | mute
```

This reads Windows' own media-session layer — the same one the volume flyout
uses — so it controls **a YouTube tab in Chrome or Edge** as readily as
Spotify: play the video once on the laptop and the phone drives play / pause /
skip from then on, no browser on the phone in the way. Control is by media
key, which every player honours and which draws no AV flag.

## Lock, sleep and the things software cannot undo

Locking and sleep are **one-way from the phone**, and this is stated in the UI
rather than discovered. Windows will not let any program dismiss the lock
screen (it is a secure desktop that needs the password) or wake a machine from
sleep (the backend is suspended with it). The remote answer to "I still want
to use it" is **Mirror & control**, not Lock — it keeps the session open and
reachable. Restart and shutdown remain, and stay `high` risk.

## Permissions

Two independent gates, and the narrower wins.

- **Autonomy** (existing, `tools/permissions.ts`) — how much Sakhi may do
  without asking.
- **Device scopes** (new) — which capabilities *this phone* has at all.

A phone with `screen: false` cannot ask for a screenshot however autonomous
Sakhi is allowed to be.

`files` is off by default. Everything else on the default list is visible and
reversible — a tab can be closed, a screenshot deleted — while file access
reaches data you may not get back, and nothing in the first run needs it.

`power` is on. Locking and sleeping from a phone is most of why you pair one,
and neither loses anything; restart and shutdown are `high` risk and always
stop and ask, whatever the switch says.

Typing and clicking are `high` risk and **always** stop and ask, whatever is
switched on: they go wherever the cursor happens to be, including a terminal or
a password field.

Permissions are changed on the desktop only. A phone that could widen its own
grants would make the whole model decorative.

Every action, pairing and permission change is written to the audit log,
readable in Devices. A capability like this without a record of its use is not
something a person can supervise.

---

## Running it

```bash
npm run dev          # web on :5173 (LAN), api on :3007 (LAN)
```

Both now bind to `0.0.0.0` rather than loopback — a phone cannot reach
`127.0.0.1` on someone else's machine, and that is the whole point.

Desktop → account menu → **Connect phone**. Scan, or type the code.

---

## Known limits

**Voice on the phone needs a secure context.** Browsers refuse
`getUserMedia` on plain `http://`, and they make no exception for private LAN
addresses. Over wifi the phone's microphone button therefore explains itself
instead of failing on tap, and typing does everything voice does. Putting the
app behind HTTPS or a tunnel makes it work with no code change. Voice on the
desktop is unaffected.

**Same wifi, desktop running.** See the top of this document for why. Desktop
actions requested while it is off are queued and run when it comes back; the
workspace itself keeps working on the phone regardless.

**One workspace.** The schema is written for several (`workspaceId` is
everywhere) but only `default` is created. Multi-workspace is a data change,
not a rewrite.

---

## Where things live

| Path | What |
|---|---|
| `server/src/workspace/` | Identity, the entity store, audit |
| `server/src/sync/` | The incremental change log |
| `server/src/devices/` | Pairing, tokens, permission scopes |
| `server/src/remote/` | Action registry, queue, OS primitives, device bus |
| `server/src/remote/power/` | Power providers per OS, Wake-on-LAN, the state model |
| `server/src/remote/sysinfo.ts` | CPU, memory, disk, battery, GPU, uptime |
| `server/src/intents/` | Classification, planning, deterministic execution |
| `server/src/routes/connect.ts` | The whole cross-device API, under `/api/connect` |
| `src/connect/` | Shared client, live workspace hook, desktop pairing + devices |
| `src/mobile/` | The phone client (`FilesTab.tsx` is the file browser) |
| `server/src/remote/files.ts` | Directory listing, streaming, search, upload, rename, delete |
| `apps/mobile/` | The same client, packaged as an installable Android app |

The API is mounted under `/api/connect` rather than the root. Several of its
names — `/events`, `/tasks`, `/projects` — already mean something else on the
single-device API, and an unprefixed mount silently shadowed them, including
the SSE stream the entire desktop UI reads.
