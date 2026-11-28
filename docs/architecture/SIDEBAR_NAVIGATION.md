# Sidebar navigation refinement

The primary sidebar now contains **Chat, Agents, Mobile**. The bottom account menu contains exactly **Logs, Settings, Profile, Phone Connection**, in that order.

## Existing destinations

| Label | Existing destination |
| --- | --- |
| Chat | Existing Chat/new-conversation behavior |
| Agents | Existing Agents view |
| Mobile | `Remote` tab and `RemoteView`: phone screen, mobile control, phone files and desktop windows |
| Logs | `Logs` tab and `SecurityLogView` |
| Settings | Existing Settings modal and category navigation |
| Profile | Existing `ProfileModal` and profile state |
| Phone Connection | `Devices` tab and `DevicesView`, including the existing pairing interface |

`Mobile` is also an alias for `Remote`; the existing `Remote` destination remains valid. Other existing internal routes and Settings links remain available. Settings retains its existing full-window modal behavior.

## Interaction and layout

- Hover opens the menu; leaving both surfaces closes it after 220 ms. Entering the menu cancels that timer, including when crossing the gap.
- Mouse click and touch activation toggle the account control. Outside pointer input and outside focus close the menu.
- Focus opens the control. Enter, Space, Arrow Down and Arrow Up enter the menu; arrows, Home, End and Tab operate its items. Escape closes it and returns focus without reopening it.
- Menu selection closes the menu and invokes the existing destination callback. Current destinations have `aria-current`, including the Profile modal state.
- The compact panel is rendered through a portal, with measured, bounded placement. Resize/scroll listeners and a ResizeObserver keep it adjacent to the control. Small windows can scroll the panel.
- The panel uses an opaque theme background, a restrained border/shadow, and no global glass blur. Collapsed labels have explicit accessible names and their existing tooltips.

## Changed files for this refinement

| File | Change |
| --- | --- |
| `src/App.tsx` | Primary navigation, Mobile alias, Profile active state |
| `src/Sidebar.tsx` | Four destinations; mouse, keyboard and touch handling; portal placement |
| `src/Sidebar.css` | Compact menu, focus/current styles, responsive positioning and short-window navigation |
| `src/glass.css` | Exclude only this menu from glass overrides |
| `src/rounded.css` | Let this menu own its compact corner radii |
| `src/polish.css` | Remove superseded menu-only overrides |
| `scripts/test-security-shell.mjs` | Extend the isolated renderer checks and add headless screenshot/touch validation |
| `docs/architecture/SIDEBAR_NAVIGATION.md` | Navigation mapping and validation report |

The earlier security-first changes remain in the working tree. This sidebar refinement makes no backend, authentication, gateway, device-scope, audit-logging, settings-store, or phone-client changes.

## Validation

- `npm run build`: passed frontend TypeScript, Vite production build, and backend TypeScript.
- `npm run build:web`: passed after the final opaque-background adjustment.
- `node --check scripts/test-security-shell.mjs`: passed.
- `git diff --check`: passed; Git reports only existing LF/CRLF conversion notices.
- `node scripts/test-security-shell.mjs --browser`: passed in headless Chrome, including all four destinations, Mobile, current indicators, hover gap and delay, outside click, Escape, keyboard, both sidebar states, both themes, 320px height, touch open/close at 390px, viewport bounds, stacking, security Settings links, and no renderer errors or React warnings.
- `node scripts/test-security-shell.mjs`: passed in the isolated Electron renderer, including all destinations, Mobile, hover/keyboard interactions, both sidebar states and themes, 320px height, click open/close in the 390px layout, menu bounds/stacking, and no renderer errors or React warnings.

Screenshots are saved under `.test-temp/sidebar-*.png`; expanded light, collapsed dark at 320px, and the touch layout were visually inspected. The menu is opaque, readable, and within the viewport.

## Validation limits

These are automated renderer tests using empty API fixtures and isolated profiles, with HTTP and websocket responses mocked. No artificial audit entries are added to the product. Headless Chrome supplies screenshots and touch pointer events. Hidden Electron supplies native renderer mouse/keyboard tests and responsive viewport emulation; its narrow layout uses click input because hidden-window CDP touch coordinates are unreliable. The shipped Electron minimum window size remains unchanged.

No manual visible-window walkthrough, live phone pairing, QR scan, device permission changes, or remote screen/input action was performed. Those existing implementations were reused without modification. Vite still reports the existing large-chunk warning.
