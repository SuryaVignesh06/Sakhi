# Sakhi — browser helper

Lets Sakhi work inside the page that is open in **your own browser** (Chrome, Edge, Brave), when you ask it to:

- "Open YouTube and play the first video"
- "Play the second one", "open the third result", "click Subscribe"
- "Search for lofi" (searches the site you are on), "scroll down", "go back"
- "Pause", "next video", "mute"
- "Read this page", "what's on this page"
- "Fill the Full name field with Surya", "type Hello into the Message field"
- "Fill this form with my supplied details", "answer the quiz on screen"
- "Scroll the page down", "scroll to the bottom"

Named fields, multiline text, rich-text editors, and native dropdowns are supported. Filling a field replaces its existing text; appending is available when requested. Forms are submitted only when you ask. If a field is missing or ambiguous, Sakhi reports it instead of typing into another field.

Whole-form and quiz requests use structured DOM controls and your selected chat model, including text-only local models. Checkbox/radio state, question groups, dropdown options, open shadow roots and frames are inspected before acting, and changes are verified. Missing personal details are asked for; replying in the same conversation resumes the waiting form. No separate vision API key is required. A model must still be configured and capable of returning a valid plan; inaccessible canvas controls require the native screenshot path and a vision-capable model.

Version 2.3 scans all accessible questions across the page and question panels, including lazy-loaded questions, before filling a whole form or quiz. It uses supplied details and asks for missing information before making changes. The desktop widget accepts typed answers and has an Upload resume or Upload data button that opens the file picker. PDF, Word (.docx), and text/data files can supply answers; replying resumes the waiting form. Browser file fields can receive files explicitly selected by the user. Reload this helper after updating Sakhi to enable portal file attachments.

Version 2.4 adds screenshot inputs to form review when the selected model supports images. Screenshots and control state are collected as the page scrolls, before any answer is entered. Native Windows forms and accessible browser pages can also use Windows accessibility with real pointer/keyboard input without this extension. The controller selects the foreground application so an old browser tab does not take precedence over a desktop form. A vision-capable selected model can locate additional visible controls in a native screenshot and verify their changed state from a fresh screenshot. Text-only models use DOM/accessibility data.

The helper provides DOM access, frame/shadow-root handling, and portal file uploads in the browser profile containing the form. When a browser cannot expose accessible controls and the selected model cannot read screenshots, the widget offers **Open browser setup**. It opens the helper folder and extensions page and copies the folder path. Reload an existing installation, or enable Developer mode and use **Load unpacked** to select the folder. Return to the form tab; **Retry form** becomes available when the helper connects. Sakhi keeps the original request for that retry.

Controls have measured bounds and an exact target point; an outline shows the current target. Covered controls are rejected. The desktop screen-edge animation remains active while reading, reasoning about questions, scrolling and applying changes. Questions on later wizard pages can only be inspected after those pages become accessible.

On Windows, accessible desktop forms can also be controlled through Windows UI Automation when a browser helper is unavailable. Unsupported controls produce an error instead of a completion claim.

It also skips YouTube ads and starts a video that opens paused.

Direct DOM access to your regular Chrome profile uses this extension, installed once in each profile you use. Native Windows control can work without it.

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
- For forms, it uses Windows accessibility or screenshot targets from your selected vision-capable model, with real input and readback verification.
