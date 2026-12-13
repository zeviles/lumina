// Settings → Profile picture: characters from what you watch and read, built-in pets, or a picture of your own.
import { useEffect, useRef, useState } from 'react';
import { characterPictures, petPictures, pictureFromFile, setProfilePic, useProfileName, useProfilePic, type CharacterPic } from '../lib/profile';
import { toast } from '../lib/toast';
import { useAppState } from '../state';
import { Segmented, Spinner } from './ui';
import { cx } from '../lib/util';

type Tab = 'characters' | 'pets' | 'own';

export function ProfileSection() {
  const pic = useProfilePic();
  const name = useProfileName();
  const mine = useAppState((s) => s.settings.profilePic);
  const aniAvatar = useAppState((s) => s.auth?.user.avatar);
  const [open, setOpen] = useState(false);
  return (
    <section className="glass card-section">
      <h2>Profile picture</h2>
      <div className="setting-row profile-row">
        <div className="profile-current">
          {pic ? <img src={pic} alt="" referrerPolicy="no-referrer" /> : <span className="avatar-ph big">{name.slice(0, 1).toUpperCase()}</span>}
          <div>
            <div className="account-name">{name}</div>
            <div className="muted small">
              Shown in the sidebar and to your friends in watch parties, and synced to your other devices.
            </div>
          </div>
        </div>
        <div className="row-actions">
          <button className="btn primary sm" onClick={() => setOpen((x) => !x)}>
            {open ? 'Done' : 'Change'}
          </button>
          {mine && (
            <button className="btn glass sm" onClick={() => setProfilePic('')} title={aniAvatar ? 'Use your AniList picture again' : 'Remove'}>
              {aniAvatar ? 'Use AniList picture' : 'Remove'}
            </button>
          )}
        </div>
      </div>
      {open && <ProfilePicker current={mine} />}
    </section>
  );
}

function ProfilePicker({ current }: { current?: string }) {
  const [tab, setTab] = useState<Tab>('characters');
  return (
    <div className="profile-picker">
      <Segmented<Tab>
        value={tab}
        onChange={setTab}
        options={[
          { value: 'characters', label: 'From your anime' },
          { value: 'pets', label: 'Pets' },
          { value: 'own', label: 'Your own' },
        ]}
      />
      {tab === 'characters' ? <Characters current={current} /> : tab === 'pets' ? <Pets current={current} /> : <OwnPicture />}
    </div>
  );
}

function Pick({ url, label, sub, current }: { url: string; label: string; sub?: string; current?: string }) {
  return (
    <button
      className={cx('pfp-pick', current === url && 'on')}
      title={sub ? `${label} · ${sub}` : label}
      onClick={() => (setProfilePic(url), toast('Profile picture changed', 'success'))}
    >
      <img src={url} alt={label} loading="lazy" referrerPolicy="no-referrer" />
      <span>{label}</span>
    </button>
  );
}

function Characters({ current }: { current?: string }) {
  const [list, setList] = useState<CharacterPic[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    characterPictures().then(
      (l) => alive && setList(l),
      (e) => alive && (setError(String(e?.message ?? e)), setList([])),
    );
    return () => {
      alive = false;
    };
  }, []);
  if (!list) return <div className="center-pad"><Spinner size={22} /></div>;
  if (!list.length)
    return (
      <div className="muted center-pad">
        {error ? `Couldn’t load characters (${error}).` : 'Watch or read something first: characters from your titles show up here.'}
      </div>
    );
  return (
    <div className="pfp-grid">
      {list.map((c) => (
        <Pick key={c.id} url={c.url} label={c.name} sub={c.from} current={current} />
      ))}
    </div>
  );
}

function Pets({ current }: { current?: string }) {
  return (
    <div className="pfp-grid">
      {petPictures().map((p) => (
        <Pick key={p.name} url={p.url} label={p.name} current={current} />
      ))}
    </div>
  );
}

function OwnPicture() {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState('');
  const fromFile = async (f?: File) => {
    if (!f) return;
    setBusy(true);
    try {
      setProfilePic(await pictureFromFile(f));
      toast('Profile picture changed', 'success');
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className="pfp-own"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => (e.preventDefault(), void fromFile(e.dataTransfer.files[0]))}
    >
      <button className="btn primary" disabled={busy} onClick={() => input.current?.click()}>
        {busy ? 'Working…' : 'Choose a picture'}
      </button>
      <input ref={input} type="file" accept="image/*" hidden onChange={(e) => void fromFile(e.target.files?.[0] ?? undefined)} />
      <span className="muted small">or drop one here. It’s cut to a square and kept small.</span>
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          const u = link.trim();
          if (!/^https:\/\/\S+$/.test(u) || u.length > 500) return void toast('Paste an https:// link to a picture.', 'error');
          setProfilePic(u);
          setLink('');
          toast('Profile picture changed', 'success');
        }}
      >
        <input className="input" placeholder="…or paste a picture link (https://)" value={link} onChange={(e) => setLink(e.target.value)} />
        <button className="btn glass sm" type="submit">Use</button>
      </form>
    </div>
  );
}
