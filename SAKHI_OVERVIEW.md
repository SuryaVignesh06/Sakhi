# Sakhi — What It Actually Does

> **Sakhi is a local-first AI desktop assistant for Windows.** It listens for its name, talks back, and *acts* on your computer — opening apps, controlling your browser, organising files, writing documents, researching the web, and letting you drive your laptop from your phone. Everything runs on your machine. No cloud account. No subscription.

---

## Table of Contents

1. [Architecture — The Big Picture](#1-architecture--the-big-picture)
2. [Voice — Say Its Name](#2-voice--say-its-name)
3. [The Dynamic Island](#3-the-dynamic-island)
4. [How It Decides What To Do](#4-how-it-decides-what-to-do)
5. [Computer Control — Apps, Windows, Mouse & Keyboard](#5-computer-control--apps-windows-mouse--keyboard)
6. [Screen Understanding (Vision)](#6-screen-understanding-vision)
7. [Browser Control — Your Profiles, Your Accounts](#7-browser-control--your-profiles-your-accounts)
8. [Music & Media](#8-music--media)
9. [File Management](#9-file-management)
10. [Creating Documents, PDFs, Sheets, Slides & Images](#10-creating-documents-pdfs-sheets-slides--images)
11. [Deep Research](#11-deep-research)
12. [The Library](#12-the-library)
13. [Scheduled Jobs — Works While You're Away](#13-scheduled-jobs--works-while-youre-away)
14. [The Agent Team](#14-the-agent-team)
15. [Memory, Projects & the Brain](#15-memory-projects--the-brain)
16. [Calendar & Tasks](#16-calendar--tasks)
17. [Books](#17-books)
18. [Connected Apps (MCP)](#18-connected-apps-mcp)
19. [Phone App — Sakhi Connect](#19-phone-app--sakhi-connect)
20. [AI Models & Providers](#20-ai-models--providers)
21. [Privacy & Safety](#21-privacy--safety)
22. [Customisation](#22-customisation)
23. [The Chat Interface](#23-the-chat-interface)
24. [Known Limits](#24-known-limits)
25. [Quick Command Reference](#25-quick-command-reference)

---

## 1. Architecture — The Big Picture

Sakhi is three things running together:

```
┌─────────────────────────────────────────────────────┐
│  Electron Desktop Shell                             │
│  ┌────────────────────┐  ┌────────────────────────┐ │
│  │  Main App Window   │  │  Dynamic Island Widget │ │
│  │  (React + Vite)    │  │  (always-on-top pill)  │ │
│  └────────────────────┘  └────────────────────────┘ │
│                   │                                  │
│         ┌─────────▼──────────┐                      │
│         │  Backend :3007     │                      │
│         │  (Express + SQLite)│                      │
│         │  Agents, Tools,    │                      │
│         │  Voice, RAG, Sync  │                      │
│         └────────────────────┘                      │
└─────────────────────────────────────────────────────┘
            ▲                    ▲
      Phone (Wi-Fi)        AI Provider
      (Sakhi Connect)      (Cloud or Local)
```

| Part | Stack | Role |
|---|---|---|
| **Desktop UI** | React 18 + Vite + TypeScript | Chat, Projects, Calendar, Library, Settings |
| **Backend** | Express 5 + Prisma + SQLite on port 3007 | Agent loop, tools, voice, file ops, sync |
| **Electron shell** | Electron 31 | Native window, global shortcuts, tray, widget |
| **Dynamic Island** | Frameless transparent Electron window | Always-on-top floating pill above every app |
| **Screen Glow** | Transparent edge-of-screen overlay | Shows when Sakhi is reading or controlling the screen |
| **Phone app** | Android app + PWA | Remote control, screen mirror, files, media |
| **Native helpers** | Compiled C# binaries | Mouse/keyboard input, volume COM, screen capture |
| **Browser extension** | Chrome/Edge/Brave extension | Reads and clicks inside web pages |

**Everything runs locally.** The only cloud calls are to whichever AI provider you configured (or none, if using Ollama/LM Studio).

---

## 2. Voice — Say Its Name

### Waking Up
- Say **"Hey Sakhi"** or **"Sakhi"** — it listens continuously even when minimised to the tray.
- Say the full request in one breath: **"Hey Sakhi, open YouTube"** — the name is stripped and the request goes straight through.
- Press **Ctrl + Space** from anywhere in the OS for the same effect.

### Speech-to-Text (STT)
Sakhi has four STT engines and picks the best available:

| Engine | Where it runs | Notes |
|---|---|---|
| **Deepgram Nova-3** | Cloud | Primary; primed with app names and song names you've used |
| **NVIDIA Parakeet TDT 0.6B** | Cloud | Fallback if Deepgram is slow (>2.5 s) |
| **Gemini STT** | Cloud | Uses your Gemini API key |
| **Moonshine** | Local (ONNX) | Fully offline; runs via `@huggingface/transformers` |

Live captions during recording always come from the local model.

### Speaking Back (TTS)
- **Kokoro-82M** runs locally via ONNX — zero cloud delay, zero cost.
- Speaks sentence by sentence so the first word arrives immediately, not after the whole answer is generated.
- For long-running tasks it acknowledges first: *"Just a minute, boss, I'm reading the screen."* Then the real answer follows.

### Interrupting and Stopping
- Talk over Sakhi mid-sentence and she stops (barge-in). Say a correction and the new task starts.
- Say **"stop"**, **"never mind"**, **"cancel"**, **"be quiet"**, **"that's all"**, **"bye"** or **"thank you"** — she cancels the running task and stops listening immediately, without asking the AI.
- Requests like *"stop the music"* or *"cancel my meeting"* are treated as normal commands, not stop words.

### Why It's Fast
Windows efficiency mode throttles background processes to once-per-minute timers. Sakhi explicitly opts itself, the backend, and its helpers out of EcoQoS — so the first spoken word arrives in about one second.

---

## 3. The Dynamic Island

A black floating pill, always above every app, like iPhone's Dynamic Island.

### States

| State | What You See |
|---|---|
| **Resting** | Mic button · Logo · Keyboard button |
| **Listening** | Level bars tracking your voice · live words in the middle · logo |
| **Working** | Spinning logo · shimmering status text (*"Opening Spotify…"*) · Stop button |
| **Speaking** | Silver orb moving with the voice · current sentence in the middle · Stop button with spinning ring |
| **Asking** | A card with a question and tappable choices (e.g. Chrome profile photos) |
| **Chat** | An inline text box — type to Sakhi without opening the main app |

### Positioning
- Drag it anywhere. It remembers where you left it.
- **Top or bottom of screen:** cards open down or up accordingly.
- **Against the left or right edge:** it stands tall as a capsule and cards open beside it.

### Physics
Moves on real springs — it overshoots and settles, like the iPhone. Choose Calm, Lively or Extra Bouncy in Settings.

---

## 4. How It Decides What To Do

Every request is checked in order, fastest first:

```
Request
  │
  ├─ 1. App-level instant handlers (stop, connect phone, open library)
  │
  ├─ 2. Instant replies — greetings answered without any AI call
  │
  ├─ 3. Deterministic local intents (volume, mute, time, lock, file open)
  │       ↳ Runs directly on the OS — no model, no round trip
  │
  ├─ 4. Task runner — browser open, app launch, Notepad sequences, music
  │
  ├─ 5. Shortcut patterns — read screen, type in app, make document
  │
  └─ 6. AI model
          ├─ Single action → General Agent (has every tool)
          └─ Multi-step → Planner splits it across specialist agents
```

The model always decides **what** to do, never **how** — it emits named intents that an executor looks up in a registry. A hallucinated capability gets a rejected plan, not a shell command.

---

## 5. Computer Control — Apps, Windows, Mouse & Keyboard

### Apps and Windows
| You say | What happens |
|---|---|
| "Open Spotify / VS Code / WhatsApp" | Opens the app, including Microsoft Store apps |
| "Close Chrome" / "Minimise this" / "Switch to Word" | Closes, minimises or brings forward the window |
| "What apps are open?" | Lists open windows |
| "In Claude, go to Projects" | Clicks the button using Windows UI Automation |
| "Type hello world" / "Press Enter" / "Ctrl+S" | Types or presses the key in the active app |
| "Open Notepad, type a shopping list and save it as groceries" | All three steps, in sequence |

### How Clicks and Keys Work
A compiled C# helper stays running. Mouse events use `MOUSEEVENTF_ABSOLUTE` with normalised 0–1 coordinates mapped to 0–65535, so clicks land correctly at any display scale (125%, 150%, 200%). Each action takes well under a millisecond.

### Verified, Not Assumed
Sakhi **independently verifies every action after it runs**:

| Action | Verification |
|---|---|
| Launch app | Polls the OS process table for up to 6 seconds |
| Open file | `stat` on disk, confirms the launcher ran |
| Copy clipboard | Reads clipboard back, checks character count |
| Write file | Checks file size is non-zero at the new path |
| Move file | Checks the **destination** path (not source — that would falsely pass) |
| Open web page | Verifies final HTTP status and hostname against expected |

If verification fails, a registered recovery runs. If that also fails, Sakhi says so honestly rather than pretending it worked.

---

## 6. Screen Understanding (Vision)

### "What's on my screen?"
Works with any wording: *"read my screen"*, *"what does this say"*, *"what's this error?"*

1. Sakhi says *"Just a minute, boss, I'm reading the screen."*
2. The screen glow lights up the edges so you know she's looking.
3. Her own windows are hidden from the screenshot (Windows capture exclusion) — only your apps appear.
4. A 1600 px screenshot goes to a vision model (Gemini 2.5 Flash, or OpenAI as backup) with your question.
5. She answers. The glow fades. Takes about 6–7 seconds total.

### "Where is the Save button?"
For *"find…"*, *"point to…"*, *"where do I click to…"* — Sakhi locates the item and **draws a highlighted box with a label** around it on-screen for about 9 seconds.

### "Click the blue button" and Step-by-Step Jobs
- **`screen_click`** — finds something by description and clicks it.
- **`screen_do`** — works through a whole job one step at a time (look → act → look again, up to 12 steps). Each action is validated, executed and verified before the next one starts.

### The Screen Glow
A thin animated light along all four screen edges while Sakhi is reading or acting. It's hidden from screenshots, so the AI never sees it in the picture it's analysing.

---

## 7. Browser Control — Your Profiles, Your Accounts

### Real Browser, Real Accounts
*"Open YouTube"*, *"search for flights to Goa"*, *"open Gmail"* — Sakhi opens **your own** Chrome, Edge or Brave, signed into your accounts. It reads each browser's `Local State` JSON (the same file the browser's own profile picker uses) and launches with `--profile-directory=<dir>`.

**Multiple profiles:** Sakhi asks which one and shows each profile's photo and name. Answer by tapping or by saying *"the first one"*, *"the third one"*, *"the last used one"*, or the profile name. Mention the profile in your request (*"open Gmail in my work profile"*) and she won't ask. She remembers the choice for 30 minutes.

### Inside the Page (Browser Helper Extension)
With the Sakhi helper installed in Chrome:
- Click buttons, links and search boxes by description
- Type into fields
- Scroll, go back, skip YouTube ads
- Read or summarise the current page

Without the extension she falls back to vision + native click.

### YouTube
*"Play the Interstellar trailer on YouTube"* — Sakhi resolves the video server-side by parsing YouTube's embedded JSON (no Playwright scraping needed), then opens `watch?v=` directly in your real profile. Media keys from your phone control it from there.

---

## 8. Music & Media

| You say | What happens |
|---|---|
| "Play the Feel playlist" / "play some lofi" | Sakhi resolves the name, searches in Spotify, clicks the Play button, confirms it started |
| "Play the rage song from that DC movie" | Asks the AI for the actual song name, then plays it |
| "Pause" / "Continue the video" / "Next song" | Uses Windows' own media-session layer — the same as the volume flyout. Controls the right player (Spotify vs Chrome video) |
| "Set volume to 40" / "Mute" / "Unmute" | Instant, via COM `IAudioEndpointVolume` — no AI round trip |

**Music ducks while you speak.** Each app's volume is lowered separately and restored afterwards, so Sakhi can hear you over a song.

---

## 9. File Management

### Finding and Opening
*"Open my resume"*, *"open report.pdf"* — fuzzy search across Desktop, Documents, Downloads and the current directory. If several files match, Sakhi lists them for you to pick rather than guessing.

### Folder Analysis
*"Why is my Downloads folder so messy?"*

Sakhi scans the folder and reports:
- Mess score and plain verdict
- Count of loose files by type
- **Duplicates** (identical content) and wasted space
- **Stale files** nobody has opened in a long time
- Unfinished downloads and old installers

Then offers to organise it.

### Folder Organisation
Works on Downloads, Desktop, Documents, Pictures, Videos and Music. Finds real paths even when OneDrive has redirected them.

**How files are sorted:**
1. Each loose file → category folder (Screenshots, Images, Videos, Audio, PDFs, Documents, Spreadsheets, Presentations, Archives, Installers, Code, Ebooks, Design, Fonts, Other)
2. Files sharing a meaningful keyword (3+ files) → topic subfolder (e.g. `PDFs/Invoices`)
3. Large photo/video dumps with nothing in common → split by year
4. Duplicates → `Duplicates/` folder for you to review

**Safety rules (never violated):**
- Only **loose files** move. Folders you created are left alone.
- **Nothing is ever deleted.**
- Shortcuts, system files, unfinished downloads and files modified in the last 2 minutes stay put.
- Every move is logged first → **"Undo the organise"** puts every single file back exactly where it was.

---

## 10. Creating Documents, PDFs, Sheets, Slides & Images

Ask for any format in one sentence: PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), Markdown, HTML, CSV, JSON or code. It's saved to your Library and shown as a card.

### What You Get — Not Plain Text

| Format | Styling |
|---|---|
| **PDF** | Dark gradient cover with title + date + summary · contents box (4+ sections) · numbered section badges · banded tables · tinted callouts · charts in framed panels · page numbers |
| **Word** | Title block with date · numbered coloured headings · styled tables · callouts · charts as images · "Page X of Y" footer |
| **Excel** | Title row · coloured header · banded rows · real number/percentage/currency types · SUM Total row · frozen header + filters · auto chart beside the table |
| **PowerPoint** | Dark cover slide · numbered content slides · styled tables · **real editable PowerPoint charts** (not images) |

Charts are added automatically when there are numbers worth visualising — bar, horizontal bar, line, area, pie or doughnut.

### "Read This Page and Make a Document"
1. Sakhi reads the current Chrome tab (via extension, or vision if unavailable).
2. Writes a clean document: title, summary, sections, tables, callouts, charts, source link.
3. Saves as Word by default (or PDF, slides, etc. if you ask).
4. *"Done, boss — 'Article Title' is saved in your Library."*

### Images
- **Generation:** OpenAI DALL-E, Gemini Imagen, or a free fallback.
- **Draw mode:** Sakhi draws vector art itself.
- **Pixel mode:** 24 × 24 pixel-art grid.

---

## 11. Deep Research

For *"what's the latest on…"*, *"compare these laptops"*, *"research AI in healthcare"*:

1. **Plan:** Key question → sub-questions → sectors, region, time range.
2. **Search:** Parallel web searches within a time budget. Live headlines from Google News and Hacker News for "today" or "latest" questions.
3. **Read:** Top sources ranked by relevance, authority, region and freshness. A reader service handles JS-heavy pages and PDFs.
4. **Cover:** Passage scoring against each sub-question. Coverage table: what's answered, by which sources.
5. **Write:** Cited answer with source list.

**Deep Research mode** (toggle in composer) runs more angles, more sources and writes a structured report with sections and citations.

Every research package is saved to `~/Sakhi/Research/` and mirrored to the Library. You can watch it work in real time — queries, favicons, timers.

**Offline:** With no internet, Sakhi answers from the local vector knowledge base (RAG) using local models.

---

## 12. The Library

The Library tab holds everything Sakhi has made: documents, PDFs, slides, sheets, images, research reports.

- Newest first with filters (Documents, PDFs, Slides, Sheets, Pictures, Reports) and a search box.
- Image thumbnails, file type, date and size on each card.
- **Open** launches in its native app. **Folder icon** shows in File Explorer.
- New files appear live without refreshing.
- Files live in `~/Sakhi/Generated/`.

---

## 13. Scheduled Jobs — Works While You're Away

- *"Tomorrow at 9 am, register me for the hackathon"* — Sakhi schedules and runs it unattended.
- *"Every day at 8, read me the news"* — repeating job.
- At the set time it runs the task, sends a Windows notification with the result, and tells you what happened when you're back.
- **Safety while away:** read-only and safe actions run automatically. Destructive actions (delete, overwrite, shutdown) are held until you approve.
- Scheduled jobs appear on your calendar as **"Sakhi: …"** events. A calendar event you title *"Sakhi: …"* becomes a job.
- Requires the PC to be on and Sakhi running. A job more than 6 hours late is marked missed.

---

## 14. The Agent Team

Sakhi is a supervisor that routes each job to the right specialist:

```
User request
     │
     ▼
tryLocalIntent() ──(match)──► Instant OS execution
     │ (no match)
     ▼
SupervisorAgent (Planner)
     │
     ├──► General Agent         all tools; everyday answers
     ├──► Research Agent        web search, reading, citations
     ├──► Browser Agent         websites, YouTube, in-page clicks
     ├──► Desktop Agent         apps, windows, clipboard, media, system
     ├──► Coding Agent          files, code, terminal
     ├──► Memory Agent          remembering and recalling facts
     └──► Connected Apps Agent  MCP tools (GitHub, Notion, Sentry…)
     │
     ▼
Supervisor synthesises → verified, honest response
```

**Key properties:**
- Each specialist only has tools for its own domain. The browser agent cannot touch local files; the coding agent cannot browse the web.
- Agents cannot call each other — results return to the supervisor only. No infinite loops.
- Call an agent directly: `@Research`, `@Browser`, `@Desktop`, etc.
- Create your own custom agents and custom tools in the UI.

---

## 15. Memory, Projects & the Brain

### Memory
When you mention a preference, habit or lasting fact (*"I prefer dark roast"*), Sakhi stores it quietly and uses it in future conversations. Passwords, keys and card numbers are never stored.

Memory is **scoped**: memories from a coding project don't bleed into your cooking notes.

### Projects
Each project has:
- Its own isolated chat thread
- Its own memory scope
- A brief (Sakhi interviews you to fill it, one question at a time)
- Attached knowledge files (upload a PDF or doc; it's injected into every turn)
- Standing prompts you can pin: *"Catch me up"*, *"Plan my day"*, *"Review my code"*, *"Write release notes"*, etc.

### Brain 🧠
An Obsidian-style knowledge vault:
- Notes with `[[links]]`, backlinks, `#tags`, unlinked mentions and an interactive graph view.
- Every chat turn, project, task, calendar event and memory is a node in the graph.
- A hub node for each day links everything that happened.
- **Obsidian sync:** mirrors in both directions into the vault you pick.
- **Recall:** relevant Brain items are pulled into every chat turn automatically.

---

## 16. Calendar & Tasks

- **5 views:** Day, Week, Month, Year, Agenda.
- Events, meetings, deadlines and tasks are one unified `CalItem` type — scheduled together in one grid.
- **Right planning rail:** mini month navigator · category time budgets · quick-add tasks with subtasks · Eisenhower Matrix · "Eat the Frog" prioritiser · total booked hours.
- *"Remind me to call mom at 6"* → adds a task. *"Add a meeting tomorrow at 3"* → adds an event.
- Shared live with the phone's calendar.

---

## 17. Books

A personal reading library and knowledge base:
- Track reading progress, star ratings (1–5), categories and status (Reading / Finished).
- **Three-tier search:**
  1. Instant filter through your shelf.
  2. Open Library catalogue search online.
  3. Semantic passage search through local vector embeddings — find a half-remembered sentence by meaning.
- *"Ask Sakhi about this book"* → opens the book as context in a chat.

---

## 18. Connected Apps (MCP)

Sakhi implements the **Model Context Protocol** as a client:
- Pre-configured: `filesystem`, `memory`, `sequential-thinking`, `github`, `notion`, `sentry`.
- Add any custom MCP server via command line (`stdio`) or URL (`sse`).
- MCP tools are automatically registered and become Sakhi's tools — no restart needed.
- Secrets live in the encrypted local vault (AES-256-GCM), injected only at subprocess spawn.
- Each connector runs isolated; one can't read another's secrets.
- Connect, disconnect and refresh at runtime.

---

## 19. Phone App — Sakhi Connect

Pair your phone once. Your laptop is then in your pocket. **No cloud.** The laptop *is* the server; the phone talks to it over your Wi-Fi.

### Pairing
1. Desktop: open **Devices → Connect phone**, or say *"show me the QR to connect my phone"*.
2. Phone: scan the QR (it encodes a LAN URL + 6-digit code, no credential). Both devices confirm.
3. Done. The code expires after 60 seconds. Device tokens are stored as SHA-256 hashes; revoking a device takes effect on its very next request.

### What the Phone Can Do

| Feature | Detail |
|---|---|
| 🗣️ **Commands** | Type or say *"open YouTube and play the first video"* — the laptop does it |
| 🖥️ **Screen mirror** | See the laptop screen live; tap to click; drag to scroll; long-press to right-click |
| ⌨️ **Typing bar** | Tap a text box on the laptop → phone keyboard opens; what you type appears there in real time |
| 🖱️ **Trackpad** | One finger = move pointer; tap = click; two fingers = scroll; hold + move = drag |
| 📂 **Files** | Browse, search, preview, download, upload, rename, create folders, delete (Recycle Bin) |
| 🎵 **Media remote** | See what's playing; play / pause / skip / volume |
| ⚡ **Power** | Lock, sleep, hibernate, restart, shut down, cancel shutdown; Wake-on-LAN |
| 📋 **Action cards** | Every command shows real state: queued → running → done, with a Stop button |
| ❓ **Ask-back** | Questions from Sakhi (e.g. "which Chrome profile?") appear on the phone as choices |
| 🗂️ **Shared workspace** | Projects, tasks, notes and calendar stay in sync live — no "sync now" button |
| 📊 **Device status** | Battery, CPU, memory and uptime of the laptop |

### How Screen Mirroring Works
- **Capture:** Windows GPU desktop duplication — frames captured only when something changes, ~3–7 ms per frame.
- **Stream:** Frames pushed over SSE the moment the screen changes, up to ~30 fps. When still, one sharper frame follows for crisp text.
- **Coordinates:** Normalised 0–1 → `MOUSEEVENTF_ABSOLUTE` 0–65535. Correct on every display scale — no DPI drift.
- **Letterboxing:** The frame is letterboxed to the laptop's real aspect ratio. Taps in the letterbox bars are dropped, not clamped.
- **Locked screen:** Shows "locked" instead of black. Picture returns automatically on unlock.

### Security Model
- **Permission scopes per device:** screen, remote control, files, media, power — each can be on or off. Only the desktop can change them.
- Typing and clicking are `high` risk — always ask first, regardless of scope.
- Restart and shutdown are `high` risk — always ask first.
- Files scope is off by default.
- **Audit log:** every action, pairing and permission change is recorded; visible on the Devices page.
- Offline sync: a phone that was asleep or dropped Wi-Fi catches up without duplicates when it reconnects.

---

## 20. AI Models & Providers

| Type | Options |
|---|---|
| **Cloud** | Gemini (2.5 Flash, 1.5 Pro), Claude (3.5 Sonnet, Opus, Haiku), OpenAI (GPT-4o, o1), OpenRouter |
| **Local** | Ollama (Llama 3, Mistral, Qwen, DeepSeek, etc.), LM Studio |

**Intelligent fallback:**
- If the primary provider fails (429, timeout, server error), Sakhi announces the fallback and tries up to two alternatives.
- **Refusal memo:** 401/402/403 errors are remembered for the session — Sakhi doesn't keep retrying a dead key.
- Tool-calling support is validated before assigning a model to an agent. If a model can't call tools, Sakhi tells you upfront.

Switch models from the chat header at any time.

---

## 21. Privacy & Safety

| Property | How it's enforced |
|---|---|
| **Local-first** | All data in SQLite on your machine. No Sakhi account. No cloud sync. |
| **Encrypted keys** | API keys and tokens stored with AES-256-GCM in `.data/keys.vault` |
| **Three autonomy levels** | Manual (confirm everything) · Assisted (auto read-only, confirm destructive) · Autonomous (auto standard ops) |
| **Destructive actions always ask** | Delete, move, overwrite — these pause at every autonomy level, no exceptions |
| **Permission cards are truly blocking** | Execution pauses until you approve. No auto-approve timeout. |
| **Screen exclusion** | Sakhi hides its own windows from screenshots it takes |
| **Screen glow** | Always visible when Sakhi is controlling the screen — you can always see it happening |
| **Device scopes** | Narrower of autonomy level and device scope wins |
| **File organisation** | Never deletes anything; always undoable |
| **Memory** | Never stores passwords, keys or card numbers |
| **Phone pairing** | Tokens stored hashed; revocation immediate; audit log of all actions |

---

## 22. Customisation

**Settings → Appearance**

### Dynamic Island
- Live preview as you change settings.
- **Centre content:** Logo · Text · Logo + Text · Picture · Picture + Text.
- **Text:** up to 18 characters (pill widens to fit).
- **Picture:** any photo, shown as a small circle.
- **Outline colour:** Aurora, Ocean, Sunset, Violet, Mint, Ember, Silver, your own 3 colours, or none.
- **Bounce physics:** Calm, Lively, Extra Bouncy.

### App Outline
Same colour palette for the main window's animated outline and focus rings.

### Other Settings
Theme (dark/light/system) · font size · compact mode · animations · AI provider + model · voice engine + speed · microphone + speaker · privacy options · full settings export/import as JSON · factory reset.

Changes apply instantly and are remembered.

---

## 23. The Chat Interface

- **Smooth streaming:** `useSmoothStream` advances text at a comfortable cadence, eliminating network chunk jitter. Snaps instantly with `prefers-reduced-motion`.
- **Status line:** Morphing text that describes what's actually happening:
  - Analysis: *"Reading the data… / Analysing… / Finding patterns…"*
  - Code: *"Reading the code… / Writing code… / Checking edge cases…"*
  - Search: *"Searching… / Reading sources… / Cross-checking… / Synthesising…"*
- **Expandable trace:** Click the status line to see the full pipeline — intent classification, planner stages, search queries, favicons, extracted sources, model reasoning.
- **"Ask Sakhi about this":** Highlight any text → floating pill → dedicated side panel, independent context, without touching the main thread.
- **Question cards:** When Sakhi needs a decision, it asks with tappable choices and reads the question aloud.
- **Per-message actions:** Read aloud · copy · share · regenerate · rate · see which model answered and how long it took.
- **Attach files and images** to any message.
- **Instant small talk:** Greetings answered without any model call.
- **Source panel:** Web citations on every online answer. Local memory indicator on offline answers.
- **Permission cards** appear inline in the message flow when a tool needs approval.

---

## 24. Known Limits

| Limit | Reason |
|---|---|
| **Unlocking the laptop from the phone** | The Windows lock screen runs on a secure desktop (`Winlogon`). A user-level process can't type into it. A privileged helper (`SakhiUnlock.exe`) is built but requires admin install and is blocked by Smart App Control unless unsigned drivers are allowed. |
| **Mirroring the lock screen** | Windows Defender blocks long-lived screen-capture loops (they look like RATs). Each frame is a short-lived capture. This caps frame rate at a few fps, not video. |
| **Phone voice input** | Browsers block `getUserMedia` on plain `http://`. Typing on the phone works everywhere; voice requires HTTPS or a tunnel. |
| **Scheduled jobs** | Require the PC on and Sakhi running. Jobs more than 6 hours late are marked missed. |
| **Screen reading** | Needs a Gemini or OpenAI key for the vision model. |
| **In-page browser control** | Needs the Sakhi browser helper installed in each Chrome profile. Without it, falls back to vision. |
| **Tool-using models only** | Acting on the computer requires a model that supports function calling. Sakhi validates this upfront. |
| **Google Calendar sync** | Full two-way sync requires OAuth authorisation (not set up by default). |
| **Single user** | Designed as a single-user desktop assistant. No multi-user sessions. |

---

## 25. Quick Command Reference

| Area | Try saying |
|---|---|
| **Wake** | "Hey Sakhi, …" · Ctrl+Space |
| **Stop** | "Stop" · "Never mind" · "Cancel" · "That's all" |
| **Screen** | "What's on my screen?" · "Read this error" · "Where is the Save button?" · "Click the blue button" |
| **Apps** | "Open Spotify" · "Close Chrome" · "Minimise this" · "Switch to Word" · "What apps are open?" |
| **Typing** | "Type hello world" · "Press Ctrl+S" · "Open Notepad and type … and save it as …" |
| **In-app** | "In Claude, go to Projects" · "Type hi in Claude" |
| **Browser** | "Open YouTube" · "Search for flights to Goa" · "Open Gmail in my work profile" |
| **In-page** | "Click the first video" · "Read this page" · "Skip the ad" · "Scroll down" |
| **Music** | "Play the Feel playlist" · "Play some lofi" · "Pause" · "Next song" · "Continue the video" |
| **Volume** | "Set volume to 40" · "Mute" · "Unmute" · "What's the volume?" |
| **Files** | "Open my resume" · "Why is my Downloads messy?" · "Organise my Desktop" · "Undo the organise" |
| **Documents** | "Read this page and make a document" · "Make a PDF of that" · "Make a sales sheet in Excel" · "Make slides about …" |
| **Images** | "Make a picture of a sunset over Goa" · "Draw a pixel-art cat" |
| **Library** | "Open my library" |
| **Research** | "Research AI in healthcare" · "What's the latest on …?" |
| **Schedule** | "Tomorrow at 9 am, register me for …" · "Every day at 8, read me the news" |
| **Remind** | "Remind me to call mom at 6" · "Add a meeting tomorrow at 3" |
| **Power** | "Lock my laptop" · "Put my laptop to sleep" · "Hibernate" |
| **System** | "What's my battery?" · "What's my CPU usage?" |
| **Phone** | "Show me the QR to connect my phone" · "Connect my phone" |
| **Agents** | "@Research what's the latest on GPT-5?" · "@Browser open GitHub" |
| **Brain** | "What do you remember about me?" · "What did we work on last week?" |

---

> *Sakhi: say its name, and it gets things done.*
