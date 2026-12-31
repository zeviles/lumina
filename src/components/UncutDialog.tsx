// "Uncensored version": asks all your sources for an entry or a server that says it is one, and uses the one you pick.
import { useEffect, useState } from 'react';
import { isManga, titleOf, type Media } from '../lib/anilist';
import { mappingKey } from '../lib/extensions';
import { setManualSource, videoSources } from '../lib/autoSource';
import { sourcesFor } from '../lib/coverage';
import { CUT_NAMES, findUncut, type Cut, type UncutFind } from '../lib/uncut';
import { toast } from '../lib/toast';
import { getState, setState } from '../state';
import { Modal, Spinner } from './ui';

export function UncutDialog({ media, episode, onClose }: { media: Media; episode?: number; onClose: () => void }) {
  const [list, setList] = useState<UncutFind[]>([]);
  const [busy, setBusy] = useState(true);
  const manga = isManga(media);
  const [sources] = useState(() => (manga ? sourcesFor(media, 'manga') : (({ first, rest }) => [...first, ...rest])(videoSources(media))));
  useEffect(() => {
    let alive = true;
    void findUncut(media, sources, getState().settings.audio, (f) => alive && setList((l) => [...l, f].sort((a, b) => Number(b.cut === 'uncut') - Number(a.cut === 'uncut'))), () => alive, episode)
      .catch(() => {})
      .finally(() => alive && setBusy(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media.id]);
  const use = (f: UncutFind) => {
    const s = getState();
    const kind = manga ? 'manga' : 'anime';
    setState('mappings', { ...s.mappings, [mappingKey(media.id, f.ext.id, s.settings.audio, kind)]: { extId: f.ext.id, itemId: f.item.id, title: f.item.title, by: 'you' } });
    setState('preferredSource', { ...getState().preferredSource, [media.id]: f.ext.id });
    setManualSource(media.id, true);
    toast(`${titleOf(media)} now uses ${f.ext.name} (${CUT_NAMES[f.cut as Exclude<Cut, ''>]})`, 'success');
    onClose();
  };
  return (
    <Modal title="Uncensored version" onClose={onClose}>
      <p className="muted" style={{ margin: 0 }}>
        {busy ? `Asking ${sources.length} source${sources.length === 1 ? '' : 's'}…` : list.length ? 'Pick the one to use for this title.' : !sources.length ? 'You have no sources yet. Add one under Extensions.' : `${sources.length === 1 ? 'Your source doesn’t say it has' : `None of your ${sources.length} sources says it has`} an uncensored or Blu-ray version of this. Many titles only have one version.`}
      </p>
      {busy && !list.length && <div className="center-pad"><Spinner /></div>}
      <div className="match-results">
        {list.map((f) => (
          <button key={`${f.ext.id}:${f.item.id}`} className="match-item glass" onClick={() => use(f)}>
            <span>
              {f.item.title}
              <span className="muted"> · {f.ext.name}</span>
            </span>
            <span className="cut-tag">{CUT_NAMES[f.cut as Exclude<Cut, ''>]}</span>
          </button>
        ))}
      </div>
    </Modal>
  );
}
