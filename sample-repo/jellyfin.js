// Lumina extension: Jellyfin (your own media server).
// API: getPopular(page) / getLatest(page) / search(query, page, filters) / getDetails(id) / getEpisodes(id) / getStreams(id).
// The host always passes ctx = { audio: 'sub' | 'dub', settings } as the last argument.

module.exports = {
  settings: [
    { key: 'server', label: 'Server URL', type: 'text', placeholder: 'http://192.168.1.10:8096' },
    { key: 'apiKey', label: 'API key (Dashboard → API Keys)', type: 'password' },
  ],

  async search(query, page, filters, ctx) {
    return list(ctx, page, `searchTerm=${encodeURIComponent(query)}&SortBy=SortName`);
  },

  async getPopular(page, ctx) {
    return list(ctx, page, 'SortBy=PlayCount,SortName&SortOrder=Descending');
  },

  async getLatest(page, ctx) {
    return list(ctx, page, 'SortBy=DateLastContentAdded,DateCreated&SortOrder=Descending');
  },

  async getDetails(id, ctx) {
    const { base, key } = cfg(ctx);
    const userId = await getUserId(ctx);
    const i = await jf(ctx, `/Users/${userId}/Items/${id}`);
    return {
      id: i.Id,
      title: i.Name,
      cover: `${base}/Items/${i.Id}/Images/Primary?maxHeight=600&api_key=${key}`,
      banner: (i.BackdropImageTags || []).length ? `${base}/Items/${i.Id}/Images/Backdrop?maxWidth=1600&api_key=${key}` : undefined,
      description: i.Overview,
      genres: i.Genres,
      studios: (i.Studios || []).map((s) => s.Name),
      status: i.Status,
    };
  },

  async getEpisodes(id, ctx) {
    const userId = await getUserId(ctx);
    const item = await jf(ctx, `/Users/${userId}/Items/${id}`);
    if (item.Type === 'Movie') return [{ id: item.Id, number: 1, title: item.Name, audio: audioOf(item.MediaStreams) }];
    const r = await jf(ctx, `/Shows/${id}/Episodes?UserId=${userId}&Fields=MediaStreams`);
    const regular = r.Items.filter((e) => (e.ParentIndexNumber ?? 1) > 0); // skip "Specials" (season 0)
    const seasons = new Set(regular.map((e) => e.ParentIndexNumber));
    return regular.map((e, i) => ({
      id: e.Id,
      number: seasons.size > 1 ? i + 1 : e.IndexNumber ?? i + 1,
      title: seasons.size > 1 ? `S${e.ParentIndexNumber}E${e.IndexNumber} · ${e.Name}` : e.Name,
      audio: audioOf(e.MediaStreams),
    }));
  },

  async getStreams(id, ctx) {
    const { base, key } = cfg(ctx);
    const userId = await getUserId(ctx);
    const item = await jf(ctx, `/Users/${userId}/Items/${id}`);
    const source = item.MediaSources[0];
    const streams = source.MediaStreams || [];
    const want = ctx.audio === 'dub' ? /^(eng|en)$/i : /^(jpn|ja)$/i;
    const audios = streams.filter((s) => s.Type === 'Audio');
    const pick = audios.find((s) => want.test(s.Language || '')) || audios.find((s) => s.IsDefault) || audios[0];
    const audioLabel = pick && /^(eng|en)$/i.test(pick.Language || '') ? 'dub' : 'sub';

    const subtitles = streams
      .filter((s) => s.Type === 'Subtitle' && s.IsTextSubtitleStream)
      .map((s) => ({
        url: `${base}/Videos/${id}/${source.Id}/Subtitles/${s.Index}/0/Stream.vtt?api_key=${key}`,
        lang: s.Language,
        label: s.DisplayTitle || s.Language || `Track ${s.Index}`,
      }));

    const session = Math.random().toString(36).slice(2);
    const hls =
      `${base}/Videos/${id}/master.m3u8?MediaSourceId=${source.Id}&api_key=${key}&DeviceId=lumina&PlaySessionId=${session}` +
      `&VideoCodec=h264&AudioCodec=aac&TranscodingMaxAudioChannels=2&SegmentContainer=ts&MaxStreamingBitrate=20000000` +
      (pick ? `&AudioStreamIndex=${pick.Index}` : '') +
      `&SubtitleMethod=External`;
    const direct = `${base}/Videos/${id}/stream?static=true&MediaSourceId=${source.Id}&api_key=${key}`;
    return [
      { url: hls, type: 'hls', quality: 'Auto', audio: audioLabel, subtitles },
      { url: direct, type: 'mp4', quality: 'Original file', audio: audioLabel, subtitles },
    ];
  },
};

const PAGE = 40;
async function list(ctx, page, query) {
  const { base, key } = cfg(ctx);
  const userId = await getUserId(ctx);
  const start = ((page || 1) - 1) * PAGE;
  const r = await jf(ctx, `/Users/${userId}/Items?${query}&IncludeItemTypes=Series,Movie&Recursive=true&StartIndex=${start}&Limit=${PAGE}&Fields=ProductionYear`);
  return {
    items: r.Items.map((i) => ({
      id: i.Id,
      title: i.Name,
      year: i.ProductionYear,
      cover: `${base}/Items/${i.Id}/Images/Primary?maxHeight=300&api_key=${key}`,
    })),
    hasNextPage: start + r.Items.length < (r.TotalRecordCount || 0),
  };
}

function cfg(ctx) {
  const base = String(ctx.settings.server || '').replace(/\/+$/, '');
  const key = String(ctx.settings.apiKey || '');
  if (!base || !key) throw new Error('Open Extensions → Jellyfin → settings and enter your server URL and API key.');
  return { base, key };
}

async function jf(ctx, path) {
  const { base, key } = cfg(ctx);
  const res = await fetch(base + path, { headers: { 'X-Emby-Token': key, Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Jellyfin returned HTTP ${res.status}`);
  return res.json();
}

let cachedUser = null;
async function getUserId(ctx) {
  if (cachedUser && cachedUser.key === ctx.settings.apiKey) return cachedUser.id;
  const users = await jf(ctx, '/Users');
  const user = users.find((u) => u.Policy && u.Policy.IsAdministrator) || users[0];
  if (!user) throw new Error('No users found on the Jellyfin server');
  cachedUser = { key: ctx.settings.apiKey, id: user.Id };
  return user.Id;
}

function audioOf(mediaStreams) {
  const langs = (mediaStreams || []).filter((s) => s.Type === 'Audio').map((s) => (s.Language || '').toLowerCase());
  const out = [];
  if (langs.some((l) => l === 'jpn' || l === 'ja')) out.push('sub');
  if (langs.some((l) => l === 'eng' || l === 'en')) out.push('dub');
  return out.length ? out : undefined;
}
