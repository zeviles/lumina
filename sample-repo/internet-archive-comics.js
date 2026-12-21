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
/** Between an item and one of its books in a chapter id. */
const SEP = '::';
/** The books in an item, in a natural order ("2" before "10"): one per zip of page scans. */
function booksOf(all) {
  return (all.files || [])
    .filter((f) => f.format === 'Single Page Processed JP2 ZIP' && /_jp2\.zip$/.test(f.name) && !f.name.includes('/'))
    .map((f) => f.name.replace(/_jp2\.zip$/, ''))
    .sort((x, y) => x.localeCompare(y, undefined, { numeric: true }));
}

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

  // An item can hold one book or many (one "_jp2.zip" of page scans each): every book is a chapter.
  async getChapters(id) {
    const all = await meta(id);
    const m = all.metadata || {};
    const date = m.publicdate ? Date.parse(m.publicdate) : undefined;
    const books = booksOf(all);
    if (books.length <= 1) return [{ id, number: 1, title: one(m.title) || id, date }];
    return books.map((book, i) => ({ id: id + SEP + book, number: i + 1, title: book, date }));
  },

  async getPages(chapterId) {
    const [id, wanted] = chapterId.split(SEP);
    const all = await meta(id);
    const books = booksOf(all);
    const book = wanted ?? books[0];
    // A book of its own is reached under its name; an item that is one book, under the item.
    const base = 'https://archive.org/download/' + encodeURIComponent(id) + (wanted ? '/' + encodeURIComponent(book) : '');
    let count = books.length <= 1 ? parseInt(one((all.metadata || {}).imagecount), 10) : 0;
    if (!count && book) {
      // Most items don't say how many pages they have: the list of page numbers does.
      const res = await fetch('https://archive.org/download/' + encodeURIComponent(id) + '/' + encodeURIComponent(book + '_page_numbers.json'));
      if (res.ok) count = ((await res.json()).pages || []).length;
    }
    if (!count && book) {
      // Older scans only have their scan list: the pages that are shown in the item's own reader.
      const res = await fetch('https://archive.org/download/' + encodeURIComponent(id) + '/' + encodeURIComponent(book + '_scandata.xml'));
      if (res.ok) count = ((await res.text()).match(/<page\b[\s\S]*?<\/page>/g) || []).filter((p) => !/<addToAccessFormats>\s*false/i.test(p)).length;
    }
    if (!count) throw new Error('This item has no page images.');
    return Array.from({ length: count }, (_, i) => ({ url: base + '/page/n' + i + '.jpg' }));
  },
};
