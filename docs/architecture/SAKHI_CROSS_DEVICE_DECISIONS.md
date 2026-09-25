# Sakhi Cross-Device — Decisions and Status

Companion to `SAKHI_CROSS_DEVICE_AUDIT.md`. The audit says what was there; this
says what was chosen and what has since been built.

Date: 2026-09-16

---

## The four decisions

### 1. Sakhi Mobile is a Capacitor wrapper, not a React Native rewrite

The phone client already existed as `src/mobile/`. A React Native app would
have meant rewriting every screen and then maintaining two of them.

The wrapper reuses the same bundle, so there is one phone UI. What it adds over
a browser tab is a **secure context** — and that is not cosmetic: browsers
refuse `getUserMedia` on plain `http://` with no exception for private LAN
addresses, so the microphone, which is most of the point of Sakhi on a phone,
does not work in the web client at all. It also adds installability and a
remembered desktop address.

Lives in `apps/mobile/`. Produces `apps/mobile/dist/sakhi-debug.apk`.

### 2. LAN now, transport abstracted

The working LAN path stays. Nothing was exposed to the Internet.

This was chosen over building WebRTC/PeerJS/TURN immediately because of what
the audit found: the backend currently treats **loopback as proof of being the
host**, and device tokens are unsigned bearer credentials with no expiry or
replay protection. Both are reasonable on a home LAN and both become
authentication holes the moment the transport is not one. Internet reach needs
that security work first, not alongside it.

### 3. Remote terminal: yes, but its own scope, off by default, confirm every command

Not yet built — see below. The design is fixed: a `terminal` scope defaulting
to off, per-command confirmation on the desktop, full audit logging, and no
reachability over an Internet transport without an explicit opt-in.

The reason for the ceremony is in the audit: today the model emits *named
intents*, never command strings, so there is no path from a sentence to a
shell. A terminal removes that property for anything that can reach it, and it
should cost something to switch on.

### 4. First phase: power, device state, system information

Done. Detailed below.

---

## What was built

### Power (`server/src/remote/power/`)

A provider interface with three OS adapters and a Wake-on-LAN provider.

```
PowerProvider
  ├── WindowsPowerProvider   lock, sleep, hibernate*, restart, shutdown, cancel
  ├── MacOSPowerProvider     lock*, sleep, restart, shutdown
  ├── LinuxPowerProvider     lock*, sleep, hibernate*, restart, shutdown
  └── WakeOnLanProvider      wake (another machine)
                             * detected at runtime, not assumed
```

Capability detection is real, not a table of guesses. Windows runs `powercfg /a`
to find out whether hibernation is actually enabled; Linux probes for
`systemctl` and `loginctl` and asks logind whether hibernation would work;
macOS checks that the session-lock helper is where Apple last put it. Anything
unsupported carries **a reason in a sentence**, and the phone renders the
reason in place of the button.

Verified on this machine: hibernation correctly reported unavailable.

Two things worth knowing about the implementation:

- **Windows sleep is not awaited to completion.** `SetSuspendState` returns when
  the machine *wakes*, which may be tomorrow. Awaiting it normally meant the
  15-second timeout fired and the phone reported "that did not work" about a
  computer that was asleep exactly as asked. It is now launched and given a
  moment to fail.
- **Tense is load-bearing in the action summaries.** Lock and cancel complete
  while the process is still there to see it, so they report in the past tense.
  Sleep, restart and shutdown do not — the machine that would confirm them is
  the machine being switched off — so they say what was asked for, in the
  present.

### Wake-on-LAN, and its honest limit

`WakeOnLanProvider` sends a real magic packet, three times, and can wake another
machine on the LAN.

It **cannot** wake this one on the phone's behalf, and the code says so rather
than shipping a button. Sakhi is local-first: the desktop is what serves the
phone's app, so when the desktop is off there is nothing for the phone to send
a request *to*. This follows from having no cloud relay; it is not a gap to
close later.

What is published instead: the machine's own MAC, broadcast address and whether
its network card is armed for wake (`armed: true` on this machine), so a client
that can open a UDP socket — the packaged app, not a browser — can send the
packet itself. The `wakeOnLan.reason` field carries that explanation to the UI.

