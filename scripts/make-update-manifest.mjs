// Writes release/latest.json for the current version: what installed copies read to find an update.
// Usage: node scripts/make-update-manifest.mjs [base-url] [notes-file]
//   base-url   where the files will be hosted (omit for a GitHub release: URLs stay relative to latest.json)
//   notes-file text shown under "What's new" in the update popup (default: release/NOTES.md if it exists)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const v = pkg.version;
const [base = '', notesFile = 'release/NOTES.md'] = process.argv.slice(2);
const files = {
  windows: `Lumina-${v}-setup.exe`,
  'windows-portable': `Lumina-${v}-portable.exe`,
  android: `Lumina-${v}.apk`,
};
const platforms = {};
for (const [k, name] of Object.entries(files)) {
  const p = path.join('release', name);
  if (!fs.existsSync(p)) {
    console.warn(`skipping ${k}: ${p} not found`);
    continue;
  }
  const buf = fs.readFileSync(p);
  platforms[k] = {
    url: base ? new URL(name, base.endsWith('/') ? base : base + '/').toString() : name,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    size: buf.length,
  };
}
const notes = fs.existsSync(notesFile) ? fs.readFileSync(notesFile, 'utf8').trim() : '';
const manifest = { version: v, notes, publishedAt: new Date().toISOString(), platforms };
fs.writeFileSync('release/latest.json', JSON.stringify(manifest, null, 2) + '\n');
console.log(`release/latest.json → ${v} (${Object.keys(platforms).join(', ')})`);
