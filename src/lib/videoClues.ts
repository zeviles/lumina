// What a shared video says about itself besides its caption: the comments and their replies, what is spoken in it (TikTok
// writes that down itself), and pictures from it. Only what the site shows anyone without a login, asked for as Lumina.
import { siteOf } from './videoTitles';

export interface Comment {
  text: string;
  /** Who wrote it: ten comments by one person are one opinion. */
  by: string;
  likes: number;
  /** Written by whoever made the video. */
  maker: boolean;
  /** A reply to someone asking what this is. */
  answer: boolean;
}
export interface Frame {
  canvas: HTMLCanvasElement;
  /** Seconds into the video, when known. */
  at?: number;
  /** Its bright lettering, from the full-size picture. */
  ink?: Uint8Array[];
}

const ASKS = /\b(?:what|which|whats|wats|wut)\b.{0,30}\b(?:anime|manga|manhwa|show|series|title|name|called|this|from)\b|\b(?:anime|manga|show|it'?s?|the) name\b|\bname\b.{0,12}(?:\?|pl(?:ea)?[sz]e?|pls)|^\W*name\W*$|\bsauce\b|\bsource\b|\banime\s*\?|\btitle\s*\?/i;
export const asksName = (t: string) => ASKS.test(t);

/** Text (or, with bytes, base64) from one of the video sites. */
const get = (url: string, o?: { json?: string; bytes?: boolean }) => window.lumina.videoGet(url, o);

// ───────────── Comments ─────────────
async function tiktokComments(id: string): Promise<Comment[]> {
  interface Raw {
    cid: string;
    text?: string;
    digg_count?: number;
    reply_comment_total?: number;
    user?: { uid?: string; unique_id?: string };
    label_list?: { text?: string }[];
  }
  const ask = async (path: string): Promise<Raw[]> => JSON.parse(await get(`https://www.tiktok.com/api/comment/list/${path}&aid=1988&cursor=0`)).comments ?? [];
  const turn = (c: Raw, answer: boolean): Comment => ({
    text: c.text ?? '',
    by: c.user?.uid ?? c.user?.unique_id ?? c.cid,
    likes: c.digg_count ?? 0,
    maker: !!c.label_list?.some((l) => /^creator$/i.test(l.text ?? '')),
    answer,
  });
  const top = await ask(`?aweme_id=${id}&count=50`);
  const asked = top.filter((c) => c.reply_comment_total && asksName(c.text ?? '')).slice(0, 5);
  const replies = await Promise.all(asked.map((c) => ask(`reply/?item_id=${id}&comment_id=${c.cid}&count=20`).catch(() => [])));
  return [...top.map((c) => turn(c, false)), ...replies.flat().map((c) => turn(c, true))];
}

async function youtubeComments(html: string): Promise<Comment[]> {
  const version = html.match(/"INNERTUBE_CLIENT_VERSION":"([\d.]+)"/)?.[1];
  if (!version) return [];
  const next = async (token: string) => JSON.parse(await get('https://www.youtube.com/youtubei/v1/next?prettyPrint=false', { json: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: version, hl: 'en' } }, continuation: token }) }));
  const read = (j: any): Map<string, Comment> =>
    new Map(
      (j.frameworkUpdates?.entityBatchUpdate?.mutations ?? []).flatMap((m: any) => {
        const c = m.payload?.commentEntityPayload;
        const text = c?.properties?.content?.content;
        const n = String(c?.toolbar?.likeCountNotliked ?? '').trim();
        const likes = (parseFloat(n) || 0) * (/k$/i.test(n) ? 1000 : /m$/i.test(n) ? 1e6 : 1);
        return text ? [[c.key, { text, by: c.author?.channelId ?? c.key, likes, maker: !!c.author?.isCreator, answer: false }]] : [];
      }),
    );
  const tokens = [...new Set([...html.matchAll(/"continuationCommand":\{"token":"([^"]+)","request":"CONTINUATION_REQUEST_TYPE_WATCH_NEXT"/g)].map((m) => m[1]))];
  for (const token of tokens.slice(0, 3)) {
    const page = await next(token);
    const top = read(page);
    if (!top.size) continue;
    const threads = (page.onResponseReceivedEndpoints ?? []).flatMap((x: any) => (x.reloadContinuationItemsCommand ?? x.appendContinuationItemsAction)?.continuationItems ?? []).map((x: any) => x.commentThreadRenderer).filter(Boolean);
    const asked = threads.filter((t: any) => t.replies && asksName(top.get(t.commentViewModel?.commentViewModel?.commentKey)?.text ?? '')).slice(0, 5);
    const replies = await Promise.all(
      asked.map(async (t: any) => {
        const more = JSON.stringify(t.replies).match(/"token":"([^"]+)"/)?.[1];
        return more ? [...read(await next(more)).values()].map((c) => ({ ...c, answer: true })) : [];
      }).map((p: Promise<Comment[]>) => p.catch(() => [])),
    );
    return [...top.values(), ...replies.flat()];
  }
  return [];
}

// ───────────── The page's own data ─────────────
interface TikTokVideo {
  id: string;
  video?: { cover?: string; originCover?: string; dynamicCover?: string; subtitleInfos?: { LanguageCodeName?: string; Url?: string }[] };
}
export function tiktokItem(html: string): (TikTokVideo & { desc?: string }) | null {
  try {
    return JSON.parse(html.match(/<script[^>]*id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/)?.[1] ?? '').__DEFAULT_SCOPE__['webapp.video-detail'].itemInfo.itemStruct;
  } catch {
    return null;
  }
}

export async function readComments(link: string, html: string): Promise<Comment[]> {
  const site = siteOf(link);
  const id = site === 'TikTok' ? tiktokItem(html)?.id : undefined;
  return site === 'YouTube' ? youtubeComments(html) : id ? tiktokComments(id) : [];
}

/** What is said in the video, as the site wrote it down; '' when it didn't. */
export async function readSpoken(link: string, html: string): Promise<string> {
  if (siteOf(link) !== 'TikTok') return '';
  const subs = tiktokItem(html)?.video?.subtitleInfos ?? [];
  const url = (subs.find((s) => /^eng/i.test(s.LanguageCodeName ?? '')) ?? subs[0])?.Url;
  if (!url) return '';
  return (await get(url)).replace(/^WEBVTT.*$/m, '').replace(/^.*-->.*$/gm, '').replace(/\s*\n\s*/g, ' ').trim();
}

// ───────────── Pictures ─────────────
export const toCanvas = (src: CanvasImageSource, w: number, h: number, sx = 0, sy = 0, sw = w, sh = h): HTMLCanvasElement => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
  return c;
};
const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const load = async (url: string) => new Blob([bytes(await get(url, { bytes: true }))]);
const still = async (b: Blob) => {
  const i = await createImageBitmap(b);
  const c = toCanvas(i, i.width, i.height);
  i.close();
  return c;
};

