# Validation — 9 October 2026

| Check | Evidence |
| --- | --- |
| Frontend and backend build | `npm run build` passes. Vite reports its existing large-bundle warning. |
| New monitoring and activity audit tests | Nine tests pass in the final full suite. Cover explicit enablement, no overlapping start, pause invalidating late results, capture failure, audit failure/throwing dependencies, uncertainty, deduplication, snapshot immutability, prompt-injection risk markers and exclusion of private event content. |
| Full isolated backend regression | 605 tests: **602 passed, 0 failed, 0 cancelled, 3 skipped**. Command: `npm --prefix server test`, run with temporary data and approved execution outside the sandbox for local HTTP/socket connections. |
| Gateway, trust, scheduler and phone regression | Included in that full suite: policy/grants/prohibitions, exact approvals/replay/expiry, principal/session revocation, guest/PIN/voice/rules, remote queue, mobile connection and encrypted-channel tests pass. No physical Android phone was used. |
| Electron shell smoke | `node scripts/test-security-shell.mjs` passes. Uses a separate Electron profile, hidden test windows, mock API fixtures and no live user data. Confirms launch; primary navigation exactly Chat/Agents/Settings; monitoring, paired-device and remote-control links discoverable. |
| Settings preservation | `settingsStore.ts` is unchanged from HEAD; all 112 existing literal settings labels/titles remain. No existing defaults or values migrated/reset. This inventory check does not verify every setting with live hardware. |
| Phone implementation preservation | No modifications under `apps/mobile`, `src/mobile`, backend connect/device modules or the remote queue. |
| Diff hygiene | `git diff --check` passes. |

The original unrestricted test command did not preload the existing isolation helper. It now does, and applies a 60-second test timeout so live user data is not a test fixture and a stalled socket does not hang indefinitely. Test artifacts and raw runner reports are ignored under `.test-temp/`.

Initial sandbox runs encountered Windows atomic-replacement EPERM and loopback connection EACCES errors. Workspace temporary files and approved execution outside the sandbox removed most environment failures. Testing also found an initialization cycle introduced by the new logger: event hub → activity audit → trust context → guest/session hooks. The logger now accepts a reader registered by the trust layer; it does not statically import the runtime trust context. The final full suite, including PIN/session import paths, passes. No production security default was weakened to make tests pass.

Live acceptance remains open for continuous monitoring over actual VS Code/native dialogs, inaccessible UI/OCR/vision fallback, provider privacy consent for future monitor vision requests, operation-bound monitor auto-actions, widget capture exclusion/z-order/focus/DPI and multiple displays, physical microphone/speaker/owner-voice interaction, and real Android pairing/reconnect/mirroring/files/input/revocation. Monitoring performs local observation and conservative risk flagging; it does not yet automate IDE approval decisions. See `SECURITY_FIRST_REFACTOR.md` for the complete implementation boundary.

No performance improvement or production-readiness claim is made. No new unresolved connection-security defect was demonstrated by these tests. This is not evidence that every remaining integration path is defect-free.
