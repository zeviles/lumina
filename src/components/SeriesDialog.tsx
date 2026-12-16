import { useEffect, useMemo, useRef, useState } from 'react';
import type { Audio, ExtChapter, ExtEpisode } from '../types';
import { type Media } from '../lib/anilist';
import { seriesItem, seriesOf, type SeriesItem } from '../lib/series';
import { estimate, sampleUnit, type Sample } from '../lib/sizeEstimate';
import { knownSource, pending, queueSeries } from '../lib/seriesDownload';
import { useDownloadTasks } from '../lib/downloads';
import { cacheKeys, peekSaved, sourceChapters, sourceEpisodes } from '../lib/extensions';
import { updateSettings, useAppState } from '../state';
import { formatBytes, cx } from '../lib/util';
import { toast } from '../lib/toast';
import { Dialog } from './DownloadDialogs';
import { AudioToggle, Segmented, Spinner, Toggle } from './ui';
import { ICheck, IDownload } from './icons';

/** A title whose source is already open, with its list (also one that isn't on AniList). */
export interface OpenUnits {
  extId: string;
  itemId: string;
  mediaId: number;
  title: string;
  cover?: string;
  total?: number | null;
  progress: number;
  units: (ExtEpisode | ExtChapter)[];
}
type Preset = 'this' | 'seasons' | 'all';

const round = (n: number) => formatBytes(Math.round(n));
const GROUPS: { id: SeriesItem['group']; anime: string; manga: string }[] = [
  { id: 'season', anime: 'Seasons', manga: 'Manga' },
  { id: 'extra', anime: 'Movies, OVAs and specials', manga: 'Related manga' },
  { id: 'spinoff', anime: 'Spin-offs and other versions', manga: 'Spin-offs and other versions' },
];

