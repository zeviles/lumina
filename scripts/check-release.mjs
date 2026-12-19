// Release check: makes sure an update can actually reach people before and after publishing.
//
//   node scripts/check-release.mjs            before publishing: the files in release/ match latest.json
//   node scripts/check-release.mjs --online   after publishing: GitHub serves this version the way the app reads it
//
// Exits with an error (and says why) when something is off, so a broken update never goes out unnoticed.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { checkApk } from './apk-check.mjs';

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const version = pkg.version;
const online = process.argv.includes('--online');
const repo = 'zeviles/lumina';
const problems = [];
const ok = (msg) => console.log(`  ✓ ${msg}`);
const bad = (msg) => (problems.push(msg), console.log(`  ✗ ${msg}`));

const sha256 = (file) =>
  new Promise((res, rej) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
  });

console.log(`Lumina ${version}: ${online ? 'published release' : 'files in release/'}`);

const manifestPath = path.join('release', 'latest.json');
if (!fs.existsSync(manifestPath)) bad('release/latest.json is missing (run scripts/build-win.mjs)');
const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : null;

const TARGETS = { windows: /-setup\.exe$/, 'windows-portable': /-portable\.exe$/, android: /\.apk$/ };

if (manifest) {
  if (manifest.version !== version) bad(`latest.json says ${manifest.version}, package.json says ${version}`);
  else ok(`latest.json is for ${version}`);
  for (const [target, pat] of Object.entries(TARGETS)) {
    const p = manifest.platforms?.[target];
    if (!p?.url) {
      bad(`latest.json has no ${target} file`);
      continue;
    }
    if (!pat.test(p.url) || !p.url.includes(version)) bad(`${target}: ${p.url} doesn't look like the ${version} file`);
    if (!/^[0-9a-f]{64}$/.test(p.sha256 ?? '')) bad(`${target}: no valid sha256`);
    if (!online) {
      const file = path.join('release', p.url);
      if (!fs.existsSync(file)) {
        bad(`${target}: ${file} is missing`);
        continue;
      }
      const size = fs.statSync(file).size;
      if (p.size && size !== p.size) bad(`${target}: size ${size} ≠ ${p.size} in latest.json`);
      const sum = await sha256(file);
      if (sum !== p.sha256) bad(`${target}: checksum doesn't match latest.json (the app would refuse this update)`);
      else ok(`${target}: ${p.url} (${(size / 1048576).toFixed(1)} MB) matches`);
      if (target === 'android') {
        try {
          checkApk(file, version);
          ok('android: same key and app ID as on phones, so it installs as an update');
        } catch (e) {
          bad(`android: ${e.message}`);
        }
      }
    }
  }
}

if (!online) {
  const notes = path.join('release', `notes-${version}.md`);
  if (!fs.existsSync(notes)) bad(`${notes} is missing`);
  else ok('release notes written');
}

if (online) {
  const get = async (url, json = true) => {
    const r = await fetch(url, { headers: { 'User-Agent': 'lumina-release-check', Accept: 'application/vnd.github+json' }, redirect: 'follow' });
    return { status: r.status, body: json ? await r.json().catch(() => null) : null };
  };
  // 1) What the app reads first: GitHub's API.
  const api = await get(`https://api.github.com/repos/${repo}/releases/latest`);
  if (api.status === 403 || api.status === 429) console.log('  · GitHub API rate-limited here: checking the download link only (the app does the same)');
  else if (api.body?.tag_name !== `v${version}`) bad(`GitHub's latest release is ${api.body?.tag_name ?? api.status}, not v${version} (is it marked Latest?)`);
  else {
    ok(`GitHub's latest release is v${version}`);
    for (const [target, pat] of Object.entries(TARGETS)) {
      const a = api.body.assets?.find((x) => pat.test(x.name));
      if (!a) bad(`release has no ${target} file`);
      else if (a.digest && manifest?.platforms?.[target]?.sha256 && a.digest !== `sha256:${manifest.platforms[target].sha256}`) bad(`${target}: GitHub's checksum differs from latest.json`);
      else ok(`${target}: ${a.name} uploaded${a.digest ? ', checksum matches' : ''}`);
    }
  }
  // 2) The fallback the app uses when the API says no: latest.json through the download link.
  const dl = await get(`https://github.com/${repo}/releases/latest/download/latest.json`);
  if (dl.body?.version !== version) bad(`releases/latest/download/latest.json gives ${dl.body?.version ?? dl.status}, not ${version}`);
  else ok('latest.json download link gives this version');
  // 2b) The relay list every copy reads for device sync and parties.
  const rl = await get(`https://raw.githubusercontent.com/${repo}/main/relays.json`);
  const relays = (rl.body?.relays ?? []).filter((u) => typeof u === 'string' && u.startsWith('wss://'));
  if (!relays.length) bad('relays.json on GitHub is missing or has no wss:// relays (sync would fall back to the built-in list)');
  else ok(`relays.json lists ${relays.length} relays`);
  // 3) Every file the app would download answers.
  for (const target of Object.keys(TARGETS)) {
    const u = manifest?.platforms?.[target]?.url;
    if (!u) continue;
    const r = await fetch(`https://github.com/${repo}/releases/download/v${version}/${u}`, { method: 'HEAD', redirect: 'follow' });
    if (r.status !== 200) bad(`${u} answers ${r.status}`);
    else ok(`${u} downloads`);
  }
}

if (problems.length) {
  console.log(`\n${problems.length} problem${problems.length > 1 ? 's' : ''}: fix before ${online ? 'telling anyone' : 'publishing'}.`);
  process.exit(1);
}
console.log('\nAll good.');
