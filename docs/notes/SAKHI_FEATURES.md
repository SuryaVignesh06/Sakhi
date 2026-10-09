# Sakhi — Everything It Can Do

Sakhi is a personal assistant that runs on your own Windows computer. You can talk to it, type to it, or reach it from your phone. It doesn't just answer questions. It opens apps, plays music, reads your screen, clicks and types for you, organises your files, makes documents, runs jobs on a schedule, and lets you control the laptop from your phone.

This guide covers every feature: what it does, how to use it, how it works underneath, and where its limits are.

---

## Contents

1. [How Sakhi is built](#1-how-sakhi-is-built)
2. [Talking to Sakhi — voice](#2-talking-to-sakhi--voice)
3. [The Dynamic Island](#3-the-dynamic-island)
4. [How Sakhi decides what to do](#4-how-sakhi-decides-what-to-do)
5. [Reading and pointing at your screen](#5-reading-and-pointing-at-your-screen)
6. [Controlling apps, windows, mouse and keyboard](#6-controlling-apps-windows-mouse-and-keyboard)
7. [The browser — profiles, pages, YouTube](#7-the-browser--profiles-pages-youtube)
8. [Music and media](#8-music-and-media)
9. [Files — finding, opening and arranging](#9-files--finding-opening-and-arranging)
10. [Making documents, PDFs, sheets, slides and pictures](#10-making-documents-pdfs-sheets-slides-and-pictures)
11. [The Library](#11-the-library)
12. [Research](#12-research)
13. [Automation and scheduled jobs](#13-automation-and-scheduled-jobs)
14. [Power — lock, sleep, hibernate](#14-power--lock-sleep-hibernate)
15. [Agents](#15-agents)
16. [Memory, projects and the Brain](#16-memory-projects-and-the-brain)
17. [Calendar and tasks](#17-calendar-and-tasks)
18. [The phone app — Sakhi Connect](#18-the-phone-app--sakhi-connect)
19. [Personality](#19-personality)
20. [Customising Sakhi](#20-customising-sakhi)
21. [Running in the background](#21-running-in-the-background)
22. [Privacy and safety](#22-privacy-and-safety)
23. [Known limits](#23-known-limits)
24. [Quick command reference](#24-quick-command-reference)

---

## 1. How Sakhi is built

| Part | What it is | Where it lives |
|---|---|---|
| **Desktop app** | An Electron window with Chat, Projects, Agents, Calendar, Search, Library, Remote and Settings | `src/`, `electron/` |
| **Backend** | A local Node server on port 3007. It does the thinking, runs tools and talks to the phone | `server/` |
| **Dynamic Island** | A small floating window above every app. It shows Sakhi's face and lets you control her | `src/DesktopWidget.tsx` |
| **Screen glow** | A thin, see-through glow around the edges of the screen while Sakhi reads or uses it | `src/ScreenGlow.tsx` |
| **Phone app** | An Android app (and a web version) that pairs with the laptop | `src/mobile/`, `apps/mobile/` |
| **Native helpers** | Small C# programs, compiled on your machine the first time they're needed. They capture the screen, send mouse and keyboard input, and turn music down | `.data/sakhi-*.exe` |
| **Browser helper** | A Chrome extension that lets Sakhi read and click inside your real browser | `extensions/sakhi-youtube` |

Everything runs on your computer. The AI model can be local (Ollama or LM Studio) or online (Gemini, Claude, OpenAI, OpenRouter), depending on your keys and your settings.

---

## 2. Talking to Sakhi — voice

### Waking her up
- Say **"Hey Sakhi"** or just **"Sakhi"**. She listens all the time for her name, even while the app is minimised or closed to the tray.
- Say it all in one breath: **"Hey Sakhi, open YouTube"**. The microphone that heard her name keeps recording, so the request goes through without a pause. "Hey Sakhi" is removed before the request is sent.
- Say only her name and she answers ("Yes, boss?", "Tell me, boss.") and waits for you.
- **Ctrl + Space** does the same from the keyboard. Press it again to stop.

### Listening
- **Speech-to-text:**
  - Online, Sakhi uses Deepgram nova-3, primed with words it should expect: "Sakhi", your app names and song names it has seen before. This is why "Feel" isn't heard as "field".
  - If that's unavailable or slow (over 2.5 s), it falls back to **NVIDIA Parakeet**, which runs entirely on your machine.
  - Live captions (the words that appear as you speak) always come from the local model.
- **When you're done:** Sakhi waits for a short silence, and a little longer if your sentence is clearly unfinished ("open the…"). To send immediately, tap the **pause** button on the island.
- **Music is turned down** while you speak and while Sakhi answers, so she can hear you over a song. Each app's volume is lowered separately and put back afterwards.

### Answering
- **Text-to-speech:** Kokoro runs locally and speaks sentence by sentence, so she starts talking at the first full sentence instead of waiting for the whole answer.
- **Acknowledgement first:** for requests that take time, she replies straight away while she works:
  - "Just a minute, boss, I'm reading the screen."
  - "On it, boss."
  - "Give me a moment, boss, I'll look into it."

  The real answer then follows on from that line.
- **Interrupting:** talk over her and she stops ("barge-in"). Corrections like "no, open Notepad instead" cancel the running task and start the new one.

### Stopping like Alexa
Say **"stop"**, **"stop listening"**, **"nothing"**, **"never mind"**, **"that's all"**, **"cancel"**, **"be quiet"**, **"bye"** or **"thank you"**. She stops talking, cancels anything running and stops listening, at once, without asking the AI. Requests like "stop the music" or "cancel my meeting" are treated as normal requests.

### Speed
Windows puts background programs into "efficiency mode", which made Sakhi's voice about six times slower. Sakhi takes her backend, speech engine and helpers out of that mode, so the first spoken word arrives in about a second.

---

## 3. The Dynamic Island

The island is Sakhi's face on your desktop: a black floating pill above every app, like the iPhone's Dynamic Island.

### Its states
| State | What you see |
|---|---|
| **Resting** | Mic button · logo and "Sakhi" (or your own text or picture) · keyboard button |
| **Listening** | Level bars that follow your voice · your words in the middle · the logo. Hover the logo to reveal **pause** ("I'm done, send it") |
| **Working** | The logo spinning · shimmering text saying what she's doing ("Opening Spotify…", "Reading your screen…") · a **stop** button |
| **Speaking** | Sakhi's silver orb moving with her voice · the sentence she's saying, in the middle · a **stop** button with a spinning gradient ring |
| **Asking** | A card with the question and its answers side by side (for example your Chrome profiles as photos). Tap one or say "the third one" |
| **Chat** | A card with a text box. Type to Sakhi and the answer appears right there |

### Moving it
- **Drag it anywhere.** It remembers where you left it.
- **Top or bottom of the screen:** it's a wide pill. In the top half, cards open downward; in the bottom half they open upward.
- **Against the left or right edge:** it stands upright as a capsule (mic, logo and keyboard stacked), and cards open tall and narrow beside it.

### Feel
- It moves on real springs. It overshoots a little when it grows or opens, then settles, like the iPhone's island. In Settings you can choose Calm, Lively or Extra bouncy.
- New states fade in softly, and the chat card grows smoothly to fit what's inside.
- When Sakhi is active, a thin coloured light sweeps around its outline. You choose the colours (see [Customising Sakhi](#20-customising-sakhi)).

### Buttons
- **Mic:** start talking.
- **Keyboard:** type instead.
- **Sakhi in the middle:** opens the app, or minimises it if it's already in front.
- **Stop:** ends everything at once, like saying "stop".

---

## 4. How Sakhi decides what to do

Each request goes through a series of checks, fastest first, and stops at the first one that can handle it:

1. **Your own app handles some requests instantly:** "stop" ends the call, "connect my phone" opens the pairing screen, "open my library" opens the Library.
2. **Instant replies:** greetings, thanks and goodbyes are answered without asking the AI at all.
3. **Built-in commands:** volume, mute, time, lock, sleep, open a file, switch to an app, play, pause or skip media. These run directly on the computer.
4. **Task runner:** opening a site in a browser profile, "open X app", "open Notepad and type … and save it as …", organising folders, music requests. These run step by step, and Sakhi asks a question back when she needs to.
5. **Shortcuts by wording:** reading or pointing at the screen, typing into a specific app, making a document of the page you're on. These go straight to the right tool.
6. **The AI model:**
   - A **single request** goes straight to the general agent, which has every tool.
   - **Requests that chain several actions** ("open Gmail, find the invoice and save it to Downloads") get a short planning step that splits the work between specialist agents.

Asking about settings (connectivity, memories, your Brain, routing) all happens at the same time, and slow lookups are cached, so there's no waiting before the AI starts.

---

## 5. Reading and pointing at your screen

### "What's on my screen?"
Ask in any wording: "read my screen", "what does this say", "get the numbers from this table", "what's this error?".

1. Sakhi says "Just a minute, boss, I'm reading the screen."
2. A thin glow lights the screen edges so you know she's looking.
3. Sakhi hides her own windows from the screenshot (Windows' capture exclusion), so the picture shows your apps, not her chat.
4. She takes a 1600 px picture of the screen and sends it with your question to a vision model (Gemini 2.5 Flash, or OpenAI as a backup).
5. She answers your exact question (reading text, tables and numbers) and the glow fades.

A read takes about 6–7 seconds.

### "Where is the Save button?"
For "find…", "point to…" or "where do I click to…", Sakhi looks at the screen, finds the item and **draws a highlighted box with a label** around it for about 9 seconds.

### "Click the blue button" and step-by-step jobs
- **Click by description:** `screen_click` finds something by description and clicks it.
- **Several steps:** `screen_do` works through a job on screen one step at a time (look, act, look again, up to 12 steps).

### The screen glow
A slim, soft light hugs the four edges of the screen while Sakhi reads, points or acts. It never appears for your own taps from the phone, and it's hidden from screenshots, so the AI never sees it.

---

## 6. Controlling apps, windows, mouse and keyboard

| You say | What happens |
|---|---|
| "Open Spotify / VS Code / Claude" | The app opens, including Store apps like WhatsApp. If it isn't installed, she says so |
| "Close Chrome", "minimise this", "switch to Word" | The window closes, minimises, or comes to the front |
| "What apps are open?" | A list of open windows |
| "Type hello world" / "press enter" / "ctrl+s" | Typed or pressed in the active app |
| "Open Notepad and type a shopping list and save it as groceries" | All three steps, in order |
| "In Claude, go to Projects" / "type hi in Claude" | Clicks or types inside the app by the name of its button or box (Windows UI Automation; works with desktop and Electron apps) |
| "Copy that" / "what's on my clipboard" | Reads or writes the clipboard |

Mouse and keyboard go through a small native helper that stays running, so each action takes well under a millisecond.

---

## 7. The browser — profiles, pages, YouTube

### Your real browser, your profiles
"Open YouTube", "search for flights to Goa", "open Gmail":
- Sakhi opens **your own** Chrome, Edge or Brave, signed in to your accounts, not a blank guest browser.
- With several profiles, she **asks which one** and shows each profile's photo with its name. Answer by tapping, or by saying "the first one", "the third one", "the twelfth one", "number 12", "second to last", "the last used one", or the profile name.
- Say the profile in the request ("open Gmail in my work profile") and she won't ask.
- She remembers the profile you picked for 30 minutes.

### Inside the page (browser helper)
With the **Sakhi browser helper** extension installed in Chrome:
- "Click the first video", "open the third result", "click Sign in"
- "Type my name in the search box", "scroll down", "go back"
- "Read this page" and "summarise this article"
- "Skip the ad", "skip this video"

Without the extension she falls back to looking at the screen and clicking by sight.

### YouTube
"Play the Interstellar trailer on YouTube" finds the video and plays it straight away. She can also skip ads, and continue or pause whatever video is playing.

---

## 8. Music and media

- **"Play the Feel playlist"**, **"play some lofi"**, **"play the rage song from that DC movie"**:
  - Sakhi works out the actual song or playlist name. For vague requests she asks the AI once (in at most 4 seconds) for good search words.
  - She opens Spotify's search for that name, presses the matching **Play** button, and checks the window title to confirm it's playing.
  - Music goes to Spotify when it's installed; videos and trailers go to YouTube.
- **"Pause", "continue the video", "next song", "go back 10 seconds"**: Sakhi uses Windows' own media sessions to pick the right player. "Continue the video" resumes the paused browser video, not Spotify.
- **Volume:** "set volume to 40", "mute", "unmute", "what's the volume?".

---

## 9. Files — finding, opening and arranging

### Finding and opening
"Open my resume", "open report.pdf", "open the Downloads folder". Sakhi searches your usual folders. If she finds several matches, she lists them so you can choose.

### "Why is my Downloads folder so messy?" — analysis
Sakhi scans the folder and gives a report:
- a **mess score** and a plain verdict;
- how many loose files there are, of which kinds;
- **duplicates** (identical files) and how much space they waste;
- **stale files** nobody has opened in a long time;
- unfinished downloads and installers you no longer need.

Then she offers to organise it. Say "yes" and she does.

### "Organise my Downloads" — arranging
She works on Downloads, Desktop, Documents, Pictures, Videos and Music. She finds their real locations even when OneDrive has moved them.

**How files are arranged:**
1. Each loose file goes into a **category folder**: Screenshots, Images, Videos, Audio, PDFs, Documents, Spreadsheets, Presentations, Archives, Installers, Code, Ebooks, Design, Fonts or Other.
2. Inside a category, files that share a meaningful word (invoice, resume, semester, a project name; three or more files) are grouped into **one topic folder**, for example `PDFs/Invoices`.
3. Big piles of photos or videos with nothing in common are split **by year**.
4. **Duplicates** go into a `Duplicates` folder, where you can check them before deleting.

**Safety rules:**
- Only **loose** files move. Folders you made yourself are left alone.
- **Nothing is ever deleted.**
- Shortcuts, system files, unfinished downloads and anything changed in the last two minutes stay put.
- Every move is written down first, so **"undo the organise"** puts every file back exactly where it was.

Sakhi asks **which folder** if you don't say. Everything here runs on your machine.

---

## 10. Making documents, PDFs, sheets, slides and pictures

Ask for a file in any format: PDF, Word (docx), Excel (xlsx), PowerPoint (pptx), Markdown, HTML, CSV, JSON or code. It's saved to your [Library](#11-the-library) and shown as a card with Open and Show-in-folder buttons.

### Designed, not plain
| Format | What you get |
|---|---|
| **PDF** | A dark gradient **cover band** with the title, date and a one-line summary · a **contents** box when there are four or more sections · numbered section badges · tables with right-aligned numbers and banded rows · tinted callouts for key points · charts in framed panels · page numbers |
| **Word** | A title block with the date · numbered, coloured headings · styled tables · callouts · charts as pictures · "Page X of Y" in the footer |
| **Excel** | A title row · a coloured header · banded rows · numbers stored as real numbers, percentages and currency · an automatic **Total** row (SUM formulas) · frozen header and filters · a **chart** beside the table |
| **PowerPoint** | A designed dark cover · numbered content slides · styled tables · **real, editable PowerPoint charts** |

### Charts
When there are numbers worth seeing, Sakhi adds **bar, horizontal bar, line, area, pie or doughnut** charts. A table of numbers is charted automatically in Excel and PowerPoint.

### "Read this page and make a document"
1. Sakhi reads the page open in **your** Chrome (through the helper, or from the screen if the helper isn't installed).
2. She writes it up as a clean document: title, summary, sections, tables, callouts and charts, keeping the source link.
3. It's saved as **Word** by default, or as PDF, slides or another format if you ask.
4. She replies: "Done, boss — '…' is saved in your Library. Anything else?"

### "Make a PDF of that"
She packages the previous answer exactly as written, sources included, without retyping it.

### Pictures
- **"Make a picture of a sunset over Goa"** uses OpenAI or Gemini image generation, or a free service as a fallback.
- **Draw mode** has the AI draw the picture as a vector image. **Pixel mode** draws it as a 24 × 24 pixel-art grid.

---

## 11. The Library

The **Library** tab holds everything Sakhi has made for you: documents, PDFs, slides, sheets, pictures and research reports.

- Newest first, with filters (Documents, PDFs, Slides, Sheets, Pictures, Reports) and a search box.
- Picture thumbnails, file type, date and size on each card.
- **Open** launches the file in its own app. The folder button shows it in File Explorer.
- New files appear by themselves, even while the page is open.
- Say **"open my library"** to go straight there.

The files live in `Sakhi\Generated` in your user folder.

---

## 12. Research

For questions that need fresh facts ("what's the latest on…", "compare these laptops", "research AI in healthcare"):

1. Sakhi turns your question into a **research plan**: the key question, sub-questions, sectors, region and time range.
2. She runs **several web searches in parallel** within a fixed time budget. For "latest" or "today" questions, she also pulls live headlines (Google News, Hacker News).
3. She ranks sources by relevance, authority, region and freshness, then **reads** the best ones. A reader service handles pages that block normal fetching, and PDFs.
4. She scores passages against each sub-question and builds a **coverage table**: what's answered, by which sources.
5. She writes a **cited answer** with a sources list.

Turn on **Deep research** in the composer for more angles, more sources and a structured report. Every report is saved as a research package and **copied to the Library**.

---

## 13. Automation and scheduled jobs

- **"Tomorrow at 9 am, register me for the hackathon"** and **"every day at 8, read me the news"** are scheduled jobs.
- At the set time Sakhi runs the task **on her own, even if you're away**, then shows a Windows notification and tells you how it went when you're back.
- Safe actions (opening, writing) are allowed automatically when you're away. Anything destructive waits for you.
- Scheduled jobs appear on your calendar as **"Sakhi: …"** events. A calendar event you title "Sakhi: …" becomes a job.
- Requirements: the computer must be on and Sakhi running. A job more than 6 hours late is marked missed.

---

## 14. Power — lock, sleep, hibernate

| You say | What happens |
|---|---|
| "Lock my laptop", "lock the screen", "lock it" | The computer locks |
| "Put my laptop to sleep", "keep my laptop to sleep", "sleep the computer" | Sleeps after 3 seconds, so you hear the reply |
| "Hibernate my laptop" | Hibernates |

From the phone (Laptop tab) you also get **Restart**, **Shut down**, **Cancel** a pending shutdown, and **Wake** (Wake-on-LAN, on supported networks).

---

## 15. Agents

Sakhi has specialist agents. The general one can do everything; specialists are used for jobs that split into steps.

| Agent | Good at |
|---|---|
| **General** | Anything; holds every tool |
| **Research** | Web research, citations, reports |
| **Browser** | Websites, YouTube, searching, clicking in pages |
| **Desktop** | Apps, windows, screen, mouse, keyboard, files |
| **Coding** | Code, terminal, debugging |
| **Memory** | Remembering and recalling facts about you |
| **Connected Apps** | Services you've connected (Notion, GitHub and others through Integrations) |

Call one directly with **@Title** ("@Research …"). You can also create **your own agents** on the Agents page.

---

## 16. Memory, projects and the Brain

- **Memory:** when you mention a preference, a habit or a lasting fact ("I prefer dark roast"), Sakhi remembers it quietly and uses it later. She never stores passwords, keys or card numbers.
- **Projects:**
  - Each project has its own chat thread, memory, brief and prompts.
  - Sakhi asks about a new project one question at a time to learn it.
- **Brain:**
  - An Obsidian-style map of your notes, chats, projects, tasks, events and memories, with links, backlinks, tags and a graph view.
  - Every chat turn pulls in the few Brain items that match, so Sakhi can say "last week you asked about…".
  - It can mirror into an Obsidian vault **you** choose.

---

## 17. Calendar and tasks

- One calendar for tasks (with due times) and events, shared with the phone.
- "Remind me to call mom at 6" or "add a meeting tomorrow at 3" puts it on the calendar.
- The phone's Calendar tab shows the month, the day's agenda, and lets you add or tick off items.

---

## 18. The phone app — Sakhi Connect

### Pairing
1. On the laptop, open **Devices → Connect phone**, or just tell Sakhi "show me the QR to connect my phone".
2. In the phone app, tap **Scan the QR code**. One scan sets the laptop's address and the code.

   You can also type the address and the six-digit code.
3. Press **Connect** on both screens. While pairing, you choose whether the phone may control the screen and browse files.

Both devices must be on the same Wi-Fi. There's no cloud in between.

### Tabs
| Tab | What it does |
|---|---|
| **Sakhi** | Talk or type to Sakhi · one-tap commands · now-playing controls · today's tasks |
| **Screen** | The laptop's screen, live, with a typing bar and a trackpad |
| **Files** | Browse, open, upload, rename and delete the laptop's files (if allowed) |
| **Calendar** | The shared calendar and tasks |
| **Laptop** | Status and power (lock, sleep, restart, shut down) · open windows · paired devices |

### Screen mirroring — how it works
- **Capture:**
  - The laptop uses Windows' GPU screen-copying feature (desktop duplication), so frames are captured only when something changes.
  - The graphics card shrinks each frame, so a frame takes about 3–7 ms to produce.
  - If that feature isn't available, it falls back to a slower method.
- **Streaming:**
  - Frames are pushed to the phone over one live connection the moment the screen changes, at up to about 30 per second.
  - The phone confirms each frame it draws, so a slow connection gets fewer frames, never stale ones.
  - When the picture stops moving, one sharper frame follows so text is crisp.
- **Drawing:** the phone decodes frames off the main thread and draws them on a canvas, so the page stays smooth.
- **Touch:** tap the picture to click there. Drag to scroll. Long-press to right-click.
- **Typing bar:** tap a text box on the laptop and the phone's keyboard opens by itself. What you type appears in that box as you type, corrections included. Shortcut keys sit above it (Esc, Tab, arrows, Ctrl+A/C/V).
- **Trackpad** (like a laptop's):
  - one finger moves the pointer;
  - tap to click; double-tap to right-click;
  - two fingers scroll (there's a rail on the right edge);
  - hold and move to drag;
  - **Left** and **Right** click buttons along the bottom.
- **Full screen:** turns the phone into a monitor.
- **When the laptop locks:** the phone says "locked" instead of showing black, and the picture comes back by itself on unlock.

---

## 19. Personality

Sakhi talks like a personal assistant, not a chatbot:
- She calls you **"boss"**, now and then "sir" or your name.
- She acknowledges requests like a person ("On it, boss.") and checks in afterwards ("Anything else, boss?").
- In small talk she asks about you ("What's on your mind today, boss?") instead of listing options.
- She tells you when she's saved something to your Library.

---

## 20. Customising Sakhi

**Settings → Appearance**

### Island
- **Live preview** of your island.
- **In the middle:** Logo · Text · Logo + text · Picture · Picture + text.
- **Text:** your own (up to 18 characters). The pill widens to fit it.
- **Picture:** any photo, shown as a small circle.
- **Outline colour:** Aurora, Ocean, Sunset, Violet, Mint, Ember or Silver; your **own three colours**; or no outline.
- **Bounce:** Calm, Lively or Extra bouncy.

### Outlines
The same colour choices for the app itself: the moving outline around the chat box and the coloured focus rings. Or turn it off.

### Also in Settings
Theme (light, dark or system), font size, compact mode, animations, AI provider and model, voice and speed, microphone and speaker, privacy options, and export or import of all settings.

Changes apply at once, reach the island without restarting, and are remembered.

---

## 21. Running in the background

- **Closing the window doesn't quit Sakhi.** She moves to the system tray and keeps listening; the island stays on screen.
- The tray icon has **Open Sakhi** and **Quit Sakhi**.
- Opening Sakhi again brings back the same window. A second copy is never started.

---

## 22. Privacy and safety

- Everything runs on **your** computer. The phone talks to the laptop directly over your Wi-Fi.
- The phone needs your permission for screen control and for files, and you can change that at any time under Devices.
- When Sakhi reads the screen she hides her own windows from the screenshot. The picture goes only to the vision model you've configured.
- Organising files never deletes anything and can always be undone.
- Destructive actions ask first. Jobs that run while you're away can't do destructive things on their own.
- Passwords, keys and card numbers are never remembered.

---

## 23. Known limits

- **Unlocking the laptop from the phone doesn't work.** Windows doesn't let any app see or type into its lock screen. The only proper route is a Windows sign-in module (a "credential provider"), which would work with your **password but not your PIN**. It hasn't been built.
- **Mirroring while locked:** the lock screen can't be captured, so the phone shows "locked" until you unlock at the laptop.
- **Inside web pages** needs the Sakhi browser helper installed in each Chrome profile. Without it, Sakhi uses vision, which is slower.
- **Scheduled jobs** need the computer on and Sakhi running.
- **Reading the screen** needs a Gemini or OpenAI key for the vision model.

---

## 24. Quick command reference

| Area | Try saying |
|---|---|
| Voice | "Hey Sakhi, …" · "stop" · "never mind" · "that's all" |
| Screen | "What's on my screen?" · "Read this error" · "Where is the Save button?" |
| Apps | "Open Spotify" · "Close Chrome" · "Minimise this" · "Switch to Word" |
| Typing | "Open Notepad and type … and save it as …" · "Type hello in Claude" |
| Browser | "Open YouTube" · "Search for flights to Goa" · "Click the first video" · "Read this page" |
| Profiles | "Open Gmail in my work profile" · "the third one" · "the last used one" |
| Music | "Play the Feel playlist" · "Play some lofi" · "Pause" · "Continue the video" · "Next song" |
| Volume | "Set volume to 40" · "Mute" |
| Files | "Open my resume" · "Why is my Downloads so messy?" · "Organise my Desktop" · "Undo the organise" |
| Documents | "Read this page and make a document" · "Make a PDF of that" · "Make a sales sheet in Excel" · "Make slides about …" |
| Pictures | "Make a picture of …" · "Draw a pixel-art cat" |
| Library | "Open my library" |
| Research | "Research …" · "What's the latest on …?" (turn on Deep research for a full report) |
| Schedule | "Tomorrow at 9 am, register me for …" · "Remind me to call mom at 6" |
| Power | "Lock my laptop" · "Put my laptop to sleep" · "Hibernate" |
| Phone | "Show me the QR to connect my phone" |
