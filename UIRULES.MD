# UI SYSTEM — AUTHORITATIVE SPEC

This file defines the only visual language allowed in this repository.
It is not a suggestion set. Every component you generate, edit, or refactor must
resolve to the tokens and recipes below. If a request conflicts with this file,
follow this file and state the conflict in one line.

---

## 0. HOW TO USE THIS FILE

Read this file in full before writing any UI code.

When the user asks for anything visual — a new component, a page, a button, a
modal, a state, a fix — run this loop:

1. Identify which existing recipe in Section 7 the request maps to.
2. If none maps, build a new one by composing Section 3 (surface), Section 4
   (border), Section 5 (type), Section 6 (icons) — never by inventing new tokens.
3. Write the code using only CSS variables and Tailwind classes defined here.
4. Run the self-check in Section 11 before you report done.
5. If you had to introduce a value not in this file, stop and say so explicitly
   in your response. Do not silently add tokens.

Never install a UI kit, theme, or template that ships its own visual defaults.
Radix primitives (unstyled) and lucide-react are permitted. Nothing else that
carries opinions about color, radius, or shadow.

---

## 1. THE CORE IDEA

The interface is a dark room with a single light source in the upper-left
corner. Everything follows from that.

- The light is olive-lime. It falls off across the canvas toward bottom-right.
- Panels are translucent glass sitting in that room. The light passes behind
  them, so they are never opaque.
- Every panel edge catches the light on the side facing it and loses the light
  on the side facing away. This is the "shine" — a 1px gradient stroke, bright
  at the top-left arc, nearly invisible at the bottom-right. It is the single
  most identifying feature of this UI. It is never a flat 1px solid border.
- Depth comes from light and edge, never from drop shadows. There are no
  `box-shadow` cards in this system.
- The accent green is scarce. It marks exactly three things: brand, current
  location, and the primary action. Nothing else is green.

Build to that description. When a component looks wrong, the cause is almost
always one of: opaque background, uniform border, too much accent, or a shadow.

---

## 2. TOKENS

Define these once in `globals.css`. Never hardcode a hex value in a component.

```css
:root {
  /* ---- Canvas ---- */
  --bg-base:            #080A08;   /* page floor, near-black with green cast */
  --bg-sunken:          #050705;   /* insets, chat scroll area, wells */

  /* ---- Surfaces (translucent, always over the ambient glow) ---- */
  --surface-1:          rgba(255, 255, 255, 0.022);  /* panels, cards */
  --surface-2:          rgba(255, 255, 255, 0.040);  /* nav rail, chips, bubbles */
  --surface-3:          rgba(255, 255, 255, 0.062);  /* hover state of the above */
  --surface-inset:      rgba(0, 0, 0, 0.28);         /* composer, inner wells */

  /* ---- Accent ---- */
  --accent:             #C6F24E;   /* lime — brand, active, primary */
  --accent-soft:        #A9D93B;   /* pressed / secondary accent text */
  --accent-tint-08:     rgba(198, 242, 78, 0.08);
  --accent-tint-16:     rgba(198, 242, 78, 0.16);
  --accent-tint-40:     rgba(198, 242, 78, 0.40);
  --accent-glow:        rgba(198, 242, 78, 0.22);

  /* Primary action gradient — lime to green, 135deg only */
  --grad-action:        linear-gradient(135deg, #DCF25C 0%, #86DA6B 52%, #33C08C 100%);

  /* User message bubble — olive wash, sits warmer than assistant bubbles */
  --grad-user-bubble:   linear-gradient(115deg,
                          rgba(198, 242, 78, 0.20) 0%,
                          rgba(150, 190, 60, 0.10) 60%,
                          rgba(120, 160, 50, 0.05) 100%);

  /* ---- Text ---- */
  --text-1:             #F1F4EC;   /* headings, primary body */
  --text-2:             #A6AEA0;   /* secondary, nav inactive, history items */
  --text-3:             #6C7568;   /* placeholder, section labels, disabled */
  --text-on-accent:     #0B1005;   /* text/icon sitting on the lime gradient */

  /* ---- Border shine ---- */
  --shine-lit:          rgba(198, 242, 78, 0.42);  /* upper-left arc */
  --shine-mid:          rgba(255, 255, 255, 0.10);
  --shine-fade:         rgba(255, 255, 255, 0.035);
  --shine-dark:         rgba(255, 255, 255, 0.015); /* lower-right, near gone */
  --hairline:           rgba(255, 255, 255, 0.07);  /* dividers only, not cards */

  /* ---- Radii ---- */
  --r-panel:            24px;  /* top-level cards, chat panel, history panel */
  --r-inner:            20px;  /* composer, nested containers */
  --r-item:             16px;  /* history rows, message bubbles, list items */
  --r-chip:             12px;  /* small chips, logo tile, badges */
  --r-pill:             999px; /* nav items, icon buttons, toggles, mic, send */

  /* ---- Spacing scale (4px base) ---- */
  --s-1: 4px;  --s-2: 8px;  --s-3: 12px; --s-4: 16px;
  --s-5: 20px; --s-6: 24px; --s-8: 32px; --s-10: 40px; --s-12: 48px;

  /* ---- Motion ---- */
  --ease:               cubic-bezier(0.22, 1, 0.36, 1);
  --dur-fast:           140ms;
  --dur:                220ms;
  --dur-slow:           380ms;
}
```