/** Every second or so of a YouTube video, small: the pictures its player shows when you drag the time bar. */
async function storyboard(html: string, most: number): Promise<Frame[]> {
  const spec = html.match(/"playerStoryboardSpecRenderer":\{"spec":"([^"]+)"/)?.[1];
  const seconds = Number(html.match(/"lengthSeconds":"(\d+)"/)?.[1]) || 0;
  if (!spec) return [];
  const [base, ...levels] = (JSON.parse(`"${spec}"`) as string).split('|');
  const n = levels.length - 1;
  const [w, h, count, cols, rows, , name, sigh] = (levels[n] ?? '').split('#');
  const [W, H, C, X, Y] = [w, h, count, cols, rows].map(Number);
  if (!W || !H || !C || !X || !Y || !sigh) return [];
  const per = X * Y;
  const sheets = Math.ceil(C / per);
  // A long video: some sheets spread over it, not all of them.
  const pick = [...new Set(Array.from({ length: Math.min(sheets, 16) }, (_, i) => Math.floor((i * sheets) / Math.min(sheets, 16))))];
  const got = await Promise.all(
    pick.map(async (s) => {
      const u = base.replace('$L', String(n)).replace('$N', name.replace('$M', String(s))) + `&sigh=${sigh}`;
      const sheet = await still(await load(u)).catch(() => null);
      if (!sheet) return [];
      return Array.from({ length: Math.min(per, C - s * per) }, (_, i): Frame => ({ canvas: toCanvas(sheet, W, H, (i % X) * W, Math.floor(i / X) * H, W, H), at: Math.round(((s * per + i) / C) * seconds) }));
    }),
  );
  const all = got.flat();
  return all.length <= most ? all : Array.from({ length: most }, (_, i) => all[Math.floor((i * all.length) / most)]);
}

