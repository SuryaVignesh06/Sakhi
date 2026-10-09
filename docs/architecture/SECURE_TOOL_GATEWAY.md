# Secure Tool Gateway

Every action Sakhi takes on the machine — from any agent, shortcut, queued
action or scheduled job — is judged by one function, `guard`, in
`server/src/gateway/gateway.ts`, before the code that would carry it out is
called. This page says how that decision is made, where each execution
surface asks for it, and what to do when you add a tool.

## The decision

A request is normalised into a `ToolRequest` (who, which agent, which tool and
operation, which arguments, which files and addresses they resolve to), then
`decide()` runs these rules top to bottom. The first one that settles it wins.

| # | Rule | Outcome when it fires |
|---|------|-----------------------|
| 1 | **Identity.** The principal is unauthenticated or a revoked device — or its trust ended while the request ran: Sakhi was locked, the guest session closed, the request outlived its limit, the rule a scheduled run is bound to is no longer in force. | DENY `UNAUTHENTICATED` / `LOCKED` / `SESSION_EXPIRED` / `RULE_NOT_ACTIVE` |
| 2 | **Classification.** Unknown tool, unknown operation, malformed arguments, or a forbidden form of an operation (e.g. `git config` with a value). | DENY `UNKNOWN_TOOL` / `UNKNOWN_OPERATION` / `INVALID_ARGUMENTS` / `PROHIBITED_OPERATION` |
| 3 | **Prohibitions.** A user "block" rule, a blocked connector, a restricted location, a forbidden destination. | DENY — no approval, session grant or autonomy level lifts it |
| 4 | **Grants.** The agent does not hold the tool; the paired device does not hold the scope; a guest was not given it; a scheduled run's approved rule does not list it (or its folder, site, risk or action limit). | DENY `AGENT_NOT_PERMITTED` / `DEVICE_SCOPE_MISSING` / `GUEST_SCOPE` / `RULE_SCOPE_VIOLATION` / `RULE_LIMIT_REACHED` |
| 5 | **Resource scope.** A path outside every approved folder. | DENY `RESOURCE_SCOPE_VIOLATION`, or an approval if the user chose "ask" (never for a scheduled job) |
| 6 | **Approval.** Risk, effect and the autonomy level decide whether a person must agree — and who: a guest's request, and a high-risk action asked for by a matched voice, can only be approved by the verified owner (`OWNER_AUTH_REQUIRED`). | REQUIRE_APPROVAL, or ALLOW if a valid approval for this exact action exists |
| 7 | **Allow.** | ALLOW |

An approval is consulted at step 6 only, so it cannot reach back over 1–5.
When one arrives, the request is assessed again from nothing — policy, device
grants and real paths are all re-read — and the approval is spent against the
binding of the request as it stands then.

Nothing a model writes is an input: not its text, not a tool's description,
not a connector's annotations, not an argument like `"safe": true`. The
principal comes from the request's trusted context (below) or, for callers
that predate it, from the session's channel; the agent from an
`AsyncLocalStorage` entered by the agent loop.

## Before the gateway: the Security Supervisor

Every way of asking — typed, spoken, a paired phone, a scheduled run — is
admitted by `trust/supervisor.ts` before any agent sees it. The outcome is
`route` (with a frozen `RequestContext`), `auth_required` (the request is
parked server-side until the owner verifies for that request), or `deny`.

The context rides on the request handle to every `guard` call. It is not a
grant: `trust/context.ts` turns it back into a principal at each decision,
re-reading the lock, the guest session, the device's permissions and the rule.