### Light theme

The sun/moon toggle in the header is real. Light mode remaps the same variables
and keeps every structure identical — same radii, same shine technique, same
accent budget. Only the light source inverts to a warm off-white room.

```css
[data-theme="light"] {
  --bg-base:      #F4F6F0;
  --bg-sunken:    #ECEFE6;
  --surface-1:    rgba(255, 255, 255, 0.70);
  --surface-2:    rgba(255, 255, 255, 0.86);
  --surface-3:    rgba(255, 255, 255, 1.00);
  --surface-inset:rgba(0, 0, 0, 0.035);
  --text-1:       #14180F;
  --text-2:       #56604F;
  --text-3:       #8B9384;
  --shine-lit:    rgba(140, 190, 40, 0.55);
  --shine-mid:    rgba(0, 0, 0, 0.10);
  --shine-fade:   rgba(0, 0, 0, 0.05);
  --shine-dark:   rgba(0, 0, 0, 0.025);
  --hairline:     rgba(0, 0, 0, 0.08);
  --accent:       #7FB320;
}
```

### Tailwind mapping

```js
// tailwind.config.js — theme.extend
colors: {
  base:    'var(--bg-base)',
  sunken:  'var(--bg-sunken)',
  surface: {
    1: 'var(--surface-1)',
    2: 'var(--surface-2)',
    3: 'var(--surface-3)',
    inset: 'var(--surface-inset)',
  },
  accent: {
    DEFAULT: 'var(--accent)',
    soft:    'var(--accent-soft)',
  },
  ink: {
    1: 'var(--text-1)',
    2: 'var(--text-2)',
    3: 'var(--text-3)',
    on: 'var(--text-on-accent)',
  },
},
borderRadius: {
  panel: 'var(--r-panel)',
  inner: 'var(--r-inner)',
  item:  'var(--r-item)',
  chip:  'var(--r-chip)',
},
transitionTimingFunction: { soft: 'var(--ease)' },
```

Forbidden Tailwind utilities in this repo: any `bg-gray-*`, `bg-slate-*`,
`bg-zinc-*`, `text-white`, `text-black`, `border-gray-*`, `shadow-sm/md/lg/xl`,
`rounded-md`, `rounded-lg`, `rounded-xl`, `blue-*`, `indigo-*`, `violet-*`.
Use the mapped names above.

---

## 3. THE AMBIENT LIGHT

Mount once, at the app shell root, behind everything. Do not repeat it inside
components — components sit *in* the light, they do not carry their own.

```css
.app-shell {
  position: relative;
  min-height: 100dvh;
  background: var(--bg-base);
  isolation: isolate;
}

/* Primary source: upper-left, olive-lime, wide falloff */
.app-shell::before {
  content: "";
  position: fixed;
  inset: 0;
  z-index: -2;
  pointer-events: none;
  background:
    radial-gradient(720px 620px at 4% 2%,
      rgba(198, 242, 78, 0.16) 0%,
      rgba(163, 200, 60, 0.09) 34%,
      rgba(90, 120, 40, 0.035) 62%,
      transparent 82%),
    radial-gradient(900px 700px at 0% 46%,
      rgba(140, 180, 60, 0.05) 0%,
      transparent 70%);
}

/* Fine grain — kills gradient banding, adds material feel. Do not remove. */
.app-shell::after {
  content: "";
  position: fixed;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  opacity: 0.030;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='140' height='140'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='3'/%3E%3C/filter%3E%3Crect width='140' height='140' filter='url(%23n)'/%3E%3C/svg%3E");
}
```

