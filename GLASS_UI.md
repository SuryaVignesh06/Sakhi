# GLASS UI — MASTER PROMPT & DESIGN SYSTEM (v2 — Background-Adaptive)

> Reference design system for Sakhi UI. Every card, button, bar, dock, input, modal, tooltip, toast or widget surface follows these rules via `glass()` / `<Glass>` / `.glass` classes.
>
> Variants: `frosted` | `clear` (iOS) | `blur` (One UI) | `dark`
> Shapes: `xs` (6px) | `sm` (10px) | `md` (16px) | `lg` (24px) | `xl` (32px) | `pill` (999px) | `circle` (50%) | `sharp` (3px)
> Adaptive Luminance: `--g-lum` (0.0 -> 1.0) drives `--_scrim`, `--_bright`, `--_outline`, `--_shadow`, `--_tshadow`.
> 4-Part Edge System:
> 1. Outer 1px dark hairline (`0 0 0 1px var(--_outline)`)
> 2. Gradient 1px hairline rim (`::before`, `z-index: -1`, `160deg`)
> 3. Inner top (`0 1px 0`) & bottom (`0 -1px 0`) rim lights
> 4. Soft inner luminosity (`inset 0 0 22px rgba(255,255,255,.05)`) + outer bounce light (`::after`, `z-index: -2`)
>
> Rules:
> - Never nest `backdrop-filter` inside `.glass` — use `.glass-inset`.
> - Never put `opacity < 1`, `filter`, `mask`, `clip-path`, or `mix-blend-mode` on ancestors between `.glass` and its background.
> - Use `[data-glass-bg="flat"]` or ambient orbs on flat solid colors.
> - Use `[data-glass-ui="light"]` when dark ink over light glass is active.
> - Minimum contrast gate: text vs blurred surface >= 4.5:1 across pure black, dark orbs, particles, photo, video, mid-gray, white, and flat color backgrounds.
