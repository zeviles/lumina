import { genreRow, moveRow, ROW_GENRES, rowName, rowOrder, setRows, toggleGenre, toggleRow } from '../lib/homeRows';
import { cx } from '../lib/util';
import { updateSettings, useAppState } from '../state';
import { IChevronL, IX } from './icons';
import { Modal, Toggle } from './ui';

/** Home: which rows show, and in what order. */
export function HomeRowsDialog({ onClose }: { onClose: () => void }) {
  const p = useAppState((s) => s.settings.homeRows);
  const unwanted = useAppState((s) => s.settings.notInterested);
  const list = rowOrder(p);
  return (
    <Modal title="Rows on Home" onClose={onClose}>
      <p className="muted small">Turn rows on or off and move them. The small arrow next to a row's name on Home folds it.</p>
      <div className="rows-edit">
        {list.map((id, i) => (
          <div key={id} className="rows-line">
            <span className="rows-move">
              <button className="icon-btn" disabled={i === 0} onClick={() => moveRow(id, -1)} aria-label={`Move ${rowName(id)} up`}><IChevronL size={16} style={{ transform: 'rotate(90deg)' }} /></button>
              <button className="icon-btn" disabled={i === list.length - 1} onClick={() => moveRow(id, 1)} aria-label={`Move ${rowName(id)} down`}><IChevronL size={16} style={{ transform: 'rotate(-90deg)' }} /></button>
            </span>
            <span>{rowName(id)}</span>
            {id.startsWith('g:') ? (
              <button className="icon-btn" onClick={() => toggleGenre(id.slice(2))} aria-label={`Remove ${rowName(id)}`}><IX size={15} /></button>
            ) : (
              <Toggle checked={!p?.off?.includes(id)} onChange={() => toggleRow(id)} label={rowName(id)} />
            )}
          </div>
        ))}
      </div>
      <h4 className="rows-add">Add a row</h4>
      <div className="tag-suggest">
        {ROW_GENRES.map((g) => (
          <button key={g} className={cx('pill', list.includes(genreRow(g)) && 'on')} aria-pressed={list.includes(genreRow(g))} onClick={() => toggleGenre(g)}>{g}</button>
        ))}
      </div>
      <div className="form-actions">
        {Object.keys(unwanted ?? {}).length > 0 && <button className="btn glass" onClick={() => updateSettings({ notInterested: {} })}>Show hidden titles again</button>}
        <button className="btn glass" onClick={() => setRows({ order: [], off: [], folded: [], genres: [] })}>Reset</button>
        <button className="btn primary" onClick={onClose}>Done</button>
      </div>
    </Modal>
  );
}
