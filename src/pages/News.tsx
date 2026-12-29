import { useCallback, useEffect, useState } from 'react';
import { fetchNews, NEWS_NAME, peekNews, type NewsFrom, type NewsItem } from '../lib/news';
import { useKept } from '../nav';
import { SourceImg } from '../components/Cover';
import { Empty, ErrorBox, Segmented, Spinner } from '../components/ui';
import { INews, IRefresh } from '../components/icons';

const when = (at: number) => {
  if (!at) return '';
  const h = Math.floor((Date.now() - at) / 3600_000);
  return h < 1 ? 'just now' : h < 24 ? `${h} h ago` : h < 24 * 7 ? `${Math.floor(h / 24)} d ago` : new Date(at).toLocaleDateString();
};

export function News() {
  const [items, setItems] = useState<NewsItem[] | null>(() => peekNews()?.items ?? null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [from, setFrom] = useKept<'all' | NewsFrom>('from', 'all');
  const load = useCallback((fresh = false) => {
    let alive = true;
    setBusy(true);
    setError('');
    fetchNews(fresh)
      .then((n) => alive && setItems(n), (e) => alive && setError(e.message))
      .finally(() => alive && setBusy(false));
    return () => void (alive = false);
  }, []);
  useEffect(() => load(), [load]);
  const list = (items ?? []).filter((n) => from === 'all' || n.from === from);
  return (
    <div className="page news">
      <div className="page-head">
        <h1>News</h1>
        <div className="row-actions">
          <Segmented<'all' | NewsFrom>
            size="sm"
            value={from}
            onChange={setFrom}
            options={[
              { value: 'all', label: 'All' },
              { value: 'crunchyroll', label: 'Crunchyroll' },
              { value: 'mal', label: 'MyAnimeList' },
            ]}
          />
          <button className="icon-btn glass" onClick={() => load(true)} disabled={busy} aria-label="Refresh the news">
            {busy ? <Spinner size={14} /> : <IRefresh size={16} />}
          </button>
        </div>
      </div>
      {error && !items?.length ? (
        <ErrorBox error={error} onRetry={() => load(true)} />
      ) : !items ? (
        <div className="center-fill"><Spinner /></div>
      ) : !list.length ? (
        <Empty icon={<INews size={28} />} title="No news right now" />
      ) : (
        <div className="news-grid">
          {list.map((n, i) => (
            <button key={n.url} className={i === 0 ? 'news-card glass first' : 'news-card glass'} onClick={() => void window.lumina.openExternal(n.url)} title={`Read it on ${NEWS_NAME[n.from]}`}>
              <span className="news-art">
                <SourceImg src={n.image} wide={i === 0 ? 700 : 340} none={<INews size={30} />} />
              </span>
              <span className="news-body">
                <span className="small muted">{[NEWS_NAME[n.from], when(n.at)].filter(Boolean).join(' · ')}</span>
                <b>{n.title}</b>
                {n.text && <span className="news-text muted">{n.text}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
