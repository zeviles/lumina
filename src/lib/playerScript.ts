// YouTube gives no video file to anyone, but it has a player made for other apps (the one trailers play in). What a shared
// video shows is read from that player: opened out of sight and without sound, gone through moment by moment, closed. This
// is what runs in it (electron/main.ts and LuminaNativePlugin.java open it, lib/videoClues.ts asks for the pictures).
// Nothing is saved, nothing gets around the player: when it shows an advert, wants a login or won't play here, it is left
// alone and the small pictures of the page have to do.
export const PLAYER_FROM = 'https://lumina.app/';
export const playerUrl = (id: string) => `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&mute=1&controls=0&playsinline=1`;
export const PLAYER_URL = /^https:\/\/www\.youtube-nocookie\.com\/embed\/[\w-]{6,20}\?[\w=&]*$/;

/** Takes `most` pictures spread over the video, two for a second of it at most. */
export const playerStart = (most: number) => `(() => {
  if (window.__shots) return;
  const s = (window.__shots = { list: [], of: 0, done: false });
  const W = (ms) => new Promise((r) => setTimeout(r, ms));
  (async () => {
    const from = Date.now();
    const player = () => document.querySelector('.html5-video-player');
    const advert = () => !!player()?.classList.contains('ad-showing');
    let v;
    for (;;) {
      v = document.querySelector('video');
      if (v && v.videoWidth && v.readyState >= 2 && !advert()) break;
      if (Date.now() - from > (document.querySelector('.ytp-error')?.innerText.trim() ? 6000 : 20000)) return void (s.why = 'not ready ' + document.querySelector('.ytp-error')?.innerText + (advert() ? ' advert' : ''));
      await W(120);
    }
    v.muted = true;
    const D = v.duration;
    if (!Number.isFinite(D) || D <= 0) return void (s.why = 'length ' + D);
    const n = Math.min(${Math.round(most)}, Math.max(6, Math.floor(D * 2)));
    s.of = n;
    const c = document.createElement('canvas');
    const shot = () => {
      const k = Math.min(1, 1280 / Math.max(v.videoWidth, v.videoHeight));
      c.width = Math.round(v.videoWidth * k);
      c.height = Math.round(v.videoHeight * k);
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      s.list.push({ at: Math.round(v.currentTime), jpg: c.toDataURL('image/jpeg', 0.88).slice(23) });
    };
    // Played in order and fast: jumping about makes the player throw away and fetch again what it has. Only a long video is
    // jumped through, and then forwards.
    const gap = D / n;
    const jump = D > 240;
    if (jump) v.pause();
    else {
      v.currentTime = 0;
      v.playbackRate = Math.min(6, Math.max(2, D / 12));
      void v.play().catch(() => {});
    }
    let moved = Date.now();
    let next = gap * 0.4;
    let last = -1;
    for (let i = 0; i < n; ) {
      if (advert()) return void (s.why = 'advert');
      if (s.list.length > 14) { if (!jump) v.pause(); await W(60); moved = Date.now(); continue; }
      if (Date.now() - moved > 9000) return void (s.why = 'stuck at ' + v.currentTime);
      if (jump) {
        const there = new Promise((ok) => { const t = setTimeout(() => ok(false), 6000); v.addEventListener('seeked', () => (clearTimeout(t), ok(true)), { once: true }); });
        v.currentTime = (i + 0.5) * gap;
        if (await there) { shot(); moved = Date.now(); }
        i++;
        continue;
      }
      if (v.ended || v.currentTime >= D - 0.15) break;
      if (v.paused) void v.play().catch(() => {});
      if (v.currentTime !== last) { last = v.currentTime; moved = Date.now(); }
      if (v.currentTime >= next && v.readyState >= 2) { shot(); i++; next = Math.max(next + gap, v.currentTime + gap * 0.5); }
      else await W(15);
    }
    v.pause();
  })().catch((e) => (s.why = String(e))).finally(() => (s.done = true));
})()`;
/** The pictures since the last time. */
export const PLAYER_TAKE = `(() => { const s = window.__shots; return JSON.stringify(s ? { shots: s.list.splice(0, 8), of: s.of, done: s.done && !s.list.length, why: s.why } : { shots: [], of: 0, done: false }); })()`;
