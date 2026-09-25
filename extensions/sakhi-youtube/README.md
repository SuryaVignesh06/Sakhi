# Sakhi — browser helper

Lets Sakhi work inside the page that is open in **your own browser** (Chrome, Edge, Brave), when you ask it to:

- "Open YouTube and play the first video"
- "Play the second one", "open the third result", "click Subscribe"
- "Search for lofi" (searches the site you are on), "scroll down", "go back"
- "Pause", "next video", "mute"
- "Read this page", "what's on this page"

It also skips YouTube ads and starts a video that opens paused.

Chrome only lets its own extensions into a page, which is why this is needed. Since Chrome 137, apps can't install extensions automatically, so you add it once in each profile you use.

## Install (about 30 seconds)

1. In the browser profile you use with Sakhi, go to `chrome://extensions` (`edge://extensions` in Edge).
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick this folder: `Sakhi/extensions/sakhi-youtube`.

**Already had the old "YouTube helper"?** Press the ↻ reload button on it. It updates to the browser helper in place.

Repeat for any other profile or browser you want it in. The Remote page in Sakhi shows whether it's connected.

## How it works

- It keeps one connection open to the Sakhi app on this computer (`ws://127.0.0.1:3007`). Nothing goes to the internet.
- It acts only when Sakhi asks, and Sakhi asks only when you ask Sakhi. It only acts on the tab in front.
- The Sakhi app accepts this connection only from this computer, and only from a browser extension. A web page can't pretend to be the helper.
- `page.js` holds the page logic: finding the Nth video or result, clicking, typing, searching, reading. Sakhi's own automated browser uses the same file, so both behave the same way.

If the helper isn't installed, Sakhi falls back to other methods:

- For a YouTube search that's on screen, it opens the right video directly.
- With a Gemini API key, it looks at a screenshot and clicks there.
