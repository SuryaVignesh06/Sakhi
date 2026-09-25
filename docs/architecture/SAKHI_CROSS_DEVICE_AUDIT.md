# Sakhi Cross-Device — Repository Audit

Phase 0. Written before any implementation work. Nothing in the desktop app was
modified to produce it.

Date: 2026-09-16 · Branch: `main`

---

## 1. Headline finding

**A cross-device system already exists in this repository.** It is called
Sakhi Connect, it is documented in `SAKHI_CONNECT.md`, and it already covers
pairing, device identity, permission scopes, workspace sync, an action registry
with a real lifecycle, an audit log, and a phone client.

The master brief was written as if starting from zero. It should not be
executed that way. The correct plan is **extend Sakhi Connect**, not build a
second, parallel cross-device stack beside it. Building `packages/protocol`,
`packages/device`, `packages/actions` and `services/signaling` from scratch
would duplicate `server/src/devices`, `server/src/remote`, `server/src/sync`
and `server/src/workspace` — which is exactly the "do not create duplicate
implementations" failure the brief itself prohibits.

---

## 2. Current architecture

```
  Phone browser  ──┐
                   │  HTTP + SSE, plain http, same wifi only
  Desktop (Vite) ──┤
                   ▼
        Express API  :3007  (binds 0.0.0.0)
                   │
   ┌───────────────┼────────────────┬──────────────┐
   ▼               ▼                ▼              ▼
 Workspace     Sync log       Action registry   Devices
 store         (seq log)      + queue + OS      pairing/tokens/scopes
   │               │                │              │
   └──────────► SQLite via Prisma ◄─┴──────────────┘
```

| Layer | Path | State |
|---|---|---|
| Electron shell | `electron/main.cjs`, `preload.cjs` | Spawns Vite (:5173) and the API (:3007), opens the window and a widget |
| Renderer | `src/` (React 18 + TS, Vite) | Three entry points from one bundle |
| Backend | `server/src` (Express 5 + tsx) | Single process; device tokens are the only auth |
| DB | `server/prisma/schema.prisma` → SQLite | Applied with `db push`, **no migrations directory** |

### Entry points — one bundle, three roots

`src/main.tsx` switches on the query string:

- `?widget=1` → `DesktopWidget`
- `?m=1` → `MobileApp` (the phone client)
- otherwise → `App` (the desktop UI)

This is the single most important fact for the brief's "do not change the
desktop" rule: **the phone client already mounts a completely separate React
root.** Mobile work touches `src/mobile/` and nothing the desktop renders.

---

## 3. What already exists (do not rebuild)

| Capability | Where | Notes |
|---|---|---|
| Pairing: 6-digit code, 60s TTL, QR, two-sided confirm | `server/src/devices/pairing.ts`, `src/connect/SakhiConnect.tsx`, `src/mobile/PairScreen.tsx` | QR carries a URL and a code only, no credential |
| Device identity + tokens | `server/src/devices/registry.ts` | Bearer token, stored SHA-256, revocable |
| Permission scopes (8) | `server/src/devices/permissions.ts` | browser, keyboard, mouse, screen, screenshot, apps, files, clipboard — `files` off by default |
| Action registry (18 actions) | `server/src/remote/registry.ts` | `system.*`, `browser.*`, `input.*`, `clipboard.*` |
| Action lifecycle + queue | `server/src/remote/queue.ts` | queued → planning → waiting_for_permission → executing → completed/failed/cancelled; interrupted rows closed on boot |
| OS primitives (Windows) | `server/src/remote/os.ts` | PowerShell: screenshot, type, key, click, scroll, app list/close, foreground window |
| Workspace store + sync log | `server/src/workspace/store.ts`, `server/src/sync/log.ts` | Incremental `seq`, `eventId` dedupe, `version` optimistic concurrency with 409 |
| Audit log | `server/src/workspace/audit.ts` | Every action, pairing and permission change |
| NL → intent → deterministic execute | `server/src/intents/` | The model emits named intents only, never commands |
| Cross-device API | `server/src/routes/connect.ts` (464 lines) | All under `/api/connect` |
| Client SDK | `src/connect/api.ts` | Shared by desktop and phone; SSE device stream with backoff |
| Device management UI | `src/connect/DevicesView.tsx` | Rename, permissions, disconnect, audit |
| Phone client | `src/mobile/` (~900 lines) | Command bar, execution cards, voice |