| Piece | Where | What it is |
|-------|-------|------------|
| PIN | `trust/pin.ts` | Salted scrypt hash, DPAPI-sealed; attempts counted on disk and in memory; lockout after three misses. A correct PIN yields a single-use, one-minute **proof** for one named purpose — never a session-wide yes. |
| Owner-only voice | `trust/voice.ts`, policy `trust.ownerOnlyVoice` | **Off until the owner switches it on.** A local sherpa-onnx speaker model compares each spoken request with the enrolled profile, server-side, on the audio that was transcribed. A match is a convenience signal: high-risk actions still need the PIN. |
| Lock, owner session | `trust/session.ts` | Lock is persisted and stops every person-started request, including ones already running. |
| Guest Voice Mode | `trust/guest.ts` | A timed scope the owner starts with the PIN. Guests run as a `guest` principal; anything beyond reading inside the scope waits for the owner. Ends on its clock, on lock and on restart. |
| Rules | `learning/rules.ts` | Versioned, owner-approved bounds for work Sakhi does alone. A wider version waits while the approved one stays in force. |
| Learning Agent | `learning/learner.ts` | Proposes rules from the owner's own repeated, fully-allowed, completed turns. It sees operation names and folders from the gateway's ledger — never page text or tool output — and cannot approve anything. |

Routes: `/api/trust/*` (this computer only) and `/api/connect/security/*`
(a phone with the `security` scope; widening anything takes the PIN there
too). No route switches a check off.

### Risk and effect

Each operation is declared once in `gateway/catalog.ts` with an **effect**
(`read`, `open`, `control`, `write`, `commit`, `destroy`, `system`) and a
**risk** (`low`, `medium`, `high`). The catalogue is the allow-list: an
operation that is not in it does not run.

| Effect | manual | assisted (default) | autonomous |
|--------|--------|--------------------|------------|
| read | runs | runs | runs |
| open, control | asks | runs | runs |
| write | asks | asks | runs |
| commit (send, submit) | asks | asks | runs |
| anything **high** risk (delete, move, overwrite, system change, saved shell command) | asks | asks | asks |

A scheduled job has nobody to ask: high-risk operations are denied
(`NEEDS_USER`) and the rest follow the three "Scheduled tasks" switches, read
when the job runs.

### Approvals

An approval is bound to a hash of principal, agent, tool, operation, full
arguments, resolved resources and policy version. It is single-use, expires
(policy `approvalTtlSeconds`, 30 s – 30 min), and "don't ask again this
session" is per operation, in memory, never offered for high risk.

## Where each surface asks

| Surface | Enforcement point |
|---------|-------------------|
| Agent tool calls (Supervisor, specialists, custom agents) | `tools.invoke` → `guard` (`tools/registry.ts`); agent grant set by `runAgent` (`agents/specialist.ts`) |
| Router fallback, planner and task shortcuts calling a tool | same `tools.invoke`; fallback runs under the routed agent's grant (`agents/supervisor.ts`) |
| The planner's web lookup before the model is asked | `guarded` as `research.deep` (`planner/planner.ts`) |
| Task shortcuts acting directly (typing, saving, applying fixes) | `step` / `applyFixes` → `guarded` (`intents/tasks.ts`) |
| On-device commands (volume, sleep, clean storage…) | `tryLocalIntent` → `guarded` per rule (`intents/local.ts`) |
| Page read for "turn this page into a document" | `guarded` (`planner/planner.ts`) |
| Cross-device action queue | `precheck` at enqueue, `guard` immediately before the executor (`remote/queue.ts`) |
| Connected apps (MCP) | registered as tools → `tools.invoke`; annotations passed as untrusted hints (`mcp/manager.ts`) |
| Custom tools (saved commands / requests) | `tools.invoke`; shell metacharacters refused, saved commands always ask |
| Scheduled jobs | admitted by `admitScheduled`; run on a `job:` channel as a scheduled-job principal, bound to their rule when they have one. The outcome is read from the gateway's ledger (`judgeRun`), not from the agent's closing line |
| Phone driving the desktop assistant (`/connect/chat`) | runs on a `mobile:<deviceId>:` channel → device principal, scopes re-read per call |
| Verification retries | a recovery that changes the call declares it (`Recovery.as`) and is judged as that call |
| Background YouTube follow-up | disabled; "skip the ad" runs only as the guarded `local` command (`intents/local.ts`) |
| Phone file browser, unlock, device control (direct, not an agent) | device token + scope in `routes/connect.ts`; restricted locations enforced in `remote/files.ts`; refusals and writes recorded |
| Desktop control plane (`/api/chat`, approvals, autonomy, custom tools, `/api/security/*`) | local-only middleware in `routes/index.ts` / `routes/security.ts` |

