# Install Sakhi Mobile

The built Android app lands in this folder as `sakhi-debug.apk`.

If the file is not here yet, build it:

```bash
cd apps/mobile
npm install          # first time only
npx cap add android  # first time only
npm run apk
```

---

## Put it on the phone

Either route works. The cable is faster if you already have `adb`; the file
copy needs nothing installed.

### With a cable

```bash
adb install -r apk/sakhi-debug.apk
```

`-r` replaces an existing install and keeps your pairing, so you do not have to
connect the phone to the desktop again after an update.

### Without a cable

1. Copy `sakhi-debug.apk` to the phone — email it to yourself, put it in
   Drive, or use any file transfer you already use.
2. Open it on the phone.
3. Android will say the app came from an unknown source. Allow it for whatever
   app you opened the file with (Files, Chrome, Gmail), then tap Install again.

That warning is expected. It means the app was not installed from the Play
Store, which is true — it was built on your own computer a moment ago.

---

## First run

Sakhi asks two things, once each.

**1. Which computer.**

On the desktop, open Sakhi → account menu → **Connect phone**. The address is
printed under the QR code. Type the part that looks like `192.168.1.20` into
the phone.

The phone checks the address before accepting it, so a typo fails on that
screen rather than later.

**2. The pairing code.**

Six digits, on the same desktop screen. Type them into the phone, then press
**Connect** on both devices.

The code lasts 60 seconds on purpose. If it runs out, press for a new one.

Both answers are remembered. Opening the app again goes straight to your
workspace.

---

## Before you start

- **Both devices on the same wifi.** There is no cloud in between — the desktop
  *is* the workspace, and the phone is a client of it.
- **Sakhi running on the desktop.** `npm run dev`, or launch the app.
- Guest networks on many routers block devices from talking to each other. That
  looks exactly like a wrong address, so if everything seems right and nothing
  connects, try the main network.

---

## What you get

A device card with your computer's state, processor, memory, disk and battery,
and one-tap **Lock**, **Sleep**, **Restart** and **Shut down** — each showing a
reason instead of a button when your machine cannot do it.

Plus the workspace: tasks, projects, notes and the assistant, in step with the
desktop on their own.

The microphone works here and does not in a browser over wifi — browsers refuse
it on plain `http://`, with no exception for home networks. That is most of the
reason this app exists.

---

## Updating

Rebuild and reinstall over the top:

```bash
cd apps/mobile && npm run apk
adb install -r ../../apk/sakhi-debug.apk
```

Your pairing survives.

---

## If something is wrong

**"App not installed"** — an older Sakhi signed with a different key is already
on the phone. Uninstall it first, then install this one.

**"Nothing answered at http://…:3007"** — Sakhi is not running on the computer,
or the two devices are on different networks.

**The microphone does nothing** — grant the permission when Android asks. If it
was denied once Android will not ask again: Settings → Apps → Sakhi →
Permissions → Microphone.

**It opens the desktop dashboard, not the phone screens** — the bundle inside
the APK is stale. `npm run apk` again from `apps/mobile`.

More in [`../apps/mobile/README.md`](../apps/mobile/README.md).
