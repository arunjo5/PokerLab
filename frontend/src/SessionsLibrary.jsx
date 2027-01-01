import { useEffect, useState } from 'react';
import { Archive, Pencil, Trash2 } from 'lucide-react';
import { listSessions, writeSession } from './sessionArchive.js';
import { ConfirmDialog, ModalDialog } from './ConfirmDialog.jsx';
import { playedDay } from './historyDates.js';
import { dateInName, fitLabel, sessionName } from './sessionStats.js';
import { IMPORT_VERSION } from './saveSession.js';
import { useStatsRevision } from './statsHands.js';
import './sessionStorage.css';

const count = n => n.toLocaleString('en-US');
const slots = n => count(n) + (n === 1 ? ' replay' : ' replays');

function Rename({ session, cancel, commit }) {
  const [label, setLabel] = useState(sessionName(session));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function rename(event) {
    event.preventDefault();
    if (busy || !fitLabel(label)) return;
    setBusy(true);
    try { await commit({ op: 'rename', id: session.id, label: fitLabel(label) }); }
    catch (e) { setError(e.message); setBusy(false); }
  }
  return <ModalDialog title="Rename session" className="ss-modal" onCancel={() => !busy && cancel()}>
    <form onSubmit={rename}>
      <h2>Rename session</h2>
      <label className="ss-field">Session name<input value={label} required maxLength={100} data-initial-focus
        onChange={e => setLabel(e.target.value)}/></label>
      {error && <p role="alert">{error}</p>}
      <footer><button className="btn btn-ghost" type="button" onClick={cancel} disabled={busy}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || !fitLabel(label)}>Save name</button></footer>
    </form>
  </ModalDialog>;
}

function ArchiveReplays({ session, cancel, commit }) {
  const [keep, setKeep] = useState(true);
  const freed = session.replays - (keep ? session.favorites : 0);
  return <ConfirmDialog title="Archive replays?" action={'Archive ' + slots(freed)}
    disabled={!freed} onCancel={cancel} onConfirm={() => commit({ op: 'archive', id: session.id, keepFavorites: keep })}>
    Free {count(freed)} {freed === 1 ? 'slot' : 'slots'} from <b>{sessionName(session)}</b>. Your report, bankroll and training history stay.
    <p><strong>{session.observations === 0 ? 'No table observations are saved for this session.' : 'Saved table observations stay.'}</strong>{' '}
      Opponent stats based only on these replays will be lost. If the player stats of a PokerNow session failed to save, retry the import first.</p>
    You’ll lose flags on removed replays and need the original file to play those hands again.
    {!!session.favorites && <label className="ss-replace">
      <input type="checkbox" checked={keep} onChange={e => setKeep(e.target.checked)}/> Keep {count(session.favorites)} starred
    </label>}
  </ConfirmDialog>;
}

export function SessionsLibrary({ onReview, onChange, onImport }) {
  const [sessions, setSessions] = useState(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [attempt, retry] = useState(0);
  const [edit, setEdit] = useState(null);
  const revision = useStatsRevision();
  useEffect(() => {
    const ac = new AbortController();
    setError('');
    listSessions(ac.signal).then(rows => { if (!ac.signal.aborted) setSessions(rows); })
      .catch(e => { if (!ac.signal.aborted) setError(e.message); });
    return () => ac.abort();
  }, [revision, attempt]);
  const cancel = () => setEdit(null);
  async function commit(body) {
    const result = await writeSession(body);
    if (!result.success) throw new Error('Could not confirm this change. Refresh your library.');
    cancel();
    setMessage({ rename: 'Session renamed.', archive: 'Replays archived.', delete: 'Session deleted.' }[body.op] +
      (result.kept ? ' ' + slots(result.kept) + ' kept. Your report has no result for ' + (result.kept === 1 ? 'it.' : 'them.') : ''));
    setSessions(null);
    retry(n => n + 1);
    onChange(body);
  }
  const selected = edit?.session;
  return <div className="drawer-body"><section className="ss-list">
    <h2>Saved sessions</h2>
    <p>Archive replays to free space and keep the report. You can restore replays by importing the original file.</p>
    {message && <p role="status">{message}</p>}
    {error ? <p role="alert">{error} <button className="link-btn" onClick={() => retry(n => n + 1)}>Retry</button></p> :
      !sessions ? <p role="status">Loading sessions…</p> :
        !sessions.length ? <p>No sessions saved yet. <button className="link-btn" onClick={onImport}>Import hand history</button></p> :
        sessions.map(s => {
          const name = sessionName(s);
          const editable = !s.id.startsWith('day:');
          return <article key={s.id} className="ss-item">
            <div><h3>{name}</h3>
              <p>{[!dateInName(name, s.playedAt) && (s.playedAt ? playedDay(s.playedAt) : 'Date unknown'), !!s.hands && count(s.hands) + (s.hands === 1 ? ' hand' : ' hands'),
                slots(s.replays), !!s.favorites && count(s.favorites) + ' starred', s.ledger && 'Ledger',
                !s.hands && !!s.observations && count(s.observations) + ' observed'].filter(Boolean).join(' · ')}</p>
              {s.legacy && !!s.replays && <p>Older import · Reimport to save the full report before archiving.</p>}
              {s.importVersion < IMPORT_VERSION && <p>Older import · Some hands may be missing or misread. Open the report to see how to update it.</p>}
              {!s.complete && <p>Incomplete · Reimport the log to finish saving.</p>}
            </div>
            <div className="ss-actions">
              {!!s.hands && <button className="btn" onClick={() => onReview(s.id)}>Review</button>}
              {editable && (!!s.replays || s.ledger || !s.legacy) && <button className="icon-btn" title="Rename session"
                aria-label={'Rename ' + name} onClick={() => setEdit({ session: s, op: 'rename' })}><Pencil size={16}/></button>}
              {!s.legacy && s.complete && !!s.replays && <button className="icon-btn" title="Archive replays"
                aria-label={'Archive replays for ' + name} onClick={() => setEdit({ session: s, op: 'archive' })}><Archive size={17}/></button>}
              {editable && <button className="icon-btn" title="Delete session" aria-label={'Delete ' + name}
                onClick={() => setEdit({ session: s, op: 'delete' })}><Trash2 size={16}/></button>}
            </div>
          </article>;
        })}
    {edit?.op === 'rename' && <Rename session={selected} {...{ cancel, commit }}/>}
    {edit?.op === 'archive' && <ArchiveReplays session={selected} {...{ cancel, commit }}/>}
    {edit?.op === 'delete' && <ConfirmDialog title="Delete session?" phrase="DELETE" action="Delete session"
      onCancel={cancel} onConfirm={() => commit({ op: 'delete', id: selected.id, confirm: 'DELETE' })}>
      Permanently remove <b>{sessionName(selected)}</b>, its report, {slots(selected.replays)} including starred hands,
      any linked ledger and player observations unique to this session. This changes your historical results.
      Player names and training history stay. This can’t be undone.
    </ConfirmDialog>}
  </section></div>;
}
