# Sakhi

**Your own AI assistant that lives on your computer, listens when you call its name, and does the work itself: on your laptop, from your phone, even while you're away.**

Sakhi isn't a chatbot in a browser tab. It runs on your machine. It opens your apps, drives your own Chrome, organises your files, researches the web, writes documents, plays your music and remembers your projects. And because it's cross-device, you can pick up your phone and tell your laptop what to do from the other room.

---

## At a glance

| | |
|---|---|
| 🗣️ **Talk to it** | Say "Sakhi" and it wakes up. Speech-to-text runs locally, the voice replies are local too, and you can interrupt it mid-sentence. |
| 🖥️ **It acts, not just answers** | It opens apps, clicks and types inside them, controls your browser, manages files and changes the volume. |
| 📱 **Cross-device** | A paired phone can mirror and control the laptop, browse its files, control media, send commands and share one workspace. |
| 🔎 **Deep research** | It searches multiple sources, reads pages, checks coverage and hands back a cited research package. |
| 🧠 **Remembers** | Memory scoped to each project, a Brain knowledge graph, and Obsidian sync. |
| ⏰ **Works while you're away** | "Do this at 9am tomorrow". It runs the job unattended and reports back. |
| 🔒 **Private by design** | Local-first with no cloud account. Keys are encrypted and permissions are always in your hands. Local models are supported for fully offline use. |

---

## 1. Voice: just say "Sakhi"

- **Wake word:** say *"Sakhi"* and the assistant comes alive. The matching is strict, so it doesn't fire on random words like "set" or "sake".
- **Local speech recognition:** NVIDIA Parakeet runs on your own machine, so your voice never has to leave it. Moonshine, Gemini and Deepgram are there as alternatives.
- **Natural voice replies:** Kokoro TTS speaks answers aloud, locally, with no cost and no cloud delay.
- **Interrupt anytime:** say "stop" or correct it mid-task, and Sakhi cancels what it's doing and follows your new instruction.
- **Floating desktop widget:** an always-on-top orb with a live transcript. It appears on the wake word and fades away when idle.
- **Full-screen voice mode:** a liquid orb that reacts to your voice, with a two-way live transcript (`Ctrl/Cmd + Space` from anywhere).
- **Screen glow:** a soft animated glow around the edges of your screen whenever Sakhi is acting on your computer, so you always know when it's in control.

---

## 2. Control your computer

Sakhi doesn't tell you *how* to do something. It does it.

### Apps and windows
- Open any installed app, including Microsoft Store apps like WhatsApp and Claude. If an app isn't installed, it tells you.
- List and close apps and windows.
- **Work inside apps:** "type hello in Claude" or "go to projects in Claude". It clicks buttons and types into fields through Windows UI Automation.
- **App workflows:** "open Notepad, type my shopping list and save it as groceries.txt" runs as one command from start to finish.

### Screen understanding (vision)
- **Sees your screen:** it can read what's on screen and click on things by describing them.
- **`screen.do`:** give it a goal, and it looks, clicks and types step by step until the job is done.
- DPI-safe clicking that lands in the right place on any display scaling.

### Files
- "Open report.pdf": a fuzzy search across Desktop, Documents and Downloads. When several files match, it asks which one you mean instead of guessing.
- **Organise folders:** it analyses a messy folder, sorts everything into place, and can **undo** the whole thing.
- Read, write, move and copy files, with every change checked on disk.

### System
- Volume: set, raise, lower or mute it, or ask what it's at. These commands run instantly with no AI round-trip.
- Lock, sleep, hibernate, restart or shut down the PC.
- Clipboard read/write, screenshots, system info (CPU, RAM, disk, battery, GPU, uptime).
- Terminal commands when you allow them.

### Verified, not assumed
Sakhi **checks that every action really happened**. It confirms the app process is actually running, reads the clipboard back, looks for the file at its new location and checks where the webpage actually landed. If a check fails, it tries to recover. If it still fails, it tells you honestly instead of pretending.

---

## 3. Your browser, your accounts

- **Uses your real Chrome, Edge or Brave profile** rather than a signed-out guest browser. It asks which profile to use, then remembers your choice for the next 30 minutes.
- "Open YouTube and play lo-fi music" opens the first real video straight away.
- **Acts inside web pages** through the Sakhi browser helper extension: "open the first video", click links, type into search boxes, read the page, scroll and go back.
- **YouTube superpowers:** skip ads, skip to the next video, and play or pause, including from your phone.
- Understands follow-ups like *"open the second one"*, because it remembers what's on screen.
- Knows common sites (YouTube, Amazon, Flipkart, GitHub, Reddit, Netflix) and searches them directly.

---

## 4. Cross-device: Sakhi Connect 📱↔💻

