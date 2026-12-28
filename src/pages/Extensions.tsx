import { fitsLang, langName } from '../lib/lang';
import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { clearExtLog, compareVersions, useExtLog } from '../lib/extensions';
import { availableMap, extUpdates, refreshRepos, useRepoData, useReposLoading } from '../lib/repos';
import { setShowAdult } from '../lib/pin';
import { normalizeRepoInput } from '../lib/repoParse';
import { noteExtSettings, noteExtension, noteRepo, syncCloudNow, useCloudSyncStatus } from '../lib/cloudSync';
import { navigate, useKept } from '../nav';
import { toast } from '../lib/toast';
import { cx } from '../lib/util';
import { getState, setState, useAppState } from '../state';
import type { ContentType, ExtMeta, ExtSettingField, RepoResult } from '../types';
import { Modal, Segmented, Spinner, Toggle } from '../components/ui';
import { SourceIcon, extIconCandidates, repoIconCandidates } from '../components/SourceIcon';
import { ReplaceSource } from '../components/ReplaceSource';
import { openSourceSite } from '../lib/siteBrowser';
import { ICheck, IExternal, IGlobe, IMore, IPlus, IRefresh, ISearch, ISettings, IShield, ITrash, IWarn } from '../components/icons';
import { usePersisted } from '../lib/persist';

type Tab = 'installed' | 'available' | 'repos';
type TypeFilter = 'all' | 'anime' | 'manga';

const BUILTIN = 'builtin:sample-repo';
const repoLabel = (url: string) => (url === BUILTIN ? 'Built-in sample repository' : url);
const TYPE_LABEL: Record<ContentType, string> = { anime: 'Anime', manga: 'Manga', multi: 'Anime + Manga' };
/** Aniyomi (anime) and Mihon (manga) APKs run on the desktop through the Java bridge; not on Android yet. */
/** APK extensions run everywhere now: through the bridge on PC, natively on Android. */
const runsApk = (e: ExtMeta) => !!e.apk;

