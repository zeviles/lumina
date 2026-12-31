// What a shared video says about itself besides its caption: the comments and their replies, what is spoken in it (TikTok
// writes that down itself), and pictures from it. Only what the site shows anyone without a login, asked for as Lumina.
import { mainTitle, showName } from './titleMatch';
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
  /** The same, not rounded. */
  when?: number;
  /** Its bright lettering, from the full-size picture. */
  ink?: Uint8Array[];
}

/** "𝐀𝐍𝐈𝐌𝐄: 𝑵𝒂𝒓𝒖𝒕𝒐", "ＯＮＥ ＰＩＥＣＥ": letters from the corners of Unicode, as people decorate with them, become plain ones. */
export const plainLetters = (t: string) => t.replace(/[\u{1D400}-\u{1D7FF}\uFF01-\uFF5E\u{1F130}-\u{1F149}\u2100-\u214F]+/gu, (x) => x.normalize('NFKC'));
const ASKS = /\b(?:what|which|whats|wats|wut)\b.{0,30}\b(?:anime|manga|manhwa|show|series|title|name|called|this|from)\b|\b(?:anime|manga|show|it'?s?|the) name\b|\bname\b.{0,12}(?:\?|pl(?:ea)?[sz]e?|pls)|^\W*name\W*$|\bsauce\b|\bsource\b|\banime\s*\?|\btitle\s*\?/i;
export const asksName = (t: string) => ASKS.test(plainLetters(t));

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

async function youtubeComments(html: string, id = ''): Promise<Comment[]> {
  const version = html.match(/"INNERTUBE_CLIENT_VERSION":"([\d.]+)"/)?.[1];
  if (!version) return [];
  const post = (what: Record<string, string>) => get('https://www.youtube.com/youtubei/v1/next?prettyPrint=false', { json: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: version, hl: 'en' } }, ...what }) });
  const next = async (token: string) => JSON.parse(await post({ continuation: token }));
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
  const inside = (t: string) => [...new Set([...t.matchAll(/"continuationCommand":\s*\{"token":\s*"([^"]+)",\s*"request":\s*"CONTINUATION_REQUEST_TYPE_WATCH_NEXT"/g)].map((m) => m[1]))];
  let tokens = inside(html);
  // One page in fifteen comes without the way to its comments: asked for by the video itself then.
  if (!tokens.length && id) tokens = inside(await post({ videoId: id }));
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
  video?: { cover?: string; originCover?: string; dynamicCover?: string; playAddr?: string; bitrateInfo?: { CodecType?: string; PlayAddr?: { UrlList?: string[]; Width?: number; Height?: number; DataSize?: string | number } }[]; subtitleInfos?: { LanguageCodeName?: string; Url?: string }[] };
}
export function tiktokItem(html: string): (TikTokVideo & { desc?: string }) | null {
  try {
    return JSON.parse(html.match(/<script[^>]*id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/)?.[1] ?? '').__DEFAULT_SCOPE__['webapp.video-detail'].itemInfo.itemStruct;
  } catch {
    return null;
  }
}

/** The video itself, as its page plays it to anyone: the smallest version whose lettering can be read, in the format every
 * device can play. The site only hands it out together with the pass its own page came with (video:page adds that). */
export async function tiktokVideo(html: string): Promise<string | null> {
  const v = tiktokItem(html)?.video;
  if (!v) return null;
  const size = (p?: { Width?: number; Height?: number }) => Math.min(p?.Width ?? 0, p?.Height ?? 0);
  const best = (v.bitrateInfo ?? []).filter((b) => /h264/i.test(b.CodecType ?? '') && size(b.PlayAddr) >= 480).sort((a, b) => (Number(a.PlayAddr?.DataSize) || 1e12) - (Number(b.PlayAddr?.DataSize) || 1e12))[0]?.PlayAddr?.UrlList?.[0];
  const url = [best, v.playAddr].find((u) => u && /^https:\/\/[\w.-]+\.tiktok(?:cdn(?:-[a-z]+)?|v)?\.com\//.test(u));
  if (!url) return null;
  const pass = html.match(/<!--pass ([\w-]+=[^;\s]+)-->\s*$/)?.[1];
  const key = await window.lumina.net.register({ Referer: 'https://www.tiktok.com/', ...(pass ? { Cookie: pass } : {}) });
  return `${window.lumina.proxyBase}?k=${key}&u=${encodeURIComponent(url)}`;
}

export async function readComments(link: string, html: string): Promise<Comment[]> {
  return (await rawComments(link, html)).map((c) => ({ ...c, text: plainLetters(c.text) }));
}
async function rawComments(link: string, html: string): Promise<Comment[]> {
  const site = siteOf(link);
  const id = site === 'TikTok' ? tiktokItem(html)?.id : undefined;
  if (site === 'Instagram') return instagramItem(link, html).comments;
  return site === 'YouTube' ? youtubeComments(html, link.match(/(?:shorts\/|embed\/|live\/|v=|youtu\.be\/)([\w-]{11})/)?.[1]) : id ? tiktokComments(id) : [];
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

export const youtubeBoard = (html: string) => storyboard(html, 140).catch((): Frame[] => []);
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
    // Three moments of the video in full size, where the site has them (upright ones for a Short), and what the maker put on its cover.
    const best = async (names: string[]): Promise<Frame[]> => {
      for (const n of names) {
        const f = await safe(one(id && `https://i.ytimg.com/vi/${id}/${n}.jpg`));
        // (A grey 120 × 90 picture stands for "there is none".)
        if (f[0] && f[0].canvas.width > 120) return f;
      }
      return [];
    };
    const [w, h] = (html.match(/"playerStoryboardSpecRenderer":\{"spec":"[^"|]+\|(\d+)#(\d+)#/) ?? []).slice(1).map(Number);
    const up = h > w;
    const [cover, a, b, c] = await Promise.all([best(['maxresdefault', 'hq720', 'hqdefault']), ...[1, 2, 3].map((n) => best([...(up ? [`oar${n}`] : []), `maxres${n}`, `hq${n}`]))]);
    return { sharp: [...a, ...b, ...c, ...cover], all: [...a, ...b, ...c] };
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
/** What Instagram's ordinary page says about a post without a login: its video (which the page for other websites sometimes leaves out) and the newest comments. */
export function instagramItem(link: string, html: string): { video: string | null; comments: Comment[] } {
  const code = instagramEmbed(link, html)?.match(/\/(?:p|reel)\/([\w-]+)/)?.[1];
  let video: string | null = null;
  let maker = '';
  const raw: any[] = [];
  const walk = (o: any, deep = 0): void => {
    if (!o || typeof o !== 'object' || deep > 60) return;
    if (o.code === code && !Array.isArray(o)) {
      if (Array.isArray(o.video_versions)) video ??= o.video_versions.map((v: any) => v?.url).find((u: unknown): u is string => typeof u === 'string' && OF_INSTAGRAM.test(u)) ?? null;
      maker ||= o.user?.username ?? '';
      raw.push(...(o.comments_connection?.edges ?? []).map((e: any) => e?.node).filter(Boolean));
    }
    for (const x of Object.values(o)) walk(x, deep + 1);
  };
  if (code) for (const [, json] of html.matchAll(/<script type="application\/json"[^>]*>([\s\S]*?)<\/script>/g)) if (json.includes(`"${code}"`)) {
    try {
      walk(JSON.parse(json));
    } catch {
      /* not one of theirs */
    }
  }
  const asked = new Set(raw.filter((c) => asksName(c.text ?? '')).map((c) => c.id));
  const comments = [...new Map(raw.map((c) => [c.id, c])).values()].map((c): Comment => ({ text: c.text ?? '', by: c.user?.id ?? c.id, likes: c.comment_like_count ?? 0, maker: !!maker && c.user?.username === maker, answer: asked.has(c.parent_comment_id) }));
  return { video, comments };
}
const OF_INSTAGRAM = /^https:\/\/[\w.-]+\.(?:cdninstagram\.com|fbcdn\.net)\//;
export const embedVideo = (html: string): string | null => {
  const u = html.match(/video_url\\?":\\?"(.*?)\\?"/)?.[1]?.replace(/\\+u0026/g, '&').replace(/\\/g, '');
  return u && OF_INSTAGRAM.test(u) ? u : null;
};

/** The same from YouTube's own player (lib/playerScript.ts). Nothing comes when it shows an advert or won't play. */
export async function playerFrames(onStep: (n: number, of: number) => void, stopped: () => boolean, out: Frame[]): Promise<Frame[]> {
  const player = window.lumina.player!;
  const from = Date.now();
  let had = 0;
  try {
    while (!stopped()) {
      const got = await player.take();
      if (got === null) break;
      // (Still opening.)
      const { shots, of, done } = JSON.parse(got || '{"shots":[],"of":0,"done":false}') as { shots: { at: number; jpg: string }[]; of: number; done: boolean };
      for (const s of shots) {
        const i = await createImageBitmap(new Blob([bytes(s.jpg)], { type: 'image/jpeg' }));
        const pic = (most: number) => {
          const k = Math.min(1, most / Math.max(i.width, i.height));
          return toCanvas(i, Math.round(i.width * k), Math.round(i.height * k), 0, 0, i.width, i.height);
        };
        out.push({ canvas: pic(720), at: s.at, ink: brightText(pic(1280)) });
        i.close();
        onStep(++had, of);
      }
      if (done || (!had && Date.now() - from > 20_000)) break;
      if (!shots.length) await new Promise((ok) => setTimeout(ok, 120));
    }
  } finally {
    void player.close().catch(() => {});
  }
  return out.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
}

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
      out.push({ canvas: of(scale), at: Math.round(at), when: at, ink: brightText(of(sharp)) });
    }
    v.removeAttribute('src');
    v.load();
  };
  // Each further player takes its share of the time; a device that can't have more goes on with one.
  const more = n <= 12 ? 0 : window.lumina.takeShare || (navigator.hardwareConcurrency || 4) < 8 ? 1 : 3;
  await Promise.all([go(first), ...Array.from({ length: more }, () => openVideo(url).then(go, () => {}))]);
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
  if (/^https:\/\/[^/]*\.(?:cdninstagram\.com|fbcdn\.net)\//.test(url) || url.startsWith(window.lumina.proxyBase)) v.crossOrigin = 'anonymous';
  v.muted = true;
  v.preload = 'auto';
  v.playsInline = true;
  const ready = happens(v, 'loadeddata', 20_000);
  v.src = url;
  await ready;
  return v;
}

/** The video cut into scenes: one picture of each, without the dark and empty ones. */
export function scenesOf(all: Frame[], most: number): Frame[] {
  const frames = onScreen(liveArea(all));
  const look = (f: Frame) => {
    const d = toCanvas(f.canvas, 16, 16, 0, 0, f.canvas.width, f.canvas.height).getContext('2d')!.getImageData(0, 0, 16, 16).data;
    const l = Array.from({ length: 256 }, (_, i) => 0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2]);
    const mean = l.reduce((a, b) => a + b, 0) / 256;
    // Fine detail: a face or a room says more than a flash of light or a blur.
    let fine = 0;
    for (let i = 0; i < 240; i++) if (i % 16 < 15) fine += Math.min(60, Math.abs(l[i] - l[i + 1])) + Math.min(60, Math.abs(l[i] - l[i + 16]));
    return { l, mean, fine: fine / 240, spread: Math.sqrt(l.reduce((a, b) => a + (b - mean) ** 2, 0) / 256) };
  };
  const looks = frames.map((f) => ({ f, ...look(f) }));
  const kept: { f: Frame; l: number[]; worth: number }[] = [];
  // A calm video has hardly any different pictures: smaller differences do then.
  for (const apart of [20, 9]) for (const { f, ...x } of kept.length < Math.min(most, 3) ? looks : []) {
    // A black, white or nearly even picture fits half of all anime.
    if (x.mean < 28 || x.mean > 238 || x.spread < 22) continue;
    if (kept.some((k) => k.l.reduce((a, b, i) => a + Math.abs(b - x.l[i]), 0) / 256 < apart)) continue;
    // (Very dark ones are alike in every anime.)
    kept.push({ f, l: x.l, worth: x.fine * (x.mean < 50 ? 0.5 : 1) });
  }
  // Spread over the video, the clearest picture of each part.
  return kept.length <= most ? kept.map((k) => k.f) : Array.from({ length: most }, (_, i) => kept.slice(Math.floor((i * kept.length) / most), Math.floor(((i + 1) * kept.length) / most)).reduce((a, b) => (b.worth > a.worth ? b : a)).f);
}

/**
 * The part of a video in which something happens: black bars, a title above, a frame with someone's name or a comment
 * around the scene stay the same all the time. Without them the scene is found much more often.
 */
function liveArea(frames: Frame[]): Frame[] {
  if (frames.length < 5) return frames;
  const { width, height } = frames[0].canvas;
  const same = frames.filter((f) => f.canvas.width === width && f.canvas.height === height);
  if (same.length < 5) return frames;
  const W = 48;
  const H = Math.max(12, Math.round((W * height) / width));
  const some = same.length <= 24 ? same : Array.from({ length: 24 }, (_, i) => same[Math.floor((i * same.length) / 24)]);
  const pics = some.map((f) => {
    const d = toCanvas(f.canvas, W, H, 0, 0, width, height).getContext('2d')!.getImageData(0, 0, W, H).data;
    return Float32Array.from({ length: W * H }, (_, i) => 0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2]);
  });
  const moves = Array.from({ length: W * H }, (_, i) => {
    const mean = pics.reduce((a, p) => a + p[i], 0) / pics.length;
    return Math.sqrt(pics.reduce((a, p) => a + (p[i] - mean) ** 2, 0) / pics.length) > 14;
  });
  /** The longest stretch in which most of it moves; two still lines (a line of text) don't end it. */
  const stretch = (n: number, share: (i: number) => number): [number, number] => {
    let best: [number, number] = [0, 0];
    let from = -1;
    let still = 0;
    for (let i = 0; i <= n; i++) {
      if (i < n && share(i) >= 0.55) {
        if (from < 0) from = i;
        still = 0;
        if (i + 1 - from > best[1] - best[0]) best = [from, i + 1];
      } else if (from >= 0 && ++still > 2) from = -1;
    }
    return best;
  };
  const [top, bottom] = stretch(H, (y) => moves.slice(y * W, (y + 1) * W).filter(Boolean).length / W);
  if (bottom - top < H * 0.18) return frames;
  const [left, right] = stretch(W, (x) => {
    let n = 0;
    for (let y = top; y < bottom; y++) if (moves[y * W + x]) n++;
    return n / (bottom - top);
  });
  if (right - left < W * 0.4 || (bottom - top > H * 0.94 && right - left > W * 0.94)) return frames;
  const px = width / W;
  const py = height / H;
  // (Half a step inside, so that no edge of a bar stays in it.)
  const x = left ? (left + 0.5) * px : 0;
  const y = top ? (top + 0.5) * py : 0;
  const x2 = right < W ? (right - 0.5) * px : width;
  const y2 = bottom < H ? (bottom - 0.5) * py : height;
  if (localStorage.getItem('lumina.debugShare')) console.log('share scene moves', [left / W, top / H, right / W, bottom / H].map((n) => n.toFixed(2)).join(' '));
  return same.map((f) => ({ ...f, canvas: toCanvas(f.canvas, Math.round(x2 - x), Math.round(y2 - y), Math.round(x), Math.round(y), Math.round(x2 - x), Math.round(y2 - y)) }));
}

/**
 * An upright video of an anime running on a monitor, or between two bars with text: only that part is the scene. Its upper
 * and lower edge stay in the same place while everything else changes.
 */
function onScreen(frames: Frame[]): Frame[] {
  const tall = frames.filter((f) => f.canvas.height > f.canvas.width * 0.9);
  if (tall.length < 4) return frames;
  const W = 32;
  const H = 180;
  const ratio = tall[0].canvas.height / tall[0].canvas.width;
  const edges = tall.map((f) => {
    const d = toCanvas(f.canvas, W, H, 0, 0, f.canvas.width, f.canvas.height).getContext('2d')!.getImageData(0, 0, W, H).data;
    const l = (x: number, y: number) => 0.3 * d[(y * W + x) * 4] + 0.59 * d[(y * W + x) * 4 + 1] + 0.11 * d[(y * W + x) * 4 + 2];
    return Array.from({ length: H }, (_, y) => {
      if (y < 2 || y > H - 3) return false;
      let n = 0;
      for (let x = 0; x < W; x++) if (Math.abs(l(x, y - 2) - l(x, y + 1)) > 18) n++;
      return n >= W * 0.6;
    });
  });
  let best = { n: 0, a: 0, b: 0 };
  for (let a = 4; a < H; a++) for (let b = a + 12; b < H - 4; b++) {
    const shape = 1 / (((b - a) / H) * ratio);
    if (shape < 1.25 || shape > 2.6) continue;
    const n = edges.reduce((s, e) => s + Number(e[a] && e[b]), 0);
    // (An edge is two or three rows wide: the innermost ones.)
    if (n > best.n || (n === best.n && n && b - a < best.b - best.a && b - a > best.b - best.a - 4)) best = { n, a, b };
  }
  if (best.n < Math.max(3, tall.length * 0.2)) return frames;
  if (localStorage.getItem('lumina.debugShare')) console.log('share scene part', (best.a / H).toFixed(3), (best.b / H).toFixed(3), best.n, 'of', tall.length);
  return tall.filter((_, i) => edges[i][best.a] && edges[i][best.b]).map((f) => {
    const y = Math.round(((best.a + 1) / H) * f.canvas.height);
    const h = Math.round(((best.b - best.a - 2) / H) * f.canvas.height);
    return { ...f, canvas: toCanvas(f.canvas, f.canvas.width, h, 0, y, f.canvas.width, h) };
  });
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
/**
 * A logo that stands still through all of these frames, taken out of them. On average the scene behind it becomes a
 * blur and the lettering stays sharp, even where it is thin or half see-through; what still changes a lot is left out.
 * Then only pieces the size of letters, the rows they are in, made level. Black on white, or nothing.
 */
function averaged(frames: HTMLCanvasElement[]): { canvas: HTMLCanvasElement; letters: number }[] {
  const { width: w, height: h } = frames[0];
  const layer = () => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return [c, c.getContext('2d')!] as const;
  };
  const mean = (n: number, draw: (x: CanvasRenderingContext2D, k: number) => void) => {
    const [c, x] = layer();
    for (let k = 0; k < n; k++) {
      x.globalAlpha = 1 / (k + 1);
      draw(x, k);
    }
    return c;
  };
  const soft = (c: HTMLCanvasElement) => {
    const [b, x] = layer();
    x.filter = `blur(${Math.round(w / 45)}px)`;
    x.drawImage(c, 0, 0);
    return b;
  };
  const light = (c: HTMLCanvasElement) => {
    const d = c.getContext('2d')!.getImageData(0, 0, w, h).data;
    const out = new Float32Array(w * h);
    for (let i = 0; i < out.length; i++) out[i] = (d[i * 4] * 3 + d[i * 4 + 1] * 6 + d[i * 4 + 2]) / 10;
    return out;
  };
  const [one, x1] = layer();
  const middle = mean(frames.length, (x, k) => x.drawImage(frames[k], 0, 0));
  const change = mean(frames.length, (x, k) => {
    x1.globalCompositeOperation = 'source-over';
    x1.drawImage(frames[k], 0, 0);
    x1.globalCompositeOperation = 'difference';
    x1.drawImage(middle, 0, 0);
    x.drawImage(one, 0, 0);
  });
  const [m, around, d, usual] = [middle, soft(middle), change, soft(change)].map(light);
  const stack = new Int32Array(w * h);
  const level = (strength: (i: number) => number): { canvas: HTMLCanvasElement; letters: number }[] => {
    const on = new Uint8Array(w * h);
    for (let i = 0; i < on.length; i++) on[i] = strength(i) > 5 ? 1 : 0;
    // Pieces: specks, long lines and what runs out of the picture aren't letters.
    const done = new Uint8Array(w * h);
    const pieces: { x: number; y: number; tall: number }[] = [];
    for (let i = 0; i < on.length; i++) {
      if (!on[i] || done[i]) continue;
      let n = 1;
      let [x0, x9, y0, y9] = [w, 0, h, 0];
      stack[0] = i;
      done[i] = 1;
      for (let at = 0; at < n; at++) {
        const p = stack[at];
        const x = p % w;
        const y = (p / w) | 0;
        x0 = Math.min(x0, x);
        x9 = Math.max(x9, x);
        y0 = Math.min(y0, y);
        y9 = Math.max(y9, y);
        for (let q = Math.max(0, y - 1); q <= Math.min(h - 1, y + 1); q++) for (let r = Math.max(0, x - 1); r <= Math.min(w - 1, x + 1); r++) {
          const o = q * w + r;
          if (!on[o] || done[o]) continue;
          done[o] = 1;
          stack[n++] = o;
        }
      }
      if (n < 25 || x0 < 2 || y0 < 2 || x9 > w - 3 || y9 > h - 3 || y9 - y0 > w * 0.24) for (let at = 0; at < n; at++) on[stack[at]] = 0;
      else pieces.push({ x: (x0 + x9) / 2, y: (y0 + y9) / 2, tall: y9 - y0 });
    }
    if (pieces.length < 5) return [];
    // How it leans: level lettering has clear rows with nothing between them.
    let starts = 0;
    for (let i = 1; i < on.length; i++) if (on[i] && !on[i - 1]) stack[starts++] = i;
    const rowsAt = (t: number) => {
      const rows = new Float32Array(h * 2);
      for (let k = 0; k < starts; k++) rows[Math.max(0, Math.min(rows.length - 1, Math.round(((stack[k] / w) | 0) - (stack[k] % w) * t + h / 2)))]++;
      return rows;
    };
    let lean = 0;
    let best = -1;
    for (let g = -14; g <= 14; g++) {
      const t = Math.tan((g * Math.PI) / 180);
      const rows = rowsAt(t);
      let sum = 0;
      for (let k = 2; k < rows.length - 2; k++) sum += (rows[k - 2] + rows[k - 1] + rows[k] + rows[k + 1] + rows[k + 2]) ** 2;
      // (Most lettering is level, and bits of the scene lie anywhere.)
      if (g) sum *= 0.9;
      if (sum > best) [best, lean] = [sum, t];
    }
    const rows = rowsAt(lean);
    const near = rows.map((_, k) => rows.slice(Math.max(0, k - 9), k + 10).reduce((a, b) => a + b, 0));
    const peak = near.indexOf(Math.max(...near));
    const edge = (step: number) => {
      let last = peak;
      for (let k = peak, gap = 0; k > 0 && k < near.length && gap < h * 0.04; k += step) {
        if (near[k] > near[peak] * 0.3) [last, gap] = [k, 0];
        else gap++;
      }
      return last + step * Math.round(w / 36);
    };
    const [top, bottom] = [edge(-1), edge(1)];
    const within = pieces.filter((p) => ((y) => y > top && y < bottom)(p.y - p.x * lean + h / 2)).map((p) => p.tall).sort((a, b) => a - b);
    if (bottom - top > w * 0.36 || within.length < 5 || within.length > 110) return [];
    // Letters are about as tall as each other, bits of a scene aren't; and little lies above and below them.
    const usually = within[within.length >> 1];
    const alike = within.filter((n) => n > usually * 0.55 && n < usually * 1.8 && n > w * 0.012).length;
    const letters = (Math.min(30, alike) * alike * within.length) / (within.length * pieces.length);
    const [c, x] = layer();
    const img = x.createImageData(w, h);
    for (let i = 0; i < on.length; i++) {
      const y = ((i / w) | 0) - (i % w) * lean + h / 2;
      const v = on[i] && y >= top && y <= bottom ? 195 - strength(i) * 14 : 255;
      img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
      img.data[i * 4 + 3] = 255;
    }
    x.putImageData(img, 0, 0);
    // The reader is best with small letters of about this size.
    const big = Math.max(0.5, Math.min(3, 26 / usually));
    const out = document.createElement('canvas');
    out.width = Math.round(w * big);
    out.height = Math.round((bottom - top) * big);
    const o = out.getContext('2d')!;
    o.fillStyle = '#fff';
    o.fillRect(0, 0, out.width, out.height);
    o.filter = 'blur(1.2px)';
    o.scale(big, big);
    o.translate(0, h / 2 - top);
    o.transform(1, -lean, 0, 1, 0, 0);
    o.drawImage(c, 0, 0);
    return [{ canvas: out, letters }];
  };
  const calm = (i: number) => Math.max(0, Math.min(1, (1 - d[i] / (usual[i] + 4)) * 3));
  return [
    // Solid lettering; what changes less than all around it (half see-through, now darker and now lighter than the scene); dark; light.
    ...level((i) => (d[i] < 9 ? 20 : 0)),
    ...level((i) => Math.max(0, (0.87 - d[i] / (usual[i] + 1)) * 40)),
    ...level((i) => Math.max(0, around[i] - m[i]) * calm(i)),
    ...level((i) => Math.max(0, m[i] - around[i]) * calm(i)),
  ];
}

/**
 * Logos over a running scene ("Blue Box" in blue on blue): no colour tells them apart from what is behind them, but they
 * stand still while everything else moves. What stays the same over two seconds, black on white, one picture for each logo.
 */
export async function stillTitles(all: Frame[], ms = 8000, most = 40, ready: (best: HTMLCanvasElement[]) => void = () => {}): Promise<number> {
  const until = Date.now() + ms;
  const frames = [...all].sort((a, b) => (a.when ?? a.at ?? 0) - (b.when ?? b.at ?? 0));
  const { width: w, height: h } = frames[0]?.canvas ?? { width: 0, height: 0 };
  const same = frames.filter((f) => f.canvas.width === w && f.canvas.height === h);
  // (Three seconds or so. A logo that is there for most of them comes out as well.)
  const N = Math.min(6, same.length);
  let found: { canvas: HTMLCanvasElement; letters: number }[] = [];
  let given = 0;
  // From all over the video first, then what lies between: a slow phone doesn't get to every place.
  const places = Array.from({ length: Math.max(0, Math.floor((same.length - N) / 2) + 1) }, (_, i) => i * 2);
  if (N >= 5) for (const o of [0, 2, 1, 3]) {
    for (const k of places.filter((_, i) => i % 4 === o)) {
      if (Date.now() >= until) break;
      found.push(...averaged(same.slice(k, k + N).map((f) => f.canvas)));
      // The window goes on while others wait.
      await new Promise((ok) => setTimeout(ok, 0));
    }
    // The best of each round are read while the next one is made.
    const best = found.sort((a, b) => b.letters - a.letters).splice(0, Math.ceil(most / 4));
    given += best.length;
    ready(best.map((x) => x.canvas));
  }
  // (Fewer than there is room for: those that came short in their round.)
  found = found.slice(0, most - given);
  ready(found.map((x) => x.canvas));
  return given + found.length;
}
/** What is written in those: what was read well, and what may be half wrong (only good for comparing with names). */
export async function readLogos(pics: HTMLCanvasElement[], ms: number, making: Promise<unknown> = Promise.resolve()): Promise<{ lines: string[]; rough: string[] }> {
  let made = false;
  void making.catch(() => {}).then(() => (made = true));
  // (No reader is started for nothing.)
  while (!pics.length && !made) await new Promise((ok) => setTimeout(ok, 50));
  if (!pics.length) return { lines: [], rough: [] };
  const rough = new Set<string>();
  const until = Date.now() + ms;
  const lines = new Set<string>();
  let next = 0;
  await Promise.allSettled(textReaders(99).map(async (r) => {
    const w = await r;
    while ((next < pics.length || !made) && Date.now() < until) {
      const pic = pics[next];
      if (!pic) {
        await new Promise((ok) => setTimeout(ok, 40));
        continue;
      }
      next++;
      await w.setParameters({ tessedit_pageseg_mode: '6' });
      const got = await inTime<any>(Math.max(1000, until - Date.now()), w.recognize(asItIs(pic), {}, { blocks: true, text: false })).catch(() => null);
      if (!got) continue;
      for (const l of linesOf(got.data)) lines.add(l);
      for (const l of ((got.data.blocks ?? []) as { paragraphs: { lines: OcrLine[] }[] }[]).flatMap((b) => b.paragraphs.flatMap((p) => p.lines))) if (l.confidence >= 20 && l.text.replace(/\P{L}+/gu, '').length >= 9) rough.add(l.text.trim());
    }
  }));
  return { lines: [...lines], rough: [...rough] };
}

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
  const want = pictures > 8 ? window.lumina.takeShare ? Math.min(3, Math.max(1, Math.floor((navigator.hardwareConcurrency || 4) / 2))) : Math.min(8, Math.max(1, Math.floor((navigator.hardwareConcurrency || 4) / 2))) : 1;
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

/** Gets the text readers going: the first one takes a second or two. */
export const readyReaders = () => void textReaders(99);

/** Where a picture has lettering, coarsely: the same title stays for seconds, and reading it six times says nothing new. */
function inkMap(ink: Uint8Array): { at: Uint8Array; sum: number } {
  const head = new TextDecoder().decode(ink.subarray(0, 24)).match(/^P4\n(\d+) (\d+)\n/)!;
  const [W, H] = [+head[1], +head[2]];
  const row = (W + 7) >> 3;
  const at = new Uint8Array(16 * 48);
  let sum = 0;
  const n = new Uint16Array(at.length);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < row; x++) {
      let b = ink[head[0].length + y * row + x];
      if (!b) continue;
      let c = 0;
      for (; b; b &= b - 1) c++;
      n[Math.floor((y * 48) / H) * 16 + Math.floor((x * 16) / row)] += c;
      sum += c;
    }
  // What share of each part is lit, in 32 steps.
  const full = ((row * 8) / 16) * (H / 48);
  for (let i = 0; i < n.length; i++) at[i] = Math.min(31, Math.round((n[i] / full) * 64));
  return { at, sum };
}

/** Lines of text shown in the pictures, those it could read well. `more` hears of new ones while it goes on; `stop` ends it. */
export async function readText(from: Frame[], ms = 30_000, onStep?: (n: number, of: number) => void, still?: Promise<unknown>, { more, stop }: { more?: (lines: string[]) => void; stop?: () => boolean } = {}): Promise<string[]> {
  // While the video is still being gone through, its pictures are read as they come in.
  let coming = !!still;
  void still?.then(() => (coming = false), () => (coming = false));
  const frames = still ? from : [0, 2, 1, 3].flatMap((o) => from.filter((_, i) => i % 4 === o));
  const read = still ? [...from] : frames;
  if (!read.length && !still) return [];
  const until = Date.now() + ms;
  const lines = new Set<string>();
  const had = new Set<string>();
  const maps: { at: Uint8Array; n: number }[] = [];
  /** The same lettering was read twice already. */
  const again = (f: Frame) => {
    if (!f.ink) return false;
    const m = inkMap(f.ink[1] ?? f.ink[0]);
    if (m.sum < 250) return true;
    const same = maps.find((o) => o.at.reduce((a, b, i) => a + Math.abs(b - m.at[i]), 0) < 0.12 * (m.at.reduce((a, b) => a + b, 0) + 40));
    if (same) return ++same.n > 2;
    maps.push({ at: m.at, n: 1 });
    return false;
  };
  let next = 0;
  const work = async (r: Promise<any>) => {
    const w = await r;
    await w.setParameters({ tessedit_pageseg_mode: '11' });
    let slow = 0;
    while (Date.now() < until && !stop?.()) {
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
      if (again(f)) continue;
      const before = lines.size;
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
      if (lines.size > before) more?.([...lines]);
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
  /** How much more alike than the next other show: a chance likeness has many others right behind it. */
  ahead: number;
  episode?: string;
  /** Seconds into that episode. */
  from?: number;
  at?: number;
}
/** Far ahead of every other show: worth as much as a very alike picture (28 videos, 60 pictures: never wrong twice). */
export const standsOut = (s: Scene) => (s.alike >= 0.5 && s.ahead >= 0.12) || (s.alike >= 0.94 && s.ahead >= 0.03);
/** One picture alone is worth a mention: "Tomorrow's Joe", 73% alike and 15% ahead, was a dragon. */
export const worthMention = (s: Scene) => (s.alike >= 0.8 && s.ahead >= 0.12) || (s.alike >= 0.94 && s.ahead >= 0.03) || (s.alike >= 0.6 && s.ahead >= 0.3) || (s.alike >= 0.5 && s.ahead >= 0.45);
/** Two pictures of the same show, from different moments of it. */
export const scenesAgree = (l: Scene[]) => l.some((a, i) => l.slice(i + 1).some((b) => a.id === b.id && Math.max(a.alike, b.alike) >= 0.8 && !(a.episode === b.episode && Math.abs((a.from ?? 0) - (b.from ?? 99)) < 1)));

/** Cut to a square or taller: put back into the shape anime has, or only the wrong parts of both are compared. */
function widened(c: HTMLCanvasElement): HTMLCanvasElement {
  const { width: w, height: h } = c;
  if (w >= h * 1.5) return c;
  const out = toCanvas(c, Math.round((h * 16) / 9), h, 0, 0, 2, h);
  const x = out.getContext('2d')!;
  x.drawImage(c, w - 2, 0, 2, h, out.width / 2, 0, out.width / 2, h);
  x.drawImage(c, (out.width - w) / 2, 0);
  return out;
}

// ───────────── Making the hundred free scene searches a day last ─────────────
const ASKED_AT = 'lumina.sceneAsks.v1';
const DAY = 86_400_000;
const asks = (): number[] => {
  try {
    return (JSON.parse(localStorage.getItem(ASKED_AT) ?? '[]') as number[]).filter((t) => Date.now() - t < DAY);
  } catch {
    return [];
  }
};
/** trace.moe said that today's are used up: until then it isn't asked at all. (They come back one by one, a day after each.) */
let restsTill = 0;
/** How many scenes of one video may be asked about: all it takes in the morning, and just the best ones when few are left. */
export const sceneShare = (most: number) => (Date.now() < restsTill ? 0 : asks().length < 50 ? most : asks().length < 80 ? Math.min(most, 3) : Math.min(most, 2));

/** What scenes were recognised in a video, kept for a month: shared again, on any day, it costs nothing. */
const SEEN = 'lumina.sceneAnswers.v1';
type Kept = { at: number; scenes: Scene[]; faces?: Faces };
const keptScenes = (): Record<string, Kept> => {
  try {
    return JSON.parse(localStorage.getItem(SEEN) ?? '{}') as Record<string, Kept>;
  } catch {
    return {};
  }
};
export const scenesBefore = (link: string): Kept | undefined => {
  const k = link ? keptScenes()[link] : undefined;
  return k && Date.now() - k.at < 30 * DAY ? k : undefined;
};
export function keepScenes(link: string, scenes: Scene[], faces?: Faces) {
  if (!link) return;
  const all = { ...keptScenes(), [link]: { at: Date.now(), scenes, faces } };
  try {
    localStorage.setItem(SEEN, JSON.stringify(Object.fromEntries(Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 80))));
  } catch {
    /* no room: asked again another day */
  }
}

/** A show whose characters several pictures seem to show, as it's called at home. Only ever good for a guess. */
export type Faces = { work: string; pictures: number }[];
let facesRest = 0;
/**
 * The second opinion, when trace.moe is used up or knows no such scene: AnimeTrace says who a drawn character looks like, also
 * in edits and drawings that are no scene of anything. It always names someone. When it really knows them, its first answers
 * are all from one show; otherwise each is from another, and only the same show in several pictures says anything.
 */
export async function facesIn(pics: HTMLCanvasElement[], stopped: () => boolean = () => false): Promise<Faces> {
  const votes = new Map<string, { pictures: number; points: number }>();
  for (const pic of pics) {
    if (stopped() || Date.now() < facesRest) break;
    const body = new FormData();
    body.append('file', await jpeg(pic), 'picture.jpg');
    body.append('is_multi', '1');
    body.append('ai_detect', '0');
    const r = await fetch('https://api.animetrace.com/v1/search', { method: 'POST', body, signal: AbortSignal.timeout(6000) }).catch(() => null);
    const d = (await r?.json().catch(() => null)) as { code?: number; data?: { character?: { work?: string }[] }[] } | null;
    // (Used up, busy or being repaired: left alone for a while.)
    if (localStorage.getItem('lumina.debugShare') && d?.code !== 0) console.log('share faces: no answer', r?.status, d?.code);
    // (One slow answer: the next picture may do better.)
    if (!d) continue;
    if (d.code !== 0 && d.code !== 17720) {
      facesRest = Date.now() + (d.code === 17728 ? 3_600_000 : 60_000);
      break;
    }
    const here = new Map<string, number>();
    for (const who of (Array.isArray(d.data) ? d.data : []).slice(0, 4)) {
      // ("葬送のフリーレン 第2期" is the same show.)
      const l = (who.character ?? []).slice(0, 3).map((c) => (c.work ?? '').replace(/\s*(?:第?\s*[\d一二三四五]+\s*(?:期|シーズン|クール)|(?:season|シーズン)\s*\d+|\d+(?:st|nd|rd|th) season)\s*$/i, '').trim());
      if (l[0]) here.set(l[0], Math.max(here.get(l[0]) ?? 0, l.length > 1 && l.every((w) => w === l[0]) ? 2 : 1));
    }
    for (const [w, n] of here) votes.set(w, { pictures: (votes.get(w)?.pictures ?? 0) + 1, points: (votes.get(w)?.points ?? 0) + n });
    if (localStorage.getItem('lumina.debugShare')) console.log('share faces', JSON.stringify([...here]));
    if ([...votes.values()].some((v) => v.points >= 4)) break;
  }
  return [...votes].filter(([, v]) => v.points >= 2).sort((a, b) => b[1].points - a[1].points).slice(0, 2).map(([work, v]) => ({ work, pictures: v.pictures }));
}

/** Which anime a picture is a scene of, as trace.moe says; null when nothing is close. */
export async function whichScene(pic: HTMLCanvasElement, again = true): Promise<Scene | null> {
  if (Date.now() < restsTill) throw new Error(USED_UP);
  const body = new FormData();
  body.append('image', await jpeg(widened(pic)), 'picture.jpg');
  const r = await fetch('https://api.trace.moe/search?cutBorders&anilistInfo', { method: 'POST', body, signal: AbortSignal.timeout(40_000) });
  if (r.status === 402 || r.status === 429) {
    // Two questions at once from this connection, or too fast after another: a short rest is all it wants.
    const says = String((await r.json().catch(() => null))?.error ?? '');
    if (localStorage.getItem('lumina.debugShare')) console.log('share scenes', r.status, says);
    if (again && !/quota/i.test(says)) {
      await new Promise((ok) => setTimeout(ok, 3000));
      return whichScene(pic, false);
    }
    restsTill = Date.now() + 3_600_000;
    throw new Error(USED_UP);
  }
  if (r.ok) localStorage.setItem(ASKED_AT, JSON.stringify([...asks(), Date.now()].slice(-1000)));
  // (Its own trouble is no answer about the picture.)
  if (r.status >= 500) throw new Error(`The scene search answered ${r.status}.`);
  if (!r.ok) return null;
  type Hit = { anilist: number | { id: number; title?: { romaji?: string } }; similarity: number; episode?: unknown; from?: number };
  const hits = ((await r.json()).result ?? []) as Hit[];
  const id = (h: Hit) => (typeof h.anilist === 'number' ? h.anilist : h.anilist?.id);
  // (Another season of the same show isn't another show.)
  const name = (h: Hit) => (typeof h.anilist === 'number' ? String(h.anilist) : showName(mainTitle(h.anilist?.title?.romaji ?? '')).toLowerCase() || String(id(h)));
  const same = (a: string, b: string) => a.startsWith(b) || b.startsWith(a);
  // (A film made of the show's episodes has the same pictures: the show itself is meant.)
  const top = hits.filter((h) => id(h) && h.similarity >= hits[0].similarity - 0.02 && same(name(h), name(hits[0]))).sort((a, b) => name(a).length - name(b).length)[0];
  if (!top) return null;
  const next = hits.find((h) => !same(name(h), name(top)));
  return { id: id(top), alike: top.similarity, ahead: top.similarity - (next?.similarity ?? 0), from: top.from, episode: typeof top.episode === 'number' ? String(top.episode) : undefined };
}
const USED_UP = 'The scene search is used up for now: it answers 100 questions a day from one connection, and with a VPN everyone on it shares them.';
export const jpeg = (c: HTMLCanvasElement) => new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('No picture'))), 'image/jpeg', 0.92));