/** Downloads a title, every season, or the whole series, with how much room it will take. */
export function SeriesDialog({ media, open, kind, start = 'this', unseenOnly = false, onClose }: { media?: Media | null; open?: OpenUnits; kind: 'anime' | 'manga'; start?: Preset; unseenOnly?: boolean; onClose: () => void }) {
  const manga = kind === 'manga';
  const word = manga ? 'chapter' : 'episode';
  const audio = useAppState((s) => s.settings.audio);
  const maxHeight = useAppState((s) => s.settings.dlMaxHeight);
  const wifiOnly = useAppState((s) => s.settings.dlWifiOnly);
  const original = useAppState((s) => s.settings.dlOriginalPages);
  const tasks = useDownloadTasks();
  const self = useMemo<SeriesItem>(() => {
    const own = open && { title: open.title, progress: open.progress, cover: open.cover, total: open.total };
    if (media) return { ...seriesItem(media, 'season', manga ? 'Manga' : 'This title'), ...own };
    return { id: open!.mediaId, kind, group: 'season', label: 'This title', units: null, ...own! };
  }, [media, open, kind, manga]);
  const [items, setItems] = useState<SeriesItem[]>([self]);
  const [loading, setLoading] = useState(!!media && media.id > 0);
  const [offline, setOffline] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(() => new Set([self.id]));
  const [unseen, setUnseen] = useState(unseenOnly);
  const touched = useRef(false);

  const idsFor = (p: Preset, list: SeriesItem[]) => new Set(list.filter((x) => p === 'all' || x.id === self.id || (p === 'seasons' && x.group === 'season')).map((x) => x.id));
  useEffect(() => {
    if (!media || media.id <= 0) return;
    let alive = true;
    seriesOf(media)
      .then((l) => {
        if (!alive) return;
        const list = l.map((x) => (x.id === self.id ? { ...x, progress: Math.max(x.progress, self.progress) } : x));
        setItems(list);
        if (!touched.current) setPicked(idsFor(start, list));
      })
      .catch(() => alive && setOffline(true))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media?.id]);

  // The real lists of titles that already have a source: an exact count, and something to measure.
  const [lists, setLists] = useState<Record<number, { extId: string; itemId: string; units: (ExtEpisode | ExtChapter)[] }>>({});
  const all = useMemo(() => (open ? { ...lists, [open.mediaId]: open } : lists), [open, lists]);
  useEffect(() => {
    let alive = true;
    setLists({});
    for (const x of items) {
      if (x.id === open?.mediaId) continue;
      const src = knownSource(x.id, x.kind, audio);
      if (!src) continue;
      const put = (units?: (ExtEpisode | ExtChapter)[] | null) => alive && units?.length && setLists((l) => ({ ...l, [x.id]: { ...src, units } }));
      put(peekSaved(manga ? cacheKeys.chapters(src.extId, src.itemId) : cacheKeys.episodes(src.extId, src.itemId, audio)));
      // Only this title's source is asked again: a long series would mean a burst of requests.
      if (x.id === self.id) void (manga ? sourceChapters(src.extId, src.itemId) : sourceEpisodes(src.extId, src.itemId, audio)).then(put, () => {});
    }
    return () => {
      alive = false;
    };
  }, [items, audio, manga, open?.mediaId, self.id]);

  // One episode (or chapter) is looked at, so the prediction fits the source and the quality.
  const base = all[self.id];
  const [sample, setSample] = useState<Sample | null>(null);
  const [measuring, setMeasuring] = useState(false);
  useEffect(() => {
    setSample(null);
    const list = base?.units;
    if (!list?.length) return setMeasuring(false);
    let alive = true;
    setMeasuring(true);
    const one = list.find((u) => u.number > self.progress) ?? list[Math.floor(list.length / 2)];
    void sampleUnit(kind, base.extId, one as ExtEpisode, { audio, maxHeight, minutes: self.minutes ?? 24, itemTitle: self.title }).then((s) => {
      if (!alive) return;
      setSample(s);
      setMeasuring(false);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base?.extId, base?.itemId, base?.units.length, audio, maxHeight, kind]);

  const [space, setSpace] = useState<{ free: number; total: number } | null>(null);
  useEffect(() => void window.lumina.dl.space().then(setSpace, () => {}), []);

  const rows = useMemo(
    () =>
      items.map((x) => {
        const after = unseen ? x.progress : 0;
        const job = { mediaId: x.id, kind: x.kind, after };
        const list = all[x.id]?.units;
        // Without the list, AniList's count stands in for it.
        const units = list ?? (x.units != null ? Array.from({ length: x.units }, (_, i) => ({ number: i + 1 })) : null);
        const count = units ? pending(job, units).length : null;
        const nothing = units?.length && !count ? (unseen && x.progress >= units.length ? (manga ? 'All read' : 'All watched') : 'Already downloaded') : '';
        return { x, count, nothing, total: units?.length ?? null, size: count ? estimate({ mediaId: x.id, kind: x.kind, count, minutes: x.minutes, maxHeight }, sample) : null };
      }),
    // `tasks` and `original` change what is pending and what a chapter takes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, all, unseen, sample, maxHeight, tasks, original, manga],
  );
  const chosen = rows.filter((r) => picked.has(r.x.id) && r.count !== 0);
  const bytes = chosen.reduce((n, r) => n + (r.size?.bytes ?? 0), 0);
  const count = chosen.reduce((n, r) => n + (r.count ?? 0), 0);
  const unknown = chosen.filter((r) => r.count == null).length;
  const basis = chosen.find((r) => r.size)?.size?.basis;
  const left = space ? space.free - bytes : null;
  const tight = left != null && left < 500_000_000;
  const preset = (['this', 'seasons', 'all'] as Preset[]).find((p) => {
    const ids = idsFor(p, items);
    return ids.size === picked.size && [...ids].every((id) => picked.has(id));
  });
  const choose = (p: Set<number>) => ((touched.current = true), setPicked(p));
  const seasons = items.filter((x) => x.group === 'season').length;
  const presets = [
    { value: 'this', label: manga ? 'This manga' : seasons > 1 ? 'This season' : 'This title' },
    ...(seasons > 1 ? [{ value: 'seasons', label: 'Every season' }] : []),
    ...(items.length > seasons ? [{ value: 'all', label: 'Everything' }] : []),
  ];

  const go = () => {
    queueSeries(
      chosen.map(({ x }) => {
        const l = all[x.id];
        return {
          mediaId: x.id,
          kind: x.kind,
          title: x.title,
          cover: x.cover,
          total: x.total,
          audio: manga ? undefined : (audio as Audio),
          maxHeight,
          after: unseen ? x.progress : 0,
          ...(l ? { extId: l.extId, itemId: l.itemId, units: l.units.map((u) => ({ id: u.id, number: u.number, title: u.title, ...('audio' in u && u.audio ? { audio: u.audio } : {}) })) } : {}),
        };
      }),
    );
    toast(count ? `Downloading ${count} ${word}${count === 1 ? '' : 's'}, about ${round(bytes)}` : 'Added to your downloads', 'success');
    onClose();
  };

  return (
    <Dialog title={manga ? 'Download manga' : 'Download for offline'} onClose={onClose} wide>
      <div className="dlx-form sd">
        <div className="sd-top">
          {presets.length > 1 && <Segmented<string> size="sm" value={preset ?? ''} onChange={(p) => choose(idsFor(p as Preset, items))} options={presets} />}
          <Segmented<string>
            size="sm"
            value={unseen ? 'new' : 'all'}
            onChange={(v) => setUnseen(v === 'new')}
            options={[
              { value: 'all', label: `All ${word}s` },
              { value: 'new', label: manga ? 'Unread' : 'Unwatched' },
            ]}
          />
          {!manga && <AudioToggle size="sm" />}
        </div>

        <div className="sd-list">
          {GROUPS.map((g) => {
            const list = rows.filter((r) => r.x.group === g.id);
            if (!list.length) return null;
            return (
              <section key={g.id}>
                {items.length > 1 && <h3>{g[kind]}</h3>}
                {list.map(({ x, count: n, nothing, total, size }) => {
                  const on = picked.has(x.id) && !nothing;
                  return (
                    <button
                      key={x.id}
                      role="checkbox"
                      aria-checked={on}
                      disabled={!!nothing}
                      className={cx('sd-row', on && 'on')}
                      onClick={() => {
                        const next = new Set(picked);
                        if (!next.delete(x.id)) next.add(x.id);
                        choose(next);
                      }}
                    >
                      <span className="sd-box">{on && <ICheck size={13} />}</span>
                      {x.cover ? <img src={x.cover} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="sd-noart" />}
                      <span className="sd-body">
                        <b>{x.group === 'season' && items.length > 1 && !manga ? x.label : x.title}</b>
                        <span className="muted small">
                          {[
                            x.group === 'season' ? '' : x.label,
                            n == null ? `${word}s counted when it starts` : total != null && n < total && n ? `${n} of ${total} ${word}s` : `${total ?? n} ${word}${(total ?? n) === 1 ? '' : 's'}`,
                            x.year,
                            x.group === 'season' && items.length > 1 && !manga ? x.title : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </span>
                      <span className="sd-size">{nothing || (size ? round(size.bytes) : '')}</span>
                    </button>
                  );
                })}
              </section>
            );
          })}
          {loading && (
            <div className="sd-load muted small">
              <Spinner size={16} /> Looking for the other seasons, movies and specials…
            </div>
          )}
          {offline && <div className="sd-load muted small">The rest of the series can't be listed right now (AniList didn't answer).</div>}
        </div>

        {!manga && (
          <div className="dlx-opt">
            <div>
              <b>Picture quality</b>
              <div className="muted small">The highest to download. Lower takes much less space.</div>
            </div>
            <select className="input glass" value={String(maxHeight)} onChange={(e) => updateSettings({ dlMaxHeight: Number(e.target.value) })} aria-label="Picture quality">
              <option value="0">Best there is</option>
              <option value="1080">1080p</option>
              <option value="720">720p</option>
              <option value="480">480p</option>
            </select>
          </div>
        )}
        {window.lumina.platform === 'android' && (
          <div className="dlx-opt">
            <div>
              <b>Only on Wi-Fi</b>
              <div className="muted small">Waits for Wi-Fi before starting the next {word}.</div>
            </div>
            <Toggle checked={wifiOnly} onChange={(v) => updateSettings({ dlWifiOnly: v })} label="Only on Wi-Fi" />
          </div>
        )}

        <div className="sd-foot">
        <div className={cx('sd-sum', tight && 'tight')}>
          <div className="sd-sum-top">
            <strong>{bytes ? `About ${round(bytes)}` : count || unknown ? 'Size not known yet' : 'Nothing to download'}</strong>
            <span className="muted small">
              {[count && `${count} ${word}${count === 1 ? '' : 's'}`, unknown && `${unknown} title${unknown === 1 ? '' : 's'} not counted`].filter(Boolean).join(' + ')}
            </span>
          </div>
          {space && (
            <>
              <div className="sd-bar" aria-hidden="true">
                <span className="used" style={{ flexGrow: space.total - space.free }} />
                <span className="add" style={{ flexGrow: Math.min(bytes, space.free) }} />
                <span style={{ flexGrow: Math.max(0, space.free - bytes) }} />
              </div>
              <div className={tight ? 'err-text small' : 'muted small'}>
                {tight
                  ? bytes > space.free
                    ? `Only ${round(space.free)} is free: that's about ${round(bytes - space.free)} short. Pick less or a lower quality, or it pauses when the device is nearly full.`
                    : `Leaves almost nothing of the ${round(space.free)} that is free.`
                  : `${round(space.free)} free now, about ${round(left!)} after this`}
              </div>
            </>
          )}
          <div className="muted small">
            {measuring
              ? 'Measuring how big this source\'s files are…'
              : basis === 'measured'
                ? `Predicted from a real ${word} of your source.`
                : basis === 'yours'
                  ? 'Predicted from your own downloads.'
                  : basis
                    ? `A rough prediction from usual ${word} sizes.`
                    : ''}
          </div>
        </div>
        <div className="form-actions">
          <button className="btn primary" disabled={!chosen.length} onClick={go}>
            <IDownload size={16} /> Download{count ? ` ${count} ${word}${count === 1 ? '' : 's'}` : ''}
          </button>
        </div>
        </div>
      </div>
    </Dialog>
  );
}