An empty hero state (the "Good Morning" screen) gets one extra local glow behind
the orb only: `radial-gradient(280px 280px at 50% 42%, var(--accent-tint-08), transparent 70%)`.

---

## 4. THE BORDER SHINE — MANDATORY TECHNIQUE

Every panel, card, bubble, chip, and icon button uses this. There is no
alternative implementation. A flat `border: 1px solid` on a container is a bug.

```css
.shine {
  position: relative;
  border-radius: var(--r-panel);
  background: var(--surface-1);
  backdrop-filter: blur(20px) saturate(115%);
  -webkit-backdrop-filter: blur(20px) saturate(115%);
}

.shine::before {
  content: "";
  position: absolute;
  inset: 0;
  z-index: 1;
  border-radius: inherit;
  padding: 1px;                       /* stroke weight */
  background: linear-gradient(148deg,
    var(--shine-lit)  0%,
    var(--shine-mid)  14%,
    var(--shine-fade) 42%,
    var(--shine-dark) 74%,
    var(--shine-dark) 100%);
  -webkit-mask:
    linear-gradient(#000 0 0) content-box,
    linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
          mask-composite: exclude;
  pointer-events: none;
  transition: opacity var(--dur) var(--ease);
}

/* Interactive elements brighten the stroke on hover. Never scale, never lift. */
.shine-interactive:hover::before { opacity: 1; filter: brightness(1.45); }
.shine-interactive::before       { opacity: 0.88; }
```

Radius variants override `border-radius` only; the `::before` inherits it:

```css
.shine--inner { border-radius: var(--r-inner); }
.shine--item  { border-radius: var(--r-item);  }
.shine--chip  { border-radius: var(--r-chip);  }
.shine--pill  { border-radius: var(--r-pill);  }
```

### Angle rule

The gradient angle expresses where the element sits relative to the light.

| Element position | Gradient angle |
|---|---|
| Left half of viewport | `148deg` (default) |
| Right half of viewport (history panel, right rail) | `168deg`, and drop `--shine-lit` to `rgba(198,242,78,0.20)` |
| Circular icon buttons | `140deg` |
| Elements below the fold | use `--shine-mid` as the first stop, no lime |

The lime in the stroke only appears on elements the light actually reaches. Far
elements get a white-only stroke. This is what makes the room read as real.

### Active / selected ring

For the current nav item and the focused element, add a second layer on top of
the shine — a full-perimeter accent ring plus outer bloom:

```css
.ring-active::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  border: 1px solid var(--accent-tint-40);
  box-shadow:
    0 0 0 1px rgba(198, 242, 78, 0.06),
    0 0 22px -6px var(--accent-glow),
    inset 0 0 18px -10px var(--accent-glow);
  pointer-events: none;
}
```

---

## 5. TYPOGRAPHY

One family. Geometric-leaning grotesque with a double-storey `a`, open apertures,
and a low-contrast stroke. Load from Fontshare.

```css
@import url('https://api.fontshare.com/v2/css?f[]=general-sans@400,500,600&display=swap');

:root {
  --font-ui: 'General Sans', ui-sans-serif, -apple-system, 'Segoe UI', sans-serif;
}
```

Acceptable substitutes if General Sans is unavailable: Switzer, Hanken Grotesk.
Do not substitute Inter, Poppins, Roboto, or system-ui — they change the
character of the design.

### Scale

