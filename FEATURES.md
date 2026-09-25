# Sakhi — Current Features

A desktop AI assistant that runs on your own machine. It talks, listens, and
acts: it drives a browser, manages files, launches applications, and works
inside the services you connect to it.

This document describes **what exists in the working tree today**, feature by
feature. `README.md` is the short introduction and setup guide; `UPDATED.md` is
the change history. This is the exhaustive inventory.

---

## Contents

- [Running it](#running-it)
- [Architecture at a glance](#architecture-at-a-glance)
- [Deterministic local intent engine](#deterministic-local-intent-engine)
- [The workspace](#the-workspace)
  - [Dashboard](#dashboard)
  - [Chat](#chat)
  - [Contextual selection assistant](#contextual-selection-assistant)
  - [Projects](#projects)
  - [Calendar](#calendar)
  - [Books](#books)
  - [Connected apps (MCP)](#connected-apps-mcp)
  - [Settings](#settings)
  - [Sidebar and account menu](#sidebar-and-account-menu)
- [The assistant](#the-assistant)
  - [Supervisor and specialists](#supervisor-and-specialists)
  - [Observe → Verify → Recover loop](#observe--verify--recover-loop)
  - [Tool registry](#tool-registry)
  - [Permissions and autonomy](#permissions-and-autonomy)
  - [Providers and fallback](#providers-and-fallback)
  - [Memory and context scopes](#memory-and-context-scopes)
  - [Connectivity mode](#connectivity-mode)
- [Voice and audio pipeline](#voice-and-audio-pipeline)
  - [Speech to text (STT)](#speech-to-text-stt)
  - [Text to speech (TTS)](#text-to-speech-tts)
  - [Live waveform visualization](#live-waveform-visualization)
  - [Voice agent overlay](#voice-agent-overlay)
- [Knowledge, crawler and retrieval (RAG)](#knowledge-crawler-and-retrieval-rag)
- [Desktop shell](#desktop-shell)
- [Design system](#design-system)
- [Data and storage](#data-and-storage)
- [API surface](#api-surface)
- [Known limits and boundaries](#known-limits-and-boundaries)

---

## Running it

```bash
npm run setup      # installs both halves, generates Prisma client, creates SQLite DB
npm run dev:all    # UI on :5173, backend on :3007
```

| Command | What it does |
| --- | --- |
| `npm run dev:all` | Both halves together — **the standard development command** |
| `npm run dev` | UI only (the chat plainly reports the backend as unreachable rather than hanging) |
| `npm run dev:server` | Backend only (`tsx watch server/src/index.ts`) |
| `npm start` | Electron desktop app in dev mode; spawns the backend itself |
| `npm run electron:start` | Build Vite frontend, then launch packaged Electron desktop app |

> The UI calls `http://localhost:3007` absolutely — there is no Vite proxy — so
> running `npm run dev` alone leaves requests refused. The UI shows clear,
> actionable connection guidance rather than failing silently.

Add an API key under **Settings → AI Models** (Gemini, OpenAI, Anthropic, or
OpenRouter), or point it at a local Ollama or LM Studio instance for 100% offline, zero-cost operation.

---

## Architecture at a glance

| Half | Stack | Port / Protocol |
| --- | --- | --- |
| **UI** | React 18 + Vite + TypeScript | 5173 (HTTP) |
| **Backend** | Express 5 + Prisma + SQLite | 3007 (HTTP) |
| **Desktop** | Electron 31 (frameless widget + main window) | Native OS |
| **Event Streaming** | Server-Sent Events at `/api/events`, WebSocket at `/events` | 3007 (SSE / WS) |
| **Dual Channels** | Multiplexed event streams: `'main'` and `'ctx:<threadId>'` | SSE / WS |

Nothing above the provider layer names a vendor: the rest of the system asks
`ProviderManager` "which provider and model should run this?" and gets an answer.

### Multiplexed Event Protocol

The event protocol (`server/src/events/protocol.ts` and `src/events.ts`) uses
strongly-typed envelopes containing an event `id`, `type`, `timestamp`, `payload`,
and an optional `channel`. The main chat runs on channel `'main'`, while contextual
highlight queries run on `'ctx:<threadId>'`. Consumers filter events by channel,
guaranteeing that secondary panels stream independently without corrupting the main thread.

---

## Deterministic local intent engine

Commands the machine can execute locally do not need an LLM round trip (`server/src/intents/local.ts`).
Sakhi intercepts unambiguous commands instantly and deterministically:

- **System volume control**:
  - `volume.set`: Absolute volume assignment (`"set volume to 50%"`).
  - `volume.relative`: Relative adjustments (`"increase volume by 15%"`, `"turn it down"`).
  - `volume.get`: Volume query (`"what is the volume?"`).
  - `volume.mute`: Toggle audio mute (`"mute sound"`, `"unmute"`).
  - Built using a dynamic C# COM wrapper around `IAudioEndpointVolume` via PowerShell on Windows, `osascript` on macOS, and `amixer` on Linux.
- **System lock**:
  - `system.lock`: Locks the workstation immediately (`rundll32.exe user32.dll,LockWorkStation` on Windows, `pmset` on macOS, `loginctl` on Linux).
- **System time**:
  - `system.time`: Instant local clock readout (`"what time is it?"`).
- **File opener and fuzzy search**:
  - `file.open`: Opens files, documents, and folders directly (`"open report.pdf"`, `"open notes.docx"`).
  - Searches Desktop, Documents, Downloads, and current working directory.
  - If multiple files match, it returns an ambiguous result presenting choices to the user rather than guessing incorrectly.
- **`NOT_A_COMMAND` guard**:
  - Rejects queries that describe code or ask for tutorials (e.g., `"Write me a script that sets volume to 50"`) so they pass through to the multi-agent reasoning loop instead of changing volume.

---

## The workspace

Five core destinations in the navigation rail, plus full-screen Settings and modal integrations. Hand-crafted SVG icons (`src/components/ui/NavIcons.tsx`, `NewChatIcon.tsx`) provide crisp 18px rendering with no stock-library ambiguity.

### Dashboard

The operational landing page (`src/HomeDashboard.tsx`):

- **Four Metric Tiles**: Total, completed (archived), and running projects, reading real records from `GET /api/analytics/projects`.
  - Week-on-week deltas computed from `createdAt` against the previous time window.
  - Renders `"No prior week to compare"` when there is no previous window, never an invented `+0`.
  - *Pending* is presented with an honest empty state: `Project` has no status field, and borrowing `Task.status` would misrepresent the data.
- **Project Analytics Chart**: 7-day activity graph of tasks created and completed, scaled dynamically to the peak day and highlighting it.
- **Project Overview Donut**: Live breakdown of actual `Task.status` counts with accurate arc share.
- **Reminders**: Tasks sorted chronologically by due date (soonest first) with relative day badges ("Today", "Tomorrow", "3 days ago").
- **Currently Working On**: Identifies the most recently touched project.
- **Project Roster**: Displays the 5 most recently active projects with relative timestamps.
- **Time Tracker**: Real-time dot-matrix clock (`src/components/ui/matrix.tsx`) with interactive play, pause, and reset controls.
- **Home Composer**: Quick input field with audio dictation and `LiveWaveform` visualization, letting you start a task immediately from the dashboard.

### Chat

The main conversation surface (`src/ChatView.tsx`):

- **Smooth Typewriter Streaming**: `useSmoothStream` consumes SSE deltas and advances a smooth cursor through received text at a comfortable cadence, eliminating network chunk jitter. Snaps instantly when `prefers-reduced-motion` is detected.
- **CookingTerminal Status Line**:
  - Morphing text animation (`MorphingText`) that dynamically reads the nature of the prompt and execution state.
  - Specific phrases:
    - Analysis: *"Reading the data… / Analysing… / Finding patterns… / Drawing conclusions…"*
    - Code: *"Reading the code… / Working it through… / Writing code… / Checking edge cases…"*
    - Writing: *"Drafting… / Writing… / Choosing words… / Polishing…"*
    - Planning: *"Planning… / Sequencing… / Working out the order…"*
    - Search: *"Searching… / Reading sources… / Cross-checking… / Synthesising…"*
    - One-liners: Shortened to *"Thinking… / Answering…"*.
  - Live execution evidence (actual web crawl queries, active tools) outranks prompt keywords.
- **Expandable Search and Execution Trace**: Clicking the status line reveals the full execution pipeline: intent classification, planner stages, web search queries, favicon carousel, extracted sources, and model reasoning chunks (`thinking.chunk`).
- **Live Search Trace**: Visual query pills (`SearchTrace.tsx`) and `FaviconCarousel.tsx` displaying Google s2 favicons for fetched domains.
- **Source History Panel & Local Memory Indicator**: Online answers display web citations (`SourceHistoryPanel.tsx`); offline answers show local vector store matches (`LocalMemoryIndicator.tsx`).
- **Inline Blocking Permission Cards**: Rendered directly in the message flow for tools requesting file modifications or system execution (`PermissionCard.tsx`).
- **Per-Message Actions**: Text-to-speech playback, user feedback rating, share, copy, regenerate, model attribution, and precise turn execution timer.
- **Model Selector**: Header dropdown showing available models grouped by active provider, with real-time status indication.

### Contextual selection assistant

Context-aware inquiry directly on highlighted text (`src/selection/`):

- **Floating "Ask Sakhi" Pill** (`SelectionAction.tsx`): Appears automatically when text is highlighted anywhere within a conversation.
- **Docked Context Panel** (`ContextPanel.tsx`): Opens beside the conversation without losing scroll position or modifying the main thread.
- **Dedicated Channel** (`ctx:<threadId>`): Streams replies over an isolated event channel via `POST /api/context/ask`.
- **Pre-set Suggestions** (`suggestions.ts`): Instant quick-actions for "Explain", "Summarize", "Find bugs", and "Rewrite".

### Projects

Workspaces with isolated memory scopes (`src/ProjectsView.tsx`):

- **Memory Isolation**: Memories learned within a project remain scoped to that project (`projectId`), preventing cross-domain context contamination (e.g., Rust programming guidelines do not bleed into cooking notes).
- **Stats Strip**: Counters for total projects, remembered insights, briefed projects, and starred projects.
- **Project Cards**: Two-letter monograms, relative activity timestamps, memory counters, and "Briefed" indicators.
- **Starring and Sorting**: Starred projects pin to the top; sorting options by recency, name, or memory count. Keyboard shortcuts: `/` focuses search, `N` opens creation modal (`CreateProjectModal.tsx`).
- **Standing Prompts**: Pre-configured, high-value prompt packs grouped by goal:
  - *Orient*: "Catch me up", "What's next", "Explain to a newcomer"
  - *Plan*: "Plan my day", "Break this down", "Weigh the options"
  - *Check*: "Unblock me", "Review my code", "Spot blind spots"
  - *Communicate*: "Draft an update", "Summarise for executive", "Write release notes"
  - Any prompt can be pinned as a one-click shortcut on the project card.
- **Project Brief & Knowledge**: Upload and attach knowledge documents (`/api/projects/:id/knowledge`) injected into all turns within that project.
- **Memory Inspector**: View and manage insights learned inside the project.

### Calendar

A comprehensive time and task planning workspace (`src/CalendarView.tsx`):

- **5 View Modes**: Day, Week, Month, Year, and Agenda views.
- **Interactive Week Grid**: Hour grid (8 AM default scroll) with all-day banner, timezone pill, and category-tinted event blocks.
- **Unified Item Model**: Events, meetings, deadlines, and tasks exist as a single `CalItem` record type, allowing due tasks to schedule directly alongside meetings.
- **Right Planning Rail**:
  - Mini month navigator.
  - Category time budgets with progress indicators (Coding, Study, Meetings, Personal, Health, Admin).
  - Quick-add task list with inline subtask checkboxes.
  - Eisenhower Matrix & "Eat The Frog" prioritizer.
  - Total booked hours summary.
- **Event Search & Sheet Editor**: Full-text event filter and slide-out item editor.
- **Google Calendar Modal**: Dedicated surface for external calendar workflows (`src/GoogleCalendarView.tsx`).

### Books

A personal reading library and knowledge base (`src/BooksView.tsx`):

- **Shelf Management**: Track reading progress, star ratings (1–5), categories, and status filters (*All*, *Reading*, *Finished*).
- **Three-Tier Search**:
  1. *Instant Shelf Filter*: Client-side search through saved books.
  2. *Catalogue Web Search*: Queries Open Library API (`/api/books/search`) with debounce and epoch protection.
  3. *Semantic Passage Search*: Queries local vector embeddings (`/api/books/semantic_search`) to locate specific passages by semantic meaning.
- **Book Sheet**: Detailed modal with metadata, reading progress slider, notes, and an "Ask Sakhi about this book" button that transfers context to chat.

### Connected apps (MCP)

Model Context Protocol client (`server/src/mcp/`, `src/components/Connections/`):

- **Dynamic Action Discovery**: Sakhi queries MCP servers at runtime (`tools/list`); server action definitions dynamically become executable tools in the agent registry.
- **Verified Pre-configured Catalog**:
  - Local stdio: `filesystem`, `memory`, `sequential-thinking`, `everything`.
  - Remote verified endpoints: `github`, `notion`, `sentry` (using OAuth / Bearer tokens).
- **Custom MCP Servers**: Add custom servers via command line (`stdio`) or URL (`sse`).
- **Encrypted Credential Vault**: Secrets are stored in the local encrypted keystore and injected only at subprocess spawn.
- **Subprocess Environment Isolation**: Connectors run in restricted sub-environments, preventing one connector from inspecting another's secrets.
- **Runtime Lifecycle Management**: Connect, disconnect, refresh, and remove connections at runtime without restarting the server.

### Settings

Full-featured configuration hub (`src/SettingsView.tsx`) with 8 categories in 3 groups:

| Group | Category | What it controls |
| --- | --- | --- |
| **Assistant** | **General** | Assistant name, wake word configuration, primary speech engine, UI language |
| | **AI Models** | API keys (Gemini, Claude, OpenAI, OpenRouter), local runtimes (Ollama, LM Studio), model preloading |
| | **Voice** | STT engine priority (Moonshine, Parakeet, Gemini, Deepgram), Kokoro TTS voice selection, speed multiplier, test audio playback |
| **Workspace** | **Workspace** | Data directory inspection, RAG vector cache management, JSON configuration import/export |
| | **Privacy & Security** | Autonomy level (Manual, Assisted, Autonomous), per-agent tool permission matrix, encrypted keystore status & reset |
| **System** | **Appearance** | Theme toggle (Dark/Light), accent color palette picker, reduced-motion toggle |
| | **Developer** | Live SSE event stream inspection, API health metrics, process environment status |
| | **About** | System build info, version tags, architecture documentation, open-source licenses |

Features live search across all settings, JSON export/import of full configuration, reset to factory defaults, and save-as-you-type persistence.

### Sidebar and account menu

- **Collapsible Navigation Rail** (`src/Sidebar.tsx`): Toggles between a 240px expanded sidebar and a 64px icon rail with hover tooltips; state persisted in `localStorage`.
- **Account Menu**: Accessible from the sidebar footer:
  - Settings (with deep links to specific categories).
  - Language picker.
  - Help & documentation.
  - Theme toggler (Dark / Light).
  - "Get apps and extensions" (routes directly to Integrations / MCP).
  - "Get API keys" (routes directly to AI Models settings).
  - "Clear local identity": Wipes `localStorage['sakhi.user.email']` and resets the account label in-place.
  - Dismisses automatically on outside click or Escape key.

---

## The assistant

### Supervisor and specialists

Sakhi operates a supervisor-specialist multi-agent system (`server/src/agents/`):

```
User Prompt
    │
    ▼
tryLocalIntent() ────(match)────► Instant OS Execution (Volume / Lock / File Open)
    │ (no match)
    ▼
SupervisorAgent (Planner)
    │
    ├──► Browser Specialist       [browser, research, media]
    ├──► Desktop Specialist       [desktop, clipboard, terminal, apps, media]
    ├──► Coding Specialist        [filesystem, files, apps, terminal]
    ├──► Research Specialist      [research, browser]
    ├──► Memory Specialist        [memory]
    ├──► Connected Apps (MCP)     [dynamically discovered MCP tools]
    └──► General Specialist       [direct synthesis without tools]
    │
    ▼
Supervisor Final Synthesis ───► Honest, verified response
```

- **Specialist Isolation**: Each specialist has access only to tools within its domain. The Browser agent cannot touch local files; the Coding agent cannot browse arbitrary websites.
- **Loop Prevention Enforced by Types**: `AgentTask` and `AgentResult` schemas do not permit an agent to call another agent. All data returns to the `SupervisorAgent`, eliminating cyclic execution loops.
- **Custom Agents**: User-defined agents can be registered at runtime via `/api/agents/custom`.

### Observe → Verify → Recover loop

The tool execution gateway (`server/src/tools/verify.ts`) enforces a strict verification protocol: **never trust a tool's exit code; independently verify machine state**.

| Action | Independent Verification Mechanism |
| --- | --- |
| **Launch App** | Polls the OS process table for up to 6 seconds to confirm the process is actually running |
| **Open File / Path** | Verifies file existence and checks that OS launcher executed |
| **Copy Clipboard** | Reads the OS clipboard back and verifies character count matches |
| **Write File** | Performs `stat` on disk and checks that file size is non-zero |
| **Move File** | Verifies existence at the **destination** path (checking source would falsely pass failed moves) |
| **Open Web Page** | Verifies final HTTP status and hostname, catching login or error page redirects |

- **Automatic Recovery**: If verification fails, a registered recovery action executes (e.g., fallback binary, retry with alternative flags). If verification still fails, the tool is reported as **failed even if the process exited 0**.
- **Window Management Awareness**: When an application launches in the foreground, Sakhi emits `foreground: true` so the desktop shell steps back rather than obscuring the opened window.

### Tool registry

The tool registry (`server/src/tools/`) manages 10 core built-in tools plus dynamic MCP connectors and custom tools:

1. **`browser`**: Playwright-based browser automation (navigation, click, type, screenshot).
2. **`desktop`**: Native OS application launcher, `open_file` file opener & fuzzy search, workstation lock.
3. **`media`**: Global media key controls (play, pause, next, previous, volume) operating at the OS level.
4. **`terminal`**: Shell command execution (PowerShell on Windows, Bash on Unix).
5. **`clipboard`**: System clipboard read and write.
6. **`files`**: Scoped file reading, writing, and directory listing.
7. **`filesystem`**: Disk operations with path validation.
8. **`apps`**: Discovers locally installed software across standard registry and directory locations.
9. **`research`**: Headless web search and content scraper (DuckDuckGo HTML, DDG Lite, Wikipedia fallback).
10. **`memory`**: Persists and queries global and project-scoped insights.
11. **Dynamic MCP Tools**: Automatically registered from connected MCP servers.
12. **Custom Tools**: User-registered tools via `/api/tools/custom`.

### Permissions and autonomy

Three autonomy tiers configured via Settings or `/api/autonomy`:

- **Manual**: Prompts for user confirmation before executing any tool that alters system state.
- **Assisted**: Automatically permits read-only actions; prompts for potentially destructive actions.
- **Autonomous**: Permits standard operations silently. **Destructive actions (deleting files, moving files, overwriting) still require explicit confirmation at every autonomy level.**

The permission gate is truly blocking: execution pauses, a `permission.required` SSE event is emitted, and the server awaits `POST /api/chat/permission`. There is no auto-approve timeout.

### Providers and fallback

Supported LLM providers:
- **Gemini**: Google Generative AI (Gemini 2.5 Flash, Gemini 1.5 Pro).
- **Claude**: Anthropic (Claude 3.5 Sonnet, Claude 3 Opus, Claude 3 Haiku).
- **OpenAI**: GPT-4o, GPT-4o-mini, o1.
- **OpenRouter**: Access to open and proprietary models.
- **Ollama**: Local models (Llama 3, Mistral, Qwen, DeepSeek). Gated `:cloud` tags are automatically filtered out.
- **LM Studio**: Local OpenAI-compatible server.

**Intelligent Fallback**:
- If the primary provider fails (rate-limit 429, timeout, server error), the supervisor announces the fallback transparently and tries up to two alternatives.
- **Refusal Memo** (`server/src/providers/unusable.ts`): Remembers 401/402/403 errors and skips failed providers for the rest of the session to prevent repeated turn failure.
- **Tool Support Validation**: Validates that a model supports function calling before assigning it to specialist agents.

### Memory and context scopes

- **Project Scoping**: Memories and knowledge documents are tagged with `projectId`. Turns inside a project retrieve only relevant memories.
- **Global Memory**: Unscoped insights are available across all conversations.
- **Contextual Threads**: Secondary threads created via text selection (`src/selection/`) maintain independent context IDs and message histories.

### Connectivity mode

`server/src/mode/connectivity.ts` continuously resolves network status via DNS:
- **Online**: Web searches, remote APIs, and cloud models are enabled.
- **Offline**: Queries are answered exclusively via local vector store RAG and local models (Ollama/LM Studio).

---

## Voice and audio pipeline

### Speech to text (STT)

Multi-engine speech recognition (`server/src/audio/stt.ts`):

| Engine | Execution | Best Used For |
| --- | --- | --- |
| **Moonshine** | Local (ONNX via `@huggingface/transformers`) | Offline, privacy-first, zero network dependency |
| **Gemini STT** | Cloud (`gemini-2.5-flash` audio multimodal) | High accuracy, uses existing Gemini API key |
| **Parakeet TDT 0.6B** | Cloud (NVIDIA hosted ASR endpoint) | Ultra-low latency cloud transcription |
| **Deepgram** | Cloud (Nova-2 model) | Fast production cloud transcription |

- **Audio Ingestion**: Client streams raw 16kHz mono Float32 PCM directly via `POST /stt`, avoiding ffmpeg dependencies and container encoding overhead.
- **Engine Resolution**: `GET /api/speech/status` dynamically reports the operational engine based on configured API keys.

### Text to speech (TTS)

Local speech synthesis (`server/src/audio/tts.ts`):
- Powered by **Kokoro-82M** running locally via ONNX (`kokoro-js`).
- Zero cloud latency and zero cost.
- Endpoints:
  - `POST /tts`: Returns full audio buffer.
  - `POST /tts/stream`: Streams audio chunks as they are synthesized.
- Configurable voice models and speed multiplier.

### Live waveform visualization

Audio visualizer (`src/components/ui/LiveWaveform.tsx`):
- High-performance HTML5 Canvas rendering driven by `AnalyserNode` FFT frequency analysis.
- Dual visual modes: **Static** bar visualizer and **Scrolling** history waveform.
- Theme-aware palette: crisp white bars in dark mode, charcoal in light mode.
- Smooth transitions between active recording, processing animation, and idle states.
- Synchronized across the Chat composer, Home composer, and full-screen voice overlay.

### Voice agent overlay

Full-screen conversational voice experience (`src/components/VoiceAgentOverlay.tsx`):
- **Interactive Liquid Orb** (`src/components/VoiceOrb.tsx`, `LiquidOrb.tsx`): Noise-displaced organic sphere reacting dynamically to mic amplitude.
- **Two-Way Live Transcript**: Displays real-time user speech and streaming assistant responses.
- **Global Shortcut**: Press `Ctrl/Cmd + Space` from anywhere in the OS to toggle voice interaction.

---

## Knowledge, crawler and retrieval (RAG)

- **Local Embeddings**: `Xenova/all-MiniLM-L6-v2` running on CPU via `@huggingface/transformers` generating normalized 384-dimensional vectors.
- **Local Vector Store** (`server/src/rag/LocalVectorStore.ts`):
  - On-disk persistent JSON store located at `.data/rag_store.json`.
  - Cosine similarity matching across normalized vectors.
  - **Relevance Floor** (`MIN_RELEVANCE = 0.35`): Drops irrelevant matches, ensuring the assistant reports no context rather than hallucinating with unrelated text.
  - Namespaced partitions for `project` and `book` content.
- **Headless Web Crawler**:
  - **Discovery** (`server/src/crawler/Discovery.ts`): Scrapes search results from DuckDuckGo HTML, falling back to DuckDuckGo Lite and Wikipedia OpenSearch.
  - **Frontier** (`server/src/crawler/Frontier.ts`): Evaluates candidate URLs and schedules deep crawling up to configured depth.
  - **Extractor** (`server/src/crawler/Extractor.ts`): Strips scripts, styles, navigation bars, and footers, preserving clean prose for model context.

---

## Desktop shell

Electron 31 desktop implementation (`electron/main.cjs`):

- **Orderly Startup**: Bootstraps the backend Express server, waits for the HTTP listener, then mounts the renderer window.
- **Floating Desktop Widget** (`src/DesktopWidget.tsx`):
  - Frameless, transparent, always-on-top compact overlay.
  - Features the mini liquid orb and the latest spoken turn from both sides.
  - Operates over other applications without obscuring the desktop workspace.
- **Full Workspace Window**: The complete Sakhi application in a native desktop container.
- **Global Shortcuts**: System-wide keybindings registered via Electron `globalShortcut`.
- **Clean Tree Termination**: Child processes killed synchronously via process tree termination (`taskkill /T` on Windows) on app exit, preventing orphaned background servers on ports 3007 and 5173.

---

## Design system

Monochrome design token architecture defined in `src/index.css` and `src/design-system.css`:

| Token Category | Values |
| --- | --- |
| **Surfaces** | `--surface`, `--surface-2`, `--inset`, `--control`, `--control-hover`, `--track` |
| **Hairlines** | `--line`, `--line-strong`, `--line-hover` |
| **Typography** | `--text` (primary), `--text-2` (secondary), `--text-3` (muted / captions) |
| **Accents** | `--accent` / `--on-accent` (inverted contrast pair) |

- **Contrast-Audited**: All color combinations pass WCAG AA contrast standards in both dark and light modes.
- **Theme-Aware Micro-Interactions**:
  - `AnimatedThemeToggler`: Circular clip-path transition when switching themes.
  - `MorphingText`: Smooth SVG filter text morphing for status changes.
  - `ShineBorder`: Subtle animated light sweep on active cards.
  - `Matrix`: Authentic dot-matrix digital clock display.
  - `GradientWaves`: Liquid canvas background effects.

---

## Data and storage

SQLite database managed via Prisma (`server/prisma/schema.prisma`):

| Model | Purpose |
| --- | --- |
| `Setting` | Key-value store for app configuration and preferences |
| `Provider` | AI model provider metadata and endpoints |
| `Conversation` | Primary chat conversation sessions |
| `Message` | Messages within conversations (roles, content, token counts) |
| `Task` | Scheduled items, calendar entries, and reminders |
| `Project` | Workspaces with isolated brief and memories |
| `ProjectKnowledge`| Uploaded reference files attached to projects |
| `Memory` | Long-term facts, scoped globally or per-project |
| `AgentLog` | Detailed telemetry of specialist agent operations |
| `AutomationHistory`| Log of completed automated workflows |
| `CustomAgent` | User-defined custom agent configurations |
| `CustomTool` | User-defined custom tool schemas and runtimes |
| `VoiceHistory` | Transcripts and telemetry of voice interactions |
| `ContextThread` | Contextual selection chat threads |
| `ContextMessage` | Messages within contextual selection threads |
| `Book` | Reading library catalogue and progress tracking |

- **Encrypted Keystore** (`server/src/security/keystore.ts`): API keys and connector tokens are encrypted with AES-256-GCM in `.data/keys.vault` rather than stored in plaintext database tables.
- **Local Storage**: UI state (pinned prompts, collapsed sidebar state, active theme, local user alias) persists in the browser's `localStorage`.

---

## API surface

Over 55 REST endpoints and streaming protocols provided by the backend:

| Group | Method & Path | Description |
| --- | --- | --- |
| **Chat** | `POST /api/chat` | Submit a prompt to the agentic loop |
| | `POST /api/chat/cancel` | Cancel an ongoing turn |
| | `GET /api/chat/permission` | List pending tool permission requests |
| | `POST /api/chat/permission` | Approve or reject a permission request |
| **Streaming** | `GET /api/events` | SSE event stream for turn deltas and lifecycle events |
| | `WS /events` | WebSocket bidirectional event stream |
| **Local Intents** | In-process | Intercepts volume, screen lock, clock, and file search |
| **Providers** | `GET /api/providers` | List configured providers and keys |
| | `GET /api/providers/:id/models` | List models available from a provider |
| | `POST /api/providers/:id/key` | Set and encrypt a provider API key |
| | `DELETE /api/providers/:id/key` | Remove an API key |
| | `POST /api/providers/:id/preload` | Warm up a model in memory |
| **Speech & Audio**| `POST /api/stt` | Transcribe 16kHz mono Float32 PCM audio |
| | `GET /api/speech/status` | Active STT engine status and engine capabilities |
| | `POST /api/speech/preload` | Pre-warm local STT weights |
| | `POST /api/tts` | Synthesize speech to audio buffer |
| | `POST /api/tts/stream` | Synthesize speech to chunked stream |
| **Projects** | `GET /api/projects` | List all projects |
| | `POST /api/projects` | Create a new project |
| | `POST /api/projects/:id` | Update project metadata or brief |
| | `DELETE /api/projects/:id` | Delete a project and associated knowledge |
| | `GET /api/projects/:id/knowledge`| List knowledge documents for a project |
| | `POST /api/projects/:id/knowledge`| Add knowledge document to a project |
| | `DELETE /api/projects/:id/knowledge/:docId` | Remove a knowledge document |
| | `GET /api/projects/:id/memories` | List memories scoped to a project |
| **Books** | `GET /api/books` | List books in the reading shelf |
| | `POST /api/books` | Add or update a book in the shelf |
| | `POST /api/books/search` | Search Open Library online catalogue |
| | `POST /api/books/semantic_search` | Search indexed book chunks via local vector RAG |
| **Connected Apps**| `GET /api/connections` | List active MCP connections |
| | `POST /api/connections/catalog/:id` | Connect a pre-configured catalog app |
| | `POST /api/connections` | Connect a custom MCP server (stdio/sse) |
| | `POST /api/connections/:id/connect` | Re-establish an MCP connection |
| | `POST /api/connections/:id/disconnect` | Disconnect an active MCP connection |
| | `POST /api/connections/:id/refresh` | Re-fetch tool capabilities from connector |
| | `DELETE /api/connections/:id` | Remove an MCP connection and clear secrets |
| **Agents & Tools**| `GET /api/agents` | List active specialist and custom agents |
| | `GET /api/agents/custom` | List custom agents |
| | `POST /api/agents/custom` | Register a new custom agent |
| | `DELETE /api/agents/custom/:id` | Delete a custom agent |
| | `GET /api/tools` | List registered tools and schemas |
| | `GET /api/tools/custom` | List custom tools |
| | `POST /api/tools/custom` | Register a new custom tool |
| | `DELETE /api/tools/custom/:id` | Delete a custom tool |
| **Context Threads**| `GET /api/context/threads` | List selection context threads |
| | `GET /api/context/threads/:id` | Get message history for a context thread |
| | `DELETE /api/context/threads/:id` | Delete a context thread |
| | `POST /api/context/ask` | Send turn in a selection context thread |
| **System** | `GET /api/health` | Backend and database health status |
| | `GET /api/system` | System hardware, OS platform, and uptime |
| | `GET /api/tasks` | List persisted tasks and reminders |
| | `GET /api/autonomy` | Get current autonomy tier |
| | `POST /api/autonomy` | Update autonomy tier |
| | `GET /api/analytics/projects` | Aggregate project metrics and weekly task history |
| | `GET /api/conversations` | List conversations |
| | `GET /api/conversations/:id/messages` | List messages in a conversation |

---

## Known limits and boundaries

- **Tool Execution Requires Tool-Calling Models**: Acting on the computer requires a model that supports function calling (e.g., Gemini 2.5 Flash, Claude 3.5 Sonnet, GPT-4o, or tool-tuned local models). Sakhi detects this upfront and notifies the user if a selected model cannot execute actions.
- **Calendar Event Persistence**: Calendar events in `src/CalendarView.tsx` are currently managed in `localStorage` under `sakhi.calendar.v2`. Task records sync to SQLite, while full two-way Google Calendar synchronization requires OAuth authorization.
- **Project Schema Status**: `Project` records track active vs. archived status through `archivedAt`; there is no granular status enum. The Dashboard *Pending* tile displays an honest empty state rather than inventing data.
- **Refusal Memo Session Boundary**: Provider 401/402/403 failure memos persist for the current runtime session; restarting the server clears the refusal cache once credits or keys are replenished.
- **Single User Identity**: Sakhi is designed as a single-user desktop assistant. The account menu represents a local workspace identifier rather than a multi-user session.
