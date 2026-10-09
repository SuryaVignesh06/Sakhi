# Sakhi Mobile

The phone client, packaged as an installable Android app.

---

## What this is, and what it is not

It is **not** a second Sakhi. `src/mobile/` in the repository root is the phone
client, it already exists, and the desktop already serves it over the LAN. This
folder wraps that same bundle in an APK.

So there is one phone UI, not two. Changing `src/mobile/` changes both the web
client and the app, and there is no second copy here to drift out of step.

What the wrapper buys, over just opening the page in a browser:

| | Browser over LAN | Packaged app |
|---|---|---|
| Install to home screen | Bookmark | Real app |
| Microphone | **Blocked** — browsers refuse `getUserMedia` on plain `http://`, with no exception for private addresses | Works — the app is a secure context |
| Camera | Blocked, same reason | Works |
| Survives a wifi change | Reloads | Reloads |
| Knows where the desktop is | From the URL it was opened with | Asked once, then remembered |

The microphone row is the reason this folder exists. Voice is most of the point
of Sakhi on a phone, and over plain LAN HTTP a browser will not allow it.

---

## Requirements

| | |
|---|---|
| Node | 18+ |
| JDK | 17+ — Android Studio bundles one and the build script finds it |
| Android SDK | Platform 34+, installed via Android Studio → SDK Manager |
| Network | **Needed for the first build.** Gradle downloads its own distribution (~200MB) and the Android Gradle Plugin. Later builds work offline |

You do not need to put `java` on PATH or set `JAVA_HOME`. `scripts/build-apk.mjs`
looks for Android Studio's bundled JDK and for the SDK in its usual locations,
and says exactly what is missing when something is.

It also raises the Gradle wrapper's network timeout from its 10-second default
before the first build. That default is shorter than a 200MB download takes on
an ordinary connection, and when it expires the failure reads like no network
at all. The script patches the generated `android/` project each run, because
anyone re-running `npx cap add android` gets the 10-second default back.

---

## Build the APK

From this folder:

```bash
npm install          # once
npx cap add android  # once — generates android/, which is not committed
npm run apk
```

That does three things: builds the web bundle at the repository root, copies it
into the Android project, and runs `gradle assembleDebug`.

The result is copied out of Gradle's output tree into a folder at the top of
the repository, where someone looking for a file to put on a phone will
actually find it:

```
apk/sakhi-debug.apk
```

Install it:

```bash
adb install -r apk/sakhi-debug.apk
```

Or copy the file to the phone and open it — Android will ask you to allow
installs from that source. The full walkthrough, written for whoever is holding
the phone rather than whoever built it, is in [`apk/INSTALL.md`](../../apk/INSTALL.md).

### After changing the UI

```bash
npm run sync   # rebuild the web bundle and copy it in
npm run apk    # or: npm run open, to run it from Android Studio
```

### Release build

```bash
npm run apk:release
```

This produces `apk/sakhi-release-unsigned.apk`. It is unsigned, and Android
will not install it until you sign it — see
[apksigner](https://developer.android.com/tools/apksigner). Signing keys are
deliberately not handled here: a keystore committed to a repository is a
keystore that is no longer a secret.

---

## First run

The app asks two things, once each.

**1. Which computer.** The packaged app serves its own pages, so unlike the
browser client it cannot work out where the desktop is from the address bar —
`localhost` on a phone is the phone. Type the address shown under the QR code
on the desktop (`Connect phone` in the account menu), e.g. `192.168.1.20`. It is
checked against the machine before it is stored, so a typo fails there rather
than six screens later.

**2. The pairing code.** Six digits from the desktop, or scan the QR.

Both are remembered. Reopening the app goes straight to the dashboard.

---

## Configuration

See `.env.example`. There is normally nothing to set: the desktop address is
discovered at pairing time rather than baked into the build. The one override
exists for a fixed development machine.

---

## Troubleshooting

**"Nothing answered at http://…:3007"**
The desktop is not running, or the phone is on a different network. Start Sakhi
on the computer (`npm run dev`, or launch the app) and check both devices are on
the same wifi. Guest networks on many routers block device-to-device traffic
entirely — that one looks exactly like a wrong address.

**The app opens the desktop dashboard instead of the phone UI**
The build is stale. `npm run sync`, then rebuild.

**Gradle fails on the first build with `UnknownHostException`**
No network. The first build has to download the Gradle distribution and the
Android Gradle Plugin; there is no offline path to a first build.

**Requests fail with a cleartext error**
`capacitor.config.ts` sets `cleartext: true` and `allowMixedContent: true`
because the desktop speaks plain HTTP on a private address. If you changed
either, Android will block every request to it.

**The microphone still does not work**
Grant the permission when Android asks. If it was denied once, Android will not
ask again — Settings → Apps → Sakhi → Permissions.

---

## What is not here yet

Honest list, so nobody goes looking:

- **iOS.** Capacitor supports it and the UI is the same bundle, but no iOS
  project is generated here and it has not been tested.
- **Push notifications.** Desktop notifications are not forwarded yet.
- **Physical-device verification of the system island.** Native overlay and
  cutout positioning compile, but camera placement and vendor background
  behavior still need checking on an Android phone. See `apk/DYNAMIC-ISLAND.md`.
- **Working while the desktop is off.** It cannot, and this is structural
  rather than unfinished: the desktop is what serves the workspace, so there is
  nothing to reach. See `docs/architecture/SAKHI_CROSS_DEVICE_AUDIT.md`.