`__tests__/gateway-enforcement.test.ts` scans the source for direct calls to
tool bodies and fails if one appears outside these modules.

## State

- Policy: `%LOCALAPPDATA%\Sakhi\security\policy.json`. Written only by
  `updatePolicy`, reached only from loopback routes.
- Audit log: `%LOCALAPPDATA%\Sakhi\security\audit-YYYY-MM.jsonl`, append-only
  and hash-chained. Arguments are redacted (`gateway/redact.ts`). Served only
  to this computer; not synced, not sent to a model.
- That folder is itself a restricted location.

`SAKHI_SECURITY_DIR` overrides the folder; a `node --test` run uses a temp one.

## Adding a tool or an action

1. Add the operation to the tool's table in `gateway/catalog.ts` with its
   effect, risk, device scope and a plain description. Until you do, the call
   is denied — the coverage test in `gateway-policy.test.ts` will tell you.
2. If it takes a path or a URL, return it from the classifier as a resource so
   scope and destination rules apply.
3. Call it through `tools.invoke`, or wrap a direct side effect in `guarded`.

## Hardening (October 2026)

What is and is not verified is stated at the end of this section.
`HARDENING_AUDIT_2026-10-09.md` is a separate, earlier audit of other areas
(key storage, provider keys, planner context); its items were not re-checked
as part of this work.

### Network shape

| Listener | Bound to | Speaks | For |
| --- | --- | --- | --- |
| API, `PORT` (3007) | `127.0.0.1`, always | plain HTTP, SSE, WebSocket | the desktop app on this computer |
| Connect, `SAKHI_CONNECT_PORT` (3008) | LAN, only once a pairing was opened or a device exists | `/sc/key`, `/sc/hello`, `/sc/call`, `/sc/stream`, WS `/sc/ws` and nothing else | paired phones |

`SAKHI_ALLOW_LAN` is gone; the API cannot be put on the network. The Connect
listener forwards decrypted requests to the loopback API with an
`x-sakhi-tunnel` marker, and anything carrying that marker is never treated as
the desktop (`localAuth.desktopAuthenticated`, `principal.isLocalRequest`), so
a phone cannot reach a desktop-only route by going through the tunnel.

### Sakhi Secure Channel v1 (`connect/channel`, `src/connect/secure`)

An application-layer channel rather than TLS: a WebView cannot pin a
self-signed certificate from JavaScript, and "accept any certificate" was the
thing to avoid. The same protocol module is compiled into both sides.

- The desktop holds a static P-256 key, sealed with DPAPI in
  `connect-identity.vault`. Its public half reaches the phone in the pairing
  QR (`sakhi://pair?h=&p=&c=&k=`) or, for manual entry, is confirmed by a
  person comparing a 100-bit fingerprint shown on both screens.
- Handshake: ephemeral–static plus ephemeral–ephemeral ECDH, HKDF-SHA-256,
  then a confirmation record. A desktop without the pinned private key cannot
  finish it; the client raises `IDENTITY` and sends nothing further.
- Records: AES-256-GCM, nonce from a per-direction sequence number, replay
  window, each response bound to its request's sequence number.
- The pairing code, the device token and every later request travel only
  inside the channel. Tokens are sent in the `Authorization` header — never
  in a URL (`tokenFrom` reads the header only; SSE, sockets and file links no
  longer take `?token=`).
- There is no plaintext fallback. The packaged app replaces `fetch`
  (`installSecureFetch`) and refuses plain HTTP to any non-loopback host.
  The browser-served phone page cannot connect any more; only the packaged
  app can.
- No relay: phone and computer must be on the same network.

Not covered: traffic analysis (sizes and timing are visible), a compromised
phone or desktop, and anyone who photographs the QR while it is on screen
(the code is single-use, six digits, rate-limited, and both sides confirm).

### Who may call what

