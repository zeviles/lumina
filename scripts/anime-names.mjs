// Makes public/names/anime.txt: which AniList number a title has, so that text read in a video can be checked without
// asking AniList about every line (lib/videoTitles.ts). From the anime-offline-database by manami-project (ODbL 1.0 +
// DbCL 1.0; its last release is 2026-27). Newer shows come from Lumina's own title index and from AniList.
//   node scripts/anime-names.mjs <anime-offline-database.jsonl.zst>
import fs from 'node:fs';
import zlib from 'node:zlib';

const text = zlib.zstdDecompressSync(fs.readFileSync(process.argv[2]), { maxOutputLength: 3e8 }).toString();
const squash = (t) => t.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const out = [];
for (const l of text.split('\n')) {
  if (!l) continue;
  const x = JSON.parse(l);
  const id = x.sources?.map((s) => s.match(/^https:\/\/anilist\.co\/anime\/(\d+)$/)?.[1]).find(Boolean);
  // Listed on several sites: what nobody has heard of only makes for wrong answers.
  if (!id || x.sources.length < 5 || !/^(TV|MOVIE|ONA|OVA)$/.test(x.type) || x.tags?.includes('hentai')) continue;
  // (They come in alphabetical order: a low limit here loses the English names, "The …".)
  const names = new Map();
  for (const n of [x.title, ...(x.synonyms ?? [])]) {
    if (!/^[\x20-\u024f\u2010-\u2027★☆♪♥×△]+$/.test(n) || n.includes('|') || n.split(/\s+/).length > 14) continue;
    const k = squash(n);
    if (k.length >= 5 && !names.has(k)) names.set(k, n.trim());
  }
  if (names.size) out.push(`${id}|${[...names.values()].slice(0, 40).join('|')}`);
}
fs.mkdirSync(new URL('../public/names/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('../public/names/anime.txt', import.meta.url), out.join('\n'));
fs.writeFileSync(new URL('../public/licenses/anime-names.txt', import.meta.url), 'names/anime.txt is made from the anime-offline-database (release 2026-27) by manami-project,\nhttps://github.com/manami-project/anime-offline-database, with scripts/anime-names.mjs.\n\nThe database is made available under the Open Database License: https://opendatacommons.org/licenses/odbl/1-0/\nIts contents are licensed under the Database Contents License: https://opendatacommons.org/licenses/dbcl/1-0/\nThis list may be used and shared under the same terms.\n');
console.log(out.length, 'shows');