/** The pictures of an animated cover. */
async function moving(url: string): Promise<Frame[]> {
  const D = (window as any).ImageDecoder;
  const blob = await load(url);
  if (!D) return [{ canvas: await still(blob) }];
  const d = new D({ data: await blob.arrayBuffer(), type: 'image/webp' });
  await d.tracks.ready;
  const n = d.tracks.selectedTrack?.frameCount ?? 1;
  const out: Frame[] = [];
  for (let i = 0; i < n; i += Math.max(1, Math.floor(n / 8))) {
    const { image } = await d.decode({ frameIndex: i });
    out.push({ canvas: toCanvas(image, image.displayWidth, image.displayHeight) });
    image.close();
  }
  d.close();
  return out;
}

/** Pictures from a video's page: `sharp` ones can be read (text), `all` can be compared with anime scenes. */
export async function pageFrames(link: string, html: string): Promise<{ sharp: Frame[]; all: Frame[] }> {
  const one = async (u?: string): Promise<Frame[]> => (u?.startsWith('https://') ? [{ canvas: await still(await load(u)) }] : []);
  const safe = (p: Promise<Frame[]>) => p.catch((): Frame[] => []);
  if (siteOf(link) === 'YouTube') {
    const id = html.match(/"videoDetails":\{"videoId":"([\w-]{6,20})"/)?.[1];
    const [a, b, c, board] = await Promise.all([...['hq1', 'hq2', 'hq3'].map((n) => safe(one(id && `https://i.ytimg.com/vi/${id}/${n}.jpg`))), safe(storyboard(html, 140))]);
    const sharp = [...a, ...b, ...c];
    return { sharp, all: board.length ? board : sharp };
  }
  if (siteOf(link) === 'Instagram') {
    const pic = await safe(one(new DOMParser().parseFromString(html, 'text/html').querySelector('meta[property="og:image"]')?.getAttribute('content') ?? undefined));
    return { sharp: pic, all: pic };
  }
  const v = tiktokItem(html)?.video;
  const [a, b, c] = await Promise.all([safe(one(v?.originCover)), safe(one(v?.cover)), v?.dynamicCover ? safe(moving(v.dynamicCover)) : []]);
  return { sharp: [...a, ...b], all: [...a, ...b, ...c] };
}

/** The page Instagram gives other websites to show a post, without a login: it has the video itself. */
export const instagramEmbed = (link: string, html: string): string | null => {
  const page = new DOMParser().parseFromString(html, 'text/html').querySelector('meta[property="og:url"]')?.getAttribute('content') ?? '';
  const m = `${page} ${link}`.match(/instagram\.com\/(?:[\w.]+\/)?(reel|reels|p|tv)\/([\w-]{5,30})/);
  return m ? `https://www.instagram.com/${m[1] === 'p' ? 'p' : 'reel'}/${m[2]}/embed/captioned/` : null;
};
export const embedVideo = (html: string): string | null => {
  const u = html.match(/video_url\\?":\\?"(.*?)\\?"/)?.[1]?.replace(/\\+u0026/g, '&').replace(/\\/g, '');
  return u && /^https:\/\/[\w.-]+\.(?:cdninstagram\.com|fbcdn\.net)\//.test(u) ? u : null;
};

/** Pictures from a video file on this device. Nothing of it is sent anywhere by this. */
export async function fileFrames(url: string, onStep: (n: number, of: number) => void, stopped: () => boolean, out: Frame[] = []): Promise<Frame[]> {
  const first = await openVideo(url);
  const total = Number.isFinite(first.duration) ? first.duration : 60;
  // A title often stays for a second or two only, and moves while it comes in: two looks a second.
  const n = Math.min(window.lumina.takeShare ? 110 : 150, Math.max(6, Math.floor(total * 2)));
  // Every fourth moment first, then those between: if time runs out, all of the video has been looked at.
  const order = [0, 2, 1, 3].flatMap((o) => Array.from({ length: n }, (_, i) => i).filter((i) => i % 4 === o));
  let next = 0;
  const go = async (v: HTMLVideoElement) => {
    const scale = Math.min(1, 720 / Math.max(v.videoWidth, v.videoHeight));
    // The lettering is taken from the full picture: small titles can't be read from the small one.
    const sharp = Math.min(1, 720 / Math.min(v.videoWidth, v.videoHeight));
    while (next < n && !stopped()) {
      const i = order[next++];
      onStep(next, n);
      const at = ((i + 0.5) * total) / n;
      const there = happens(v, 'seeked', 8000);
      v.currentTime = at;
      if (!(await there.then(() => true, () => false))) continue;
      const of = (k: number) => toCanvas(v, Math.round(v.videoWidth * k), Math.round(v.videoHeight * k), 0, 0, v.videoWidth, v.videoHeight);
      out.push({ canvas: of(scale), at: Math.round(at), ink: brightText(of(sharp)) });
    }
    v.removeAttribute('src');
    v.load();
  };
  // A second player halves the time; a device that can't have two goes on with one.
  await Promise.all([go(first), n > 12 ? openVideo(url).then(go, () => {}) : undefined]);
  return out.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
}
const happens = (v: HTMLVideoElement, ev: string, ms: number) =>
  new Promise<void>((ok, no) => {
    const t = setTimeout(() => no(new Error("This video can't be opened.")), ms);
    v.addEventListener(ev, () => (clearTimeout(t), ok()), { once: true });
    v.addEventListener('error', () => (clearTimeout(t), no(new Error("This video can't be opened."))), { once: true });
  });
async function openVideo(url: string): Promise<HTMLVideoElement> {
  const v = document.createElement('video');
  // Without this its pictures could be shown but not read.
  if (/^https:\/\/[^/]*\.(?:cdninstagram\.com|fbcdn\.net)\//.test(url)) v.crossOrigin = 'anonymous';
  v.muted = true;
  v.preload = 'auto';
  v.playsInline = true;
  const ready = happens(v, 'loadeddata', 20_000);
  v.src = url;
  await ready;
  return v;
}

/** The video cut into scenes: one picture of each, without the dark and empty ones. */
export function scenesOf(frames: Frame[], most: number): Frame[] {
  const look = (f: Frame) => {
    const d = toCanvas(f.canvas, 16, 16, 0, 0, f.canvas.width, f.canvas.height).getContext('2d')!.getImageData(0, 0, 16, 16).data;
    const l = Array.from({ length: 256 }, (_, i) => 0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2]);
    const mean = l.reduce((a, b) => a + b, 0) / 256;
    return { l, mean, spread: Math.sqrt(l.reduce((a, b) => a + (b - mean) ** 2, 0) / 256) };
  };
  const kept: { f: Frame; l: number[]; spread: number }[] = [];
  for (const f of frames) {
    const x = look(f);
    // A black, white or nearly even picture fits half of all anime.
    if (x.mean < 28 || x.mean > 238 || x.spread < 22) continue;
    if (kept.some((k) => k.l.reduce((a, b, i) => a + Math.abs(b - x.l[i]), 0) / 256 < 20)) continue;
    kept.push({ f, l: x.l, spread: x.spread });
  }
  // Spread over the video.
  return kept.length <= most ? kept.map((k) => k.f) : Array.from({ length: most }, (_, i) => kept[Math.floor(((i + 0.5) * kept.length) / most)].f);
}

/** For reading: every picture whose text may have changed, also where the scene behind it stays the same. */
export function pagesOf(frames: Frame[], most: number): Frame[] {
  const N = 48;
  let last: Uint8ClampedArray | null = null;
  const kept = frames.filter((f) => {
    const d = toCanvas(f.canvas, N, N, 0, 0, f.canvas.width, f.canvas.height).getContext('2d')!.getImageData(0, 0, N, N).data;
    let changed = 0;
    if (last) for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - last[i]) + Math.abs(d[i + 1] - last[i + 1]) + Math.abs(d[i + 2] - last[i + 2]) > 60) changed++;
    if (last && changed < 12) return false;
    last = d;
    return true;
  });
  return kept.length <= most ? kept : Array.from({ length: most }, (_, i) => kept[Math.floor(((i + 0.5) * kept.length) / most)]);
}

