import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const mobile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(mobile, 'native');
const main = path.join(mobile, 'android/app/src/main');
if (!existsSync(main)) throw new Error('Generate the Android project with npx cap add android first.');
const java = path.join(main, 'java/com/sakhi/mobile');
mkdirSync(java, { recursive: true });
for (const name of readdirSync(source)) {
  if (name.endsWith('.java')) copyFileSync(path.join(source, name), path.join(java, name));
}
copyFileSync(path.join(source, 'AndroidManifest.xml'), path.join(main, 'AndroidManifest.xml'));
const writeResource = (name, content) => {
  const target = path.join(main, 'res', name); mkdirSync(path.dirname(target), { recursive: true }); writeFileSync(target, content);
};
// Plain HTTP is allowed to any address. It used to be allowed only to the
// addresses this computer had at the moment the APK was built — and Android
// has no way to say "any private address" — so the app stopped reaching the
// desktop every time its wifi address changed (a new network, a new DHCP
// lease) until the APK was rebuilt. What goes over that HTTP is the secure
// channel's ciphertext: the app's own fetch refuses anything else
// (src/connect/secure/channel.ts, installSecureFetch).
const addresses = Object.values(os.networkInterfaces()).flat().filter(entry => entry && entry.family === 'IPv4' && !entry.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(entry.address)).map(entry => entry.address);
const domains = [...new Set(['localhost', '127.0.0.1', ...addresses])].map(address => `<domain includeSubdomains="false">${address}</domain>`).join('');
void domains;
writeResource('xml/sakhi_network_security.xml', `<network-security-config><base-config cleartextTrafficPermitted="true"/></network-security-config>`);
console.log('This APK reaches the desktop at any address (current:', addresses.join(', ') || 'none', ')');
copyFileSync(path.join(source, 'sakhi_notification.xml'), path.join(main, 'res/drawable/sakhi_notification.xml'));
// Reuse Sakhi's actual logo and tint its alpha silhouette; no substitute artwork.
copyFileSync(path.resolve(mobile, '../../src/logo.png'), path.join(main, 'res/drawable/sakhi_logo.png'));
writeResource('drawable/sakhi_launcher_foreground.xml', `<inset xmlns:android="http://schemas.android.com/apk/res/android" android:inset="20%"><bitmap android:src="@drawable/sakhi_logo" android:gravity="fill" android:tint="#000000" /></inset>`);
writeResource('values/ic_launcher_background.xml', '<resources><color name="ic_launcher_background">#FFFFFF</color></resources>');
for (const name of ['ic_launcher', 'ic_launcher_round']) {
  writeResource(`mipmap-anydpi-v26/${name}.xml`, `<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android"><background android:drawable="@color/ic_launcher_background"/><foreground android:drawable="@drawable/sakhi_launcher_foreground"/></adaptive-icon>`);
  writeResource(`mipmap-anydpi/${name}.xml`, `<layer-list xmlns:android="http://schemas.android.com/apk/res/android"><item><shape><solid android:color="#FFFFFF"/></shape></item><item android:left="10dp" android:top="10dp" android:right="10dp" android:bottom="10dp"><bitmap android:src="@drawable/sakhi_logo" android:gravity="fill" android:tint="#000000"/></item></layer-list>`);
}
const gradle = path.join(mobile, 'android/app/build.gradle');
writeFileSync(gradle, readFileSync(gradle, 'utf8').replace(/versionCode \d+/, 'versionCode 6').replace(/versionName "[^"]+"/, 'versionName "1.6"'));
console.log('Native session, system island, and Sakhi launcher resources prepared.');
