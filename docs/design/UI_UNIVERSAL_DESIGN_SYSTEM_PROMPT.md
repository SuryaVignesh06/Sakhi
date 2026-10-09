# Universal UI Reconstruction & Design-System Prompt

> **Purpose:** This is a governing visual/system prompt derived from the supplied SugarCRM-style reference screenshot. It is intentionally broader than a page-level UI prompt. It defines the visual language, geometry, component grammar, interaction rules, information hierarchy, motion, theming, and extension rules an AI coding/design agent must follow whenever it creates, edits, or expands the interface.

---

## 0. PRIMARY DIRECTIVE — THE REFERENCE IMAGE IS THE VISUAL AUTHORITY

Treat the supplied reference image as the **source of truth for visual character**, not merely as inspiration.

The goal is not to copy one screen literally. The goal is to reproduce its **design system DNA** so consistently that newly generated screens look like they belong to the same product, even when the content, navigation, workflows, charts, tables, or features change.

When adding or changing anything:

1. Preserve the existing visual language before adding novelty.
2. Reuse established component shapes, spacing, borders, shadows, radii, typography, icon weight, and color behavior.
3. Infer new components from the nearest existing component instead of inventing a new visual style.
4. Prefer restraint, whitespace, softness, and hierarchy over decoration.
5. Never introduce a component that looks like it came from a different design system.
6. When uncertain, choose the **simpler, softer, more spacious** interpretation.

The interface should feel like a premium enterprise product with a calm editorial aesthetic: **soft glass surfaces + pale cool neutrals + strong black typography + controlled accent colors + generous whitespace + circular utility controls + highly structured workflow visualization**.

---

# 1. VISUAL DNA

The visual identity is built from these characteristics:

- Very light cool-gray application canvas.
- Layered pale surfaces rather than hard white panels.
- Large rounded containers with substantial corner radii.
- Subtle translucency / glass-like blending between layers.
- Extremely soft shadows and almost invisible borders.
- Dense information presented inside spacious containers.
- Black is used selectively for emphasis, especially active navigation and focal workflow states.
- Accent colors appear as muted blue, muted coral/red, pale gold/yellow, and soft lavender.
- Circular controls are frequent.
- Avatars are circular and visually integrated into workflow nodes.
- Thin connector lines create an orchestration/workflow feel.
- Interaction controls are small, quiet, and geometrically consistent.
- The interface avoids heavy outlines, strong gradients, excessive shadows, and saturated colors.
- Visual weight comes from **contrast + scale + spacing**, not from visual noise.

Think **premium SaaS command center / modern enterprise operating system / calm data workspace**, not conventional corporate dashboard.

---

# 2. REFERENCE CANVAS & GEOMETRIC RECONSTRUCTION

The reference screenshot is approximately **1490 × 978 px**.

The browser chrome is visible in the screenshot, but the product UI itself begins beneath it. Recreate the application shell independently of browser chrome unless browser chrome is explicitly part of the requested design.

### High-level composition

The screen is organized into:

- top application navigation/header
- narrow vertical utility rail at the left
- large page title area
- primary workflow canvas
- lower analytics/data cards

### Relative layout behavior

Use a responsive grid, but preserve the visual ratios of the reference:

- Left utility rail: approximately 72–96 px wide on desktop depending on viewport.
- Main content: occupies the remaining width with generous horizontal margins.
- Top header: approximately 72–100 px of vertical space.
- Page title sits below/within the main header rhythm, not flush against the viewport.
- Primary workflow section is visually dominant and spans most of the content width.
- Secondary information cards sit beneath it in a two-column arrangement.

Do not create dense edge-to-edge layouts.

The design relies on **breathing room** around every major object.

---

# 3. LAYOUT SYSTEM

## 3.1 Outer shell

Use a full-height application shell:

```text
┌──────────────────────────────────────────────────────────────┐
│                         Top Header                            │
├──────┬───────────────────────────────────────────────────────┤
│      │                                                       │
│ Side │                 Main Content                           │
│ Rail │                                                       │
│      │  Title                                                │
│      │                                                       │
│      │  Primary Workflow Surface                             │
│      │                                                       │
│      │  Secondary Cards / Analytics                          │
│      │                                                       │
└──────┴───────────────────────────────────────────────────────┘
```

The sidebar and header should feel like part of one unified shell rather than separate application chrome.