Pair your phone once, and then your laptop is in your pocket. **There's no cloud.** Your laptop *is* the server, and your phone talks to it over your own Wi-Fi.

### Pairing
- Scan a QR code or type a 6-digit code. The code expires in 60 seconds, and **both devices must confirm** before anything connects.
- The QR code carries no password or token, and device tokens are stored hashed. Revoking a device takes effect on its very next request.

### What your phone can do
| Feature | What it does |
|---|---|
| 🖥️ **Screen mirror & control** | See the laptop screen live, tap to click, type with the phone keyboard. Taps land accurately on any display scaling. |
| 📂 **Laptop files** | Browse every drive and folder, search, preview images, video, audio, PDF and text, then download, upload, rename, create folders or delete (to the Recycle Bin). You can also open a file on the laptop from the phone. |
| 🎵 **Media remote** | See what's playing (Spotify, YouTube in Chrome, anything else) and play, pause, skip or change the volume. |
| ⚡ **Power** | Lock, sleep, hibernate, restart, shut down or cancel a shutdown. Wake-on-LAN support. |
| 🗣️ **Commands** | "Open YouTube and play the first video", "open Notepad and type…", "skip the ad". Say it or type it, and the laptop does it. |
| 📋 **Live action cards** | Every command shows its real progress (queued → running → done), with a Stop button that actually stops it. |
| ❓ **Ask-back** | If Sakhi needs something ("which Chrome profile?"), the question appears on your phone as choices. |
| 🗂️ **Shared workspace** | Projects, tasks, notes and the calendar stay the same on both devices and sync live. |
| 📱 **Phone files, on the laptop** | From the desktop, browse your phone's storage (read-only, after you allow it on the phone). |
| 📊 **Device status** | Battery, CPU, memory and uptime of your laptop at a glance. |

### Phone app
- An installable **Android app** (plus a web version that runs in any phone browser).
- **Tabs:** Home, Projects, Calendar, Notes, Files, Screen.
- Fingerprint, Face or PIN sign-in on the phone.

### Built to be trusted
- **Permission scopes per device:** screen, remote control, files, media and power can each be switched on or off. Only the desktop can grant them, so a phone can never widen its own access.
- Risky actions like typing, clicking, restart and shutdown **always ask first**.
- **Audit log:** every action, pairing and permission change is recorded and viewable on the Devices page.
- **Offline-proof sync:** a phone that was asleep or dropped Wi-Fi catches up on everything it missed, with no duplicates and no "Sync now" button. When the same item is edited on both devices, Sakhi shows you both versions instead of silently throwing one away.
- If the laptop is off, commands queue up and run when it's back.

---

## 5. Research that shows its work

- **Deep research mode:** Sakhi plans the questions, searches several engines, reads the pages (including PDFs and JavaScript-heavy sites), tracks which parts of the question are covered, and writes a report with sources.
- **Research packages** are saved to `~/Sakhi/Research/` so you can keep them.
- **Trending and "today" questions** pull live headlines from Google News and Hacker News.
- **Live trace:** watch the search queries, the sites being read (with favicons) and a timer for each step as they happen.
- **Citations** on every web answer.
- **Offline mode:** with no internet, Sakhi answers from your local knowledge base and local models.

---

## 6. Create things

- **Documents:** PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), Markdown, HTML and code files, generated from a single request and shown as cards in the chat.
- **Images:** generated images (OpenAI, Gemini, or a free fallback), plus images Sakhi **draws itself**, as vector art or 24×24 pixel art. Choose *Auto*, *Draw* or *Pixel* from the "Create Image" menu.
- Everything is saved to `~/Sakhi/Generated/`.

---

## 7. Chat that feels alive

- Smooth word-by-word streaming, with a status line that describes what's actually happening ("Reading sources…", "Checking edge cases…").
- An expandable trace of every step: the plan, the tools used, the searches and the reasoning.
- **Ask about this:** highlight any text and a floating card lets you explain, summarise, find bugs or rewrite it, and even talk about it live, all without disturbing the main chat.
- **Question cards:** when Sakhi needs a decision, it asks with tappable choices and speaks the question aloud.
- Per-message actions: read aloud, copy, share, regenerate, rate, see which model answered and how long it took.
- Attach files and images to your messages.
- **Instant small talk:** greetings are answered immediately, with no model needed.

---

## 8. A team of agents

Sakhi is a supervisor that hands each job to the right specialist:

| Agent | Handles |
|---|---|
| **General** | Planning and everyday answers |
| **Research** | Web search and reading |
| **Browser** | Websites and web pages |
| **Desktop** | Apps, windows, clipboard, media, system |
| **Coding** | Files, code and the terminal |
| **Memory** | Remembering and recalling facts |
| **Connected Apps** | Tools from your connected MCP services |

