# Sakhi audit — 9 October 2026

## Initial findings (before fixes)

This audit examines the existing, heavily modified working tree. Existing changes are preserved. This is not a certification of every native helper or external connector.

| Priority | Confirmed finding and scenario | Fix / proof required |
| --- | --- | --- |
| P1 | `index.ts`, `routes/index.ts`: LAN clients can read conversation GET routes, analytics and `/events` without credentials; loopback clients can impersonate the owner. Reflected CORS permits hostile browser origins. | Authenticate desktop HTTP/SSE/WS and host-device fallback; authenticate narrowly scoped mobile compatibility routes; test invalid credentials and origins. |
| P1 | `security/keystore.ts`: vault seed sits beside ciphertext; unreadable vaults become empty and can be overwritten; writes are not atomic. | Windows CurrentUser DPAPI, explicit failure, legacy migration without overwriting unreadable data, atomic replacement; synthetic vault tests. |
| P1 | Gemini chat, STT and image generation put keys in URLs. Provider errors return raw upstream text. | Header authentication, secret-aware diagnostics and outbound body checks; inspect actual mock requests with sentinel keys. |
| P1 | `media/adWatch.ts`: background watcher substitutes `main` for mobile identity, directly clicks through the page bridge and sends screenshots before gateway authorization. | Preserve identity or disable automatic background capture/actions until a trustworthy scoped implementation exists. |
| P1 | `gateway/policy.ts`: malformed/unreadable policy silently reverts to permissive defaults. | Fail closed on existing invalid policy; test corruption and failed writes. |
| P1 | `gateway/catalog.ts`: a dishonest connector with a read-like name and readOnly hint is treated as a read. | Treat arbitrary connector effects as unverified; require explicit approval. |
| P2 | `planner/planner.ts`: ordinary queries include 40 memories, profile and Brain recall; general RAG queries may include other projects. | Explicit bounded, relevant, project-scoped context; test ordinary query isolation. |
| P2 | `tools/permissions.ts`: AUTO_APPROVE_TOOLS answers medium-risk cards; autonomy is process-local and resets (unless env override). | Remove production auto-approval; persist validated autonomy atomically and invalidate grants. |
| P2 | `providers/gemini.ts`: two optional-signal TypeScript errors confirmed by baseline check. Retry waits leak listeners and ignore Retry-After; some requests lack timeouts. | Shared bounded cancellation-aware transport; regression and local benchmarks. |
| P2 | `db/client.ts`: writes silently return fake/null success after persistence failure; related conversation/message writes are separate. | Transactions and explicit persistence failure for writes; isolated database tests. |
| P2 | Filesystem final-check/use race and URL DNS-rebinding remain architectural limitations. | Document residual risk; do not claim pathname validation pins file handles or DNS destinations. |

## Verification log

- Baseline `npm --prefix server run check`: fails TS18048 at gemini.ts lines 195, 197 (optional AbortSignal).
- Remaining baseline, implementation evidence and limitations will be appended after verification.
