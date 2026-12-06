// Lumina extension: public-domain animation from the Internet Archive (archive.org).

module.exports = {
  async search(query) {
    const q = `(${query}) AND mediatype:movies AND collection:(animationandcartoons OR classic_cartoons)`;
    const url =
      'https://archive.org/advancedsearch.php?q=' + encodeURIComponent(q) +
      '&fl[]=identifier&fl[]=title&fl[]=year&rows=40&output=json';
    const res = await fetch(url);
    if (!res.ok) throw new Error(`archive.org returned HTTP ${res.status}`);
    const data = await res.json();
    return data.response.docs.map((d) => ({
      id: d.identifier,
      title: Array.isArray(d.title) ? d.title[0] : d.title,
      year: d.year ? Number(d.year) : undefined,
      cover: `https://archive.org/services/img/${d.identifier}`,
    }));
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
