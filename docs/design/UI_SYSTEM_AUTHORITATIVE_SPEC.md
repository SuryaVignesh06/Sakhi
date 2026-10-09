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

| Element position | Gradient angle |
|---|---|
| Left half of viewport | `148deg` (default) |
| Right half of viewport (history panel, right rail) | `168deg`, and drop `--shine-lit` to `rgba(198,242,78,0.20)` |
| Circular icon buttons | `140deg` |
| Elements below the fold | use `--shine-mid` as the first stop, no lime |

### Active / selected ring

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

```css
@import url('https://api.fontshare.com/v2/css?f[]=general-sans@400,500,600&display=swap');

:root {
  --font-ui: 'General Sans', ui-sans-serif, -apple-system, 'Segoe UI', sans-serif;
}
```

---

## 6. ICONS

`lucide-react` only. `strokeWidth={1.5}` always.
Sizes: `20` in circular rail/header buttons, `18` in composer chips, `16` in message action bars, `14` in list rows and badges.

---

## 7. COMPONENT RECIPES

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
