// What makes an APK an update of the Lumina already on people's phones: the same app ID, the same signing key and a
// higher version code. If one of them is off, phones refuse it and the only way out is uninstalling, so nothing is
// built or published without this check (build-android.mjs, check-release.mjs).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A new key was made once (1.0.3) because the old one was lost, and every phone was stuck: never make another, and
// never change these two to get a build through.
export const SIGNER = 'a8b78930da8837cc9e9d298514f47b1784087a5bcd6d1661fbdff031f68e47b9';
export const APP_ID = 'app.lumina.anime';

export const androidSdk = () =>
  process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || [path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'Android', 'Sdk'), path.join(os.homedir(), 'Android', 'Sdk')].find((p) => fs.existsSync(p)) || '';

/** Same sum as android/app/build.gradle: always higher for a later version. */
export function versionCode(version) {
  const [a, b, c] = version.split('.').map(Number);
  return a * 10000 + b * 100 + c;
}

/** Throws, in plain words, when phones wouldn't take this APK as an update. */
export function checkApk(file, version) {
  const win = process.platform === 'win32';
  const tools = path.join(androidSdk(), 'build-tools');
  if (!fs.existsSync(tools)) throw new Error('The Android SDK is needed to check the APK. Set ANDROID_HOME.');
  const newest = fs.readdirSync(tools).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop();
  const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', win ? 'java.exe' : 'java') : 'java';
  const certs = execFileSync(java, ['-jar', path.join(tools, newest, 'lib', 'apksigner.jar'), 'verify', '--print-certs', file], { encoding: 'utf8' });
  const signer = /certificate SHA-256 digest: ([0-9a-f]{64})/.exec(certs)?.[1];
  if (signer !== SIGNER) throw new Error(`Signed with the wrong key (${signer}). Phones would refuse this update. Use the owner's "Lumina signing key".`);
  const badging = execFileSync(path.join(tools, newest, win ? 'aapt2.exe' : 'aapt2'), ['dump', 'badging', file], { encoding: 'utf8', maxBuffer: 1 << 26 });
  const [, id, code] = /^package: name='([^']+)' versionCode='(\d+)'/m.exec(badging) ?? [];
  if (id !== APP_ID) throw new Error(`Wrong app ID (${id}): it would install as a separate app instead of updating.`);
  if (Number(code) !== versionCode(version)) throw new Error(`Version code ${code} isn't the one for ${version} (${versionCode(version)}): phones refuse a lower one.`);
}
