#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, copyFileSync, readdirSync, statSync,
  readFileSync, writeFileSync, rmSync,
} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import './prepare-native.mjs';

/**
 * Builds the Android APK and puts it somewhere a person can find it.
 *
 * Gradle needs a JDK and an Android SDK, and on a machine with Android Studio
 * installed both are present but neither is on PATH. Every "just run gradlew"
 * instruction then fails with a message about JAVA_HOME that sends people off
 * installing a second JDK they did not need.
 *
 * So this looks for what is already on the machine, says exactly what is
 * missing when something is, and otherwise gets out of the way.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const androidDir = path.join(root, 'android');
const release = process.argv.includes('--release');

/* ─── FINDING THE TOOLCHAIN ───────────────────────────────────────── */

function findJdk() {
  if (process.env.JAVA_HOME && existsSync(path.join(process.env.JAVA_HOME, 'bin'))) {
    return process.env.JAVA_HOME;
  }
  /* Android Studio ships a JDK (the JetBrains Runtime) and Gradle is happy
     with it. Using the one that is already there beats asking for another. */
  const candidates = [
    'C:/Program Files/Android/Android Studio/jbr',
    path.join(os.homedir(), 'AppData/Local/Programs/Android Studio/jbr'),
    '/Applications/Android Studio.app/Contents/jbr/Contents/Home',
    path.join(os.homedir(), '.jdks'),
    '/usr/lib/jvm/default-java',
  ];
  for (const c of candidates) {
    if (existsSync(path.join(c, 'bin'))) return c;
    /* ~/.jdks holds versioned subdirectories rather than a JDK itself. */
    if (existsSync(c)) {
      for (const entry of readdirSync(c)) {
        const nested = path.join(c, entry);
        if (existsSync(path.join(nested, 'bin', 'java')) || existsSync(path.join(nested, 'bin', 'java.exe'))) {
          return nested;
        }
      }
    }
  }
  return null;
}

function findSdk() {
  for (const v of [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT]) {
    if (v && existsSync(v)) return v;
  }
  const candidates = [
    path.join(os.homedir(), 'AppData/Local/Android/Sdk'),
    path.join(os.homedir(), 'Library/Android/sdk'),
    path.join(os.homedir(), 'Android/Sdk'),
  ];
  return candidates.find((c) => existsSync(c)) ?? null;
}

function die(message) {
  console.error(`\n  ${message}\n`);
  process.exit(1);
}

if (!existsSync(androidDir)) {
  die(
    'There is no android/ project yet. Run this first:\n\n' +
    '    npx cap add android\n\n' +
    '  It is generated, not committed — see .gitignore.'
  );
}

const jdk = findJdk();
if (!jdk) {
  die(
    'No JDK found.\n\n' +
    '  Install Android Studio (which bundles one), or a JDK 17+, then either put\n' +
    '  java on PATH or set JAVA_HOME.'
  );
}

const sdk = findSdk();
if (!sdk) {
  die(
    'No Android SDK found.\n\n' +
    '  Install it through Android Studio → SDK Manager, or set ANDROID_HOME.'
  );
}

console.log(`  JDK  ${jdk}`);
console.log(`  SDK  ${sdk}`);

/* ─── THE WRAPPER'S DOWNLOAD TIMEOUT ──────────────────────────────── */

/**
 * Raises the Gradle wrapper's network timeout before the first build.
 *
 * The wrapper defaults to a 10-second READ timeout, and the distribution it
 * fetches is around 200MB. On a connection that is working but not fast, the
 * download dies partway with `SocketTimeoutException: Read timed out` — which
 * reads like no network at all, and leaves a `.part` file behind that makes
 * every retry start over.
 *
 * Applied here rather than by hand because `android/` is generated: anyone who
 * re-runs `npx cap add android` gets the 10-second default back, and would hit
 * the same wall with no memory of why.
 *
 * `networkTimeout` is understood by Gradle 8.2 wrappers and later. On anything
 * older the line is ignored rather than fatal, so writing it unconditionally
 * is safe.
 *
 * The generated file already CONTAINS the line, set to 10000 — so this has to
 * replace the value, not skip when the key is present. Skipping was the first
 * attempt and it silently did nothing.
 */