| Role | Size / line-height | Weight | Tracking | Color |
|---|---|---|---|---|
| Hero greeting | 34px / 1.24 | 500 | -0.02em | `--text-1` |
| Panel title ("AI Chat", "History Chat") | 22px / 1.3 | 500 | -0.015em | `--text-1` |
| Nav item | 15px / 1 | 500 | -0.005em | `--text-2`, active `--text-1` |
| Body / message text | 14.5px / 1.58 | 400 | 0 | `--text-1` |
| Secondary body | 14px / 1.55 | 400 | 0 | `--text-2` |
| List row ("Last week, mortgage…") | 14px / 1.4 | 400 | 0 | `--text-2` |
| Group label ("Today", "5 Days Ago") | 13px / 1.3 | 500 | 0 | `--text-3` |
| Chip / button label | 13.5px / 1 | 500 | 0 | `--text-2` |
| Placeholder | 14.5px / 1.5 | 400 | 0 | `--text-3` |
| Caption / timestamp | 12px / 1.4 | 400 | 0 | `--text-3` |

### Type rules

- Sentence case everywhere. No `text-transform: uppercase`, no tracked-out
  eyebrow labels. Group headers read "Today", not "TODAY".
- Never color a single word inside a heading to accent it.
- Message text caps at 68ch. Panel prose caps at 72ch.
- Numbers inside prose (rates, counts, prices) use `font-variant-numeric:
  tabular-nums` when they appear in a column or update live.
- No monospace anywhere except actual code blocks.

---

## 6. ICONS

`lucide-react` only. No emoji in UI, in copy, in comments, in commit messages,
in console output, or in your responses about this repo. No emoji fallbacks for
missing icons — find the right lucide icon.

```jsx
import { Paperclip, Mic, SendHorizontal, Sparkles } from 'lucide-react';
```

Rules:

- `strokeWidth={1.5}` always. Never 1, never 2.
- Sizes: `20` in circular rail/header buttons, `18` in composer chips, `16` in
  message action bars, `14` in list rows and badges.
- Color inherits `currentColor`. Icons are `--text-2` at rest, `--text-1` on
  hover, `--accent` only when the element is active/primary.
- Never use a filled icon variant. Never rotate an icon to substitute for a
  different one. Never put two icons in one button.
- Decorative icons get `aria-hidden="true"`. Icon-only buttons get `aria-label`.

### Canonical icon assignments

Reuse these; do not pick a different icon for the same concept.

| Concept | Icon |
|---|---|
| Send message | `SendHorizontal` |
| Voice input | `Mic` |
| Attach file | `Paperclip` |
| Regenerate / retry | `RefreshCw` |
| Copy | `Copy` |
| Approve | `ThumbsUp` |
| Reject | `ThumbsDown` |
| Enhance / rewrite | `WandSparkles` |
| Download / export | `Download` |
| More options | `MoreVertical` |
| New item | `Plus` |
| Reasoning mode | `Lightbulb` |
| Research mode | `Telescope` |
| Prompt hint | `Sparkles` |
| Chat history entry | `MessagesSquare` |
| Notifications | `Bell` |
| Support / feedback | `MessageCircle` |
| Light theme | `Sun` |
| Dark theme | `Moon` |
| Settings | `Settings2` |
| Sign out | `LogOut` |
| Collapse rail | `ChevronDown` |
| Analytics | `ChartNoAxesColumn` |
| Documents | `FileText` |
| Comparison | `Scale` |
| Table view | `Grid3x3` |
| Tools | `Wrench` |

---

## 7. COMPONENT RECIPES

Build every component from these. Each is described by structure, tokens, and
states. Match the structure exactly.

### 7.1 App shell layout

```
┌──────────────────────────────────────────────────────────────────────┐
│ [logo]   ( Dashboard · AI Chat · Help · Account )      (☀ ☾)(💬)(🔔)(av) │
│                                                                      │
│ ┌──┐  ┌──────────────────────────────────┐  ┌──────────────────────┐ │
│ │  │  │                                  │  │  Panel title  [+ New]│ │
│ │ o│  │           main panel             │  │  ──────────────────  │ │
│ │ o│  │                                  │  │  group label         │ │
│ │ o│  │                                  │  │  [ row ]             │ │
│ │ o│  │                                  │  │  [ row ]             │ │
│ │  │  │                                  │  │  [ row ]             │ │
│ │ o│  │  ┌────────────────────────────┐  │  │  group label         │ │
│ │ o│  │  │        composer            │  │  │  [ row ]             │ │
│ └──┘  └──────────────────────────────────┘  └──────────────────────┘ │
└──────────────────────────────────────────────────────────────────────┘
  96px            flexible (min 0)                    400px
```

