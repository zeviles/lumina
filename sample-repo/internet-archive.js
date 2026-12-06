// Lumina extension: public-domain animation from the Internet Archive (archive.org).

const COLLECTIONS = 'collection:(animationandcartoons OR classic_cartoons)';

async function find(query, page, sort) {
  const q = `${query ? `(${query}) AND ` : ''}mediatype:movies AND ${COLLECTIONS}`;
  const url =
    'https://archive.org/advancedsearch.php?q=' + encodeURIComponent(q) +
    '&fl[]=identifier&fl[]=title&fl[]=year&rows=40&page=' + (page || 1) + '&output=json' +
    (sort ? '&sort[]=' + encodeURIComponent(sort) : '');
  const res = await fetch(url);
  if (!res.ok) throw new Error(`archive.org returned HTTP ${res.status}`);
  const data = await res.json();
  const docs = data.response.docs;
  return {
    items: docs.map((d) => ({
      id: d.identifier,
      title: Array.isArray(d.title) ? d.title[0] : d.title,
      year: d.year ? Number(d.year) : undefined,
      cover: `https://archive.org/services/img/${d.identifier}`,
    })),
    hasNextPage: (page || 1) * 40 < data.response.numFound,
  };
}

module.exports = {
  search: (query, page) => find(query, page),
  getPopular: (page) => find('', page, 'downloads desc'),
  getLatest: (page) => find('', page, 'addeddate desc'),

  async getDetails(id) {
    const meta = await (await fetch(`https://archive.org/metadata/${encodeURIComponent(id)}`)).json();
    const m = meta.metadata || {};
    const one = (v) => (Array.isArray(v) ? v[0] : v);
    return {
      id,
      title: one(m.title) || id,
      cover: `https://archive.org/services/img/${id}`,
      description: String(one(m.description) || '').replace(/<[^>]+>/g, ''),
      studios: m.creator ? [].concat(m.creator) : undefined,
      genres: m.subject ? [].concat(m.subject).slice(0, 6) : undefined,
    };
  },

  async getEpisodes(id) {
    const res = await fetch(`https://archive.org/metadata/${encodeURIComponent(id)}`);
    const meta = await res.json();
    const seen = new Set();
    const videos = (meta.files || [])
      .filter((f) => /\.mp4$/i.test(f.name))
      .filter((f) => {
        const stem = f.name.replace(/(\.ia)?\.mp4$/i, '').replace(/_512kb$/i, '');
        if (seen.has(stem)) return false;
        seen.add(stem);
        return true;
      })
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    return videos.map((f, i) => ({
      id: `${id}/${f.name}`,
      number: i + 1,
      title: f.title || f.name.replace(/\.mp4$/i, '').replace(/[_-]+/g, ' '),
    }));
  },

  async getStreams(episodeId) {
    const path = episodeId.split('/').map(encodeURIComponent).join('/');
    return [{ url: `https://archive.org/download/${path}`, type: 'mp4', quality: 'Original' }];
  },
};