export function Extensions() {
  const installed = useAppState((s) => s.installed);
  const disabled = useAppState((s) => s.disabledExts);
  const offHere = useAppState((s) => s.offHere);
  const repos = useAppState((s) => s.repos);
  const showAdult = useAppState((s) => s.settings.showAdult);
  const repoData = useRepoData();
  const loading = useReposLoading();
  const [tab, setTab] = useState<Tab>(Object.keys(installed).length ? 'installed' : 'available');
  const [type, setType] = usePersisted<TypeFilter>('extensions.type', 'all');
  const [q, setQ] = useKept('q', '');
  const [lang, setLang] = useKept('lang', '');
  const [busy, setBusy] = useState<string | null>(null);
  const [settingsFor, setSettingsFor] = useState<ExtMeta | null>(null);
  const [logFor, setLogFor] = useState<ExtMeta | null>(null);
  const [adding, setAdding] = useState(false);
  const [replacing, setReplacing] = useState<ExtMeta | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);

  useEffect(() => {
    void refreshRepos();
  }, [repos]);

  const available = useMemo(() => availableMap(repoData), [repoData]);
  const langs = useMemo(
    () => [...new Set([...available.values(), ...Object.values(installed)].map((e) => e.lang))].sort((a, b) => fitsLang(a) - fitsLang(b) || langName(a).localeCompare(langName(b))),
    [available, installed],
  );

  const install = async (meta: ExtMeta, verb = 'Installed') => {
    setBusy(meta.id);
    try {
      setState('installed', await window.lumina.ext.install(meta), false);
      noteExtension(meta.id, true);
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
      noteExtension(meta.id, false);
      setEnabled(meta.id, true);
      toast(`Uninstalled ${meta.name}`);
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(null);
    }
  };
  /** Asks every repository for newer versions and says what came out. */
  const checkNow = async () => {
    const res = await refreshRepos(true).catch(() => null);
    const n = extUpdates(getState().installed, res).length;
    const bad = res ? res.filter((r) => r.error) : null;
    if (!bad) toast("Couldn't check for updates. Check your connection and try again.", 'error');
    else if (n) toast(`${n} extension update${n === 1 ? '' : 's'} found`, 'success');
    else if (bad.length) toast(`No updates found, but ${bad.map((r) => repoLabel(r.url)).join(', ')} couldn't be read`, 'error');
    else toast('All your extensions are up to date', 'success');
  };
  const setEnabled = (id: string, on: boolean) => {
    const s = getState();
    if (on && s.offHere.includes(id)) setState('offHere', s.offHere.filter((x) => x !== id));
    if (on ? s.disabledExts.includes(id) : !s.disabledExts.includes(id)) setState('disabledExts', on ? s.disabledExts.filter((x) => x !== id) : [...s.disabledExts, id]);
  };

  // Search matches every word against the name, site addresses, package id, language and repository.
  const query = useDeferredValue(q);
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const haystack = (e: ExtMeta) => `${e.name} ${e.id} ${e.lang} ${e.description ?? ''} ${e.repoName ?? ''}`.toLowerCase();
  const filterFn = (e: ExtMeta) =>
    // One for all languages has yours too.
    (!lang || e.lang === lang || /^(all|multi)$/i.test(e.lang)) &&
    (type === 'all' || (e.type ?? 'anime') === type || e.type === 'multi') &&
    (!words.length || words.every((w) => haystack(e).includes(w)));
  // Best matches first: names that start with the query, then names that contain it, then the rest.
  const rank = (e: ExtMeta) => {
    if (!words.length) return 0;
    const n = e.name.toLowerCase();
    return n.startsWith(words.join(' ')) ? 0 : words.every((w) => n.includes(w)) ? 1 : 2;
  };

  const list =
    tab === 'installed'
      ? Object.values(installed).filter(filterFn)
      : [...available.values()].filter(filterFn);
  list.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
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
    const offAll = isInstalled && disabled.includes(e.id);
    const off = offAll || (isInstalled && offHere.includes(e.id));
    return (
      <div key={e.id} className={cx('ext-item glass', off && 'off', menuFor === e.id && 'menu-open')}>
        <SourceIcon className="ext-icon" name={e.name} candidates={extIconCandidates(e, remote)} />
        <div className="ext-body">
          <div className="ext-name">
            <span className="ext-title">{e.name}</span>
            {e.nsfw && <span className="chip adult inline">18+</span>}
            {hasUpdate && <span className="chip inline ok">Update</span>}
            {off && <span className="chip inline">{offAll ? 'Off' : 'Off on this device'}</span>}
          </div>
          <div
            className="ext-meta"
            title={`From ${e.repoName ?? repoLabel(e.repo)}${e.apk ? ` · ${e.apk} APK` : ''}${e.sha256 ? ' · verified checksum' : ''}`}
          >
            {TYPE_LABEL[e.type ?? 'anime']} · {e.lang.toUpperCase()} · v{e.version}
          </div>
          {tab === 'available' && e.description && <div className="ext-desc">{e.description}</div>}
        </div>
        <div className="ext-actions">
          {busy === e.id ? (
            <Spinner size={20} />
          ) : isInstalled && tab === 'available' ? (
            hasUpdate ? (
              <button className="btn sm primary" onClick={() => install(remote!, 'Updated')}>
                Update
              </button>
            ) : (
              <span className="ext-installed">
                <ICheck size={15} /> Installed
              </span>
            )
          ) : isInstalled ? (
            <>
              {hasUpdate && (
                <button className="btn sm primary" onClick={() => install(remote!, 'Updated')} title={`Update to v${remote!.version}`}>
                  Update
                </button>
              )}
              <Toggle checked={!off} onChange={(v) => setEnabled(e.id, v)} label={off ? 'Turn on' : 'Turn off'} />
              <div className="ext-menu-wrap">
                <button className="icon-btn" title="More" aria-label={`More for ${e.name}`} onClick={() => setMenuFor(menuFor === e.id ? null : e.id)}>
                  <IMore size={18} />
                </button>
                {menuFor === e.id && (
                  <>
                    <div className="ext-menu-backdrop" onClick={() => setMenuFor(null)} />
                    <div className="ext-menu glass strong" role="menu">
                      <button role="menuitem" onClick={() => (setMenuFor(null), setSettingsFor(e))}>
                        <ISettings size={16} /> Settings
                      </button>
                      <button role="menuitem" onClick={() => (setMenuFor(null), void openSourceSite(e))}>
                        <IGlobe size={16} /> Open site
                      </button>
                      <button role="menuitem" onClick={() => (setMenuFor(null), setReplacing(e))}>
                        <ISearch size={16} /> Find a replacement
                      </button>
                      <button role="menuitem" onClick={() => (setMenuFor(null), setLogFor(e))}>
                        <IWarn size={16} /> Error log
                      </button>
                      <button role="menuitem" className="danger" onClick={() => (setMenuFor(null), void uninstall(e))}>
                        <ITrash size={16} /> Uninstall
                      </button>
                    </div>
                  </>
                )}
              </div>
            </>
          ) : e.apk && runsApk(e) ? (
            <button className="btn sm primary" onClick={() => install(e)}>
              Install
            </button>
          ) : e.apk ? (
            <button className="btn sm glass" title={`Download it to install in ${e.apk}.`} onClick={() => window.lumina.openExternal(e.script)}>
              <IExternal size={14} /> Download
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
          <button className="btn sm glass" onClick={() => setAdding(true)} title="Add one extension from a link or a file">
            <IPlus size={16} /> Add
          </button>
          <button className="btn sm glass" disabled={loading} onClick={() => void checkNow()} title="Check your repositories for newer versions">
            {loading ? <Spinner size={16} /> : <IRefresh size={16} />} Check for updates
          </button>
        </div>
      </div>

      <SyncBar />
      {replacing && <ReplaceSource source={replacing} onClose={() => setReplacing(null)} />}

      <div className="ext-tabs">
        <Segmented<Tab>
          value={tab}
          onChange={setTab}
          options={[
            { value: 'installed', label: `Installed · ${Object.keys(installed).length}` },
            { value: 'available', label: 'Extensions' },
            { value: 'repos', label: `Repos · ${repos.length}` },
          ]}
        />
      </div>
      {tab !== 'repos' && (
        <div className="ext-toolbar">
          <label className="ext-search input glass">
            <ISearch size={16} />
            <input type="search" placeholder={tab === 'installed' ? 'Search your extensions' : 'Search extensions or sites'} value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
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
          {langs.length > 1 && (
            <select className="input glass ext-lang" value={lang} onChange={(e) => setLang(e.target.value)} aria-label="Language">
              <option value="">Any language</option>
              {langs.map((l) => (
                <option key={l} value={l}>
                  {langName(l)}
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      {tab === 'repos' ? (
        <Repos data={repoData} />
      ) : (
        <>
          {tab === 'available' && repoData?.some((r) => r.error) && (
            <div className="warn-box glass small">
              <IWarn size={16} /> Some repositories couldn’t be loaded. See the Repositories tab for details.
            </div>
          )}
          {(adult.length > 0 && showAdult) && (
            <h3 className="group-head">
              General <span className="count">{general.length}</span>
            </h3>
          )}
          {general.length ? (
            <LazyList key={`g-${tab}-${type}-${lang}-${query}`} items={general} render={renderItem} />
          ) : (
            <div className="ext-empty muted">
              {words.length
                ? 'No extensions match that search.'
                : tab === 'installed'
                  ? <>Nothing installed yet. <button className="link" onClick={() => setTab('available')}>Get extensions</button></>
                  : !loading
                    ? <>Nothing to install yet. <button className="link" onClick={() => setTab('repos')}>Add a repo</button> or add an extension by link.</>
                    : 'Loading…'}
            </div>
          )}

          {showAdult && adult.length > 0 && (
            <>
              <h3 className="group-head">
                <IShield size={16} /> 18+ <span className="count">{adult.length}</span>
              </h3>
              <LazyList key={`a-${tab}-${type}-${lang}-${query}`} items={adult} render={renderItem} />
            </>
          )}
          {!showAdult && adult.length > 0 && (
            <div className="ext-adult-note muted small">
              <IShield size={14} /> {adult.length} 18+ extension{adult.length > 1 ? 's' : ''} hidden.{' '}
              <button className="link" onClick={() => void setShowAdult(true)}>
                Show
              </button>
            </div>
          )}
        </>
      )}

      {settingsFor && <ExtSettings meta={settingsFor} onClose={() => setSettingsFor(null)} />}
      {logFor && <ExtLog meta={logFor} onClose={() => setLogFor(null)} />}
      {adding && <AddExtension onClose={() => setAdding(false)} onAdded={() => setTab('installed')} />}
    </div>
  );
}

const cleanIpcError = (e: any) => String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '').replace(/^REPO_LINK: /, '');

type AddResult = { ok: boolean; kind: 'extension' | 'repo'; message: string };

async function addSingle(u: string): Promise<AddResult> {
  const r = await window.lumina.ext.addFrom(u);
  setState('installed', r.installed, false);
  noteExtension(r.meta.id, true);
  return { ok: true, kind: 'extension', message: `Installed ${r.meta.name}` };
}

/**
 * Adds whatever a link points to: a repository (any index format, GitHub / Gitea / jsDelivr link, deep link)
 * or a single extension (.apk / .js, also without a telling file name).
 */
async function addFromLink(u: string): Promise<AddResult> {
  if (!u) throw new Error('Paste a link first');
  if (!/^(https?:\/\/|file:|[a-zA-Z]:[\\/]|\/|\\\\|builtin:)/.test(u)) throw new Error('Enter a link (https://…, github.com/…, aniyomi://add-repo…) or a folder path');
  const fileLike = /\.(apk|js|ts)(?:$|[?#])/i.test(u) && !/\.json(?:$|[?#])/i.test(u);
  if (fileLike) return addSingle(u);
  if (getState().repos.includes(u)) throw new Error('That repository is already added');
  const [res] = await window.lumina.repos.fetch([u]);
  if (res?.error || !res?.extensions.length) {
    // Not a repository: perhaps a direct download of one extension (download?id=…, a short link).
    if (/^https?:/i.test(u)) {
      try {
        const one = await addSingle(u);
        return { ...one, message: `That link was a single extension: ${one.message.replace(/^Installed/, 'installed')}` };
      } catch {
        /* not an extension either: the repository's own error says more */
      }
    }
    // A kind that can never run here: keeping it wouldn't help.
    if (res?.error && /can’t run in Lumina|can run in Lumina|Stremio add-on that only|has to be set up first|isn’t a repository of any kind/.test(res.error)) throw new Error(res.error);
    if (res?.error) {
      // Kept so it loads once the site is reachable; the message says why it didn't now.
      (noteRepo(u, true), setState('repos', [...getState().repos, u]));
      return { ok: false, kind: 'repo', message: `Added, but it didn't load yet: ${res.error}` };
    }
    throw new Error('No extensions found at that link');
  }
  (noteRepo(u, true), setState('repos', [...getState().repos, u]));
  const anime = res.extensions.filter((e) => e.type === 'anime' || e.type === 'multi').length;
  const manga = res.extensions.length - anime;
  const parts = [anime && `${anime} anime`, manga && `${manga} manga`].filter(Boolean).join(', ');
  return { ok: true, kind: 'repo', message: `Added ${res.name}: ${parts || res.extensions.length} extensions` };
}

function Repos({ data }: { data: RepoResult[] | null }) {
  const repos = useAppState((s) => s.repos);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [dropping, setDropping] = useState(false);
  const desktop = window.lumina.platform !== 'android';
  const add = async (value = url) => {
    const u = normalizeRepoInput(value);
    if (!u) return;
    if (repos.includes(u)) return toast('That repository is already added');
    if (!/^(https?:\/\/|file:|[a-zA-Z]:[\\/]|\/|\\\\|builtin:)/.test(u)) return toast('Enter a link (https://…, github.com/…, mihon://add-repo…) or a folder path', 'error');
    setBusy(true);
    try {
      const r = await addFromLink(u);
      setUrl('');
      toast(r.message, r.ok ? 'success' : 'error');
    } catch (e: any) {
      toast(`Couldn't add it: ${cleanIpcError(e)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  const remove = (u: string) => {
    noteRepo(u, false);
    setState('repos', repos.filter((r) => r !== u));
  };
  const pick = async () => {
    const p = await window.lumina.repos.pickFile?.();
    if (p) await add(p);
  };
  // Drop a .pb (or index.json) file anywhere on the list to add it.
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDropping(false);
    const f = e.dataTransfer.files?.[0];
    const p = f && window.lumina.repos.pathForFile?.(f);
    if (p) void add(p);
    else {
      const text = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain');
      if (text) void add(text.split(/\r?\n/)[0]);
    }
  };
  return (
    <div
      className={cx('repos-pane', dropping && 'dropping')}
      onDragOver={(e) => {
        if (!desktop) return;
        e.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropping(false);
      }}
      onDrop={desktop ? onDrop : undefined}
    >
      {dropping && <div className="drop-hint glass strong">Drop a .pb or index.json file to add it as a repository</div>}
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input
          className="input glass"
          placeholder="Paste any repository or extension link (GitHub, jsDelivr, Gitea, aniyomi://, .apk, .pb…)"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          disabled={busy}
        />
        <button className="btn primary" disabled={busy || !url.trim()}>
          {busy ? <Spinner size={16} /> : <IPlus size={16} />} Add
        </button>
        {desktop && (
          <button type="button" className="btn glass" onClick={pick} disabled={busy} title="Add a .pb or index.json file from this PC">
            Choose file…
          </button>
        )}
      </form>
      <div className="ext-list">
        {repos.map((u) => {
          const d = data?.find((r) => r.url === u);
          return (
            <div key={u} className={cx('ext-item glass', d?.error && 'has-error')}>
              {u === BUILTIN ? (
                <div className="ext-icon src-icon builtin" title="Built-in"><span className="logo-mark" /></div>
              ) : (
                <SourceIcon className="ext-icon" name={d && !d.error ? d.name : repoLabel(u)} candidates={repoIconCandidates(u, d?.icon)} />
              )}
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
                    {window.lumina.platform !== 'android' ? 'run through the extension bridge' : 'run right in Lumina'}{' '}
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
        <b>What links work?</b> Almost any:
        <ul>
          <li>
            Lumina repositories (an <code>index.json</code> of JavaScript extensions), and Aniyomi, Mihon or Tachiyomi
            repositories in either index format (<code>index.min.json</code> or the newer <code>index.json</code>).
          </li>
          <li>
            A GitHub, GitLab or Codeberg repository link (any branch or folder), a GitHub <i>releases</i> page, or an app link
            like <code>mihon://add-repo?url=…</code>.
          </li>
          <li>A web page or folder listing that links to an index or to <code>.apk</code> files.</li>
          <li>
            A Protocol Buffers file (<code>.pb</code>, <code>.pb.gz</code>, or a Mihon / Aniyomi backup), by link
            {desktop ? ', from this PC, or dropped here' : ''}. Lumina loads every repository and extension it lists and
            keeps them up to date from it.
          </li>
          <li>
            Repositories and modules made for other apps: Mangayomi and AnymeX (the JavaScript ones), Sora and Luna, Miru,
            Seanime, and Stremio add-ons (their <code>manifest.json</code> link). Lumina sees which kind it is by itself.
          </li>
          <li>A direct link to one <code>.apk</code> or <code>.js</code> file installs that extension.</li>
          <li>Not possible: CloudStream, Aidoku and Paperback, whose extensions only run inside those apps.</li>
        </ul>
        {window.lumina.platform !== 'android'
          ? 'APK plugins run on PC through the extension bridge. '
          : 'Aniyomi and Mihon APK plugins run right in Lumina, nothing else to install. '}
        Only add repositories you trust. Lumina hosts no content.
      </div>
    </div>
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
    noteExtSettings(meta.id);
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
                  {l.n ? ` · ${l.n} times` : ''}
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

/** Adds one extension without a repository: a direct link or a local file (.apk or .js, see foreign.ts for the kinds). */
function AddExtension({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
  const [src, setSrc] = useState('');
  const [busy, setBusy] = useState(false);
  const desktop = window.lumina.platform !== 'android';
  const add = async (value = src) => {
    const v = value.trim();
    if (!v) return;
    setBusy(true);
    try {
      // A local file is always one extension; a link may also be a whole repository.
      const local = /^([a-zA-Z]:[\\/]|\/|\\\\)/.test(v);
      const r = local ? await addSingle(v) : await addFromLink(normalizeRepoInput(v));
      toast(r.message, r.ok ? 'success' : 'error');
      if (r.kind === 'extension') onAdded();
      onClose();
    } catch (e: any) {
      toast(`Couldn't add it: ${cleanIpcError(e)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  const pick = async () => {
    const p = await window.lumina.ext.pickFile();
    if (p) {
      setSrc(p);
      await add(p);
    }
  };
  return (
    <Modal title="Add an extension" onClose={onClose}>
      <p className="muted small">
        Paste any link and Lumina works out what it is:
        {desktop
          ? ' an Aniyomi or Mihon .apk, a .js extension, a Stremio add-on, or a whole repository (Lumina, Aniyomi, Mihon, Mangayomi, Sora, Miru or Seanime). You can also choose a file.'
          : ' an Aniyomi or Mihon .apk, a .js extension, a Stremio add-on, or a whole repository (Lumina, Aniyomi, Mihon, Mangayomi, Sora, Miru or Seanime).'}{' '}
        A plain website link won't work: Lumina needs an extension that knows how that site lists episodes and finds its
        videos.
      </p>
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <input
          className="input glass"
          autoFocus
          placeholder="Extension or repository link"
          value={src}
          onChange={(e) => setSrc(e.target.value)}
          disabled={busy}
        />
        <button className="btn primary" disabled={busy || !src.trim()}>
          {busy ? <Spinner size={16} /> : <IPlus size={16} />} Add
        </button>
      </form>
      {desktop && (
        <button className="btn glass" onClick={pick} disabled={busy}>
          Choose a file…
        </button>
      )}
      <p className="muted small">Only add extensions you trust: they run with full network access.</p>
    </Modal>
  );
}

/** Renders a long extension list in batches as you scroll, so big repositories stay quick. */
function LazyList({ items, render }: { items: ExtMeta[]; render: (e: ExtMeta) => ReactNode }) {
  const [limit, setLimit] = useState(60);
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((x) => x.isIntersecting)) setLimit((n) => n + 60);
    }, { rootMargin: '600px' });
    io.observe(el);
    return () => io.disconnect();
  }, [limit >= items.length]);
  return (
    <>
      <div className="ext-list">{items.slice(0, limit).map(render)}</div>
      {limit < items.length && <div ref={sentinel} className="muted pad small">Loading more… ({items.length - limit} left)</div>}
    </>
  );
}

/** One line that says whether this device's extensions follow you to your other devices, with Sync now. */
function SyncBar() {
  const auth = useAppState((st) => st.auth);
  const on = useAppState((st) => (st.settings.aniCloudSync ?? true) && !st.settings.incognito);
  const status = useCloudSyncStatus();
  const [busy, setBusy] = useState(false);
  if (!auth)
    return (
      <div className="sync-bar glass">
        <span>Log in to AniList and your extensions follow you to your phone, PC and tablet.</span>
        <button className="btn sm glass" onClick={() => navigate({ name: 'settings', tab: 'content' })}>
          Log in
        </button>
      </div>
    );
  if (!on) return null;
  return (
    <div className="sync-bar glass">
      <span>
        <b>Synced across your devices</b> · {status.replace(/^Last synced/, 'last synced') || 'with your AniList account'}
      </span>
      <button
        className="btn sm glass"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            toast(await syncCloudNow(), 'success');
          } catch (e: any) {
            toast(`Sync failed: ${e.message}`, 'error');
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? <Spinner size={14} /> : <IRefresh size={14} />} Sync now
      </button>
    </div>
  );
}