`route-matrix.test.ts` walks every registered route and fails on one that
answers without the credential its class needs — GET included.

| Class | Credential | Examples |
| --- | --- | --- |
| Public | none | `/api/health`, `/sc/key` |
| Pairing | a live pairing code, inside the channel | `/api/connect/pair/claim`, `confirm`, `collect` |
| Desktop | `X-Sakhi-Session` on loopback, trusted origin, no tunnel marker | everything else under `/api`, including `/api/trust`, `/api/security`, `/api/events`, conversations |
| Device | bearer token, inside the channel, plus the scope the route names | `/api/connect/*` (`remote`, `files`, `security`, …) |

CORS is restricted to the app's own origins and is not relied on for
authentication. Device tokens expire after 30 idle days
(`SAKHI_DEVICE_IDLE_DAYS`). Revoking a device or removing a permission closes
its tunnels, streams and sockets at once (`onDeviceChanged`). A phone's chat
stream is `/api/connect/chat/stream?turnId=`, scoped to its own turn.

Electron: navigation is locked to the app's own pages, media permission is
granted only to them, new windows open only `http(s)` links externally, and
the main process restarts a crashed backend (at most 5 times in 5 minutes).

### Failures

- `guardRouter` wraps every handler, so a rejected promise becomes a response
  instead of an unhandled rejection.
- `errorHandler` answers with a generic message and a `correlationId`; the
  stack and the real message go to the server log only. Storage failures are
  `503 STORAGE_UNAVAILABLE`.
- `processGuards`: one stray rejection is logged and survived; an uncaught
  exception or a burst of rejections shuts down in order (exit 1) and Electron
  restarts the backend.

### Phone app lock (`devices/appLock.ts`)

Separate from the owner PIN. scrypt with a random salt per device, constant-
time comparison, five free tries then growing lockouts that survive a
restart. A phone may set or check only its own lock; the desktop may manage
any. Old `SHA-256("sakhi-salt:" + pin)` records are upgraded on the next
correct entry and then blanked.

### Unattended work

New installs: scheduled jobs need an approved rule (`scheduled.requireRule`
true). An existing `policy.json` without the field becomes
`ruleChoice: 'unset'`: until the owner chooses in Security → While you're
away, unruled jobs may only read and open; anything else is denied with
`scheduled.choice-pending` and waits. Turning the requirement off needs the
PIN. The generic policy route cannot change `requireRule`, `ruleChoice` or
`ownerOnlyVoice`.

### Voice

Owner-only voice stays off until switched on in Settings. Thresholds (0.62 /
0.45) are untuned defaults. No accuracy figure exists yet: run
`node --import tsx src/trust/voiceEval.ts <folder>` on consenting volunteers'
recordings (layout in the file header). It prints counts, and rates only from
30 trials up. The model has no anti-spoofing — a recording or a cloned voice
is expected to match — which is why a voice match alone never authorises a
sensitive action.

### Verified, and not

- Automated: the suite below, including the real client module against the
  real listener.
- Against the real server process on this machine's LAN address, with
  isolated data: API unreachable from the LAN, pairing, use, refusals,
  revocation closing live connections.
- Built, not run: the Android debug APK (`apk/sakhi-debug.apk`).
- Not verified: the channel inside an Android WebView on a physical phone,
  the hardened build's Electron UI, voice matching on real voices.

## Tests

```
cd server
npm test                                                   # everything
node --import tsx --test "src/__tests__/secure-channel.test.ts" "src/__tests__/route-matrix.test.ts" "src/__tests__/hardening-resilience.test.ts"   # transport, route matrix, failures, app lock
node --import tsx --test "src/__tests__/gateway-*.test.ts"   # the gateway alone
node --import tsx --test "src/__tests__/trust-*.test.ts" "src/__tests__/learning-rules.test.ts" "src/__tests__/autonomy.test.ts"   # trust, rules, unattended runs
```

The PS-54 demonstration (six scenarios against synthetic files) is under
Logs → Security check in the app, or `POST /api/security/demo/run`.
