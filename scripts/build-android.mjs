// Builds the signed Android APK into release/Lumina-<version>.apk.
//   node scripts/build-android.mjs
// Needs the Android SDK (ANDROID_HOME, or %LOCALAPPDATA%\Android\Sdk) and android/keystore.properties
// (the release signing key — every APK must be signed with the same key, or it can't update over the last one).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'Android', 'Sdk');
if (!fs.existsSync(sdk)) throw new Error(`Android SDK not found at ${sdk}. Set ANDROID_HOME.`);
// The one key and app ID installed copies accept as an update. A new key was made once (1.0.3) because the old one
// was lost, and every phone was stuck: never make another, and never change these two to get a build through.
const SIGNER = 'a8b78930da8837cc9e9d298514f47b1784087a5bcd6d1661fbdff031f68e47b9';
const APP_ID = 'app.lumina.anime';
if (!fs.existsSync('android/keystore.properties'))
  throw new Error('android/keystore.properties is missing. Ask the owner for their "Lumina signing key" folder and copy its two files into android/. Do NOT make a new key: phones would refuse every update.');
const env = { ...process.env, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk };
const win = process.platform === 'win32';
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', env, shell: win, ...opts });

fs.writeFileSync('android/local.properties', `sdk.dir=${sdk.replace(/\\/g, '/')}\n`);
// Same as `npm run build:android`, without relying on a Unix shell.
run('npm', ['run', 'build']);
fs.rmSync('dist/sample-repo', { recursive: true, force: true });
fs.cpSync('sample-repo', 'dist/sample-repo', { recursive: true });
// `cap sync` (Capacitor CLI 8 needs Node 24+). With an older Node, do its copy step here: the Gradle wiring
// (capacitor.settings.gradle / capacitor.build.gradle) is already generated and only changes when plugins do.
if (Number(process.versions.node.split('.')[0]) >= 24) {
  run('npx', ['cap', 'sync', 'android']);
} else {
  const assets = 'android/app/src/main/assets';
  fs.rmSync(path.join(assets, 'public'), { recursive: true, force: true });
  fs.mkdirSync(assets, { recursive: true });
  fs.cpSync('dist', path.join(assets, 'public'), { recursive: true });
  // capacitor.config.ts → JSON (it only holds plain values).
  const src = fs.readFileSync('capacitor.config.ts', 'utf8');
  const obj = src.slice(src.indexOf('{', src.indexOf('const config')), src.lastIndexOf('};') + 1);
  const config = new Function(`return (${obj.replace(/\/\/.*$/gm, '')});`)();
  fs.writeFileSync(path.join(assets, 'capacitor.config.json'), JSON.stringify(config, null, 2));
  const plugins = [];
  for (const dir of fs.readdirSync('node_modules/@capacitor')) {
    const java = path.join('node_modules/@capacitor', dir, 'android/src/main/java');
    if (!fs.existsSync(java)) continue;
    for (const f of fs.readdirSync(java, { recursive: true }).map(String).filter((f) => f.endsWith('.java'))) {
      const code = fs.readFileSync(path.join(java, f), 'utf8');
      const cls = /@CapacitorPlugin[\s\S]*?class\s+(\w+)\s+extends\s+Plugin/.exec(code)?.[1];
      const pkg = /^package\s+([\w.]+);/m.exec(code)?.[1];
      if (cls && pkg) plugins.push({ pkg: `@capacitor/${dir}`, classpath: `${pkg}.${cls}` });
    }
  }
  fs.writeFileSync(path.join(assets, 'capacitor.plugins.json'), JSON.stringify(plugins, null, 2));
  console.log(`copied web app and config into ${assets} (plugins: ${plugins.map((p) => p.pkg).join(', ')})`);
}
run(win ? `"${path.resolve('android', 'gradlew.bat')}"` : './gradlew', ['assembleRelease', '--no-daemon'], { cwd: 'android' });

const out = 'android/app/build/outputs/apk/release/app-release.apk';
if (!fs.existsSync(out)) throw new Error(`Gradle finished but ${out} is missing.`);
// Checked before it can be released: the right key, the right app ID.
const tools = path.join(sdk, 'build-tools');
const newest = fs.readdirSync(tools).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop();
const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', win ? 'java.exe' : 'java') : 'java';
const certs = execFileSync(java, ['-jar', path.join(tools, newest, 'lib', 'apksigner.jar'), 'verify', '--print-certs', out], { encoding: 'utf8' });
const signer = /certificate SHA-256 digest: ([0-9a-f]{64})/.exec(certs)?.[1];
if (signer !== SIGNER) throw new Error(`Signed with the wrong key (${signer}). Phones would refuse this update. Use the owner's "Lumina signing key".`);
const badging = execFileSync(path.join(tools, newest, win ? 'aapt2.exe' : 'aapt2'), ['dump', 'badging', out], { encoding: 'utf8', maxBuffer: 1 << 26 });
const id = /^package: name='([^']+)'/m.exec(badging)?.[1];
if (id !== APP_ID) throw new Error(`Wrong app ID (${id}): it would install as a separate app instead of updating.`);
console.log('signing key and app ID are right');
fs.mkdirSync('release', { recursive: true });
const dest = path.join('release', `Lumina-${version}.apk`);
fs.copyFileSync(out, dest);
console.log(`\n✓ ${dest} (${(fs.statSync(dest).size / 1e6).toFixed(1)} MB)`);
