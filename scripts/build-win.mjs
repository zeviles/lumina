// Builds the Windows installer and portable .exe on Windows, plus release/latest.json for the auto-updater.
//   node scripts/build-win.mjs            → release/Lumina-<version>-setup.exe, -portable.exe, latest.json
//   node scripts/build-win.mjs --publish  → also uploads them as GitHub release v<version> (needs `gh auth login`)
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const version = pkg.version;
const feed = process.env.LUMINA_UPDATE_FEED ?? pkg.lumina?.updateFeed ?? '';
const publish = process.argv.includes('--publish');
const bin = (n) => path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? `${n}.cmd` : n);
const run = (cmd, args, opts = {}) => {
  console.log(`\n› ${path.basename(cmd)} ${args.join(' ')}`);
  // .cmd files need a shell, and the shell needs paths with spaces quoted.
  const shell = cmd.endsWith('.cmd');
  const q = (s) => (shell && /[\s&()]/.test(s) ? `"${s}"` : s);
  execFileSync(q(cmd), shell ? args.map(q) : args, { stdio: 'inherit', shell, ...opts });
};

console.log(`Lumina ${version} · update source: ${feed || '(none)'}`);
run('npm' + (process.platform === 'win32' ? '.cmd' : ''), ['run', 'build']);
fs.rmSync('release/win-unpacked', { recursive: true, force: true });
run(bin('electron-builder'), ['--win', 'dir', '--x64']);

// Never used here: the shader compiler of WebGPU (26 MB), and what only C programs built on Java need.
for (const f of ['dxcompiler.dll', 'dxil.dll', 'resources/jre/lib/jvm.lib']) fs.rmSync(path.join('release/win-unpacked', f), { force: true });

// Windows can't write paths over 260 characters; the install folder uses ~60, so keep files under 160.
const long = [];
const walk = (d, rel = '') => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) walk(path.join(d, e.name), r);
    else if (r.length > 160) long.push(r);
  }
};
walk('release/win-unpacked');
if (long.length) throw new Error(`File paths too long for Windows:\n${long.slice(0, 5).join('\n')}`);

run(bin('resedit'), [
  '--in', 'release/win-unpacked/Lumina.exe', '--out', 'release/win-unpacked/Lumina.exe',
  '--icon', 'IDR_MAINFRAME,build/icon.ico', '--product-name', 'Lumina', '--file-description', 'Lumina',
  '--product-version', `${version}.0`, '--file-version', `${version}.0`, '--company-name', 'Lumina', '--original-filename', 'Lumina.exe',
]);

// makensis from electron-builder's cache (downloaded on the first electron-builder run).
const cache = path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'electron-builder', 'Cache');
const makensis = (fs.existsSync(cache) ? fs.readdirSync(cache) : [])
  .filter((d) => /^nsis(-3|$)/i.test(d) && !/resources/i.test(d))
  .flatMap((d) => fs.readdirSync(path.join(cache, d), { recursive: true }).map((p) => path.join(cache, d, String(p))))
  .find((p) => /[\\/]nsis-3[^\\/]*[\\/]makensis\.exe$/i.test(p));
if (!makensis) throw new Error(`makensis.exe not found under ${cache}`);
run(makensis, ['-V2', `-DVERSION=${version}`, '-DSRC=release\\win-unpacked', '-DSEP=\\', 'installer.nsi']);
run(bin('electron-builder'), ['--win', 'portable', '--x64', '--prepackaged', 'release/win-unpacked']);

// latest.json: what installed copies read to find, verify and install the new version.
const asset = (name) => {
  const file = path.join('release', name);
  const buf = fs.readFileSync(file);
  return { url: name, sha256: createHash('sha256').update(buf).digest('hex'), size: buf.length };
};
const setup = `Lumina-${version}-setup.exe`;
const portable = `Lumina-${version}-portable.exe`;
const notesFile = path.join('release', `notes-${version}.md`);
const notes = fs.existsSync(notesFile) ? fs.readFileSync(notesFile, 'utf8').trim() : `Lumina ${version}`;
// The Android APK (from scripts/build-android.mjs) ships in the same release when it was built for this version.
const apk = `Lumina-${version}.apk`;
const hasApk = fs.existsSync(path.join('release', apk));
const manifest = { version, notes, platforms: { windows: asset(setup), 'windows-portable': asset(portable), ...(hasApk ? { android: asset(apk) } : {}) } };
fs.writeFileSync('release/latest.json', JSON.stringify(manifest, null, 2));
console.log(`\n✓ release/${setup}\n✓ release/${portable}\n✓ release/latest.json`);

if (publish) {
  const repo = feed.replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('Set "lumina.updateFeed" in package.json to owner/repo before publishing.');
  const gh = process.env.GH ?? 'gh';
  const files = [setup, portable, ...(hasApk ? [apk] : []), 'latest.json'].map((f) => path.join('release', f));
  run(gh, ['release', 'create', `v${version}`, ...files, '--repo', repo, '--title', `Lumina ${version}`, '--notes', notes, '--latest']);
  console.log(`\n✓ Published v${version} to https://github.com/${repo}/releases`);
}