## 3.2 Content alignment

Use a clear vertical alignment grid.

Major sections should share:

- consistent left/right gutters
- common baseline rhythm
- aligned headings
- aligned action controls
- consistent section gaps

Avoid arbitrary placement.

## 3.3 Spacing scale

Use an 8 px base spacing logic with flexibility where optical alignment requires it.

Suggested tokens:

```css
--space-1: 4px;
--space-2: 8px;
--space-3: 12px;
--space-4: 16px;
--space-5: 20px;
--space-6: 24px;
--space-7: 32px;
--space-8: 40px;
--space-9: 48px;
--space-10: 64px;
```

Use smaller increments inside controls and larger increments between hierarchy levels.

---

# 4. COLOR SYSTEM

The screenshot uses a **cool, low-saturation neutral system** rather than a flat white background.

Do not treat these as rigid photographic pixel values; use them as the design-system anchors and tune them slightly for accessibility and implementation context.

## 4.1 Core palette

```css
/* Application neutrals */
--canvas: #D9DADC;
--surface-0: #E1E2E3;
--surface-1: #E8E9EA;
--surface-2: #F0F0F0;
--surface-3: #F5F3F6;

/* Text */
--text-primary: #0A0A0A;
--text-secondary: #3F4146;
--text-muted: #7E8086;
--text-disabled: #A7A8AC;

/* Strong focus */
--ink: #000000;

/* Soft data accents */
--accent-blue: #8AA4DA;
--accent-blue-soft: #D5DEEF;
--accent-coral: #C97A73;
--accent-coral-soft: #E8CECA;
--accent-gold: #D8AE43;
--accent-gold-soft: #EFE2BA;
--accent-lavender: #C6B4D6;
--accent-lavender-soft: #E4DBEA;

/* Lines */
--line: rgba(24, 27, 31, 0.10);
--line-soft: rgba(24, 27, 31, 0.055);

/* Glass */
--glass-white: rgba(255,255,255,0.52);
--glass-white-strong: rgba(255,255,255,0.72);
```

### Color behavior

- Most UI surfaces live within a narrow light neutral range.
- Do not use pure white everywhere.
- Do not use saturated blue, red, green, or purple by default.
- Use accents as **small emphasis fields**, status pills, charts, avatars, workflow indicators, and connectors.
- Use near-black primarily for active/high-priority states.
- Color should clarify hierarchy, not decorate it.

---

# 5. GLASS / SURFACE MATERIAL

One of the most important traits in the reference is the **layered surface treatment**.

The interface should appear to consist of several soft translucent layers rather than opaque rectangles placed on a background.

## Material recipe

For major surfaces:

```css
background: rgba(255,255,255,0.45–0.68);
backdrop-filter: blur(18px) saturate(105%);
-webkit-backdrop-filter: blur(18px) saturate(105%);
border: 1px solid rgba(255,255,255,0.50);
box-shadow:
  0 10px 30px rgba(80, 84, 95, 0.05),
  0 1px 2px rgba(0,0,0,0.025);
```

Not every layer needs backdrop blur. Use it selectively.

### Surface hierarchy

The visual system should usually read like:

```text
Canvas
  ↓
Large glass section
  ↓
Inner panel/card
  ↓
Control / chip / node
  ↓
Icon / text / avatar
```

Each layer should differ subtly in luminance and depth.

### Important rule

Do not make every component equally glassy.

Too much blur makes the interface look like generic glassmorphism. The reference is more sophisticated: it combines **opaque-soft surfaces, translucent surfaces, shallow shadows, and subtle tonal separation**.

---

# 6. CORNER / RADIUS LANGUAGE

Rounded geometry is fundamental.

Suggested radius tokens:

```css
--radius-xs: 10px;
--radius-sm: 14px;
--radius-md: 18px;
--radius-lg: 24px;
--radius-xl: 32px;
--radius-2xl: 40px;
--radius-pill: 999px;
```

Use approximately:

- 10–14 px for compact controls
- 16–22 px for secondary controls/cards
- 24–32 px for major panels
- 28–40 px for hero/large workflow containers
- full-pill radius for tags, active nav, status bubbles, and compact chips
- perfect circles for avatar/control buttons where appropriate

Avoid sharp rectangles unless a specific content type requires them.

---

# 7. SHADOW SYSTEM