// ───────────── Text in pictures ─────────────
/** Fails when it takes longer: one slow part must not hold up the rest. */
export const inTime = <T,>(ms: number, p: Promise<T>) => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error('Took too long.')), ms))]);

let readers: Promise<any>[] = [];
let idle: ReturnType<typeof setTimeout> | undefined;
/** Tesseract (Apache-2.0), part of the app: pictures are read on this device. */
function startReader(): Promise<any> {
  const one = (async () => {
    const file = async (n: string) => (await fetch(new URL(`ocr/${n}`, document.baseURI))).blob();
    const [{ createWorker }, worker, core, eng] = await Promise.all([import('tesseract.js'), file('worker.txt'), file('core.txt'), file('eng.bin')]);
    const js = (b: Blob) => URL.createObjectURL(new Blob([b], { type: 'text/javascript' }));
    // It adds file names to these addresses: after a # they change nothing. (Handing it the bytes fails in version 7.)
    // It never answers when starting fails, so that is timed.
    return inTime(window.lumina.takeShare ? 60_000 : 20_000, new Promise<any>((ok, no) => void createWorker('eng', 1, { workerPath: js(worker), corePath: `${js(core)}#core.js`, langPath: `${URL.createObjectURL(eng)}#`, workerBlobURL: false, gzip: false, cacheMethod: 'none', errorHandler: no }).then(ok, no)));
  })();
  one.catch(() => (readers = readers.filter((r) => r !== one)));
  return one;
}
/** Several side by side when there is a lot to read and the device has the cores for it. */
function textReaders(pictures: number): Promise<any>[] {
  const want = pictures > 8 ? window.lumina.takeShare ? Math.min(3, Math.max(1, Math.floor((navigator.hardwareConcurrency || 4) / 2))) : Math.min(5, Math.max(1, Math.floor((navigator.hardwareConcurrency || 4) / 3))) : 1;
  while (readers.length < want) readers.push(startReader());
  restLater();
  return readers.slice(0, want);
}
/** Put away when nothing was read for a while (never in the middle of a long video). */
function restLater() {
  clearTimeout(idle);
  idle = setTimeout(() => {
    for (const r of readers) void r.then((w) => w.terminate(), () => {});
    readers = [];
  }, 90_000);
}

