// Recomputes the sha256 of every extension script listed in sample-repo/index.json.
// Run after editing an extension:  node scripts/update-repo-index.mjs [path/to/index.json]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const file = process.argv[2] ?? 'sample-repo/index.json';
const idx = JSON.parse(fs.readFileSync(file, 'utf8'));
for (const ext of idx.extensions) {
  const code = fs.readFileSync(path.join(path.dirname(file), ext.script), 'utf8');
  ext.sha256 = crypto.createHash('sha256').update(code, 'utf8').digest('hex');
}
fs.writeFileSync(file, JSON.stringify(idx, null, 2) + '\n');
console.log(`Updated ${idx.extensions.length} checksums in ${file}`);