- Call an agent directly with **`@Research`**, **`@Browser`** and so on.
- Pick a **colour** for each agent, and create your own **custom agents** and **custom tools**.
- Each specialist only gets the tools for its own job, so the browser agent can't touch your files.

---

## 9. Projects, memory & the Brain

### Projects
- Each project has **its own chat thread, memory, brief and knowledge files**, so nothing leaks between projects.
- **Ready-made prompts** to catch up, plan your day, break a task down, review your code, spot blind spots, draft an update or write release notes. You can pin your favourites.
- **"Help Sakhi learn this project"**: it interviews you one question at a time and remembers the answers.
- Star, sort and search projects, and see analytics on the dashboard.

### Brain 🧠
- An **Obsidian-style knowledge vault**: notes with `[[links]]`, backlinks, `#tags`, unlinked mentions and an interactive graph view.
- Automatically connects your chats, projects, tasks, events, memories and notes into one graph, with a hub for each day.
- **Syncs with your Obsidian vault** in both directions, into the vault you pick.
- **Recall in every chat:** relevant things from your Brain are brought into the conversation automatically.

---

## 10. Plan your time

- **Calendar:** day, week, month, year and agenda views, with events, meetings, deadlines and tasks all in one place.
- **Planning rail:** a mini month view, time budgets per category (Coding, Study, Health…), quick-add tasks with subtasks, an **Eisenhower Matrix** and **"Eat the Frog"** prioritising.
- **Shared with your phone:** tasks and events sync live to the mobile calendar.
- **Dashboard:** project stats, a 7-day activity chart, reminders sorted by due date, what you're working on now, and a time tracker.

### Scheduled jobs: Sakhi works while you're away ⏰
- Say *"do this at 9am tomorrow"* and Sakhi runs it **unattended** at that time.
- It sends a Windows notification with the result, and tells you what you missed when you come back.
- Scheduled jobs appear on your calendar as **"Sakhi: …"** events, and an event you create with that title becomes a job.
- Safe when unattended: anything destructive is held back until you approve it.

---

## 11. Books

- A personal library with reading progress, ratings, categories and notes.
- Search your shelf, the **Open Library** catalogue, or **search passages by meaning** in the books you've added.
- "Ask Sakhi about this book" takes the book straight into a chat.

---

## 12. Connect your apps (MCP)

- Plug in **Model Context Protocol** servers such as GitHub, Notion, Sentry, filesystem, memory or your own custom ones.
- Their tools become Sakhi's tools automatically.
- Secrets live in an encrypted vault, and each connector runs isolated from the others.
- Connect, disconnect and refresh connectors without restarting.

---

## 13. Any AI model, including fully offline

- **Cloud:** Gemini, Claude, OpenAI, OpenRouter.
- **Local:** Ollama and LM Studio, for 100% offline, zero-cost use.
- **Smart fallback:** if one provider fails or hits a rate limit, Sakhi says so and switches to another. It also remembers dead keys, so it doesn't keep retrying them.
- Switch models from the chat header at any time.

---

## 14. Safety & privacy 🔒

- **Local-first:** your data lives in a SQLite database on your own machine, with no Sakhi account and no cloud.
- **Encrypted keys:** API keys and tokens are encrypted with AES-256-GCM.
- **Three autonomy levels:** Manual, Assisted and Autonomous. **Deleting, moving or overwriting always asks**, whatever the level.
- **Permission cards:** actions that need approval truly pause until you approve them, with no silent timeouts.
- Per-agent tool permissions and per-device permission scopes.
- The screen glow shows exactly when Sakhi is controlling your computer.

---

## 15. Looks & feel

- A **neutral glass** design on black with a blue→pink glow outline.
- SF Pro Rounded / Nunito typography with pill buttons and rounded cards everywhere.
- Dark and light themes with an animated **pixel-sweep** theme switch.
- Liquid and particle orbs, morphing status text, and smooth motion that respects *reduced motion*.
- A desktop app (Electron) with a floating widget, global shortcuts, and a clean shutdown with no leftover background processes.

---

## Still in progress

In the interest of honesty:
- **Unlocking the Windows lock screen from your phone** is built but blocked by Windows' secure-desktop protection. It's being worked on. Locking, sleep and everything else work.
- There's no page yet for listing or cancelling scheduled jobs in the app. They work, and they appear on the calendar.
- Phone voice needs HTTPS (a browser rule). Typing works everywhere, and the Android app is the best phone experience.
- Scheduled jobs need the PC to be on and Sakhi running.

---

<p align="center"><b>Sakhi: say its name, and it gets things done.</b></p>
