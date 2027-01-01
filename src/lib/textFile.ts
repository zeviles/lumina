// A text file's bytes as text. Most are UTF-8; older subtitle files are in whatever their country used, and read as
// UTF-8 they are nothing but "�����". Which one it is shows in the letters that come out.

const strict = (bytes: Uint8Array, name: string): string | null => {
  try {
    return new TextDecoder(name, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
};
/** How much of what isn't plain ASCII looks like a language written that way, 0 to 1. */
const FITS: [string, (t: string) => number][] = [
  ['shift_jis', (t) => share(t, /[\u3040-\u30ff]/g) * 1.6],
  ['euc-jp', (t) => share(t, /[\u3040-\u30ff]/g) * 1.6],
  ['euc-kr', (t) => share(t, /[\uac00-\ud7a3]/g)],
  ['gb18030', (t) => Math.min(0.95, share(t, /[的了是我你不在他们有这个人好吗来说就去没会么要对]/g) * 4)],
  ['big5', (t) => Math.min(0.95, share(t, /[的了是我你不在他們有這個人好嗎來說就去沒會麼要對]/g) * 4)],
  ['windows-1251', (t) => share(t, /[А-Яа-яЁё][а-яё]{2,}/g) * 0.9],
  ['windows-1256', (t) => share(t, /[\u0621-\u064a]{2,}/g) * 0.9],
  ['windows-1255', (t) => share(t, /[\u05d0-\u05ea]{2,}/g) * 0.9],
  ['windows-874', (t) => share(t, /[\u0e01-\u0e5b]{3,}/g) * 0.9],
  ['windows-1253', (t) => share(t, /[Α-ωάέήίόύώς]{3,}/g) * 0.88],
];
function share(t: string, of: RegExp): number {
  const odd = t.match(/[^\x00-\x7f]/g)?.length ?? 0;
  return odd ? (t.match(of)?.reduce((n, m) => n + m.length, 0) ?? 0) / odd : 0;
}

/** `said`: what the server or the page says it is. */
export function decodeText(buf: ArrayBuffer | Uint8Array, said?: string | null): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  const plain = strict(bytes, 'utf-8');
  if (plain !== null) return plain;
  const named = /charset=["']?([\w-]+)/i.exec(said ?? '')?.[1];
  if (named && !/utf-?8|8859-1/i.test(named)) {
    const t = strict(bytes, named);
    if (t !== null) return t;
  }
  let best: { t: string; fit: number } | null = null;
  for (const [name, fit] of FITS) {
    const t = strict(bytes, name);
    if (t === null) continue;
    const f = fit(t);
    if (f > (best?.fit ?? 0.35)) best = { t, fit: f };
  }
  if (best) return best.t;
  // One broken letter in a long UTF-8 file, or a western one.
  const loose = new TextDecoder().decode(bytes);
  const broken = loose.match(/\ufffd/g)?.length ?? 0;
  const odd = loose.match(/[^\x00-\x7f]/g)?.length ?? 0;
  return broken * 4 < odd ? loose : new TextDecoder('windows-1252').decode(bytes);
}