/** A grey picture the reader takes as it is; making a PNG of each took longer than reading it. */
function grey(W: number, H: number, of: (n: number) => number): Uint8Array {
  const head = new TextEncoder().encode(`P5\n${W} ${H}\n255\n`);
  const out = new Uint8Array(head.length + W * H);
  out.set(head);
  for (let n = 0, at = head.length; n < W * H; n++) out[at++] = of(n);
  return out;
}

/** Only the white and yellow lettering that captions have, black on white: over a moving picture it can't be read otherwise. */
function brightText(c: HTMLCanvasElement): Uint8Array[] {
  const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
  const W = c.width;
  const H = c.height;
  // Letters are thin; a sky, a shirt or a face is not. Only what is narrow in one direction stays.
  const thick = Math.round(W / 26);
  // Two levels: a title over a bright scene needs the strict one, thin or shaded letters the other.
  return [185, 215].map((level) => {
    const on = new Uint8Array(W * H);
    for (let n = 0; n < on.length; n++) on[n] = d[n * 4] > level && d[n * 4 + 1] > level ? 1 : 0;
    const keep = new Uint8Array(W * H);
    const runs = (lines: number, len: number, step: number, along: number) => {
      for (let l = 0; l < lines; l++)
        for (let i = 0, at = l * step; i < len; ) {
          if (!on[at + i * along]) {
            i++;
            continue;
          }
          let e = i;
          while (e < len && on[at + e * along]) e++;
          if (e - i <= thick) for (let k = i; k < e; k++) keep[at + k * along] = 1;
          i = e;
        }
    };
    runs(H, W, W, 1);
    runs(W, H, 1, W);
    // One bit a dot (PBM): a whole video's worth has to fit in a phone's memory.
    const head = new TextEncoder().encode(`P4\n${W} ${H}\n`);
    const row = (W + 7) >> 3;
    const out = new Uint8Array(head.length + row * H);
    out.set(head);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (keep[y * W + x]) out[head.length + y * row + (x >> 3)] |= 128 >> (x & 7);
    return out;
  });
}