Shadows are extremely restrained.

The reference does **not** rely on obvious floating drop shadows.

Use shallow, diffuse elevation:

```css
--shadow-1:
  0 4px 12px rgba(70, 74, 84, 0.035),
  0 1px 2px rgba(0,0,0,0.02);

--shadow-2:
  0 10px 30px rgba(70, 74, 84, 0.055),
  0 2px 5px rgba(0,0,0,0.025);

--shadow-floating:
  0 16px 40px rgba(45,48,58,0.08),
  0 4px 12px rgba(0,0,0,0.03);
```

If the design starts looking like cards are physically floating several centimeters above the background, reduce the shadow.

Depth is mostly communicated by **tone and layering**, not shadow.

---

# 8. TYPOGRAPHY SYSTEM

The visual impression is a clean, modern, geometric/humanist sans-serif.

Use a high-quality UI sans such as **Inter** or a close system equivalent. If a platform provides a native humanist sans with better rendering, prefer it when it visually matches the reference.

Do not use decorative fonts.

## Typographic hierarchy

### Page title

- approximately 34–38 px desktop
- 700–800 weight
- very tight leading around 0.95–1.05
- near-black
- strong visual anchor

### Section heading

- approximately 17–21 px
- 650–750 weight
- near-black

### Navigation

- approximately 14–16 px
- 500–600 weight
- relaxed tracking
- active state becomes high contrast

### Body / workflow labels

- approximately 12–15 px
- 400–600 weight depending on importance
- secondary gray for supporting information

### Micro-label / metadata

- approximately 10–12 px
- muted gray
- medium weight where legibility is required

## Typography behavior

The reference has strong text contrast but low visual density.

Do not:

- overuse bold
- use all-caps section titles
- use giant headings for every block
- use excessive letter spacing
- use tiny unreadable metadata

Use weight changes more than size changes to create hierarchy.

---

# 9. NAVIGATION SYSTEM

## 9.1 Top navigation

The reference uses a minimal horizontal navigation with evenly spaced labels.

Structure:

```text
Brand       Relationship   Opportunities   Leads   Calendar   [Cases]   Reports   Quotes        utility icons   avatar
```

Characteristics:

- low visual noise
- no visible hard dividers
- text-led navigation
- large rounded active-state capsule
- centered vertical alignment
- generous horizontal spacing

### Active navigation

Active tab is a **black pill/capsule** with white text.

Approximate behavior:

```css
background: #000;
color: #fff;
border-radius: 999px;
padding: 14px 24px;
```

It should feel like a selected control, not like a conventional rectangular tab.

## 9.2 Utility rail

The left rail is a stack of isolated circular utility buttons.

Traits:

- circular controls
- pale gray/white surfaces
- lots of vertical breathing room
- simple 16–20 px line icons
- occasional separators created by spacing rather than rules
- a darker circular control may be used for a strong selected state

The rail should look like a **tool dock**, not a traditional sidebar menu.

### Sidebar adaptation rule

When a request asks for a permanent sidebar instead of top navigation, preserve the same design language:

- rounded outer rail
- soft glass surface
- circular icon controls
- generous vertical rhythm
- active item becomes a dark rounded/circular capsule
- labels may appear only when the sidebar is expanded
- never turn it into a dense enterprise navigation drawer

---

# 10. AVATAR SYSTEM

Circular human avatars are a major part of the workflow language.

Rules:

- use circular crops
- approximately 34–50 px depending on context
- maintain consistent diameter within each cluster
- place avatars directly inside workflow steps where ownership matters
- optional tiny circular badges may overlap the bottom edge
- badges may carry counts or status

### Avatar cluster

The top workflow row shows a horizontal cluster of people.

Maintain:

- equal spacing
- slight visual overlap only if intentional
- consistent ring/edge treatment
- tiny colored count badges
- plus controls represented as circular additions

Avatars communicate **people, assignment, ownership, and workflow participation** rather than decoration.

---

# 11. ICONOGRAPHY

Use a consistent outline icon family.

Recommended characteristics:

- 1.5–2 px stroke
- rounded line caps
- rounded line joins
- minimal visual complexity
- optical sizing around 16–20 px
- dark gray instead of pure black for secondary icons

Examples represented in the reference:

- search
- mail
- notifications
- calendar
- upload/share
- star
- plus
- back/chevron
- menu/list
- database
- mobile/device
- paper-plane/send
- warning
- moon/theme
- settings/utility

Use one icon library consistently. Do not mix stroke systems.

---

# 12. CIRCULAR ACTION CONTROLS

The reference frequently uses circular icon-only action buttons.

Typical geometry:

```css
width: 52–58px;
height: 52–58px;
border-radius: 50%;
background: rgba(255,255,255,0.28–0.60);
border: 1px solid rgba(0,0,0,0.08);
```

They should feel tactile but quiet.

States:

- default: translucent/light
- hover: slightly brighter or slightly darker surface
- active: stronger contrast
- destructive: use muted coral, not saturated red

Avoid giant icon buttons unless they represent primary actions.

---

# 13. PRIMARY WORKFLOW CANVAS

The main visual centerpiece is not a conventional list or dashboard.

It is a **workflow orchestration canvas** containing multiple stage containers, process nodes, people, statuses, and directional connectors.

The workflow should visually read left → right.

Example conceptual structure:

```text
[Case Allocation]
       ↓
[Issue Identification]
       ↓
[Technical Resolution]
       ↓
[New Tasks]
```

Each stage is represented as a large rounded glass region.

### Stage anatomy

A stage may contain:

- stage title
- assigned-user/avatar
- action/task rows
- completion indicator
- calendar/action icon
- optional overflow menu
- connector attachment points

Keep the stage itself calm and spacious.

The workflow content does the visual work.

---

# 14. WORKFLOW NODE DESIGN

Individual task/action rows are small but structured.

Typical node anatomy:

```text
[Avatar / +]  Task title                       [status/check] [calendar]
```

For nested process rows:

- icon/avatar on left
- 1–2 line title
- supporting label or description
- action icon(s) on right
- subtle separators only where needed

Important states:

### Pending / empty

Use a pale circular plus or placeholder.

### Assigned

Use the person's avatar.

### Completed

Use a compact check/verification mark.

### Important / current

Use heavier typography and stronger contrast.

### Overflow

Use a three-dot control instead of introducing a heavy toolbar.

---

# 15. CONNECTOR / RELATIONSHIP SYSTEM

This is one of the most distinctive visual features.

The workflow uses thin, carefully routed connector paths linking stages and tasks.

## Connector characteristics

- approximately 1–2 px visual weight
- low-opacity accent colors
- rounded ends
- rounded corners
- orthogonal / elbow routing rather than arbitrary diagonal lines
- sometimes solid, sometimes dashed
- subtle endpoint indicators
- connectors run behind or between nodes, never visually through text

### Connection semantics

Use connector styling to encode meaning:

- muted blue → normal progression/dependency
- muted coral/red → alternate branch, attention, or exception path
- dashed → conditional/deferred/indirect relationship
- solid → established/direct relationship

### Routing rule

Prefer:

```text
horizontal → short vertical → horizontal
```

instead of diagonal spaghetti.

Maintain generous clearance from cards and text.

### Layering rule

Connectors belong to a lower visual layer than task content but above the background.

They should feel like **infrastructure lines**, not decorative illustrations.

---

# 16. PRIMARY FOCUS / SELECTED WORKFLOW STATE

One workflow node in the reference is strongly selected using a black rounded shape.

This is an intentional contrast strategy.

Selected/primary node:

- near-black fill
- white text
- large rounded radius
- visually stronger than surrounding nodes
- no unnecessary outline

Use this state for:

- current action
- selected step
- active process
- primary task
- current focus

Do not use black for every card.

Black is meaningful precisely because most surfaces are pale.

---

# 17. SECONDARY WORKFLOW OPTIONS

Secondary task tiles are pale rounded rectangles/capsules inside a larger soft container.

They should have:

- subtle surface separation
- medium-large radius
- compact typography
- generous internal padding
- no aggressive border

The overall effect should resemble **a soft process map**, not a conventional kanban board.

---

# 18. DATA / ANALYTICS CARDS

Below the workflow, the reference transitions into more traditional enterprise information cards while preserving the same visual language.

Examples:

- suggested knowledge table
- support ticket journey chart

These cards should still use:

- large rounded container
- pale glass surface
- section heading at top-left
- action controls at top-right
- generous padding
- subtle dividers
- muted metadata
- restrained chart colors

### Tables

Tables should be visually lightweight.

