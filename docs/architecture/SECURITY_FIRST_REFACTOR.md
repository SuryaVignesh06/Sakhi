# Security-first desktop refactor — 9 October 2026

## Plan and repository inventory

Implement in order: audit and preserve existing capabilities; simplify navigation; wire widget activity and approvals; add explicit monitoring; validate gateway enforcement and phone regression; report live-validation gaps.

The existing stack is Electron (`electron/main.cjs`, `preload.cjs`), React/TypeScript, a Node/Express backend, Prisma, Windows native helpers, and the existing mobile app. Chat already invokes `desktop`, `filesystem`, `terminal`, browser, research, document creation, memory and scheduling tools. Tool registry, deterministic intents, remote queue and nested computer-use execution already use the PS-54 gateway. The Security Supervisor admits sessions; it does not authorize tool execution.

Before: primary sidebar Chat, Projects, Agents, Calendar, Search, Library, Remote. After: Chat, Agents, Settings. Removed sidebar destinations retain their modules, data, APIs and compatibility routes. Projects and Calendar remain accessible from existing Settings links; documents remain accessible through Chat's existing library request and artifact tools. Remote controls are linked from Privacy & Security. Phone pairing and account connections remain accessible there. Logs remains in the account menu and Agents.

The settings schema and defaults are unchanged. Existing settings groups remain General, AI Models, Voice, Workspace, Privacy & Security, Appearance, Developer and About. Provider/model/key controls, voice devices and wake word, typography/theme/layout/island customization, owner PIN/voice/guest controls, permissions, learning/rules/schedules/away controls, memory, Obsidian, diagnostics, data export, phone device management and integrations retain their existing controls. No settings migration or user-data deletion is performed. Existing controls marked not wired remain marked that way; this change does not claim to implement them.

## Monitoring

Start/pause in Settings → Privacy & Security → Screen monitoring, or the existing island's expanded resting panel. An enabled monitor displays a Monitoring/Analyzing indicator and pause control in the resting island. Backend-disconnection and observation errors have separate indications. The interval is internally fixed at 5,000 ms.

The Security Supervisor admits a local keyboard request with its existing lock generation and session expiry. Each foreground inspection, capture and accessibility read is separately guarded using that context. Revocation, policy changes, lock or session expiry are rechecked by the gateway at subsequent operations. There is no mobile route that enables monitoring.

The loop has one in-flight observation, a 20-second abort signal, no overlapping retries, and generation-based cancellation. Native calls that cannot be aborted must finish before a restart can begin. Pause immediately invalidates their results. Failed capture/accessibility, changed foreground targets, denied authorization or failed audit storage stop the loop and discard the assessment. Backend restart leaves monitoring off. Existing admitted-session expiry also stops monitoring; it requires a fresh start.

Reuses `screenAgent.frame`, native capture/helper fallback, existing capture-exclusion activity signals, `inspectScreen`, and Windows UI Automation. A new strict foreground option avoids the existing fallback that guesses the first open window. Accessibility reads can target the actual foreground handle and validate its process ID, do not focus/open the app, include visible text, and support cancellation. Capture and semantics are fingerprinted locally. Identical observations skip assessment. Frames are discarded and never written to audit or sent to a provider by monitoring.

Assessments contain observation ID/time/source, application, window title, visible buttons, fingerprint, risk marker, uncertainty and reason. These are local, transient evidence. Only fingerprints, source and fixed risk/explanation metadata enter Logs. Heuristic risk markers cover common run/install/allow/continue prompts, file changes, external transfers, privilege/permission requests, and credential/security-protection requests. A marker is not a policy verdict: all monitor assessments remain UNCERTAIN with insufficient operation context. No marker, model statement or button name can authorize a click.

## Gateway, Chat and island

