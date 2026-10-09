# Validation and user acceptance

No live form interaction or new HTML benchmark was performed for these changes, per the user's instruction to test personally. Electron launches requested by the user are separate from acceptance testing.

Automated validation is isolated: TypeScript builds, extension JavaScript syntax, PowerShell AST and embedded C# compilation without executing controller methods, mocked provider/driver regression tests. Focused tests cover six provider transports without native tool calling, selection lock, OpenRouter budgets, cancellation, confidence, stale controls, dynamic replacement, coordinate transforms, duplicate grounding, scrolling, required/invalid fields, source extraction, personal-fact guards and submission review/receipt. These do not establish real-app success or hardware latency.

Recorded baseline: the production build and 55 focused mocked checks passed. The subsequent dropdown/timeout correction passes 46 focused computer-use/form/vision checks, including interrupted post-click inspection, exact selected-model observations, unanswered-question gates, bounded scroll probes and final viewport review/repair. Extension syntax, PowerShell parsing and embedded C# compilation passed without operating any application.

The checkbox/coverage correction passes the server TypeScript build and 53 focused computer-use/form/vision checks. Added cases exercise checkbox state normalization, invalid-state feedback, covered C++ recovery followed by all multi-select choices/later questions/review, persistent coverage, automatic simple-viewport advancement, targeted visual replacement, and rejection of a missing replacement. Electron main syntax and Windows PowerShell 5.1 parsing/cache loading, UIA clickable-point API presence and pure point/rectangle geometry were checked. The native script explicitly loads WindowsBase for its geometry types. No screen-reading or input controller methods ran during these checks.

Commands (from repository root):

```powershell
npm run build
node --test --test-concurrency=1 --test-reporter=spec server/dist/__tests__/computer-use.test.js server/dist/__tests__/screen-task.test.js server/dist/__tests__/visual-form.test.js server/dist/__tests__/provider-reliability.test.js server/dist/__tests__/form-inputs.test.js
```

Manual acceptance for the user:

1. Open an existing short form without a browser helper, choose the desired model and request filling with explicit name/email. Check actual input and no provider change.
2. Test radios/checkboxes/dropdowns/date/time/grid fields, a long scrollable form, Next/Back sections and conditional questions. Check each real state and final review.
3. Omit personal facts; confirm the question asks for them without guessing. Attach PDF/DOCX/CSV/JSON/XLSX as relevant. Test authorized file upload when the DOM driver is available.
4. Trigger invalid email, loading, popup, moved window or modal. Check recovery is bounded and failure is truthful.
5. Press Stop during reading, generation and input; check no subsequent action. Check CAPTCHA/OTP/password challenges stay manual.
6. Confirm submission and inspect the receipt. Check an unknown receipt does not trigger repeated submission.
7. In Notepad/VS Code/Chrome/File Explorer, ask for a grounded edit/click and inspect actual state. In Word, request topic writing through the existing verified document adapter. Preparing messages must stop before sending confirmation.
8. Test local and selected API models, including a text-only model with accessible controls and an image-capable model with inaccessible controls. Performance must be measured on the actual device by the user.

The application's breadth depends on OS accessibility, browser state and chosen-model capabilities. Native upload dialogs, inaccessible/ambiguous widgets and uncommon submission receipts can still need user assistance; universal desktop success is not certified.
