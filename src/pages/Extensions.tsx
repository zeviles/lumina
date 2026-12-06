import { useCallback, useEffect, useMemo, useState } from 'react';
import { compareVersions } from '../lib/extensions';
import { toast } from '../lib/toast';
import { cx } from '../lib/util';
import { getState, setState, updateSettings, useAppState } from '../state';
import type { ExtMeta, ExtSettingField, RepoResult } from '../types';
import { Modal, Segmented, Spinner, Toggle } from '../components/ui';
import { IPlus, IPuzzle, IRefresh, ISettings, IShield, ITrash } from '../components/icons';

type Tab = 'installed' | 'available' | 'repos';

const repoLabel = (url: string) => (url === 'builtin:sample-repo' ? 'Built-in sample repository' : url);

export function Extensions() {
  const installed = useAppState((s) => s.installed);
  const repos = useAppState((s) => s.repos);
  const showAdult = useAppState((s) => s.settings.showAdult);
  const [repoData, setRepoData] = useState<RepoResult[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<Tab>(Object.keys(installed).length ? 'installed' : 'available');
  const [q, setQ] = useState('');
  const [lang, setLang] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [settingsFor, setSettingsFor] = useState<ExtMeta | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setRepoData(await window.lumina.repos.fetch(getState().repos));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh, repos]);

  const available = useMemo(() => {
    const map = new Map<string, ExtMeta>();
    for (const r of repoData ?? []) for (const e of r.extensions) if (!map.has(e.id)) map.set(e.id, e);
    return map;
  }, [repoData]);

  const langs = useMemo(() => [...new Set([...available.values(), ...Object.values(installed)].map((e) => e.lang))].sort(), [available, installed]);

  const install = async (meta: ExtMeta, verb = 'Installed') => {
    setBusy(meta.id);
    try {
      setState('installed', await window.lumina.ext.install(meta), false);
      toast(`${verb} ${meta.name}`, 'success');
    } catch (e: any) {
      toast(`Couldn't install ${meta.name}: ${e.message}`, 'error');
    } finally {
      setBusy(null);
    }
  };
  const uninstall = async (meta: ExtMeta) => {
    setBusy(meta.id);
    try {
      setState('installed', await window.lumina.ext.uninstall(meta.id), false);
      toast(`Uninstalled ${meta.name}`);
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(null);
    }
  };

  const filterFn = (e: ExtMeta) =>
    (!lang || e.lang === lang) && (!q.trim() || e.name.toLowerCase().includes(q.trim().toLowerCase()));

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
    const hasUpdate = !!installed[e.id] && !!remote && compareVersions(remote.version, installed[e.id].version) > 0;
    return (
      <div key={e.id} className="ext-item glass">
        {e.icon ? <img className="ext-icon" src={e.icon} alt="" /> : <div className="ext-icon ph"><IPuzzle size={20} /></div>}
        <div className="ext-body">
          <div className="ext-name">
            {e.name}
            {e.nsfw && <span className="chip adult inline">18+</span>}
          </div>
          <div className="muted small">
            v{e.version} · {e.lang.toUpperCase()} · {e.repoName ?? repoLabel(e.repo)}
          </div>
          {e.description && <div className="ext-desc small">{e.description}</div>}
        </div>
        <div className="ext-actions">
          {busy === e.id ? (
            <Spinner size={20} />
          ) : installed[e.id] ? (
            <>
              {hasUpdate && (
                <button className="btn sm primary" onClick={() => install(remote!, 'Updated')}>
                  Update to v{remote!.version}
                </button>
              )}
              <button className="icon-btn" title="Extension settings" onClick={() => setSettingsFor(e)}>
                <ISettings size={18} />
              </button>
              <button className="icon-btn danger" title="Uninstall" onClick={() => uninstall(e)}>
                <ITrash size={18} />
              </button>
            </>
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
          <button className="icon-btn glass" onClick={refresh} title="Refresh repositories">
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
          <h3 className="group-head">
            General <span className="count">{general.length}</span>
          </h3>
          {general.length ? <div className="ext-list">{general.map(renderItem)}</div> : <div className="muted pad">None.</div>}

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
              <Toggle checked={false} onChange={() => updateSettings({ showAdult: true })} label="Show 18+ content" />
            </div>
          )}
        </>
      )}

      {settingsFor && <ExtSettings meta={settingsFor} onClose={() => setSettingsFor(null)} />}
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
          placeholder="Repository URL: …/index.json, a GitHub repo link, or a local folder"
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
            <div key={u} className="ext-item glass">
              <div className="ext-body">
                <div className="ext-name">{d && !d.error ? d.name : repoLabel(u)}</div>
                <div className="muted small">{repoLabel(u)}</div>
                {d?.error ? (
                  <div className="small err-text">{d.error}</div>
                ) : d ? (
                  <div className="small muted">
                    {d.extensions.length} extensions · {d.extensions.filter((e) => e.nsfw).length} marked 18+
                  </div>
                ) : null}
              </div>
              <button className="icon-btn danger" title="Remove repository" onClick={() => remove(u)}>
                <ITrash size={18} />
              </button>
            </div>
          );
        })}
        {!repos.length && <div className="muted pad">No repositories. Add one above.</div>}
      </div>
      <p className="muted small">
        Extensions are code that runs on your computer in a sandbox. Only add repositories you trust. Lumina hosts no
        content.
      </p>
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
