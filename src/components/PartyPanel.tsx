import { Avatar } from './Cover';
import { streamOnDiscord } from '../lib/discord';
import { useEffect, useRef, useState } from 'react';
import { backToScreening, endParty, getParty, joinParty, kickMember, leaveParty, PARTY_MAX, sendChat, setPartyLocked, startParty, usePartyState } from '../lib/party';
import { updateSettings, useAppState } from '../state';
import { toast } from '../lib/toast';
import { cx } from '../lib/util';
import { ICheck, ILock, IPlay, ISend, IShield, IUsers, IX } from './icons';
import { usePlayer } from '../nav';
import { Spinner } from './ui';

/** Start / join a party, then the members, invite code and chat. `compact` is the version inside the player. */
export function PartyPanel({ onClose, compact }: { onClose?: () => void; compact?: boolean }) {
  const p = usePartyState();
  const auth = useAppState((s) => s.auth);
  const partyName = useAppState((s) => s.settings.partyName);
  const inPlayer = !!usePlayer();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [copied, setCopied] = useState(false);
  const chatRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    chatRef.current?.scrollTo({ top: chatRef.current.scrollHeight });
  }, [p.chat.length]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(p.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast("Couldn't copy: select the code and copy it yourself.", 'error');
    }
  };

  const off = p.status === 'off' || p.status === 'error';
  return (
    <div className={cx('party-panel', compact && 'compact')} onClick={(e) => e.stopPropagation()}>
      <div className="party-head">
        <IUsers size={18} />
        <b>Watch party</b>
        {p.status === 'live' && (
          <span className="party-count">
            {p.members.length}/{PARTY_MAX}
          </span>
        )}
        <div className="spacer" />
        {onClose && (
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <IX size={16} />
          </button>
        )}
      </div>

      {off && (
        <div className="party-start">
          {p.status === 'error' && <div className="party-error">{p.error}</div>}
          <p className="muted small">
            Watch with up to {PARTY_MAX - 1} friends, in sync. Everyone streams from their own sources, and each person's AniList
            updates as they watch.
          </p>
          {window.lumina.streamOnDiscord && (
            <p className="muted small">
              Friends without Lumina?{' '}
              <button className="link" onClick={() => void streamOnDiscord()}>
                Stream on Discord
              </button>{' '}
              and choose Lumina under Applications.
            </p>
          )}
          {!auth && (
            <label className="party-field">
              <span>Your name</span>
              <input value={partyName} maxLength={24} placeholder="Guest" onChange={(e) => updateSettings({ partyName: e.target.value })} />
            </label>
          )}
          <button className="btn primary" disabled={busy} onClick={() => run(startParty)}>
            <IUsers size={15} /> Start a party
          </button>
          <div className="party-or">or join one</div>
          <form
            className="party-join"
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => joinParty(code));
            }}
          >
            <input
              className="party-code-input"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="Code, like K7M-4QP"
              spellCheck={false}
              autoCapitalize="characters"
              autoComplete="off"
              maxLength={40}
            />
            <button className="btn glass" disabled={busy || !code.trim()}>
              Join
            </button>
          </form>
          <div className="party-safe">
            <IShield size={13} /> Private and encrypted: only people with the code can join. Works between phones, tablets and PCs, on any network.
          </div>
        </div>
      )}

      {p.status === 'connecting' && (
        <div className="party-connecting">
          <Spinner size={22} /> {p.role === 'host' ? 'Starting the party…' : `Joining ${p.code}…`}
          <button className="btn sm ghost" onClick={() => leaveParty()}>
            Cancel
          </button>
        </div>
      )}

      {p.status === 'live' && (
        <>
          {p.lost && (
            <div className="party-lost" role="status">
              <Spinner size={15} /> {p.role === 'host' ? "You're offline. Waiting for your connection…" : 'Connection lost. Getting you back in…'}
            </div>
          )}
          {!compact && !inPlayer && p.playing && (
            <button className="btn primary party-back" onClick={() => (backToScreening(), onClose?.())}>
              <IPlay size={14} /> Back to the screening · {p.playing.title} ep {p.playing.ep}
            </button>
          )}
          {p.role === 'host' && (
            <div className="party-invite">
              <code className="party-code" title="Tell your friends this code">{p.code}</code>
              <button className="btn sm glass" onClick={copy}>
                {copied ? <ICheck size={13} /> : null} {copied ? 'Copied' : 'Copy invite'}
              </button>
            </div>
          )}
          <div className="party-members">
            {p.members.map((m) => (
              <div key={m.seat ?? m.id} className={cx('party-member', m.away && 'away')}>
                <Avatar src={m.avatar} none={<span className="party-ava">{m.name.slice(0, 1).toUpperCase()}</span>} />
                <span className="party-name">
                  {m.name}
                  {m.id === p.myId ? ' (you)' : ''}
                </span>
                {m.away && <span className="muted small">reconnecting…</span>}
                {m.host && <span className="tag">Host</span>}
                {p.role === 'host' && !m.host && (
                  <button className="icon-btn" title={`Remove ${m.name}`} onClick={() => kickMember(m.id)}>
                    <IX size={14} />
                  </button>
                )}
              </div>
            ))}
          </div>
          {p.playing ? (
            <div className="party-now muted small">
              Now: <b>{p.playing.title}</b> · Ep {p.playing.ep} {p.playing.paused ? '(paused)' : ''}
            </div>
          ) : (
            <div className="party-now muted small">{p.role === 'host' ? 'Play an episode and everyone follows.' : 'Waiting for the host to play something…'}</div>
          )}
          <div className="party-chat" ref={chatRef}>
            {p.chat.map((c, i) => (
              <div key={i} className={cx('party-msg', c.system && 'sys', c.from === p.myId && 'mine')}>
                {!c.system && <b>{c.name}</b>}
                <span>{c.text}</span>
              </div>
            ))}
          </div>
          <form
            className="party-send"
            onSubmit={(e) => {
              e.preventDefault();
              sendChat(msg);
              setMsg('');
            }}
          >
            <input value={msg} maxLength={300} onChange={(e) => setMsg(e.target.value)} onKeyDown={(e) => e.stopPropagation()} placeholder="Say something…" />
            <button className="icon-btn glass" aria-label="Send" disabled={!msg.trim()}>
              <ISend size={15} />
            </button>
          </form>
          <div className="party-foot">
            {p.role === 'host' && (
              <button className={cx('btn sm', p.locked ? 'primary' : 'glass')} onClick={() => setPartyLocked(!getParty().locked)}>
                <ILock size={13} /> {p.locked ? 'Locked' : 'Lock room'}
              </button>
            )}
            <div className="spacer" />
            {(p.role !== 'host' || p.members.some((m) => !m.host && !m.away)) && (
              <button className="btn sm ghost" onClick={() => void leaveParty()} title={p.role === 'host' ? 'The next person leads the party' : undefined}>
                Leave party
              </button>
            )}
            {p.role === 'host' && (
              <button className="btn sm ghost danger" onClick={() => void endParty()} title="Ends it for everyone">
                End party
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
