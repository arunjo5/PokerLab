import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Shield } from 'lucide-react';
import { ConfirmDialog } from './ConfirmDialog.jsx';
import { directoryRequest } from './playerDirectory.js';

function PrivacyControls({ saving, onReset }) {
  const [player, setPlayer] = useState();
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);
  const [prompt, setPrompt] = useState(null);
  const [notice, setNotice] = useState('');
  const status = useRef(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    directoryRequest(null, signal).then(({ profiles }) => {
      if (!signal.aborted) setPlayer(profiles.find(p => p.isSelf) || null);
    }).catch(e => { if (!signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [attempt]);

  function ask(next) {
    setNotice('');
    setPrompt(next);
  }
  async function confirm() {
    const { body, success } = prompt;
    try { await onReset(body); }
    catch (e) { retry(n => n + 1); throw e; } // it may be stored although its answer was lost
    ask(null);
    setError('');
    setNotice(success);
    setPlayer(undefined);
    retry(n => n + 1);
  }

  useEffect(() => {
    if (notice) status.current?.focus();
  }, [notice]);

  return <div className="privacy-controls">
    <div ref={status} role="status" tabIndex={-1}>{notice}</div>
    {saving && <p>Wait for the current save or export to finish before changing your data.</p>}
    <h2>Your PokerNow identity</h2>
    {error ? <p role="alert">{error} <button className="link-btn" onClick={() => {
      setError(''); retry(n => n + 1);
    }}>Try again</button></p> : player === undefined ? <p>Loading linked IDs…</p> : !player ?
      <p>No PokerNow IDs are linked to you. When a file identifies its exporter, PokerLab may label that seat “You” during import.</p> : <>
        <p>PokerLab recognizes you as <strong>{player.name}</strong> when you import a game. Each code below is a private reference to a PokerNow ID.</p>
        <ul className="privacy-ids">
          {player.refs.map(({ ref, aliases }) => {
            const label = '…' + ref.slice(-6);
            return <li key={ref}>
              <span>{aliases.join(' · ') || 'No nicknames'} <code>{label}</code></span>
              <button className="link-btn" disabled={saving} aria-label={'Unlink ID ' + label}
                onClick={() => ask({
                  action: 'Unlink ID', title: 'Unlink ID ' + label + '?',
                  body: { op: 'unlinkSelf', profileId: player.id, ref },
                  detail: 'Forget this ID and its nicknames. ' + (player.refs.length === 1
                    ? 'This is your last ID, so your player profile will also be removed.'
                    : 'Your other IDs will stay linked.'),
                  success: 'PokerNow ID unlinked.',
                })}>Unlink ID</button>
            </li>;
          })}
        </ul>
        <div className="account-row">
          <p>Forget your player name, nicknames and all linked IDs. Keep your sessions, statistics and bankroll.</p>
          <button className="btn" disabled={saving} onClick={() => ask({
            action: 'Reset player identity', title: 'Reset your player identity?',
            body: { op: 'resetIdentity', profileId: player.id, confirmation: 'RESET IDENTITY' },
            detail: 'Remove your player profile and all linked PokerNow IDs and nicknames. You’ll choose your player again on the next import.',
            success: 'Player identity reset. Your stats and bankroll are unchanged.',
          })}>Reset player identity</button>
        </div>
      </>}
    <div className="account-row">
      <div><h2>All poker data</h2>
        <p>Permanently delete your poker history and start fresh. Keep your account and subscription.</p></div>
      <button className="btn btn-danger" disabled={saving} onClick={() => ask({
        action: 'Reset all poker data', title: 'Reset all poker data?',
        body: { op: 'resetData', confirmation: 'RESET ALL DATA' },
        detail: 'Delete every session, hand, favorite, player profile, observation, bankroll entry, saved range, solve, training record and short link on this account.',
        success: 'All poker data reset. Your account and plan are unchanged.',
      })}>Reset all poker data</button>
    </div>
    {prompt && <ConfirmDialog title={prompt.title} action={prompt.action} phrase={prompt.body.confirmation}
      onCancel={() => ask(null)} onConfirm={confirm} disabled={saving}>
      <p>{prompt.detail}</p>
      {prompt.body.op === 'resetData' ?
        <p>Your account, subscription and daily usage count stay in place. Downloaded copies and standard share links will still work.</p> :
        <p>Saved hands, your stats and bankroll stay. The table history of these IDs is erased. If an ID belongs to another player, choose
          Move to separate profile under Analytics → Opponents → Manage players instead. PokerLab removes the name from affected replay
          seats. Some older hands, reports and ledgers may still show it.</p>}
      <p>Open work in this browser will close. This can’t be undone.</p>
    </ConfirmDialog>}
  </div>;
}

export function DataPrivacy(props) {
  const [open, setOpen] = useState(false);
  return <details className="account-privacy" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary><Shield size={19}/> Data &amp; Privacy <ChevronDown size={17}/></summary>
    {open && <PrivacyControls {...props}/>}
  </details>;
}