Use:

- no heavy grid
- subtle horizontal rules if needed
- muted column headers
- black/dark primary values
- pill-like status badges
- enough row height for breathing room

### Status badge

Status chips should be compact rounded capsules with muted tinted backgrounds.

Example:

```css
padding: 6px 12px;
border-radius: 999px;
font-size: 12px;
font-weight: 600;
```

---

# 19. CHART STYLE

Charts must inherit the same low-saturation palette.

Use:

- muted blue
- muted coral
- pale lavender
- warm gold

Avoid saturated dashboard colors.

Chart containers should remain visually quiet.

A chart should feel embedded in the product surface, not pasted onto it.

Use labels and small annotations sparingly.

---

# 20. BUTTON LANGUAGE

Primary actions should be obvious through contrast, not through excessive size.

### Primary

Use near-black fill with white text when action importance is high.

### Secondary

Use translucent pale background + subtle border.

### Tertiary

Use text or icon only.

### Destructive

Use muted coral/red sparingly.

Do not use conventional bright enterprise-blue CTA buttons everywhere.

---

# 21. INPUTS / SEARCH / FORM CONTROLS

Controls should visually belong to the same surface system.

Use:

- rounded corners
- low-contrast backgrounds
- subtle borders
- medium text
- quiet placeholder text
- strong focus ring only when focused

Search controls may be pill-shaped or rounded rectangles.

Focus should be visible but elegant.

Prefer a soft ring such as:

```css
box-shadow: 0 0 0 3px rgba(130,150,210,0.18);
```

rather than a thick colored outline.

---

# 22. MICRO-DETAILS THAT MUST NOT BE LOST

These small details strongly influence fidelity:

- large rounded corners on major surfaces
- circles around utility icons
- near-black active navigation state
- tiny red notification dots
- avatars integrated into workflow rows
- count bubbles beneath avatars
- low-contrast dividers
- subtle tonal differences between nested surfaces
- large whitespace around section headings
- small overflow ellipses instead of bulky toolbars
- circular plus buttons
- thin elbow connectors
- muted blue/coral workflow lines
- soft gray typography for secondary information
- extremely restrained shadows
- no visual clutter

---

# 23. VISUAL HIERARCHY RULES

When deciding what the eye should notice first, use this priority:

1. Page title / primary context
2. Active navigation/context
3. Major workflow surface
4. Current/selected workflow state
5. Stage headings
6. Task names
7. People/avatars/status
8. Supporting metadata
9. Secondary analytics
10. Utility controls

Do not allow low-priority controls to overpower high-priority content.

---

# 24. RESPONSIVE BEHAVIOR

The system must remain visually coherent on smaller displays.

### Desktop

- spacious two-dimensional workflow
- horizontal stage progression
- persistent utility rail
- multiple analytics cards visible

### Tablet

- reduced gutters
- workflow may become horizontally scrollable
- preserve stage cards instead of compressing task typography excessively

### Mobile

Do not simply shrink the desktop screenshot.

Transform the hierarchy:

- compact top header or floating utility controls
- vertical workflow stages
- horizontally scrollable avatar/member cluster
- connector lines may become vertical
- secondary actions can collapse into menus
- analytics cards stack vertically

The same design language must survive, even when the information architecture changes.

---

# 25. MOTION & INTERACTION

Motion should be calm and physical, never flashy.

Recommended timing:

- micro interaction: 120–180 ms
- normal transition: 180–260 ms
- panel/card transition: 240–380 ms

Use easing similar to:

```css
cubic-bezier(0.22, 1, 0.36, 1)
```

### Hover behavior

Use tiny changes in:

- opacity
- luminance
- scale (approximately 0.98–1.01)
- shadow

Do not use large transforms.

### Selected state

Favor an immediate color/surface transformation over complicated animation.

### Workflow transition

When stages change, connectors may animate subtly, but never in a way that distracts from the content.

---

# 26. ACCESSIBILITY

Preserve the aesthetic without sacrificing usability.

Minimum requirements:

- readable text sizes
- strong enough primary text contrast
- visible focus state
- keyboard navigability
- meaningful labels for icon-only controls
- reduced-motion support
- status should not rely on color alone

Use the muted palette for decoration, not for communicating critical information by itself.

---

# 27. DESIGN TOKENS

Use a centralized token system so the entire UI can be modified consistently.

