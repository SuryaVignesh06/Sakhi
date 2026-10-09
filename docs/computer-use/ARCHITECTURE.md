# Integrated engine

Entry point: `server/src/computerUse/engine.ts`, `ComputerUseEngine.execute(goal, context, options)`.

The existing `desktop.screen_task`, `screen.do`, `screen.click` and `screen.type` paths enter this engine. Form orchestration retains `screenTask.ts`, `FormFillingEngine` adds schema/fact matching, and `ComputerUseSession` supplies the common action/observation lifecycle. Existing application-specific tools, including verified Word COM writing, remain available.

Browser mode reuses DOM/page.js through an already connected helper or existing Playwright page. It never starts a second browser to inspect the screen. On Windows, uncertain browser identity, missing helper or unreadable DOM falls through to the native UIA controller. Desktop mode uses that same C# controller. Vision fills semantic gaps using the exact selected model. Native mouse input stays inside the existing controller; no new public input service is introduced.

Each action is validated, executed, followed by a fresh observation and verified before another action. Later batch proposals are discarded. A genuinely captured post-action frame can become the next observation without a duplicate vision inference. One task owns the physical desktop at a time; Stop releases it after cancellation.

The backend emits real lifecycle events to the existing event hub, reducer and Dynamic Island. ScreenGlow uses its existing activity leases. The frontend does not synthesize computer-use progress. Companion planning documents: `AUDIT.md`, `ARCHITECTURE.md`, `IMPLEMENTATION_PLAN.md`, `RISK_REGISTER.md`.