- Page padding: `--s-6` on all sides at ≥1280px, `--s-4` below.
- Column gap: `--s-5`.
- Header sits above the columns with `--s-5` bottom margin.
- Main and side panels are `.shine` at `--r-panel`, full remaining height,
  `overflow: hidden`, internal scroll only.
- Left rail is not a panel. It is a bare column of floating circular buttons —
  no container background, no container border.

### 7.2 Logo mark

`40px` square, `--r-chip`, transparent fill, `1.5px solid var(--accent)` border,
`box-shadow: 0 0 20px -6px var(--accent-glow)`, accent-colored glyph inside at
`20px`. This is one of the three permitted accent elements.

### 7.3 Header nav pill

Container: `.shine .shine--pill`, `--surface-2`, height `56px`, horizontal
padding `--s-2`, items laid out in a row with `--s-1` gap.

Item: `--r-pill`, padding `10px 22px`, `--text-2`, weight 500.
- Hover: background `--surface-2`, text `--text-1`.
- Active: transparent background, `.ring-active` applied, text `--text-1`.
  The active state is an outlined pill, never a filled one.

### 7.4 Icon button (rail, header, message actions)

```
size:       44px (rail, header) · 40px (composer) · 32px (message actions)
shape:      --r-pill, aspect-square, grid place-items-center
surface:    --surface-2 · border via .shine .shine--pill
icon:       lucide, strokeWidth 1.5, --text-2
hover:      surface → --surface-3, icon → --text-1, stroke brightens
active nav: .ring-active added, icon → --accent
disabled:   opacity 0.38, cursor not-allowed, no hover response
focus:      outline: 2px solid var(--accent-tint-40); outline-offset: 2px
```

The left rail groups buttons: a primary cluster at the top with `--s-3` gaps, a
`ChevronDown` collapse button after it, then `Settings2` and `LogOut` pinned to
the bottom with `margin-top: auto`.

### 7.5 Panel header

Row, `space-between`, padding `--s-6 --s-6 --s-4`. Title on the left at panel
title scale. On the right: either a `MoreVertical` icon button, or a labelled
pill action ("New chat") built as `.shine .shine--pill` with `--surface-2`,
`Plus` at `16px`, label at chip scale, padding `10px 18px`.

### 7.6 Chat bubbles

Assistant:
- Align left, preceded by a `28px` orb avatar with `--s-3` gap.
- `--surface-2` fill, `.shine .shine--item`, padding `14px 18px`.
- `border-top-left-radius: 6px` to point at the avatar.
- Max width `72%`.

User:
- Align right, followed by a `36px` avatar with `--s-3` gap.
- `background: var(--grad-user-bubble)`, `.shine .shine--item` with the
  `168deg` right-side angle, padding `14px 18px`.
- `border-top-right-radius: 6px`.
- Max width `72%`.

Neither bubble uses a solid accent fill. The user bubble is a wash, not a block.

### 7.7 Message action bar

Appears under assistant messages only, `--s-3` top margin, `--s-2` gaps, aligned
to the bubble's left edge. Six `32px` icon buttons in fixed order:
`Copy`, `ThumbsUp`, `ThumbsDown`, `WandSparkles`, `Download`, `RefreshCw`.

At rest the bar is `opacity: 0.72`; on message-group hover it goes to `1`. On
touch devices it is always `1`.

### 7.8 Composer

Outer: `.shine .shine--inner`, `--surface-inset`, padding `--s-5`, min-height
`128px`, laid out as a column.

- Row 1: textarea, transparent, no border, no resize handle, placeholder at
  `--text-3`, auto-grow to a `200px` cap then scroll.
- Row 2: `space-between`, `--s-5` top margin.
  - Left cluster: two `40px` icon buttons (`Paperclip`, `RefreshCw`), then
    mode chips.
  - Right cluster: `Mic` as a `44px` icon button, then the send button.
- Mode chip: `.shine .shine--pill`, `--surface-2`, padding `10px 18px`, icon
  `18px` + label at chip scale. Selected state uses `.ring-active` and
  `--accent-tint-08` fill.
- Send button: `44px` circle, `background: var(--grad-action)`, icon
  `SendHorizontal` at `18px` in `--text-on-accent`, no shine layer (it is solid
  and lit by itself), `box-shadow: 0 0 24px -8px var(--accent-glow)`. Disabled
  when the input is empty: gradient replaced by `--surface-3`, icon `--text-3`.