### Device power-state model

Eleven states, from `online` to `powered_off`. The desktop can only ever
observe `online` — it only runs when it is running — so the interesting half is
on the phone.

When a power action succeeds, the phone records what the desktop was asked to
become. If the connection then drops within three minutes, that memory names
the state: **POWERED OFF — you asked for this at 14:52**, instead of a bare
"Offline" that would read identically for a dropped wifi. Outside that window
it says `offline` and does not claim to know why.

The memory lives on the phone, not the desktop, because the phone is the device
still running when the other one is not.

### System information (`server/src/remote/sysinfo.ts`)

CPU model/cores/usage, memory, disks, battery, GPU, uptime, OS. No new
dependency — `node:os` plus one platform command.

Anything unmeasurable is `null`, never a plausible-looking number. Load average
is null on Windows, which has no equivalent and where Node returns zeros that
would read as an idle machine. GPU *utilisation* is deliberately absent: it
needs a vendor SDK that is present on some machines and not others.

Live reading from this machine: Intel Ultra 7 155H, 22 cores, 46% · 15.3/16.5 GB
· 1 TB disk 85% used · battery 49% charging · Intel Arc Graphics · up 23.5h.

### Permissions

Two new scopes, `system` and `power`. They appear in the desktop's Devices
panel automatically — the scope list drives that UI.

`power` defaults **on**. Lock and sleep lose nothing, and they are most of the
point of pairing a phone; restart and shutdown are classified high risk and
therefore always stop and ask first, whatever the switch says. Compare `files`,
which stays off, where the worst outcome is a deleted document.

### Phone UI

A device card on the phone's home screen: state chip, CPU/RAM/disk/battery with
bars, uptime and GPU, and the four power controls. Styled in the existing
language — black ground, hairlines, white as the only accent, dot-spaced
uppercase labels. No new visual vocabulary was invented.

Controls are rendered from the **desktop's capability list**, not from a
hard-coded set. Reasons for unavailable operations appear as text above the
row, not as a tooltip: a phone has no hover, so a tooltip on a disabled button
is a reason nobody can ever read.

Shutdown and restart open a confirmation sheet naming the consequence,
including that this phone will lose its connection.

---

## Verification

| | |
|---|---|
| `tsc --noEmit`, client and server | clean |
| `GET /api/connect/system` | real readings, above |
| `power.cancel` end to end | correctly failed: "There was no shutdown waiting to be called off." |
| Pairing flow, scripted | session → claim → both confirms → token collected |
| Phone UI in a headless mobile browser | card renders with live data, no console errors |
| Confirmation sheet | opens for shutdown, Cancel closes it and nothing ran |
| Desktop UI | untouched; no file outside `src/mobile`, `src/connect`, `src/api.ts`, `src/main.tsx` was changed |

**Not verified:** an actual lock/sleep/restart/shutdown on this machine. Each
would have disrupted the user's running session, and the shutdown path in
particular should be the user's own first run. The APK build was also not
completed — see below.

---

## Known gaps

- **The APK has not been built.** Everything for it is in place — the JDK
  (Android Studio's, 21) and SDK (platform 36) are both on this machine, the
  Android project is generated, the build script finds the toolchain by itself
  — but the first Gradle build must download the Android Gradle Plugin, and the
  environment this was built in has no network. `cd apps/mobile && npm run apk`
  on a connected machine finishes it.
- **`locked` is never reported.** A session lock does not stop the backend, so
  a locked machine still says ONLINE. Closing this needs an OS session hook.
- **Windows-only OS layer elsewhere.** The power layer has three adapters;
  `remote/os.ts` — screenshots, typing, clicking — is still PowerShell
  throughout.
- **No tests.** Still true repository-wide; verification above was manual.

---

## Next, in order

1. **Foundations** — shared protocol package, `os.ts` behind adapters, vitest.
2. **Terminal** — as decided in §3.
3. **Files** — browser, allowed roots, chunked transfer.
4. **Screen** — adaptive stream, multi-monitor, phone-as-trackpad.
5. **Security hardening** — signed device identity, request expiry, replay
   protection. Required before §6.
6. **Internet transport** — WebRTC behind the `ConnectionProvider` abstraction.
