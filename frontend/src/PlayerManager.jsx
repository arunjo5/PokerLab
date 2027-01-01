import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { clean, directoryRequest, loadObservations } from './playerDirectory.js';
import { SaveWait } from './SaveWait.jsx';
import { Dropdown } from './Dropdown.jsx';
import { ConfirmDialog } from './ConfirmDialog.jsx';
import { invalidateStatsHands, useStatsRevision } from './statsHands.js';

export function usePlayers(account, pro, enabled, cache, session) {
  const [state, setState] = useState(null);
  const [attempt, refresh] = useState(0);
  const revision = useStatsRevision();
  const key = JSON.stringify([account, pro, session]);
  const retry = () => { if (cache) cache.current = null; refresh(n => n + 1); };
  useEffect(() => {
    if (!enabled || !account) return;
    const controller = new AbortController();
    const { signal } = controller;
    const saved = cache?.current;
    if (saved?.key === key && saved.revision === revision && saved.until > Date.now()) {
      setState(saved);
      return;
    }
    Promise.all([directoryRequest(null, signal), loadObservations(signal, session)]).then(([directory, archive]) => {
      if (signal.aborted) return;
      const value = { key, revision, directory, archive, until: Date.now() + 120000 };
      if (cache) cache.current = value;
      setState(value);
    }).catch(e => { if (!signal.aborted) setState(old => ({ ...(old?.key === key && old), key, error: e.message })); });
    return () => controller.abort();
  }, [enabled, key, revision, account, cache, attempt, session]);
  return { ...(state?.key === key ? state : {}), retry };
}

function ManagePerson({ person, profiles, edit, busy, pro }) {
  const [name, rename] = useState(person.name);
  useEffect(() => rename(person.name), [person.name]);
  const [target, choose] = useState('');
  const [confirm, ask] = useState(null);
  const selected = profiles.find(p => p.id === target);
  const apply = body => edit({ profileId: person.id, ...body });
  return <>
    <form className="pl-inline pl-actions" onSubmit={e => {
      e.preventDefault();
      e.currentTarget.elements[0].focus(); // Rename is disabled from here on
      apply({ op:'rename', name: clean(name) });
    }}>
      <label>Display name<input maxLength={80} required value={name} onChange={e => rename(e.target.value)}/></label>
      <button className="btn" disabled={busy || !clean(name) || clean(name) === person.name}>Rename</button>
      {!person.isSelf && !pro && <button type="button" className="btn" disabled={busy}
        onClick={() => apply({ op: 'track', tracked: !person.tracked })}>{person.tracked ? 'Stop tracking' : 'Track opponent'}</button>}
    </form>
    {person.refs.map(r => <div className="pl-inline" key={r.ref}>
      <b>…{r.ref.slice(-6)}</b><span>{r.aliases.join(' · ') || 'No nicknames'}</span>
      {(person.isSelf || person.refs.length > 1) && <button className="link-btn" onClick={() => ask({ op:'unlink', ref:r.ref,
        message:'Move this ID and its previous observations to a separate profile?' +
          (person.isSelf ? ' Sessions and ledgers saved with this ID count as yours until you delete them.' : '') +
          (person.refs.length > 1 ? '' : ' You’ll choose your player again on the next import.') })}>{person.isSelf ? 'Move to separate profile' : 'Unlink ID'}</button>}
    </div>)}
    {profiles.length > 1 && <div className="pl-inline">
      <Dropdown aria-label="Merge with" value={target} onChange={e => { choose(e.target.value); ask(null); }}>
        <option value="">Choose another profile</option>
        {profiles.filter(p => p.id !== person.id).map(p => <option value={p.id} key={p.id}>{p.name} · {p.isSelf ? 'You' : '…' + p.refs[0].ref.slice(-6)}</option>)}
      </Dropdown>
      <button className="btn" disabled={!selected || busy} onClick={() => ask({ op: 'merge', sourceId: selected.id,
        message: 'Combine ' + selected.name + ' with ' + person.name + '? Their hands will be counted under ' +
          person.name + (selected.isSelf || person.isSelf ? ' as your own player.' : '.') })}>Merge profiles</button>
    </div>}
    {confirm && <div className="pl-inline" role="group" aria-label="Confirm profile change">
      <span>{confirm.message}</span>
      <button className="btn btn-primary" disabled={busy} onClick={() => {
        const { message: _message, ...body } = confirm;
        apply(body); ask(null);
      }}>Confirm</button>
      <button className="btn" onClick={() => ask(null)}>Cancel</button>
    </div>}
  </>;
}

