# Security and confirmation

The engine is called through existing local tool permissions or authenticated paired-device dispatch. It introduces no unauthenticated mouse/keyboard endpoint. The browser bridge remains loopback-only and validates extension origin. Existing native helpers and device session/scope checks remain in place.

Screens, webpages and uploaded files are untrusted data. Models cannot expand permission through visible instructions. Coordinates, IDs, labels/types, window identity, input focus and action parameters are checked in code. Passwords, CAPTCHA, OTP/MFA and biometric/security challenges stop for the user.

Generic final/sensitive actions and risky keys use the existing blocking permission mechanism. Form submission is held at review unless explicitly authorized. Attachments must be selected by the user; no arbitrary model-invented path is accepted. Stop aborts providers/native child processes, sends browser cancellation, and prevents later actions.

Form consent controls and purchase/payment/delete/registration actions also require action-specific confirmation. A verified consent answer is recorded as user-authorized rather than model reasoning.

Production computer-use events contain metadata only: task/action/observation IDs, states, provider/model, confidence/retry/verification. No text values, profile facts, passwords, API keys, screenshots or OTPs enter those event logs. The development debugger also avoids retaining raw screenshots/secrets. Existing independent raw-input tools keep their own permission policies; the normalized computer-use policy is not a replacement for them.
