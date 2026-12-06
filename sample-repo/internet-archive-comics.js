// Lumina extension: comics from the Internet Archive (archive.org) that are public domain or
// Creative Commons licensed. Each archive item is one "chapter".

const LICENSED = 'licenseurl:(*publicdomain* OR *creativecommons*)';
const BASE_Q = `mediatype:texts AND (collection:comics OR subject:comics OR subject:"comic books") AND ${LICENSED}`;

async function find(query, page, sort) {
  const q = (query ? `(${query}) AND ` : '') + BASE_Q;
  const url =
    'https://archive.org/advancedsearch.php?q=' + encodeURIComponent(q) +
    '&fl[]=identifier&fl[]=title&fl[]=year&rows=40&page=' + (page || 1) + '&output=json' +
    (sort ? '&sort[]=' + encodeURIComponent(sort) : '');
  const res = await fetch(url);
  if (!res.ok) throw new Error(`archive.org returned HTTP ${res.status}`);
  const data = await res.json();
  return {
    items: data.response.docs.map((d) => ({
      id: d.identifier,
      title: Array.isArray(d.title) ? d.title[0] : d.title,
      year: d.year ? Number(d.year) : undefined,
      cover: `https://archive.org/services/img/${d.identifier}`,
    })),
    hasNextPage: (page || 1) * 40 < data.response.numFound,
  };
}

async function meta(id) {
  const res = await fetch(`https://archive.org/metadata/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(`archive.org returned HTTP ${res.status}`);
  return res.json();
}

const one = (v) => (Array.isArray(v) ? v[0] : v);

module.exports = {
  search: (query, page) => find(query, page),
  getPopular: (page) => find('', page, 'downloads desc'),
  getLatest: (page) => find('', page, 'addeddate desc'),

  async getDetails(id) {
    const m = (await meta(id)).metadata || {};
    return {
      id,
      title: one(m.title) || id,
      cover: `https://archive.org/services/img/${id}`,
      description: String(one(m.description) || '').replace(/<[^>]+>/g, ''),
      authors: m.creator ? [].concat(m.creator) : undefined,
      genres: m.subject ? [].concat(m.subject).slice(0, 6) : undefined,
      status: 'FINISHED',
    };
  },

  async getChapters(id) {
    const m = (await meta(id)).metadata || {};
    return [{ id, number: 1, title: one(m.title) || id, date: m.publicdate ? Date.parse(m.publicdate) : undefined }];
  },

  async getPages(id) {
    const m = (await meta(id)).metadata || {};
    const count = parseInt(one(m.imagecount), 10);
    if (!count) throw new Error('This item has no page images.');
    return Array.from({ length: count }, (_, i) => ({ url: `https://archive.org/download/${encodeURIComponent(id)}/page/n${i}.jpg` }));
  },
};
