import { useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { DownloadTask } from '../types';
import { getState, updateSettings, useAppState, type DlSchedule } from '../state';
import { addSchedule, deletionOf, removeSchedule, scheduleDelete, scheduleTakes, setKeep, useDlSchedules } from '../lib/downloadRules';
import { removeDownloads } from '../lib/downloads';
import { formatBytes } from '../lib/util';
import { toast } from '../lib/toast';
import { Calendar, dayKey } from './Calendar';
import { Modal, Spinner, Toggle } from './ui';
import { ICalendar, ITrash } from './icons';

export const unitName = (t: DownloadTask) => `${t.kind === 'images' ? 'Chapter' : 'Episode'} ${t.episode}`;
export const countOf = (list: DownloadTask[]) => `${list.length} download${list.length === 1 ? '' : 's'}`;
export const sizeOf = (list: DownloadTask[]) => list.reduce((n, t) => n + t.bytes, 0);

const clock = (d: Date) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
/** "today", "tomorrow" or "Fri, Dec 18". */
export function shortDay(at: number): string {
  const d = new Date(at);
  const now = new Date();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const k = dayKey(d);
  return k === dayKey(now) ? 'today' : k === dayKey(tomorrow) ? 'tomorrow'
    : d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}
export const whenText = (at: number) => `${shortDay(at)}, ${clock(new Date(at))}`;

/** Over the whole app, whatever it was opened from (a glass card would otherwise trap it). */
export function Dialog(p: { title: string; onClose: () => void; wide?: boolean; children: ReactNode }) {
  return createPortal(<Modal {...p} />, document.querySelector('.app') ?? document.body);
}

const inDays = (n: number) => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
};
const inMonths = (n: number) => {
  const d = new Date();
  // The 31st plus one month is the last day of the next one, not a day in the month after.
  return new Date(d.getFullYear(), d.getMonth() + n, Math.min(d.getDate(), new Date(d.getFullYear(), d.getMonth() + n + 1, 0).getDate()));
};
const QUICK: { label: string; day: () => Date }[] = [
  { label: 'Tonight', day: () => inDays(0) },
  { label: 'Tomorrow', day: () => inDays(1) },
  { label: 'In a week', day: () => inDays(7) },
  { label: 'In 2 weeks', day: () => inDays(14) },
  { label: 'In a month', day: () => inMonths(1) },
];

