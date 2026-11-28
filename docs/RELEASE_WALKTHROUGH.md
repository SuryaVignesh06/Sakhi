# Windows release and Docker walkthrough

## What works

- `npm run dist:win` builds the production renderer and backend, prepares a clean
  payload, and produces a Windows x64 NSIS installer in `release/`.
- The payload includes Electron, the native Windows helper, backend dependencies,
  PowerShell runtime assets, and an empty SQLite database generated from the schema.
- The packaged application stores its database and session in the user's profile.
  Developer databases, API keys, vaults, and local sessions are excluded.
- `node scripts/smoke-release.mjs` launches the packaged executable in a separate
  profile, captures a 1920x1080 screenshot, and checks the bundled backend health.
- Docker Compose builds the web app and backend with a persistent data volume.
  It exposes only localhost:5173 and requires the local session sign-in.
- GitHub Actions builds and checks the container, including unauthenticated denial
  and authenticated access to the conversations endpoint.
- OCR routes now require authentication; the desktop OCR request supplies its session.

## Validation results

- Production build: passed (TypeScript, Vite, IPC bindings, mock-content scan).
- Backend suite: 716 tests, 711 passed, 5 skipped, 0 failed.
- Packaged executable: startup and backend health passed in an isolated profile;
  a 1920x1080 screenshot was captured and inspected.
- Docker: Linux image build and authenticated web/API smoke checks passed in
  [GitHub Actions](https://github.com/SuryaVignesh06/Sakhi/actions/runs/46168847231).

## Mocked and external features

The release uses the production build with mock content checks enabled. Model
connections need the user's own credentials or a local model server. Model weights
and a browser automation runtime are not embedded. Windows desktop integration
requires the installer and is unavailable inside the Linux container.

## Assumptions and limits

- The requested desktop target is Windows x64, matching this workspace.
- The initial desktop release version is 1.0.0.
- The installer is unsigned because no signing certificate was supplied.
- This task packages the existing UI and does not begin a new widget design phase.
- Package smoke checks validate startup and backend health; they do not certify
  every hardware feature, display scale, or connected model.