- On the empty hero state the composer also shows a top hint row: `Sparkles` at
  `18px` in `--accent` plus a `--text-2` line of guidance copy.

### 7.9 List rows (history panel)

Group label at group-label scale, `--s-6` horizontal padding, `--s-5` top margin,
`--s-3` bottom margin.

Row: `.shine .shine--item .shine-interactive` at the `168deg` right-side angle,
`--surface-1`, padding `14px 16px`, `--s-2` vertical gap between rows.
- Leading `MessagesSquare` icon at `18px` in `--text-2`, `--s-3` gap.
- Single-line label, `text-overflow: ellipsis`, `--text-2`.
- Hover: `--surface-2`, label to `--text-1`.
- Selected: `.ring-active`, `--accent-tint-08` fill, label `--text-1`.

### 7.10 Theme toggle

A single `.shine .shine--pill` container at `--surface-2` holding two `40px`
circular targets, `Sun` and `Moon`. The selected one carries `.ring-active` and
an `--accent` icon; the other is `--text-2`. The two never both look active.

### 7.11 Avatar

`--r-pill`, `40px` in the header, `36px` beside messages, `28px` for the
assistant orb. `1px solid var(--hairline)` ring. Assistant orb is the brand mark
rendered at accent color with a soft `--accent-glow` bloom, not a photo.

### 7.12 New component types not listed above

When you need a modal, dropdown, tooltip, toast, tab set, table, empty state,
skeleton, or anything else:

- Modal / dropdown / popover: `.shine` at `--r-panel` (modal) or `--r-inner`
  (dropdown), `--surface-2`, `backdrop-filter: blur(28px)`. Scrim behind a modal
  is `rgba(4, 6, 4, 0.72)` with `blur(4px)`. Entry: fade + `4px` rise over
  `--dur`, no scale bounce.
- Tooltip: `--r-chip`, `--surface-3`, caption scale, `--text-1`, no shine layer
  (too small to read), `6px 10px` padding.
- Toast: `.shine .shine--inner`, `--surface-2`, leading status icon, body text,
  optional single text action in `--accent`. Auto-dismiss at 5s.
- Tabs: same structure as the header nav pill. Do not invent underline tabs.
- Table: no vertical rules. Row separators are `1px solid var(--hairline)`.
  Header row at group-label scale in `--text-3`. Row hover `--surface-2`.
  The outer table wrapper is a `.shine` panel.
- Empty state: centered, `48px` lucide icon in `--text-3`, one panel-title line
  in `--text-1`, one secondary line in `--text-2`, one primary action. Copy
  states the action available, never apologizes.
- Skeleton: `--surface-2` blocks at the target radius, animated with a
  `--surface-3` sweep over `1.4s` linear infinite. No pulse-opacity skeletons.
- Progress / meter: `4px` track at `--surface-2`, fill at `--grad-action`.

---

## 8. MOTION

- Duration: `--dur-fast` for color and opacity, `--dur` for position and size,
  `--dur-slow` for panel-level entries. Nothing runs longer than `380ms`.
- Easing: `--ease` for everything. No `linear`, no `bounce`, no spring configs.
- Hover changes surface, text color, and stroke brightness. Hover never scales,
  never translates, never adds shadow.
- Press: `opacity: 0.86` for `--dur-fast`. No `scale(0.95)`.
- Entrances: one orchestrated moment per view, not per element. Message bubbles
  fade in with a `6px` rise, staggered `40ms`. Lists do not stagger.
- Streaming text renders progressively with a `2px × 16px` accent caret at the
  tail. No typewriter simulation on already-complete text.
- Wrap every animation in `@media (prefers-reduced-motion: reduce)` and disable
  transform/opacity transitions there. Keep color transitions.

---

## 9. ACCENT BUDGET — HARD LIMIT

At most **three** accent-colored elements are visible in any viewport:

1. The logo mark.
2. The one element indicating current location (active nav pill, or active rail
   icon, or selected list row — one of these, not several).
3. The single primary action on screen (usually the send button).