---

## 4. Gaps against the master brief

Ordered by how much architecture each one moves.

| # | Brief requirement | Status | Cost |
|---|---|---|---|
| 1 | Native mobile app (React Native, APK, `apps/mobile/`) | **Absent.** The phone client is a web app served by Vite | Large — a second client, or a native wrapper around the existing one |
| 2 | Works over the Internet (WebRTC / PeerJS / STUN / TURN / signaling) | **Absent.** LAN-only, plain HTTP | Large — new transport plus a hosted service |
| 3 | Power control (lock / sleep / restart / shutdown) | **Absent.** No power actions, no `PowerProvider` | Small |
| 4 | Device power-state model (ONLINE … POWERED_OFF) | **Absent.** Only `online: boolean` | Small |
| 5 | Wake-on-LAN | **Absent** | Small (needs hardware support) |
| 6 | Intel AMT / vPro | **Absent** | Medium (needs hardware support) |
| 7 | Remote file browser + allowed-roots config | **Absent.** The `files` scope exists but no file actions do | Medium |
| 8 | File transfer, chunked and resumable | **Absent** | Medium |
| 9 | Remote terminal (`TERMINAL_READ` / `TERMINAL_EXECUTE`) | **Absent.** Deliberately: nothing today runs a free-form shell | Medium — and the highest-risk item in the brief |
| 10 | Live screen streaming | **Partial.** One-off `system.screenshot`; no stream, no multi-monitor | Medium |
| 11 | Remote trackpad / keyboard surface on the phone | **Partial.** `input.*` actions exist; no gesture UI | Small |
| 12 | System info (CPU/GPU/RAM/disk/battery/uptime/latency) | **Absent** | Small |
| 13 | Notification forwarding both ways | **Absent** | Medium (OS-dependent) |
| 14 | Phone camera / microphone bridge | **Absent** | Medium (needs WebRTC and HTTPS) |
| 15 | Cross-device handoff ("continue on laptop") | **Absent** | Small |
| 16 | Activity timeline with filters | **Partial.** The audit log exists; unfiltered list only | Small |
| 17 | Cryptographic device identity (keypair, signed requests, replay protection) | **Absent.** Bearer token only | Medium |
| 18 | OS adapters (Windows/macOS/Linux) | **Absent.** `os.ts` is PowerShell throughout | Medium |
| 19 | Offline queue on the phone | **Absent** | Medium |
| 20 | Tests | **Absent.** No test runner and no test files anywhere | Medium |
| 21 | `docs/` tree | **Absent** before this file | Small |
| 22 | Shared protocol package | **Absent.** Types are hand-duplicated between `server/src` and `src/connect/api.ts` | Small, high value |

---

## 5. Integration points — safest first

1. **`server/src/remote/registry.ts`** — adding an action is one entry. The
   planner, permission gate, queue and phone all pick it up with no further
   edit. Power, files, terminal and system info all enter here.
2. **`server/src/devices/permissions.ts`** — one array plus one label. New
   scopes (`power`, `terminal`, `camera`, `microphone`, `notifications`) enter
   here and appear in the desktop Devices UI automatically.
3. **`server/src/routes/connect.ts`** — new endpoints under `/api/connect`,
   already isolated from the single-device API by that prefix.
4. **`src/mobile/`** — its own React root. Free to change.
5. **New `server/src/remote/os/` adapters** — move `os.ts` behind an interface;
   its callers already go through the registry.

