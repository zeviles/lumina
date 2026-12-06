import { useEffect, useMemo, useState } from 'react';
import { clearExtLog, compareVersions, useExtLog } from '../lib/extensions';
import { availableMap, refreshRepos, useRepoData, useReposLoading } from '../lib/repos';
import { setShowAdult } from '../lib/pin';
import { toast } from '../lib/toast';
import { cx } from '../lib/util';
import { getState, setState, useAppState } from '../state';
import type { ContentType, ExtMeta, ExtSettingField, RepoResult } from '../types';
import { Modal, Segmented, Spinner, Toggle } from '../components/ui';
import { IExternal, IPlus, IPuzzle, IRefresh, ISettings, IShield, ITrash, IWarn } from '../components/icons';

type Tab = 'installed' | 'available' | 'repos';
type TypeFilter = 'all' | 'anime' | 'manga';

const BUILTIN = 'builtin:sample-repo';
const repoLabel = (url: string) => (url === BUILTIN ? 'Built-in sample repository' : url);
const TYPE_LABEL: Record<ContentType, string> = { anime: 'Anime', manga: 'Manga', multi: 'Anime + Manga' };
/** Aniyomi (anime) APKs run on the desktop through the Java bridge; Mihon APKs and Android don't yet. */
const runsApk = (e: ExtMeta) => e.apk === 'Aniyomi' && window.lumina.platform !== 'android';

