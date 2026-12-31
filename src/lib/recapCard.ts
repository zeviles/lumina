// The picture of a recap, to save or share: drawn here on a canvas in the colours of your theme, never uploaded.
// The emblem is made of your own numbers: 24 petals for the hours of the day, an inner ring for the months (or days).
import { emblem } from './recapArt';
import { coverSteps, coverUrl } from './images';
import { spellTime, type Recap, type Title } from './recap';

async function picture(url: string | undefined, wide: number): Promise<HTMLImageElement | null> {
  if (!url) return null;
  for (const src of [...coverSteps(url, wide).reverse(), url]) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = coverUrl(src);
    const ok = await Promise.race([img.decode().then(() => true, () => false), new Promise<boolean>((r) => setTimeout(() => r(false), 6000))]);
    if (ok && img.naturalWidth) return img;
  }
  return null;
}

const W = 1080;
const H = 1920;
const FONT = "'Segoe UI Variable Display', 'Segoe UI', Roboto, system-ui, sans-serif";

export async function drawCard(r: Recap, name: string): Promise<Blob> {
  const css = getComputedStyle(document.documentElement);
  const v = (k: string) => css.getPropertyValue(k).trim();
  const hue = Number(v('--hue')) || 277;
  const sat = parseFloat(v('--acc-sat')) || 70;
  const hsl = (dh: number, l: number, a = 1, s = sat) => `hsla(${(hue + dh + 360) % 360}, ${s}%, ${l}%, ${a})`;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const x = canvas.getContext('2d')!;
  // Theme colours, as on the backdrop.
  x.fillStyle = v('--bg') || '#09080f';
  x.fillRect(0, 0, W, H);
  const glow = (cx: number, cy: number, rad: number, c: string, a: number) => {
    const g = x.createRadialGradient(cx, cy, 0, cx, cy, rad);
    g.addColorStop(0, c);
    g.addColorStop(1, 'transparent');
    x.globalAlpha = a;
    x.fillStyle = g;
    x.fillRect(0, 0, W, H);
    x.globalAlpha = 1;
  };
  glow(140, 120, 900, v('--t1'), 0.95);
  glow(1010, 560, 820, v('--t2'), 0.75);
  glow(300, 1720, 980, v('--t3'), 0.7);
  const font = (size: number, weight = 700) => (x.font = `${weight} ${size}px ${FONT}`);
  const spaced = (s: string) => ((x as any).letterSpacing = s);
  const text = (t: string, px: number, py: number, size: number, weight: number, color: string | CanvasGradient, max = W - 144) => {
    font(size, weight);
    let s = size;
    while (x.measureText(t).width > max && s > size * 0.55) font((s -= 2), weight);
    let out = t;
    while (x.measureText(out).width > max && out.length > 4) out = `${out.slice(0, -2).trimEnd()}…`;
    x.fillStyle = color;
    x.fillText(out, px, py);
  };
  const box = (px: number, py: number, w: number, h: number, rad: number) => {
    x.beginPath();
    x.roundRect(px, py, w, h, rad);
  };
  const soft = 'rgba(255,255,255,0.72)';

  // The emblem, half off the page behind the year.
  const e = emblem(r);
  x.save();
  x.translate(W - 210, 330);
  x.scale(3.3, 3.3);
  const pg = x.createRadialGradient(0, 0, 30, 0, 0, 100);
  pg.addColorStop(0, hsl(-10, 76, 0.95, Math.min(95, sat + 25)));
  pg.addColorStop(1, hsl(14, 46, 0.9));
  x.fillStyle = pg;
  for (const d of e.petals) x.fill(new Path2D(d));
  for (const p of e.ring) {
    x.fillStyle = `rgba(255,255,255,${(p.on * 0.9).toFixed(2)})`;
    x.fill(new Path2D(p.d));
  }
  x.restore();

  spaced('6px');
  text(name === 'You' ? 'MY RECAP' : name.toUpperCase(), 72, 128, 30, 650, soft, 560);
  spaced('-6px');
  const big = x.createLinearGradient(0, 150, 0, 380);
  big.addColorStop(0, '#fff');
  big.addColorStop(1, hsl(-10, 82, 1, 90));
  if (r.month === undefined) text(String(r.year), 62, 340, 230, 800, big, 640);
  else {
    text(r.label.split(' ')[0], 66, 290, 128, 800, big, 640);
    spaced('-2px');
    text(String(r.year), 72, 372, 70, 600, soft);
  }
  spaced('0px');
  text(r.persona.name, 72, 470, 54, 700, '#fff', 560);
  text(r.persona.why, 72, 520, 30, 500, soft, 620);

  // The favourites, the first one large.
  const tops: { t: Title; n: string }[] = [...r.anime.slice(0, 5).map((t) => ({ t, n: '' })), ...r.manga.slice(0, 5).map((t) => ({ t, n: '' }))];
  const lead = r.watched >= r.chapters * 300 || !r.manga.length ? r.anime : r.manga;
  const row = (lead.length >= 3 ? lead : tops.map((o) => o.t)).slice(0, 5);
  const pics = await Promise.all(row.map((t, i) => picture(t.cover, i ? 200 : 420)));
  const frame = (img: HTMLImageElement | null, px: number, py: number, w: number, h: number, rad: number, color?: string | null) => {
    x.save();
    x.shadowColor = 'rgba(0,0,0,0.55)';
    x.shadowBlur = 50;
    x.shadowOffsetY = 22;
    box(px, py, w, h, rad);
    x.fillStyle = color || hsl(0, 22);
    x.fill();
    x.restore();
    if (img) {
      x.save();
      box(px, py, w, h, rad);
      x.clip();
      const k = Math.max(w / img.naturalWidth, h / img.naturalHeight);
      x.drawImage(img, px + (w - img.naturalWidth * k) / 2, py + (h - img.naturalHeight * k) / 2, img.naturalWidth * k, img.naturalHeight * k);
      x.restore();
    }
    x.strokeStyle = 'rgba(255,255,255,0.2)';
    x.lineWidth = 2;
    box(px + 1, py + 1, w - 2, h - 2, rad - 1);
    x.stroke();
  };
  const top = 610;
  if (row[0]) frame(pics[0], 72, top, 396, 560, 34, row[0].color);
  row.slice(1).forEach((t, i) => frame(pics[i + 1], 504 + (i % 2) * 260, top + Math.floor(i / 2) * 290, 236, 270, 24, t.color));
  if (row[0]) {
    spaced('4px');
    text(lead === r.manga ? 'MOST READ' : 'MOST WATCHED', 72, top + 624, 26, 650, soft);
    spaced('-1px');
    text(row[0].name, 72, top + 684, 56, 750, '#fff');
    spaced('0px');
  }

  // Four numbers.
  const time = spellTime(r.seconds);
  const facts: [string, string][] = [];
  if (r.seconds >= 600) facts.push([time.n.toLocaleString('en'), time.unit]);
  if (r.episodes) facts.push([r.episodes.toLocaleString('en'), r.episodes === 1 ? 'episode' : 'episodes']);
  if (r.chapters) facts.push([r.chapters.toLocaleString('en'), r.chapters === 1 ? 'chapter' : 'chapters']);
  if (r.streak.best >= 2) facts.push([String(r.streak.best), 'days in a row']);
  if (facts.length < 4) facts.push([String(r.days), r.days === 1 ? 'day' : 'days']);
  if (facts.length < 4) facts.push([String(r.shows + r.series), 'titles']);
  const shown = facts.slice(0, 4);
  const cw = (W - 144 - 24) / 2;
  shown.forEach(([n, what], i) => {
    const px = 72 + (i % 2) * (cw + 24);
    const py = 1350 + Math.floor(i / 2) * 184;
    box(px, py, cw, 160, 30);
    x.fillStyle = 'rgba(255,255,255,0.09)';
    x.fill();
    x.strokeStyle = 'rgba(255,255,255,0.14)';
    x.lineWidth = 2;
    x.stroke();
    text(n, px + 32, py + 84, 70, 780, '#fff', cw - 64);
    text(what, px + 34, py + 128, 30, 500, soft, cw - 64);
  });
  if (r.genres.length) text(r.genres.slice(0, 3).map((g) => g.name).join('  ·  '), 72, 1784, 34, 600, '#fff');
  spaced('8px');
  text('LUMINA', 72, 1850, 26, 700, hsl(-10, 84, 1, 90));
  spaced('0px');
  return new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('The picture could not be drawn.'))), 'image/png'));
}