Everything else is `--text-1 / 2 / 3` on `--surface-1 / 2 / 3`. The lime inside
border-shine gradients does not count against the budget because it reads as
reflected light, not as color.

If a design needs a fourth accent element, the hierarchy is wrong. Fix the
hierarchy, do not add green.

Status colors, when unavoidable: success `#5FCB7E`, warning `#E0B341`, error
`#E2685E`, info `--text-2`. Use them only in toasts, validation text, and status
dots. Never as a surface fill.

---

## 10. NEVER DO

- Emoji anywhere: UI, copy, comments, logs, commit messages, or your replies.
- `box-shadow` for card depth. Shadows are permitted only for accent glow and
  modal scrims.
- A flat `border: 1px solid <color>` on a card, panel, bubble, or button.
  Use the masked gradient. Dividers are the only exception.
- Opaque surfaces. `--surface-*` values are all alpha. `#1a1a1a` is a bug.
- Pure `#000000` or `#FFFFFF` as a color value.
- Default Tailwind palettes, `rounded-md/lg/xl`, `shadow-*`.
- Any accent green on: body text, borders of inactive elements, icon fills of
  inactive elements, hover backgrounds, headings, or decorative dividers.
- Filled accent backgrounds on anything except the primary action button.
- ALL CAPS labels, tracked-out eyebrows, `A · B · C` meta strings, `→` appended
  to button text.
- Skeuomorphic gloss, inner white highlight lines, or glassmorphism beyond the
  single `backdrop-filter` specified.
- Inline hex values or magic pixel numbers in components. Tokens only.
- New font families, new icon libraries, new component kits.
- Fixed pixel heights on text containers. Let content set height.
- `overflow: hidden` on anything that clips a focus ring.

---

## 11. SELF-CHECK BEFORE REPORTING DONE

Answer all of these. If any answer is "no", fix it before responding.

1. Does every container edge use the masked gradient shine, with the angle that
   matches its position relative to the upper-left light?
2. Are all surfaces alpha values from `--surface-*`, with the ambient glow
   visible through them?
3. Is the accent count in this view three or fewer?
4. Are all radii from the six defined tokens?
5. Are all icons lucide at `strokeWidth={1.5}`, at one of the four sizes, from
   the canonical assignment table where a concept already exists?
6. Zero emoji, zero `box-shadow` cards, zero flat solid borders, zero raw hex?
7. Is every string sentence case, active voice, and specific about what happens?
8. Does hover change color and stroke brightness only — no scale, no lift?
9. Does every interactive element have a visible focus ring
   (`2px solid var(--accent-tint-40)`, offset `2px`) and an accessible name?
10. Does it hold together at 1280px, 1024px, and 390px? On mobile the rail
    collapses to a bottom bar and the history panel becomes a sheet.
11. Is `prefers-reduced-motion` respected?
12. Does body text against `--surface-1` clear 4.5:1, and secondary text 3:1?

---

## 12. PROJECT FEATURES

Replace this section with the actual product. Keep it in this shape — Claude
Code maps requests onto it, so vague entries produce vague components.

```
Product:        <name — one line on what it does and for whom>
Primary user:   <who is looking at this screen and what they came to do>

Surfaces:
  <route>       <what lives here, which panels, which primary action>
  <route>       ...

Features:
  <feature>     <what it does · which recipe from Section 7 it uses ·
                 which lucide icon · empty state · loading state · error state>
  <feature>     ...

Data:
  <entity>      <fields shown in the UI, and how each is formatted>

Copy voice:     <how the product talks — plain, technical, warm; keep it
                 sentence case and active regardless>
```

---

## 13. HOW TO ASK FOR NEW WORK

Requests in this repo should read like this. Claude Code follows this file
automatically, but naming the recipe removes ambiguity.

> Add a saved-prompts panel to the right column, below history.
> Use recipe 7.9 for the rows and 7.5 for the panel header. Bookmark icon.
> Empty state when the user has none. Run the Section 11 self-check.

> Build a settings modal. Recipe 7.12 modal, four sections, one primary action.
> No new tokens.

> The mode chips look wrong on hover. Compare against recipe 7.8 and fix only
> what deviates.

When a request is ambiguous about the visual treatment, do not guess and do not
invent. Ask one question naming the two recipes you are choosing between, then
build.

USE Poppins rounded font for all the MAtter 