const WANTED_TIMEOUT = 300_000;

function relaxWrapperTimeout() {
  const props = path.join(androidDir, 'gradle/wrapper/gradle-wrapper.properties');
  if (!existsSync(props)) return;

  const current = readFileSync(props, 'utf8');
  const existing = /^networkTimeout=(\d+)\s*$/m.exec(current);

  if (existing && Number(existing[1]) >= WANTED_TIMEOUT) return;

  const next = existing
    ? current.replace(/^networkTimeout=\d+\s*$/m, `networkTimeout=${WANTED_TIMEOUT}`)
    : `${current.trimEnd()}\nnetworkTimeout=${WANTED_TIMEOUT}\n`;

  writeFileSync(props, next, 'utf8');
  console.log(
    `  wrapper network timeout ${existing ? `raised from ${existing[1]}ms` : 'set'} ` +
    `to ${WANTED_TIMEOUT / 1000}s (the first build downloads ~200MB)`
  );
}

relaxWrapperTimeout();

/* A distribution left half-downloaded by an earlier timeout is never resumed —
   the wrapper re-fetches from zero but the stale lock and part file can make
   it fail outright. Clearing them costs nothing when they are absent. */
function clearPartialDistributions() {
  const dists = path.join(os.homedir(), '.gradle/wrapper/dists');
  if (!existsSync(dists)) return;

  for (const version of readdirSync(dists)) {
    const versionDir = path.join(dists, version);
    if (!statSync(versionDir).isDirectory()) continue;

    for (const hash of readdirSync(versionDir)) {
      const dir = path.join(versionDir, hash);
      if (!statSync(dir).isDirectory()) continue;

      const files = readdirSync(dir);
      const finished = files.some((f) => f.endsWith('.ok'));
      const partial = files.some((f) => f.endsWith('.part') || f.endsWith('.lck'));
      if (!finished && partial) {
        for (const f of files) rmSync(path.join(dir, f), { force: true });
        console.log(`  cleared a half-downloaded ${version}`);
      }
    }
  }
}

clearPartialDistributions();

/* ─── BUILD ───────────────────────────────────────────────────────── */

/* Absolute, not `gradlew.bat`. cmd.exe resolves a bare name against PATH
   rather than the working directory, so the relative form fails with "not
   recognized" even standing in the folder that contains it. */
const gradlew = path.join(androidDir, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
const task = release ? 'assembleRelease' : 'assembleDebug';

console.log(`\n  gradle ${task}…\n`);

const result = spawnSync(gradlew, [task], {
  cwd: androidDir,
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, JAVA_HOME: jdk, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk },
});

if (result.status !== 0) {
  die(`Gradle failed with exit code ${result.status}. The output above says why.`);
}

/* ─── DELIVERY ────────────────────────────────────────────────────── */

const built = path.join(
  androidDir,
  'app/build/outputs/apk',
  release ? 'release' : 'debug',
  release ? 'app-release-unsigned.apk' : 'app-debug.apk'
);

if (!existsSync(built)) {
  die(`Gradle reported success but ${built} is not there.`);
}

/* Copied out of the Gradle output tree — which is deep, generated, and wiped
   by `clean` — into one folder at the top of the repository.

   `apk/` rather than somewhere under apps/mobile/ because of who opens it: the
   person installing this is looking for a file to put on a phone, not reading
   a build tree. A path four directories down called `outputs/apk/debug` is
   where a file goes to be lost. */
const outDir = path.resolve(root, '../../apk');
mkdirSync(outDir, { recursive: true });
const final = path.join(outDir, release ? 'sakhi-release-unsigned.apk' : 'sakhi-debug.apk');
copyFileSync(built, final);

const sizeMb = (statSync(final).size / 1024 ** 2).toFixed(1);
console.log(`\n  APK  ${final}  (${sizeMb} MB)\n`);

if (release) {
  console.log('  This one is UNSIGNED. Android will refuse to install it until you');
  console.log('  sign it: https://developer.android.com/tools/apksigner\n');
} else {
  console.log('  Install it with:  adb install -r "' + final + '"');
  console.log('  Or copy it to the phone and open it there.');
  console.log('  See apk/INSTALL.md for the full walkthrough.\n');
}