```css
:root {
  --color-canvas: #D9DADC;
  --color-surface: #E8E9EA;
  --color-surface-raised: #F0F0F0;
  --color-surface-bright: #F5F3F6;

  --color-text: #0A0A0A;
  --color-text-2: #3F4146;
  --color-text-3: #7E8086;
  --color-text-disabled: #A7A8AC;

  --color-blue: #8AA4DA;
  --color-blue-soft: #D5DEEF;
  --color-coral: #C97A73;
  --color-coral-soft: #E8CECA;
  --color-gold: #D8AE43;
  --color-gold-soft: #EFE2BA;
  --color-lavender: #C6B4D6;
  --color-lavender-soft: #E4DBEA;

  --radius-sm: 14px;
  --radius-md: 18px;
  --radius-lg: 24px;
  --radius-xl: 32px;
  --radius-pill: 999px;

  --shadow-soft: 0 10px 30px rgba(70,74,84,0.055);
  --border-soft: 1px solid rgba(30,32,36,0.08);

  --font-ui: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}
```

---

# 28. IMPLEMENTATION RULES FOR AI CODING AGENTS

When generating React, Vue, HTML/CSS, Flutter, SwiftUI, or another UI implementation, the agent must behave as follows.

## Rule A — Preserve the system

Before writing a new component, identify the closest existing component in the interface and inherit its:

- radius
- surface
- typography
- icon treatment
- spacing
- interaction states
- shadow

## Rule B — Do not create visual drift

Do not introduce:

- unrelated gradients
- neon colors
- hard rectangular dashboards
- thick borders
- giant shadows
- arbitrary icon sets
- inconsistent radii
- different button styles
- different typography families
- cramped card layouts

## Rule C — Build reusable primitives

Create or reuse primitives such as:

```text
AppShell
TopNav
UtilityRail
SectionCard
GlassPanel
CircularAction
Avatar
AvatarBadge
WorkflowStage
WorkflowNode
WorkflowConnector
StatusPill
DataTable
ChartCard
```

New product features should be composed from these primitives.

## Rule D — Keep the design system centralized

Colors, typography, radii, shadows, spacing, and motion must live in tokens rather than scattered magic numbers.

## Rule E — Preserve semantic hierarchy

A feature may add more information, but it must not flatten the hierarchy.

## Rule F — Prefer visual continuity over literal duplication

The new feature should look like the same product, not merely resemble the screenshot.

---

# 29. WHEN THE USER ASKS TO "ADD SOMETHING"

Interpret the request as an extension of this design system.

For every new feature:

1. Determine which existing pattern is closest.
2. Reuse the same surface hierarchy.
3. Reuse the same spacing scale.
4. Reuse the same corner/radius language.
5. Reuse the same typography hierarchy.
6. Reuse the same icon weight.
7. Reuse the same muted accent palette.
8. Add only the minimum new visual rules required.
9. Check that the addition does not visually overpower the existing page.
10. Re-check the entire screen for consistency after implementation.

**Never treat a new request as permission to redesign the whole interface.**

---

# 30. LIGHT / DARK MODE TRANSLATION RULE

The screenshot is primarily a light interface, but the same design language can be translated into dark mode.

Dark mode must preserve:

- layered tonal surfaces
- soft glass effect
- rounded geometry
- muted accents
- strong hierarchy
- circular controls
- subtle depth

Do not simply invert all colors.

### Dark-mode principles

- use very dark charcoal rather than absolute black for the application canvas where possible
- use slightly lighter charcoal surfaces in successive layers
- preserve black/near-black as a semantic emphasis only when contrast remains appropriate
- convert pale glass to dark translucent glass
- reduce border contrast
- preserve muted blue/coral/gold/lavender accents
- keep primary text near-white and secondary text desaturated gray

The visual language should feel like the same product at night.

---

# 31. CONTENT DENSITY RULE

The reference demonstrates **high information density with low visual density**.

This distinction is critical.

High information density:

- many workflow steps
- multiple people
- task metadata
- connectors
- analytics

Low visual density:

- generous whitespace
- soft colors
- restrained borders
- large surfaces
- clean typography
- few competing focal points

When the UI feels crowded, do not immediately remove information. First improve:

- spacing
- hierarchy
- grouping
- tonal contrast
- typography
- alignment

---