export function Extensions() {
  const installed = useAppState((s) => s.installed);
  const disabled = useAppState((s) => s.disabledExts);
  const repos = useAppState((s) => s.repos);
  const showAdult = useAppState((s) => s.settings.showAdult);
  const repoData = useRepoData();
  const loading = useReposLoading();
  const [tab, setTab] = useState<Tab>(Object.keys(installed).length ? 'installed' : 'available');
  const [type, setType] = useState<TypeFilter>('all');
  const [q, setQ] = useState('');
  const [lang, setLang] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [settingsFor, setSettingsFor] = useState<ExtMeta | null>(null);
  const [logFor, setLogFor] = useState<ExtMeta | null>(null);

  useEffect(() => {
    void refreshRepos();
  }, [repos]);

  const available = useMemo(() => availableMap(repoData), [repoData]);
  const langs = useMemo(
    () => [...new Set([...available.values(), ...Object.values(installed)].map((e) => e.lang))].sort(),
    [available, installed],
  );

  const install = async (meta: ExtMeta, verb = 'Installed') => {
    setBusy(meta.id);
    try {
      setState('installed', await window.lumina.ext.install(meta), false);
      toast(`${verb} ${meta.name}`, 'success');
    } catch (e: any) {
      toast(`Couldn't install ${meta.name}: ${String(e.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`, 'error');
    } finally {
      setBusy(null);
    }
  };
  const uninstall = async (meta: ExtMeta) => {
    setBusy(meta.id);
    try {
      setState('installed', await window.lumina.ext.uninstall(meta.id), false);
      setState('disabledExts', getState().disabledExts.filter((x) => x !== meta.id));
      toast(`Uninstalled ${meta.name}`);
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(null);
    }
  };
  const setEnabled = (id: string, on: boolean) =>
    setState('disabledExts', on ? disabled.filter((x) => x !== id) : [...new Set([...disabled, id])]);

  const filterFn = (e: ExtMeta) =>
    (!lang || e.lang === lang) &&
    (type === 'all' || (e.type ?? 'anime') === type || e.type === 'multi') &&
    (!q.trim() || e.name.toLowerCase().includes(q.trim().toLowerCase()));

  const list =
    tab === 'installed'
      ? Object.values(installed).filter(filterFn)
      : [...available.values()].filter((e) => !installed[e.id]).filter(filterFn);
  list.sort((a, b) => a.name.localeCompare(b.name));
  const general = list.filter((e) => !e.nsfw);
  const adult = list.filter((e) => e.nsfw);
  const updates = Object.values(installed).filter((e) => {
    const remote = available.get(e.id);
    return remote && compareVersions(remote.version, e.version) > 0;
  });

  const renderItem = (e: ExtMeta) => {
    const remote = available.get(e.id);
    const isInstalled = !!installed[e.id];
    const hasUpdate = isInstalled && !!remote && compareVersions(remote.version, installed[e.id].version) > 0;
    const off = isInstalled && disabled.includes(e.id);
    return (
      <div key={e.id} className={cx('ext-item glass', off && 'off')}>
        {e.icon ? <img className="ext-icon" src={e.icon} alt="" /> : <div className="ext-icon ph"><IPuzzle size={20} /></div>}
        <div className="ext-body">
          <div className="ext-name">
            {e.name}
            <span className={cx('chip inline type', e.type ?? 'anime')}>{TYPE_LABEL[e.type ?? 'anime']}</span>
            {e.nsfw && <span className="chip adult inline">18+</span>}
            {e.apk && (
              <span
                className="chip inline"
                title={runsApk(e) ? 'Android APK plugin, run through the Aniyomi bridge' : `Android APK plugin: it only runs inside ${e.apk}`}
              >
                {e.apk} APK
              </span>
            )}
            {off && <span className="chip inline">Disabled</span>}
          </div>
          <div className="muted small">
            v{e.version} · {e.lang.toUpperCase()} · from {e.repoName ?? repoLabel(e.repo)}
            {e.sha256 ? ' · verified checksum' : ''}
          </div>
          {e.description && <div className="ext-desc small">{e.description}</div>}
        </div>
        <div className="ext-actions">
          {busy === e.id ? (
            <Spinner size={20} />
          ) : isInstalled ? (
            <>
              {hasUpdate && (
                <button className="btn sm primary" onClick={() => install(remote!, 'Updated')}>
                  Update to v{remote!.version}
                </button>
              )}
              <Toggle checked={!off} onChange={(v) => setEnabled(e.id, v)} label={off ? 'Enable' : 'Disable'} />
              <button className="icon-btn" title="Error log" onClick={() => setLogFor(e)}>
                <IWarn size={18} />
              </button>
              <button className="icon-btn" title="Extension settings" onClick={() => setSettingsFor(e)}>
                <ISettings size={18} />
              </button>
              <button className="icon-btn danger" title="Uninstall" onClick={() => uninstall(e)}>
                <ITrash size={18} />
              </button>
            </>
          ) : e.apk && runsApk(e) ? (
            <button className="btn sm primary" title="Runs the APK through Lumina's Java bridge" onClick={() => install(e)}>
              Install
            </button>
          ) : e.apk ? (
            <button
              className="btn sm glass"
              title={`Lumina can't run APK plugins. Download it to install in ${e.apk}.`}
              onClick={() => window.lumina.openExternal(e.script)}
            >
              <IExternal size={14} /> Download APK
            </button>
          ) : (
            <button className="btn sm primary" onClick={() => install(e)}>
              Install
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="page">
      <div className="page-head">
        <h1>Extensions</h1>
        <div className="row-actions">
          {updates.length > 0 && (
            <button
              className="btn sm primary"
              onClick={async () => {
                for (const u of updates) await install(available.get(u.id)!, 'Updated');
              }}
            >
              Update all ({updates.length})
            </button>
          )}
          <button className="icon-btn glass" onClick={() => refreshRepos(true)} title="Check repositories for updates">
            {loading ? <Spinner size={18} /> : <IRefresh size={18} />}
          </button>
        </div>
      </div>

      <div className="ext-toolbar">
        <Segmented<Tab>
          value={tab}
          onChange={setTab}
          options={[
            { value: 'installed', label: `Installed (${Object.keys(installed).length})` },
            { value: 'available', label: 'Available' },
            { value: 'repos', label: `Repositories (${repos.length})` },
          ]}
        />
        {tab !== 'repos' && (
          <>
            <Segmented<TypeFilter>
              size="sm"
              value={type}
              onChange={setType}
              options={[
                { value: 'all', label: 'All' },
                { value: 'anime', label: 'Anime' },
                { value: 'manga', label: 'Manga' },
              ]}
            />
            <input className="input glass" placeholder="Filter…" value={q} onChange={(e) => setQ(e.target.value)} />
            <select className="input glass" value={lang} onChange={(e) => setLang(e.target.value)}>
              <option value="">All languages</option>
              {langs.map((l) => (
                <option key={l} value={l}>
                  {l.toUpperCase()}
                </option>
              ))}
            </select>
          </>
        )}
      </div>

      {tab === 'repos' ? (
        <Repos data={repoData} />
      ) : (
        <>
          {tab === 'available' && repoData?.some((r) => r.error) && (
            <div className="warn-box glass small">
              <IWarn size={16} /> Some repositories couldn’t be loaded. See the Repositories tab for details.
            </div>
          )}
          <h3 className="group-head">
            General <span className="count">{general.length}</span>
          </h3>
          {general.length ? (
            <div className="ext-list">{general.map(renderItem)}</div>
          ) : (
            <div className="muted pad">{tab === 'available' && !loading ? 'Nothing new to install from your repositories.' : 'None.'}</div>
          )}

          <h3 className="group-head">
            <IShield size={16} /> 18+ <span className="count">{adult.length}</span>
          </h3>
          {showAdult ? (
            adult.length ? <div className="ext-list">{adult.map(renderItem)}</div> : <div className="muted pad">None.</div>
          ) : (
            <div className="adult-gate glass">
              <div>
                <b>{adult.length ? `${adult.length} 18+ extension${adult.length > 1 ? 's' : ''} hidden` : '18+ extensions are hidden'}</b>
                <div className="muted small">Turn on “Show 18+ content” to see and use them. You can turn it off again any time.</div>
              </div>
              <Toggle checked={false} onChange={() => void setShowAdult(true)} label="Show 18+ content" />
            </div>
          )}
        </>
      )}

      {settingsFor && <ExtSettings meta={settingsFor} onClose={() => setSettingsFor(null)} />}
      {logFor && <ExtLog meta={logFor} onClose={() => setLogFor(null)} />}
    </div>
  );
}

function Repos({ data }: { data: RepoResult[] | null }) {
  const repos = useAppState((s) => s.repos);
  const [url, setUrl] = useState('');
  const add = () => {
    const u = url.trim();
    if (!u) return;
    if (repos.includes(u)) return toast('That repository is already added');
    if (!/^(https?:\/\/|[a-zA-Z]:[\\/]|\/|\\\\|builtin:)/.test(u)) return toast('Enter a full link starting with https://, or a folder path', 'error');
    setState('repos', [...repos, u]);
    setUrl('');
    toast('Repository added', 'success');
  };
  const remove = (u: string) => setState('repos', repos.filter((r) => r !== u));
  return (
    <>
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input
          className="input glass"
          placeholder="Repository link: any .json (Lumina or Aniyomi/Mihon), a GitHub repo link, or a local folder"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <button className="btn primary">
          <IPlus size={16} /> Add
        </button>
      </form>
      <div className="ext-list">
        {repos.map((u) => {
          const d = data?.find((r) => r.url === u);
          return (
            <div key={u} className={cx('ext-item glass', d?.error && 'has-error')}>
              {d?.icon ? <img className="ext-icon" src={d.icon} alt="" /> : <div className="ext-icon ph"><IPuzzle size={20} /></div>}
              <div className="ext-body">
                <div className="ext-name">{d && !d.error ? d.name : repoLabel(u)}</div>
                <div className="muted small break">
                  {repoLabel(u)}
                  {d?.maintainer ? ` · by ${d.maintainer}` : ''}
                  {d?.version ? ` · v${d.version}` : ''}
                </div>
                {d?.error ? (
                  <div className="small err-text">{d.error}</div>
                ) : d?.apk ? (
                  <div className="small muted">
                    {d.extensions.length} Android APK plugins for {d.apk} ·{' '}
                    {d.apk === 'Aniyomi' && window.lumina.platform !== 'android'
                      ? 'run through the Aniyomi bridge'
                      : 'listed for reference, they can’t run in Lumina'}{' '}
                    ·{' '}
                    {d.extensions.filter((e) => e.nsfw).length} marked 18+
                  </div>
                ) : d ? (
                  <div className="small muted">
                    {d.extensions.length} extensions · {d.extensions.filter((e) => (e.type ?? 'anime') !== 'anime').length} manga ·{' '}
                    {d.extensions.filter((e) => e.nsfw).length} marked 18+
                  </div>
                ) : (
                  <div className="small muted">Loading…</div>
                )}
              </div>
              {d?.website && (
                <button className="icon-btn" title="Website" onClick={() => window.lumina.openExternal(d.website!)}>
                  <IExternal size={18} />
                </button>
              )}
              <button className="icon-btn danger" title="Remove repository" onClick={() => remove(u)}>
                <ITrash size={18} />
              </button>
            </div>
          );
        })}
        {!repos.length && <div className="muted pad">No repositories. Add one above.</div>}
      </div>
      {!repos.includes(BUILTIN) && (
        <button className="btn sm glass" onClick={() => setState('repos', [BUILTIN, ...repos])}>
          Re-add the built-in sample repository
        </button>
      )}
      <div className="help glass small">
        <b>What links work?</b> Lumina repositories are an <code>index.json</code> that lists JavaScript extensions (see the
        README for the format). You can also add Aniyomi, Mihon or Tachiyomi repositories (their <code>index.min.json</code>):
        their plugins are listed with an APK tag and a Download APK button, but they’re Android APKs that only run inside those
        apps, so Lumina can’t install or play from them. Extensions run in a sandbox, but only add repositories you trust.
        Lumina hosts no content.
      </div>
    </>
  );
}

function ExtSettings({ meta, onClose }: { meta: ExtMeta; onClose: () => void }) {
  const [fields, setFields] = useState<ExtSettingField[] | null>(null);
  const [values, setValues] = useState<Record<string, string | boolean>>(() => ({ ...(getState().extSettings[meta.id] ?? {}) }));
  useEffect(() => {
    window.lumina.ext.call(meta.id, '__settings', [], {}).then(
      (f) => setFields(Array.isArray(f) ? f : []),
      () => setFields([]),
    );
  }, [meta.id]);
  const save = () => {
    setState('extSettings', { ...getState().extSettings, [meta.id]: values });
    toast('Saved', 'success');
    onClose();
  };
  return (
    <Modal title={`${meta.name} settings`} onClose={onClose}>
      {!fields ? (
        <div className="center-pad"><Spinner /></div>
      ) : !fields.length ? (
        <div className="muted">This extension has no settings.</div>
      ) : (
        <div className="form">
          {fields.map((f) => (
            <label key={f.key} className={cx('field', f.type === 'toggle' && 'row')}>
              <span>{f.label}</span>
              {f.type === 'toggle' ? (
                <Toggle checked={!!values[f.key]} onChange={(v) => setValues({ ...values, [f.key]: v })} />
              ) : (
                <input
                  className="input glass"
                  type={f.type === 'password' ? 'password' : 'text'}
                  placeholder={f.placeholder}
                  value={String(values[f.key] ?? '')}
                  onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
                />
              )}
            </label>
          ))}
          <div className="form-actions">
            <button className="btn glass" onClick={onClose}>Cancel</button>
            <button className="btn primary" onClick={save}>Save</button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function ExtLog({ meta, onClose }: { meta: ExtMeta; onClose: () => void }) {
  const log = useExtLog(meta.id);
  return (
    <Modal title={`${meta.name}: error log`} onClose={onClose} wide>
      {!log.length ? (
        <div className="muted">No errors recorded. When this source fails, the details show up here.</div>
      ) : (
        <>
          <div className="log-list">
            {log.map((l, i) => (
              <div key={i} className="log-item glass">
                <div className="small muted">
                  {new Date(l.at).toLocaleString()} · <code>{l.method}({l.args.replace(/^\[|\]$/g, '')})</code>
                </div>
                <div className="err-text small break">{l.error}</div>
              </div>
            ))}
          </div>
          <div className="form-actions">
            <button className="btn glass" onClick={() => clearExtLog(meta.id)}>Clear log</button>
          </div>
        </>
      )}
    </Modal>
  );
}
