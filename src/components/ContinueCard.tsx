import { isManga, titleOf, type Media } from '../lib/anilist';
import type { ContinueItem } from '../lib/recommend';
import { formatTime } from '../lib/util';
import { toast } from '../lib/toast';
import { carryOn, navigate } from '../nav';
import { getState, updateSettings, useAppState } from '../state';
import { Cover } from './Cover';
import { IBook, IChevronR, IPlay, IX } from './icons';

/** Where you are in a title: the line under its name, and how far along the episode or chapter is. */
function usePlace(media: Media, c: ContinueItem) {
  const manga = isManga(media);
  const n = useAppState((s) => s.history.find((h) => h.mediaId === media.id)?.number);
  const w = useAppState((s) => (n != null && !manga ? s.watch[`${media.id}:${n}`] : undefined));
  const r = useAppState((s) => (n != null && manga ? s.readPos[`${media.id}:c${n}`] : undefined));
  const unit = manga ? 'Chapter' : 'Episode';
  if (c.next) return { line: c.next, part: 0 };
  if (w && w.d > 0 && w.t > 5 && w.t < w.d - 60) return { line: `${unit} ${n} · ${formatTime(w.t)} of ${formatTime(w.d)}`, part: w.t / w.d };
  if (r && r.page < r.total - 1) return { line: `${unit} ${n} · Page ${r.page + 1} of ${r.total}`, part: (r.page + 1) / r.total };
  return { line: `${unit} ${Math.max(Math.floor(c.progress), w || r ? Math.floor(n ?? 0) : 0) + 1} is next`, part: 0 };
}

/** Off the row until you watch or read it again. Your place, history and AniList stay as they are. */
function takeOff(c: ContinueItem) {
  const { id } = c.media;
  const put = (at?: number) => {
    const all = { ...getState().settings.contHidden };
    if (at) all[id] = at;
    else delete all[id];
    // Only the newest 200: older ones have long left the row.
    updateSettings({ contHidden: Object.fromEntries(Object.entries(all).sort((a, b) => b[1] - a[1]).slice(0, 200)) });
  };
  put(Math.max(Date.now(), c.at));
  toast(`${titleOf(c.media)} is off this row until you open it again`, 'info', { label: 'Undo', run: () => put() });
}

/** Goes on at the very second or page where you stopped, in one tap. The arrow opens the title's page instead. */
export function ContinueCard({ c }: { c: ContinueItem }) {
  const { media } = c;
  useAppState((s) => s.settings.titleLang);
  const { line, part } = usePlace(media, c);
  const blur = useAppState((s) => s.settings.blurAdult) && media.isAdult;
  return (
    <div className="cont" style={{ ['--accent' as any]: media.coverImage.color ?? undefined }}>
      <button className="cont-go" onClick={() => carryOn(media.id)} aria-label={`Continue ${titleOf(media)}, ${line}`}>
        <span className={blur ? 'cont-art blur-adult' : 'cont-art'}>
          <Cover media={media} wide={104} />
          <span className="cont-play">{isManga(media) ? <IBook size={18} /> : <IPlay size={18} />}</span>
        </span>
        <span className="cont-body">
          <b>{titleOf(media)}</b>
          <span className="small muted">{line}</span>
          {part > 0 && (
            <span className="cont-bar" aria-hidden>
              <span style={{ width: `${Math.round(part * 100)}%` }} />
            </span>
          )}
        </span>
      </button>
      <span className="cont-side">
        <button className="cont-info" onClick={() => takeOff(c)} title="Take off this row" aria-label={`Take ${titleOf(media)} off this row`}>
          <IX size={14} />
        </button>
        <button className="cont-info" onClick={() => navigate({ name: 'anime', id: media.id })} title="Open its page" aria-label={`Open the page of ${titleOf(media)}`}>
          <IChevronR size={16} />
        </button>
      </span>
    </div>
  );
}