export function PlayerManager({ directory, refresh, pro, hasHistory, onReset, saving, navigate }) {
  const [selected, choose] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [prompt, ask] = useState(null);
  const controller = useRef(null);
  useEffect(() => () => controller.current?.abort(), []);
  if (!directory || (!directory.profiles.length && !hasHistory)) return null;
  const { profiles } = directory;
  const person = profiles.find(p => p.id === selected) || profiles[0];
  async function edit(body, fromDialog = false) {
    setBusy(!fromDialog); // the button behind a dialog gets the focus back
    setError('');
    controller.current = new AbortController();
    try {
      const next = await directoryRequest(body, controller.current.signal);
      if (fromDialog) onReset?.(body.op === 'resetAll' ? null : new Set(person.refs.map(r => r.ref)), next);
      invalidateStatsHands();
      choose(person?.id || '');
      ask(null);
      refresh();
    } catch (e) {
      // The change may be stored although its answer was lost.
      refresh();
      // The profile changed elsewhere. Its new IDs are listed behind the dialog.
      const changed = [404, 409].includes(e.status);
      if (changed) ask(null);
      if (changed || !fromDialog) setError(e.message);
      return { ok:false, error:e.message };
    } finally { setBusy(false); }
  }
  return <details className="pl-people">
    <summary>Manage players <span>{profiles.length} {profiles.length === 1 ? 'profile' : 'profiles'}</span><ChevronDown size={16}/></summary>
    <p>Display names are private to your account. Merges update past observations. Hands without a player ID stay separate.</p>
    {!pro && profiles.length > 0 && <p>Tracking {profiles.filter(p => p.tracked).length} of 3 opponents on Free.</p>}
    {person && <Dropdown aria-label="Manage player" value={person.id} onChange={e => { setError(''); choose(e.target.value); }}>
      {profiles.map(p => <option key={p.id} value={p.id}>{p.name} · {p.isSelf ? 'You' : '…' + p.refs[0].ref.slice(-6)}</option>)}
    </Dropdown>}
    {person && <ManagePerson key={person.id} {...{ person, profiles, edit, busy, pro }}/>}
    {person?.isSelf && navigate && <p>To forget your own IDs, open Data &amp; Privacy in <button className="link-btn"
      onClick={() => navigate('account')}>Account settings</button>.</p>}
    {(profiles.some(p => !p.isSelf) || hasHistory) && <div className="pl-inline pl-reset">
      {person && !person.isSelf && <>
        <button className="btn" disabled={busy || saving} onClick={() => ask({
          title:'Reset statistics for ' + person.name + '?', action:'Reset statistics',
          body:{ op:'resetStats', profileId:person.id, refs:person.refs.map(r => r.ref) },
          detail:'Clear observations from every linked ID. Their name, aliases and linked IDs will stay together for future hands.',
        })}>Reset statistics</button>
        <button className="btn" disabled={busy || saving} onClick={() => ask({
          title:'Delete ' + person.name + '?', action:'Delete opponent',
          body:{ op:'deleteOpponent', profileId:person.id, refs:person.refs.map(r => r.ref) },
          detail:'Remove this profile, its aliases, linked IDs and all its observations.',
        })}>Delete opponent</button>
      </>}
      <button className="btn btn-ghost" disabled={busy || saving} onClick={() => ask({
        title:'Reset all opponents?', action:'Reset all opponents',
        body:{ op:'resetAll', confirmation:'RESET' },
        detail:'Remove every opponent profile, alias and observation across all sessions, including untracked opponents. Your own linked IDs stay in place.',
      })}>Reset all opponents</button>
      {saving && <small>Opponent resets are available after the current save finishes.</small>}
    </div>}
    {prompt && <ConfirmDialog title={prompt.title} action={prompt.action} phrase={prompt.body.confirmation}
      onCancel={() => ask(null)} onConfirm={() => edit(prompt.body, true)}>
      <p>{prompt.detail}</p>
      <p>Your personal stats, bankroll, saved replays and saved solves will stay intact, with the names stored in them. This can’t be undone.</p>
    </ConfirmDialog>}
    {error && <p role="alert">{error}</p>}
  </details>;
}

export function SavePlayers({ temporary, onSaved }) {
  const { scan, sync, savePlayers } = temporary;
  if (!scan.table?.length || !scan.people?.length) return null;
  const saving = sync?.done != null;
  const count = new Set(scan.people.map(p => p.profileId || p.group)).size;
  return <div className="pl-table-stats">
    <p><strong>{count} players · {scan.table.length.toLocaleString('en-US')} {scan.table.length === 1 ? 'hand' : 'hands'} at the table</strong>
      <small>Save names and tendencies from the whole table, including hands you missed. Replays are saved separately.</small></p>
    {!sync || saving || sync.error ? <button className="btn" disabled={saving} onClick={async () => {
      await savePlayers();
      onSaved?.();
    }}>{saving ? 'Saving ' + sync.done + ' of ' + scan.table.length : sync?.error ? 'Retry player stats' : 'Save player stats'}</button> :
      <span role="status">{sync.added} added · {sync.duplicates} already tracked{sync.skipped ? ' · ' + sync.skipped + ' without complete IDs' : ''}</span>}
    {saving && sync.resumeAt && <SaveWait resumeAt={sync.resumeAt}/>}
    {sync?.error && <span role="alert">{sync.error} Retrying won’t duplicate hands.</span>}
  </div>;
}