# 32. QUALITY-CONTROL CHECKLIST

Before considering the UI finished, the agent must verify:

### Geometry

- Are major cards consistently rounded?
- Are gutters and section gaps consistent?
- Are controls optically aligned?
- Does the page breathe?

### Color

- Is the neutral palette cool and soft?
- Is black reserved for meaningful emphasis?
- Are accent colors muted?
- Are surface layers distinguishable without harsh borders?

### Typography

- Is the page title dominant?
- Are section headers strong but not oversized?
- Is metadata clearly secondary?
- Is font weight doing most of the hierarchy work?

### Components

- Do circular controls use a consistent diameter/radius?
- Do avatars follow one system?
- Do icons share one stroke language?
- Do status pills share one shape language?

### Workflow

- Does process direction read clearly?
- Are connectors thin and controlled?
- Are branches semantically distinguishable?
- Does the selected step have stronger contrast?

### Surfaces

- Are there multiple subtle material layers?
- Is the glass treatment restrained?
- Are shadows diffuse and soft?

### Product coherence

- Does the new component look native to the same product?
- Did the implementation accidentally introduce another design language?

If any answer is no, revise before finalizing.

---

# 33. MASTER AGENT PROMPT — COPY THIS BLOCK

```text
You are implementing and extending a premium enterprise SaaS interface using the supplied visual reference as the authoritative design-system source.

Do not treat the reference as a one-screen mockup. Extract and preserve its complete visual grammar: cool pale-gray canvas, layered soft-glass surfaces, restrained shadows, large rounded containers, circular utility controls, near-black emphasis states, muted blue/coral/gold/lavender accents, clean modern sans-serif typography, spacious composition, lightweight tables/charts, avatar-driven workflow nodes, and thin orthogonal connector paths.

Every new screen or feature must look as though it was designed by the same product team and built from the same component library.

Use reusable design tokens for color, spacing, typography, radius, borders, shadows, and motion. Reuse existing components before inventing new ones. New components must inherit the nearest existing component's geometry, material, typography, iconography, and interaction behavior.

Maintain high information density but low visual density: organize complex information inside generous whitespace, soft surfaces, clear hierarchy, and subtle tonal separation.

Use a light cool-neutral palette by default. Avoid saturated colors, excessive gradients, heavy outlines, large shadows, sharp corners, noisy dashboards, decorative UI, and mixed icon styles.

Use near-black only for meaningful emphasis such as active navigation, selected workflow states, or primary actions. Use muted blue/coral/gold/lavender only as controlled semantic accents.

Use large rounded surfaces and circular action controls. Preserve the soft glass hierarchy: canvas → major glass section → inner panel → control/node → content.

For workflows, prefer a left-to-right orchestration model with stage containers, task nodes, avatars, completion indicators, and thin orthogonal connectors. Solid connectors indicate direct relationships; dashed connectors indicate conditional/indirect paths. Blue may indicate normal progression; muted coral may indicate alternate/attention paths.

Typography must be clean, modern, and restrained. Use Inter or a visually equivalent high-quality UI sans. Make page titles large and bold, section headers medium-large and strong, body text compact and readable, and metadata visibly secondary.

When the user asks to add a feature, do not redesign the existing page unless explicitly requested. Extend the system using the same visual tokens and component grammar. Preserve spacing, radii, surfaces, typography, icon stroke weight, and hierarchy.

When responsive behavior is required, preserve the design language rather than shrinking the desktop screenshot. Reflow workflow stages intelligently, stack secondary cards, and retain the same surface and typography system.

When dark mode is requested, translate the materials and tonal layers rather than simply inverting colors. Preserve rounded geometry, soft glass, muted accents, hierarchy, and restrained depth.

Always perform a final visual-consistency pass. The result should feel calm, premium, spacious, tactile, editorial, and highly structured — never generic, noisy, or overly corporate.
```

---

# 34. NON-NEGOTIABLE VISUAL PRINCIPLES

> **Soft surfaces.**
> 
> **Large radius.**
> 
> **Circular controls.**
> 
> **Near-black emphasis.**
> 
> **Muted accents.**
> 
> **Thin connectors.**
> 
> **Human-centered workflow.**
> 
> **High information density, low visual density.**
> 
> **Whitespace over decoration.**
> 
> **Consistency over novelty.**

This is the permanent visual contract for any UI generated from the reference.