/** Picks the day and time these downloads delete themselves. */
export function ScheduleDialog({ tasks, title, onClose, onDone }: { tasks: DownloadTask[]; title?: string; onClose: () => void; onDone?: () => void }) {
  const rules = useAppState((s) => s.downloadRules);
  const planned = tasks.filter((t) => rules[t.id]?.deleteAt);
  const [start] = useState(() => {
    const at = planned.length ? rules[planned[0].id].deleteAt! : 0;
    return at > Date.now() ? new Date(at) : null;
  });
  const [day, setDay] = useState<Date>(() => start ?? inDays(7));
  const [time, setTime] = useState(() => (start ? `${String(start.getHours()).padStart(2, '0')}:${String(start.getMinutes()).padStart(2, '0')}` : '23:59'));
  const [h, m] = time.split(':').map(Number);
  const at = time ? new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m).getTime() : NaN;
  const ok = at > Date.now();
  const finish = (text: string) => {
    toast(text, 'success');
    onDone?.();
    onClose();
  };
  return (
    <Dialog title="Schedule deletion" onClose={onClose}>
      <div className="dlx-form">
        <div className="muted">
          {title ? <b className="dlx-strong">{title}</b> : null}
          {title ? ' · ' : ''}
          {tasks.length === 1 ? unitName(tasks[0]) : countOf(tasks)} · {formatBytes(sizeOf(tasks))}
        </div>
        <div className="dlx-chips">
          {QUICK.map((q) => (
            <button key={q.label} className={dayKey(q.day()) === dayKey(day) ? 'pill on' : 'pill'} onClick={() => setDay(q.day())}>
              {q.label}
            </button>
          ))}
        </div>
        {/* The key moves the calendar to the month a quick choice lands in. */}
        <Calendar key={`${day.getFullYear()}-${day.getMonth()}`} value={day} onPick={setDay} futureOnly />
        <label className="dlx-time">
          <span>Time</span>
          <input type="time" className="input glass" value={time} onChange={(e) => setTime(e.target.value)} />
        </label>
        <p className={ok ? 'muted small' : 'err-text small'}>
          {ok ? 'If Lumina is closed at that time, they are deleted the next time it opens.' : 'Pick a time that is still to come.'}
        </p>
        <div className="form-actions">
          {planned.length > 0 && (
            <button className="btn glass" onClick={() => (scheduleDelete(planned.map((t) => t.id), null), finish('Scheduled deletion canceled'))}>
              Don't delete
            </button>
          )}
          <button className="btn primary" disabled={!ok} onClick={() => (scheduleDelete(tasks.map((t) => t.id), at), finish(`Deletes ${whenText(at)}`))}>
            <ICalendar size={16} /> {ok ? `Delete ${whenText(at)}` : 'Schedule'}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

/** Every deletion to come, by day. */
export function DeletionCalendar({ tasks, onClose }: { tasks: DownloadTask[]; onClose: () => void }) {
  const watch = useAppState((s) => s.watch);
  const readPos = useAppState((s) => s.readPos);
  const settings = useAppState((s) => s.settings);
  const downloadRules = useAppState((s) => s.downloadRules);
  const plans = useMemo(
    () =>
      tasks
        .map((t) => ({ t, d: deletionOf(t, { watch, readPos, settings, downloadRules }) }))
        .filter((x): x is { t: DownloadTask; d: { at: number; why: 'planned' | 'finished' } } => !!x.d)
        // Overdue ones (a title that's still open) go as soon as they can: today.
        .map((x) => ({ ...x, at: Math.max(x.d.at, Date.now()) }))
        .sort((a, b) => a.at - b.at || a.t.episode - b.t.episode),
    [tasks, watch, readPos, settings, downloadRules],
  );
  const marks = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of plans) m.set(dayKey(p.at), (m.get(dayKey(p.at)) ?? 0) + 1);
    return m;
  }, [plans]);
  const [day, setDay] = useState(() => new Date(plans[0]?.at ?? Date.now()));
  const here = plans.filter((p) => dayKey(p.at) === dayKey(day));
  return (
    <Dialog title="Deletion calendar" onClose={onClose} wide>
      <div className="dlx-cal-split">
        <Calendar value={day} onPick={setDay} marks={marks} futureOnly />
        <div className="dlx-cal-day">
          <h3>{day.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</h3>
          <div className="muted small">
            {here.length ? `${countOf(here.map((p) => p.t))} · ${formatBytes(sizeOf(here.map((p) => p.t)))} freed` : plans.length ? 'Nothing is deleted on this day.' : 'Nothing is scheduled. Open a title and choose Schedule to plan its deletion.'}
          </div>
          <div className="dlx-cal-list">
            {here.map(({ t, d }) => (
              <div key={t.id} className="dlx-cal-row">
                <div>
                  <b>{t.title}</b>
                  <div className="muted small">
                    {unitName(t)} · {d.at <= Date.now() ? 'as soon as it is closed' : clock(new Date(d.at))} · {d.why === 'planned' ? 'scheduled' : 'finished'}
                  </div>
                </div>
                <button className="btn sm glass" onClick={() => (d.why === 'planned' ? scheduleDelete([t.id], null) : setKeep([t.id], true))}>
                  {d.why === 'planned' ? 'Cancel' : 'Keep'}
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Dialog>
  );
}

const REPEAT: Record<DlSchedule['repeat'], string> = { once: 'Once', daily: 'Every day', weekly: 'Every week', monthly: 'Every month' };
const WHAT: Record<DlSchedule['what'], string> = { all: 'Every download', watched: 'Watched and read ones' };
const pad2 = (n: number) => String(n).padStart(2, '0');
const dateValue = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

/** Clean-ups on a schedule: every download, or only the finished ones, once or again and again. */
function ScheduledCleanups({ tasks }: { tasks: DownloadTask[] }) {
  const list = useDlSchedules();
  const watch = useAppState((s) => s.watch);
  const readPos = useAppState((s) => s.readPos);
  const settings = useAppState((s) => s.settings);
  const downloadRules = useAppState((s) => s.downloadRules);
  const [adding, setAdding] = useState(false);
  const [what, setWhat] = useState<DlSchedule['what']>('watched');
  const [repeat, setRepeat] = useState<DlSchedule['repeat']>('weekly');
  const [date, setDate] = useState(() => dateValue(inDays(1)));
  const [time, setTime] = useState('03:00');
  const [spareKept, setSpareKept] = useState(true);
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const at = date && time ? new Date(y, mo - 1, d, h, mi).getTime() : NaN;
  const ok = at > Date.now();
  const st = { watch, readPos, settings, downloadRules };
  /** What it would take if it ran now, as a hint. */
  const now = (s: DlSchedule) => scheduleTakes(s, tasks, st);
  return (
    <div className="dlx-opt dlx-sched">
      <div>
        <b>Scheduled clean-ups</b>
        <div className="muted small">
          Delete every download, or only the episodes you watched and chapters you read, at a time you choose: once, or every day, week or month. Anything still downloading or open stays.
        </div>
        {list.length > 0 && (
          <div className="dlx-sched-list">
            {list.map((s) => {
              const n = now(s);
              return (
                <div key={s.id} className="dlx-cal-row">
                  <div>
                    <b>{WHAT[s.what]}</b>
                    <div className="muted small">
                      {REPEAT[s.repeat]} · next {whenText(s.at)}
                      {s.spareKept ? ' · Kept ones stay' : ''} · now {n.length ? `${countOf(n)}, ${formatBytes(sizeOf(n))}` : 'nothing to delete'}
                    </div>
                  </div>
                  <button className="btn sm glass" onClick={() => removeSchedule(s.id)} aria-label={`Remove the clean-up of ${WHAT[s.what].toLowerCase()}`}>
                    Remove
                  </button>
                </div>
              );
            })}
          </div>
        )}
        {adding ? (
          <div className="dlx-sched-form">
            <select className="input glass" value={what} onChange={(e) => setWhat(e.target.value as DlSchedule['what'])} aria-label="What to delete">
              {Object.entries(WHAT).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <select className="input glass" value={repeat} onChange={(e) => setRepeat(e.target.value as DlSchedule['repeat'])} aria-label="How often">
              {Object.entries(REPEAT).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <input type="date" className="input glass" value={date} min={dateValue(new Date())} onChange={(e) => setDate(e.target.value)} aria-label={repeat === 'once' ? 'Day' : 'First day'} />
            <input type="time" className="input glass" value={time} onChange={(e) => setTime(e.target.value)} aria-label="Time" />
            <Toggle checked={spareKept} onChange={setSpareKept} label="Kept downloads stay" />
            <span className="small muted">Kept downloads stay</span>
            {what === 'all' && <p className="err-text small">Every download on this device{spareKept ? ' except the ones marked Keep' : ''} is deleted each time it runs.</p>}
            {!ok && <p className="err-text small">Pick a time that is still to come.</p>}
            <div className="form-actions">
              <button className="btn sm glass" onClick={() => setAdding(false)}>Cancel</button>
              <button
                className="btn sm primary"
                disabled={!ok}
                onClick={() => {
                  addSchedule({ what, repeat, at, spareKept });
                  setAdding(false);
                  toast(`${WHAT[what]}: deleted ${repeat === 'once' ? '' : REPEAT[repeat].toLowerCase() + ', first '}${whenText(at)}`, 'success');
                }}
              >
                <ICalendar size={14} /> Schedule
              </button>
            </div>
          </div>
        ) : (
          <button className="btn sm glass dlx-sched-add" onClick={() => setAdding(true)}>
            <ICalendar size={14} /> Add a clean-up
          </button>
        )}
      </div>
    </div>
  );
}

const CLEAN: [string, string][] = [
  ['-1', 'Never'],
  ['0', 'Right after'],
  ['1', 'After 1 day'],
  ['3', 'After 3 days'],
  ['7', 'After a week'],
  ['30', 'After 30 days'],
];

export function DownloadOptions({ tasks, onClose }: { tasks: DownloadTask[]; onClose: () => void }) {
  /** A choice that would delete some downloads at once waits for a yes. */
  const [ask, setAsk] = useState<{ days: number; due: DownloadTask[] } | null>(null);
  const choose = (d: number) => {
    const s = getState();
    const due = tasks.filter((t) => {
      const x = deletionOf(t, { ...s, settings: { ...s.settings, dlCleanDays: d } });
      return x?.why === 'finished' && x.at <= Date.now();
    });
    if (due.length) return setAsk({ days: d, due });
    setAsk(null);
    updateSettings({ dlCleanDays: d });
  };
  const days = useAppState((s) => s.settings.dlCleanDays);
  const original = useAppState((s) => s.settings.dlOriginalPages);
  const next = useAppState((s) => s.settings.autoDownloadNext);
  const maxHeight = useAppState((s) => s.settings.dlMaxHeight);
  const wifiOnly = useAppState((s) => s.settings.dlWifiOnly);
  const autoResume = useAppState((s) => s.settings.dlAutoResume);
  return (
    <Dialog title="Download options" onClose={onClose}>
      <div className="dlx-form">
        <div className="dlx-opt">
          <div>
            <b>Delete finished downloads</b>
            <div className="muted small">Episodes you watched and chapters you read to the end. Downloads marked Keep always stay.</div>
          </div>
          <select className="input glass" value={String(ask?.days ?? days)} onChange={(e) => choose(Number(e.target.value))} aria-label="Delete finished downloads">
            {CLEAN.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        {ask && (
          <div className="dlx-ask">
            <span>
              {countOf(ask.due)} you already finished ({formatBytes(sizeOf(ask.due))}) will be deleted now.
            </span>
            <button className="btn sm glass" onClick={() => setAsk(null)}>Cancel</button>
            <button className="btn sm danger" onClick={() => (updateSettings({ dlCleanDays: ask.days }), setAsk(null))}>Delete and turn on</button>
          </div>
        )}
        <ScheduledCleanups tasks={tasks} />
        <div className="dlx-opt">
          <div>
            <b>Picture quality</b>
            <div className="muted small">The highest episodes download in. Lower takes much less space.</div>
          </div>
          <select className="input glass" value={String(maxHeight)} onChange={(e) => updateSettings({ dlMaxHeight: Number(e.target.value) })} aria-label="Picture quality">
            <option value="0">Best there is</option>
            <option value="1080">1080p</option>
            <option value="720">720p</option>
            <option value="480">480p</option>
          </select>
        </div>
        {window.lumina.platform === 'android' && (
          <div className="dlx-opt">
            <div>
              <b>Queued titles only on Wi-Fi</b>
              <div className="muted small">A whole season or series waits for Wi-Fi before starting the next one.</div>
            </div>
            <Toggle checked={wifiOnly} onChange={(v) => updateSettings({ dlWifiOnly: v })} label="Queued titles only on Wi-Fi" />
          </div>
        )}
        <div className="dlx-opt">
          <div>
            <b>Original manga pages</b>
            <div className="muted small">Keeps every page exactly as the source sends it. Off: big pages become smaller JPEGs, which saves space. Applies to new downloads.</div>
          </div>
          <Toggle checked={original} onChange={(v) => updateSettings({ dlOriginalPages: v })} label="Original manga pages" />
        </div>
        <div className="dlx-opt">
          <div>
            <b>Continue paused downloads by themselves</b>
            <div className="muted small">
              Off: a download you pause stays paused until you press Continue. On: paused downloads carry on when Lumina starts or the connection comes back.
            </div>
          </div>
          <Toggle checked={!!autoResume} onChange={(v) => updateSettings({ dlAutoResume: v })} label="Continue paused downloads by themselves" />
        </div>
        <div className="dlx-opt">
          <div>
            <b>Download the next episodes</b>
            <div className="muted small">When you finish an episode, on Wi-Fi only.</div>
          </div>
          <select className="input glass" value={String(next ?? 0)} onChange={(e) => updateSettings({ autoDownloadNext: Number(e.target.value) })} aria-label="Download the next episodes">
            {['Off', '1 episode', '2 episodes', '3 episodes'].map((l, i) => <option key={l} value={i}>{l}</option>)}
          </select>
        </div>
      </div>
    </Dialog>
  );
}

export function DeleteDialog({ tasks, title, onClose, onDone }: { tasks: DownloadTask[]; title?: string; onClose: () => void; onDone?: () => void }) {
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    const r = await removeDownloads(tasks);
    if (r.count) toast(`Deleted ${r.count} download${r.count > 1 ? 's' : ''}: ${formatBytes(r.bytes)} freed`, 'success');
    if (r.count < tasks.length) toast(`${tasks.length - r.count} could not be deleted. Try again in a moment.`, 'error');
    onDone?.();
    onClose();
  };
  return (
    <Dialog title={tasks.length === 1 ? `Delete ${unitName(tasks[0]).toLowerCase()}?` : `Delete ${countOf(tasks)}?`} onClose={onClose}>
      <div className="dlx-form">
        <p className="muted">
          {title ? `${title}: ` : ''}this frees {formatBytes(sizeOf(tasks))} on this device. Your progress and history stay.
        </p>
        <div className="form-actions">
          <button className="btn glass" onClick={onClose}>Cancel</button>
          <button className="btn danger" disabled={busy} onClick={() => void go()}>
            {busy ? <Spinner size={16} /> : <ITrash size={16} />} Delete
          </button>
        </div>
      </div>
    </Dialog>
  );
}
