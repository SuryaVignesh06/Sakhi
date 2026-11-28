# Sakhi Liquid Glass UI contract

Applies to Sakhi's **Liquid Glass** theme. Dark and Light remain independent, persisted themes. The user's latest Liquid Glass specification supersedes the earlier heavy-frost treatment. These are project rules, not a claim to implement Apple's proprietary renderer.

## Material

1. Use the supplied `src/components/ui/GlassSurface.tsx` primitive for major surfaces. Compose its SVG/WebGL/frosted paths; do not build another refraction engine.
2. Glass gets color from its backdrop. Surface veils are neutral white/black, normally 0.04–0.08 alpha and never above 0.12. No blue or purple surface fills.
3. Keep the backdrop recognizable: 12px desktop blur, output displacement blur 0.5–0.8, edge map blur 8–14. These are separate controls. Never blur text, icons or album art.
4. Use edge-weighted refraction: panels around -180, sidebars -140, nested controls -120. RGB offsets 0/10/20 create subtle edge dispersion. Keep the center calm.
5. One crisp top-left rim, a quieter bottom rim and wide low-opacity shadows. No stacked embossed borders, hard-coded colored caustics or contrast filters.
6. The real desktop supplies the background in Electron. A restrained abstract background is used in browser previews. Dim the backdrop rather than hiding it with opaque cards when white text needs contrast.
7. Background captures remain local and in memory. Rounded Windows shells use transparent backing and periodically refreshed blurred desktop pixels because native acrylic paints square backing corners. This is sampled desktop glass, not per-frame OS refraction. Capture pauses when hidden/inactive.
8. Preserve the requested widget behavior: dark at rest; glass on hover or keyboard focus. Keep the user's selected listening/reading waveform accent.

## Geometry and content

9. Clip the entire app to 26px corners, matched by its native drawing region. Maximized windows are square. Floating sidebar: 28px radius with 12px breathing room; panels: 28–34px; fields/pills: proportional radii.
10. Use a 4px spacing scale and at least 16–24px panel padding. Keep content away from the refracting rim. Align icons, baselines and hit areas; prefer 44px interactive targets.
11. Use platform sans typography: SF Pro where installed, Segoe UI Variable on Windows, system sans fallback. Do not claim to extract fonts from images or redistribute proprietary fonts.
12. Keep primary text near-white, secondary text readable, and normal text contrast at least 4.5:1 over the composited background. Essential icons and large text need at least 3:1. Test bright, dark and patterned backgrounds.
13. Inputs retain visible labels, placeholders, focus and errors. Native selects keep a readable popup background. Actions wrap; textareas expand. Do not fix every field to a one-line height.
14. The media player uses real artwork and session metadata. Artwork/title occupy the top row, elapsed/remaining timestamps and a full-width timeline the next, and transport the last. Hide unknown-duration timelines and disable unsupported seeking. No fake tracks, decorative volume sliders or misleading AirPlay buttons.
15. Use the existing icon family and meaningful accessible names. Decorative material is aria-hidden and pointer-transparent. Controls remain semantic buttons/inputs.

## Performance and motion

16. At most eight visible refractive surfaces managed per window. Offscreen/tiny elements use lightweight frost. Never exceed two nested refractive levels.
17. Prefer automatic renderer selection. Chromium gets SVG refraction; supported media backdrops permit WebGL fallback elsewhere. Pass a backdrop ref for the desktop widget. Keep captured source resolution bounded.
18. Animate opacity, transform and colors for 140–320ms. Do not animate refractive width/height/radius continuously or use transition:all. Avoid permanent decorative animation when idle.
19. Reduced motion disables decorative transitions. Reduced transparency uses opaque readable surfaces and disables backdrop filters. Clean up observers, timers and WebGL work on unmount.
20. Maintain one material manager and one canonical finish sheet (`src/ui-rules.css`). Do not add another global override layer. Update shared rules instead.

## Release checks

- Build/typecheck; exercise Dark → Light → Glass and persistence across main window/widget.
- Check native rounded corners, maximize/restore, menus, forms, agent cards, keyboard focus and disabled states.
- Check 320px widget width and native minimum window size. No clipped labels, control overflow or rectangular material leaks.
- Verify actual desktop blur over a patterned native window, not merely API success.
- Validate Chromium and the frosted fallback. Record any Firefox/Safari testing limits; do not claim untested browser compatibility.

## References

- User-provided Liquid Glass Universal Prompt (20 October 2026).
- [User-provided WidgetKit guide](https://github.com/artemnovichkov/xcode-27-system-prompts/blob/main/AdditionalDocumentation/WidgetKit-Implementing-Liquid-Glass-Design.md): grouping, adaptive material and context-aware rendering. WidgetKit APIs themselves do not run in Electron.
- [Apple: Applying Liquid Glass to custom views](https://developer.apple.com/documentation/SwiftUI/Applying-Liquid-Glass-to-custom-views).

### Responsiveness and rendering budget

- Align cached desktop pixels with window movement using compositor transforms, independent of the capture interval. Never trigger screen capture or React state updates per animation frame.
- Ignore text-only DOM mutations in the material manager. Do not measure every surface during React render.
- Reserve refraction for navigation, composer and floating menus. Content cards reuse the frosted backdrop with a neutral veil; avoid stacking blur on each card and field.
- Clock/calendar panels inherit the widget material. No opaque black calendar or colored clock face. Keep dates, events and selected-day contrast readable.
