# Screen grounding

Priority: known DOM IDs -> native accessibility IDs -> selected-model image grounding. Screens carry page/document/window anchors; native input checks current label/type, foreground, geometry and occlusion before mutation. No screen/document text can supply its own trusted tool ID or permission.

`coordinates.ts` maps image pixels through actual capture bounds. This handles resized images, active-window crops, negative monitor origins and physical/CSS coordinates. Capture bounds already contain DPI effects; multiplying DPI again would misplace input. `cssToPhysical` is available for a known viewport origin/scale. Non-finite and out-of-bounds coordinates are rejected.

Playwright captures use CSS screenshot scale and explicit image dimensions/bounds. Child-frame semantic bounds are projected through frame-element viewport bounds. Browser helper actions remain anchored by their own frame IDs; cross-origin visibility/geometry can be limited, so Windows accessibility or vision must resolve ambiguous targets rather than guess.

Vision observations include target confidence, visible state and measured input bounds. Values are reread after mutation rather than synthesized from requested text. Duplicate labels require distinct question context. Medium confidence still undergoes target/geometry/state validation; low confidence (<0.7) recaptures/replans on the same model, then stops for the user if unresolved.