## 6. Files that must NOT be changed

- Everything in `src/` except `src/mobile/`, `src/connect/` and `src/api.ts` —
  in particular `App.tsx`, `ChatView.*`, `ProjectsView.*`, `PlannerView.*`,
  `CalendarView.*`, `BooksView.*`, `SettingsView.*`, `Sidebar.*`,
  `design-system.css`, `index.css`.
- `electron/main.cjs`, beyond additive spawn/port handling.
- The existing single-device routes in `server/src/routes/index.ts`. Only the
  `api.use('/connect', …)` line belongs to this system.
- The existing AI pipeline: `server/src/agents/`, `orchestrator/`, `providers/`,
  `tools/`, `rag/`.

## 7. Files likely to need small additive changes

`server/src/routes/connect.ts` · `server/src/remote/registry.ts` ·
`server/src/devices/permissions.ts` · `server/prisma/schema.prisma` ·
`server/src/remote/os.ts` (refactored behind an interface) ·
`src/connect/api.ts` (client bindings for new endpoints) · `src/mobile/*`

## 8. Dependencies

**Reusable:** `qrcode` (already a dependency, already drawing the pairing QR),
`ws`, `express`, `@prisma/client`, `playwright` (browser control), `zod`.

**Would need adding**, depending on the decisions below:

- Internet transport: `peerjs` / `simple-peer`, plus a signaling service and a
  TURN server (coturn, or hosted).
- Native mobile: the whole React Native toolchain, Android SDK, JDK.
- Terminal: `node-pty` (native build step).
- System info: `systeminformation`.
- Wake-on-LAN: `wake_on_lan`, or a raw UDP socket, which is nearly as short.
- Tests: `vitest`.

## 9. Risks

1. **Terminal execution is the single largest risk in the brief.** Everything
   the AI layer does today is deterministic — the model emits named intents and
   never a command string. A remote shell removes that property for anything
   that can reach it. It needs its own scope, its own confirmation policy, and
   it should not be reachable over an Internet transport by default.
2. **Internet exposure.** The API currently trusts loopback as "the host":
   `src/connect/api.ts` says so outright — the desktop calls with no token and
   is recognised because it is on loopback. The moment the transport is not a
   LAN, that assumption becomes an authentication bypass.
3. **Tokens are bearer credentials.** No signing, no replay protection, no
   expiry. Adequate on a home LAN; not adequate on the Internet.
4. **Plain HTTP.** Fine on a LAN, unacceptable over the Internet, and already
   blocking phone voice (`getUserMedia` needs a secure context). A camera or
   microphone bridge is blocked for the same reason.
5. **No migrations.** The schema is applied with `db push`. Adding tables for
   files, terminal and power is safe; changing existing columns risks data.
6. **Windows-only OS layer.** Every primitive is PowerShell. macOS and Linux
   support means a new adapter per platform, not a tweak.
7. **No tests at all.** There is no safety net under any of this.

## 10. Unknowns

See the accompanying question set. The ones that change the architecture rather
than the feature list: native versus web mobile client, Internet versus LAN,
whether the remote terminal is in scope, and whether device identity moves to
keypairs.

---

## Appendix — fault found during the audit

**"The QR is failing to fetch."** Reproduced and diagnosed: the Vite dev server
was running on :5173 but the API on :3007 was not, so
`POST /api/connect/pair/session` never reached anything and the pairing dialog
fell to its error stage showing the browser's bare "Failed to fetch".

The pairing code itself is correct. With the API started, the endpoint returns
a session, a six-digit code and a QR URL on the machine's LAN address.

Fix applied — client only, one function in `src/connect/api.ts`: a rejected
`fetch` is now turned into a readable `ApiError` naming the unreachable address
and the command that starts the backend, instead of surfacing "Failed to
fetch". No desktop UI was changed.

Start both halves with `npm run dev`, or launch Electron with `npm start`,
which spawns both.