Existing Chat tool execution, streaming, history and cancellation stay in place. Its actual `security.decision` events now enter the frontend session reducer and drive the island's blocked state and explanation. Computer-use VERIFYING events drive the verifying indication. Pending approvals show the requesting agent, operation, targets, risk and gateway reason in the existing widget. Eligible approvals/rejections use the existing exact-action permission endpoint; PIN-required approval directs the user to the full app. The gateway still checks expiry, single use and bindings. Widget stop uses the existing task cancellation path.

Monitoring performs no input and creates no automatic approval rules. Use Chat to inspect a flagged request and request a specific action through existing tools. Existing authorized Chat/scheduled/phone operations continue through the gateway. No global approval clicking is introduced.

Agents now includes recent persisted activity with requester, operation, state, decision, reason and time, with a link to full Logs. Existing specialists and Security Supervisor are retained; no duplicate agents are added.

## Audit storage

The existing append-only hash-chained monthly audit files remain in `%LOCALAPPDATA%\Sakhi\security\audit-YYYY-MM.jsonl` (or the existing `SAKHI_SECURITY_DIR` override). Existing gateway logs record requests, authorization, approvals and execution outcomes. New records add conversation, planner/agent/tool lifecycle, computer-use verification and voice-state metadata, plus monitor start/stop/unchanged/assessment/failure events. Failed verification is recorded as a failed event. Agent labels/payload IDs are fingerprinted where not supplied by trusted context. Device and scheduled origins remain distinguishable.

Raw screen frames, screen text, transcripts, response chunks, tool output, private file contents, PINs and credentials are deliberately excluded. Logs is an audit of activity, not a complete content recorder. Ordinary local preference values are not copied into this log. Audit storage failures fail closed for gateway actions and monitoring. Lifecycle events cannot prevent delivery of a cancellation/final event if their metadata logging fails. Existing Logs storage-error reporting remains available.

History stays on disk; the existing Logs query keeps a bounded recent view (5,000 records/recent three month files), so older files are not all browsable through this UI. There is no new retention/deletion behavior.

## Phone preservation

No phone transport, pairing, identity, permission, mirroring, file-access or laptop-control implementation is replaced. Existing device queue/gateway, revocation and exact-action checks remain in use. Automated phone and encrypted-channel test status is recorded in the validation results. Real pairing/reconnect, Android screen/input and revoked sessions require live device validation.

## Remaining acceptance gaps

- Monitoring currently uses Windows accessibility evidence and visual change fingerprints. It does not yet perform OCR, DOM dialog extraction or selected-model vision interpretation of inaccessible dialogs. Accessibility failure stops observation instead of fabricating an assessment.
- It does not infer a complete underlying IDE command from a generic button, nor automatically apply an approved rule to a monitor-discovered dialog. Those require an operation-bound detector and immediate target revalidation before input.
- No CPU/memory or vision-latency performance improvement is claimed; observation/analysis timing and duplicate counters are available in local status.
- An isolated Electron renderer smoke test proves launch and navigation/settings discovery using mock API fixtures. Widget focus/z-order/capture exclusion, multiple displays/DPI, real VS Code approval interaction, voice hardware and Android pairing/input still need manual validation.
- The final isolated regression suite passes (602 passed, 3 skipped). These tests do not establish live end-to-end monitoring or automatic IDE approval capability. Consult `SECURITY_FIRST_VALIDATION.md` for evidence.

## Changed components

`src/App.tsx`, `Sidebar.tsx`, `AgentsView.tsx`, `SettingsView.tsx`, `DesktopWidget.tsx`, `events.ts`, `SecurityLogView.tsx`, new `security/ScreenMonitor.tsx`; server `events/emitter.ts`, new `events/activityAudit.ts`, `trust/context.ts` (registers the logger's trusted-context reader without a circular import), `routes/security.ts`, `tools/desktopControl.ts`, `tools/uiAutomation.ts`, new `remote/monitor.ts`, `remote/monitorLoop.ts`, new `__tests__/screen-monitor.test.ts`; new `scripts/test-security-shell.mjs`; test command in `server/package.json`; `.gitignore` for isolated test artifacts; this report and validation report.