function asItIs(c: HTMLCanvasElement): Uint8Array {
  const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
  return grey(c.width, c.height, (n) => (d[n * 4] * 77 + d[n * 4 + 1] * 150 + d[n * 4 + 2] * 29) >> 8);
}

interface OcrLine {
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}
/** What was read in one picture: every good line, and lines right under each other as one ("The Dangers in" / "My Heart"). */
function linesOf(data: { blocks?: { paragraphs: { lines: OcrLine[] }[] }[] | null }): string[] {
  // Specks read as marks or single letters around the words.
  const clean = (t: string) => t.trim().replace(/^(?:[^\p{L}\p{N}\s]*[^\p{L}\s]?\s+|[^\p{L}\p{N}]+)+(?=\p{L}{2})/u, (m) => (/\d/.test(m) ? m : '')).replace(/[\s|\\/_~‘'“”"(){}[\]—-]+$/u, '');
  const all = (data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines)).filter((l) => l.confidence >= 45 && /\p{L}{2}/u.test(l.text)).sort((a, b) => a.bbox.y0 - b.bbox.y0);
  const out = all.filter((l) => l.confidence >= (/\p{L}\s+\p{L}/u.test(l.text.trim()) ? 50 : 70) && /\p{L}{3}/u.test(l.text)).map((l) => clean(l.text));
  const under = (a: OcrLine, b: OcrLine) => {
    const h = Math.max(a.bbox.y1 - a.bbox.y0, b.bbox.y1 - b.bbox.y0);
    const mid = (l: OcrLine) => (l.bbox.x0 + l.bbox.x1) / 2;
    return b.bbox.y0 > a.bbox.y0 + h * 0.4 && b.bbox.y0 - a.bbox.y1 < h * 0.9 && Math.abs(mid(a) - mid(b)) < Math.max(a.bbox.x1 - a.bbox.x0, b.bbox.x1 - b.bbox.x0) * 0.6;
  };
  const grow = (l: OcrLine, text: string, deep: number) => {
    for (const n of all) {
      if (!under(l, n)) continue;
      const both = `${text} ${clean(n.text)}`;
      out.push(both);
      if (deep < 3) grow(n, both, deep + 1);
    }
  };
  for (const l of all) grow(l, clean(l.text), 1);
  return out;
}

/** Small lettering made bigger is soft: its edges are brought back, or half of it can't be read. */
function crisp(c: HTMLCanvasElement): HTMLCanvasElement {
  const g = c.getContext('2d', { willReadFrequently: true })!;
  const soft = document.createElement('canvas');
  soft.width = c.width;
  soft.height = c.height;
  const s = soft.getContext('2d', { willReadFrequently: true })!;
  s.filter = 'blur(1.6px)';
  s.drawImage(c, 0, 0);
  const a = g.getImageData(0, 0, c.width, c.height);
  const b = s.getImageData(0, 0, c.width, c.height).data;
  for (let i = 0; i < b.length; i++) if (i % 4 !== 3) a.data[i] += 1.5 * (a.data[i] - b[i]);
  g.putImageData(a, 0, 0);
  return c;
}

/** Lines of text shown in the pictures, those it could read well. */
export async function readText(from: Frame[], ms = 30_000, onStep?: (n: number, of: number) => void, still?: Promise<unknown>): Promise<string[]> {
  // While the video is still being gone through, its pictures are read as they come in.
  let coming = !!still;
  void still?.then(() => (coming = false), () => (coming = false));
  const frames = still ? from : [0, 2, 1, 3].flatMap((o) => from.filter((_, i) => i % 4 === o));
  const read = still ? [...from] : frames;
  if (!read.length && !still) return [];
  const until = Date.now() + ms;
  const lines = new Set<string>();
  const had = new Set<string>();
  let next = 0;
  const work = async (r: Promise<any>) => {
    const w = await r;
    await w.setParameters({ tessedit_pageseg_mode: '11' });
    let slow = 0;
    while (Date.now() < until) {
      // `from` is put in order at the end: what is left by then comes from a copy.
      if (still && coming && from.length > read.length) read.push(...from.slice(read.length));
      else if (still && !coming) for (const f of from) if (!read.includes(f)) read.push(f);
      if (next >= read.length) {
        if (!coming) break;
        await new Promise((ok) => setTimeout(ok, 60));
        continue;
      }
      const n = next++;
      const f = read[n];
      restLater();
      if (!coming) onStep?.(next, read.length);
      const small = Math.max(f.canvas.width, f.canvas.height) < 400;
      const s = small ? 4 : Math.min(2.5, Math.max(1, (f.ink || read.length > 20 ? 720 : 1000) / f.canvas.width));
      const big = () => toCanvas(f.canvas, Math.round(f.canvas.width * s), Math.round(f.canvas.height * s), 0, 0, f.canvas.width, f.canvas.height);
      const bright = f.ink ?? brightText(big());
      // Each picture for its bright lettering, how titles are nearly always written; some of them as they are, too.
      for (const pic of small ? [asItIs(crisp(big())), ...bright.slice(0, 1)] : f.ink && n % 10 ? bright : [...bright, asItIs(big())]) {
        // The same still picture again, or nothing bright in it.
        const key = `${pic.length}:${pic.reduce((h, b) => (Math.imul(h, 31) + b) | 0, 7)}`;
        if (had.has(key)) continue;
        had.add(key);
        // A picture that takes too long (a slow phone, or one full of patterns) is given up, not the reader with it.
        const job = w.recognize(pic, {}, { blocks: true, text: false }) as Promise<any>;
        const got = await inTime<any>(Math.max(1000, Math.min(45_000, until - Date.now())), job).catch(() => null);
        if (got) for (const l of linesOf(got.data)) lines.add(l);
        else if (++slow >= 3) return;
      }
    }
  };
  const done = await Promise.allSettled(textReaders(still ? 99 : read.length).map(work));
  if (done.every((d) => d.status === 'rejected')) throw new Error('No text reader');
  if (localStorage.getItem('lumina.debugShare')) console.log('share read', next, 'of', read.length, 'in', Date.now() - until + ms, 'ms,', readers.length, 'readers');
  return [...lines];
}

// ───────────── Scenes ─────────────
export interface Scene {
  id: number;
  alike: number;
  episode?: string;
  at?: number;
}
/** Which anime a picture is a scene of, as trace.moe says; null when nothing is close. */
export async function whichScene(pic: Blob): Promise<Scene | null> {
  const body = new FormData();
  body.append('image', pic, 'picture.jpg');
  const r = await fetch('https://api.trace.moe/search?cutBorders', { method: 'POST', body, signal: AbortSignal.timeout(40_000) });
  if (r.status === 402 || r.status === 429) throw new Error('The scene search has had enough questions for now.');
  if (!r.ok) return null;
  const top = ((await r.json()).result ?? [])[0] as { anilist: number; similarity: number; episode?: unknown } | undefined;
  return top ? { id: top.anilist, alike: top.similarity, episode: typeof top.episode === 'number' ? String(top.episode) : undefined } : null;
}
export const jpeg = (c: HTMLCanvasElement) => new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('No picture'))), 'image/jpeg', 0.92));
