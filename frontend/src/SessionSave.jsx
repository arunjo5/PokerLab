import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { ModalDialog } from './ConfirmDialog.jsx';
import { SaveHandsDialog } from './UploadModal.jsx';
import { sessionName } from './sessionStats.js';
import { FREE_PICKS } from './reviewSession.js';
import { writeSession } from './sessionArchive.js';
import { readLedgers } from './ledgerData.js';
import './sessionStorage.css';

const count = n => n.toLocaleString('en-US');

async function checkExisting(hands, signal) {
  const existing = new Map();
  for (let i = 0; i < hands.length; i += 1000) {
    const handIds = hands.slice(i, i + 1000).map(h => h.handId);
    const result = await writeSession({ op: 'check', handIds }, signal);
    if (!Array.isArray(result.existing)) throw new Error('Couldn’t check library space.');
    result.existing.forEach(id => existing.set(id, true));
    result.stored?.forEach(row => existing.set(row.handId, row));
  }
  return existing;
}

export function SessionSave({ temporary, pro, onClose }) {
  const { scan, session, receipt, remaining, flags, stored, persist } = temporary;
  const { hands, ranked } = scan.report;
  const [name, setName] = useState(() => (receipt?.session?.label || sessionName(session)).slice(0, 100));
  const [selection, setSelection] = useState([]);
  const [mode, setMode] = useState(null);
  const [picking, setPicking] = useState(false);
  const [status, setStatus] = useState(null);
  const [replace, setReplace] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const ledger = !receipt?.ledger && scan.ledger;
  useEffect(() => {
    const ac = new AbortController();
    const { signal } = ac;
    Promise.all([
      checkExisting(hands, signal),
      ledger ? readLedgers('?key=' + ledger.key, signal) : null,
    ]).then(([existing, data]) => {
      if (!signal.aborted) setStatus({ existing, prior: data?.records[0] });
    }).catch(error => { if (!signal.aborted) setStatus({ error: error.message }); });
    return () => ac.abort();
  }, [hands, ledger, attempt]);
  const known = useMemo(() => {
    const map = new Map(stored);
    for (const hand of hands) if (status?.existing?.has(hand.handId)) map.set(hand.id, status.existing.get(hand.handId));
    return map;
  }, [status, stored, hands]);
  const available = h => !known.has(h.id);
  const all = hands.filter(available);
  const key = (pro ? ranked : ranked.slice(0, FREE_PICKS)).filter(available);
  const active = mode || (all.length && all.length <= remaining ? 'all' :
    key.length && key.length <= remaining ? 'key' : 'stats');
  const rows = { all, key, chosen: selection, stats: [] }[active];
  const prior = status?.prior;
  const changed = prior && ((prior.sessionId && prior.sessionId !== (receipt?.session?.id || scan.gameKey)) ||
    ['net', 'stack', 'minutes', 'buyIn', 'buyOut', 'start', 'end', 'hero', 'unit']
    .some(k => ledger[k] !== prior[k]));
  const ready = status?.existing && name.trim() && (!changed || replace) &&
    rows.length <= remaining && (active !== 'chosen' || rows.length);
  function submit(e) {
    e.preventDefault();
    if (!ready) return;
    onClose();
    persist({ label: name.trim(), selection: rows, prior, known });
  }
  if (picking) return <SaveHandsDialog choosing scan={{ ...scan, rows: hands }} stored={known}
    flags={flags} maxHands={remaining} initialSelection={selection} onClose={() => setPicking(false)}
    onConfirm={chosen => { setSelection(chosen); setMode('chosen'); setPicking(false); }}/>;

  function option(value, title, n) {
    const disabled = value !== 'stats' && value !== 'chosen' && (!n || n > remaining);
    return <label className="ss-option" key={value}>
      <input type="radio" disabled={disabled} name="retention" value={value} checked={active === value}
        onChange={() => setMode(value)}/>
      <span>{title}</span>
      <small>{n > remaining ? count(n - remaining) + ' over limit' : count(n)}</small>
    </label>;
  }
  return <ModalDialog title="Save session" className="ss-modal" onCancel={onClose}>
    <form onSubmit={submit}>
      <header><h2>Save session</h2>
        <button className="icon-btn" type="button" aria-label="Close" onClick={onClose}><X size={18}/></button>
      </header>
      <p>Your report covers all {count(hands.length)} hands you played.
        {!!scan.table?.length && ' Player stats cover ' + count(scan.table.length) + ' deals at the table.'}
        {ledger && ' The ledger goes to Bankroll.'}</p>
      <label className="ss-field">Session name
        <input required maxLength={100} value={name} disabled={!!receipt?.session} onChange={e => setName(e.target.value)}/>
      </label>
      {!status ? <p role="status">Checking your library…</p> : status.error ?
        <p role="alert">{status.error} <button type="button" className="link-btn" onClick={() => {
          setStatus(null); setAttempt(n => n + 1);
        }}>Retry</button></p> : <>
        {changed && <label className="ss-replace"><input type="checkbox" checked={replace} onChange={e => setReplace(e.target.checked)}/>
          Update the existing bankroll entry for {prior.label} with this ledger.</label>}
        <fieldset>
          <legend>Replays to keep</legend>
          {option('all', 'All my hands', all.length)}
          {option('key', pro ? 'Key hands' : 'Key hands · up to ' + FREE_PICKS, key.length)}
          <button className={'ss-option ss-choose' + (active === 'chosen' ? ' selected' : '')}
            type="button" disabled={!all.length || !remaining} onClick={() => setPicking(true)}>
            <span>Choose hands</span><small>{selection.length ? count(selection.length) : 'Preview'}</small><ChevronRight size={15}/>
          </button>
          {option('stats', 'Statistics only', 0)}
        </fieldset>
        <p>{known.size > 0 && count(known.size) + ' already saved. '}
          {remaining ? count(remaining) + ' slots available.' : 'Your library is full.'} Only new replays count toward the hand limit. Your selection won’t change your stats or score.</p>
      </>}
      <footer><button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={!ready}>Save session</button></footer>
    </form>
  </ModalDialog>;
}
