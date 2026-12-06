// Lumina extension: Komga (your own comics / manga server, https://komga.org).
// Manga API: getPopular(page) / getLatest(page) / search(query, page, filters) / getDetails(id) / getChapters(id) / getPages(chapterId).
// ctx = { settings } is always the last argument.

const PAGE = 30;

module.exports = {
  settings: [
    { key: 'server', label: 'Server URL', type: 'text', placeholder: 'http://192.168.1.10:25600' },
    { key: 'apiKey', label: 'API key (Account settings → API keys) — or use username + password', type: 'password' },
    { key: 'username', label: 'Username (optional)', type: 'text' },
    { key: 'password', label: 'Password (optional)', type: 'password' },
  ],

  async getFilters(ctx) {
    const libs = await km(ctx, '/api/v1/libraries').catch(() => []);
    return [
      {
        key: 'library',
        label: 'Library',
        type: 'select',
        options: [{ value: '', label: 'All libraries' }].concat(libs.map((l) => ({ value: l.id, label: l.name }))),
      },
      { key: 'unread', label: 'Unread only', type: 'toggle' },
    ];
  },

  search: (query, page, filters, ctx) => series(ctx, page, `search=${encodeURIComponent(query || '')}&sort=metadata.titleSort,asc`, filters),
  getPopular: (page, ctx) => series(ctx, page, 'sort=metadata.titleSort,asc'),
  getLatest: (page, ctx) => series(ctx, page, 'sort=lastModified,desc'),

  async getDetails(id, ctx) {
    const s = await km(ctx, `/api/v1/series/${id}`);
    const authors = [...new Set((s.booksMetadata?.authors || []).map((a) => a.name))];
    return {
      id: s.id,
      title: s.metadata?.title || s.name,
      cover: img(ctx, `/api/v1/series/${s.id}/thumbnail`),
      coverHeaders: authHeaders(ctx),
      description: s.metadata?.summary || s.booksMetadata?.summary,
      authors,
      genres: s.metadata?.genres,
      status: s.metadata?.status,
      nsfw: (s.metadata?.ageRating ?? 0) >= 18,
    };
  },

  async getChapters(id, ctx) {
    const r = await km(ctx, `/api/v1/series/${id}/books?unpaged=true&sort=metadata.numberSort,asc`);
    return r.content.map((b, i) => ({
      id: b.id,
      number: Number(b.metadata?.numberSort ?? b.number ?? i + 1),
      title: b.metadata?.title || b.name,
      date: b.metadata?.releaseDate ? Date.parse(b.metadata.releaseDate) : Date.parse(b.created),
    }));
  },

  async getPages(chapterId, ctx) {
    const pages = await km(ctx, `/api/v1/books/${chapterId}/pages`);
    const { base } = cfg(ctx);
    return pages.map((p) => ({ url: `${base}/api/v1/books/${chapterId}/pages/${p.number}`, headers: authHeaders(ctx) }));
  },
};

async function series(ctx, page, query, filters = {}) {
  const p = Math.max(0, (page || 1) - 1);
  let q = `${query}&page=${p}&size=${PAGE}`;
  if (filters.library) q += `&library_id=${encodeURIComponent(filters.library)}`;
  if (filters.unread) q += '&read_status=UNREAD&read_status=IN_PROGRESS';
  const r = await km(ctx, `/api/v1/series?${q}`);
  return {
    items: r.content.map((s) => ({
      id: s.id,
      title: s.metadata?.title || s.name,
      cover: img(ctx, `/api/v1/series/${s.id}/thumbnail`),
      coverHeaders: authHeaders(ctx),
      nsfw: (s.metadata?.ageRating ?? 0) >= 18,
    })),
    hasNextPage: !r.last,
  };
}

function cfg(ctx) {
  const base = String(ctx.settings.server || '').replace(/\/+$/, '');
  if (!base) throw new Error('Open Extensions → Komga → settings and enter your server URL and an API key (or username and password).');
  return { base };
}

function authHeaders(ctx) {
  const s = ctx.settings;
  if (s.apiKey) return { 'X-API-Key': String(s.apiKey) };
  if (s.username) return { Authorization: 'Basic ' + btoa(`${s.username}:${s.password || ''}`) };
  throw new Error('Komga needs an API key, or a username and password, in the extension settings.');
}

function img(ctx, path) {
  return `${cfg(ctx).base}${path}`;
}

async function km(ctx, path) {
  const { base } = cfg(ctx);
  const res = await fetch(base + path, { headers: { ...authHeaders(ctx), Accept: 'application/json' } });
  if (res.status === 401) throw new Error('Komga rejected the login. Check the API key / password in the extension settings.');
  if (!res.ok) throw new Error(`Komga returned HTTP ${res.status}`);
  return res.json();
}
