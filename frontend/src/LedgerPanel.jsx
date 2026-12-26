import { Dropdown } from './Dropdown.jsx';
import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { formatAmount, formatDuration, snapshot, timed } from './bankroll.js';
import { ledgerPayload, ledgerWrite, useLedgers } from './ledgerData.js';
import { sessionName } from './sessionStats.js';
import './ledgerPanel.css';

const date = start => new Date(start).toLocaleDateString('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
});

export function LedgerTotals({ ledger, handNet, handUnit }) {
  const { hero, unit, buyIn, buyOut, stack, net, minutes, start } = ledger;
  const show = value => formatAmount(value, unit, false);
  const diff = handNet == null || handUnit !== unit ? null : net - handNet;
  return <>
    <div className="lp-title">
      <h2>Session ledger</h2>
      <span>{hero} · {start ? date(start) + ' UTC · ' : ''}{unit === 'chips' ? 'Chips' : 'Cash (' + unit + ')'}</span>
    </div>
    <dl>
      <div><dt>Buy-in</dt><dd>{show(buyIn)}</dd></div>
      <div><dt>Buy-out</dt><dd>{show(buyOut)}</dd></div>
      {stack > 0 && <div><dt>At table</dt><dd>{show(stack)}</dd></div>}
      <div><dt>Ledger net</dt><dd>{formatAmount(net, unit)}</dd></div>
      <div><dt>Time played</dt><dd>{formatDuration(minutes)}</dd></div>
      <div><dt>{unit === 'chips' ? 'Chips / hour' : 'Hourly'}</dt>
        <dd>{timed(ledger) ? formatAmount(net * 60 / minutes, unit) : '—'}</dd></div>
    </dl>
    {snapshot(ledger) ? <p>There are still chips at the table. Import the final ledger after cashing out to include this result in your bankroll.</p>
      : !timed(ledger) && <p>The ledger has no complete playing time. This result won’t count toward your hourly rate.</p>}
    {handUnit && <p>{handUnit !== unit ? 'The ledger and the hands use different units. Their totals are shown separately.' :
      diff == null ? 'Some payouts are missing. Check the original log to compare results.' :
      diff === 0 ? 'The ledger matches the result from these hands.' :
      'The ledger differs from these hands by ' + formatAmount(diff, unit) +
        '. Check for missing hands, a partial save or a different player. Only the ledger counts toward your bankroll.'}</p>}
  </>;
}

export function LedgerError({ error, reload }) {
  return <p role="alert">{error} <button type="button" className="link-btn" onClick={reload}>Retry</button></p>;
}

export function SaveLedger({ ledger, prior, pro, sessionId, sessions, onSaved, cancel, reload }) {
  const [choice, choose] = useState(prior?.sessionId || sessionId || '');
  const [label, setLabel] = useState(prior?.label || ledger.label);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const missing = choice && !sessions?.some(s => s.id === choice);
  async function save(e) {
    e.preventDefault();
    if (busy || !label.trim()) return;
    setBusy(true);
    setError('');
    const result = await ledgerWrite('POST', ledgerPayload({ ...ledger, label: label.trim() }, choice, pro, prior));
    setBusy(false);
    if (result.ok && result.saved) onSaved();
    else setError(result.error || 'Couldn’t confirm your save.');
  }
  return <form className="lp-form" onSubmit={save}>
    {prior && <p className="lp-warning">Already saved as {prior.label} ({formatAmount(prior.net, prior.unit)}).
      Updating replaces this result{prior.sessionId && prior.sessionId !== choice ? ' and changes the linked session' : ''}.</p>}
    <div className="lp-inputs">
      <label>Session name<input value={label} maxLength={100} required onChange={e => setLabel(e.target.value)}/></label>
      {sessionId && prior?.sessionId && prior.sessionId !== sessionId && <label>Link to hands
        <Dropdown aria-label="Link to hands" value={choice} onChange={e => choose(e.target.value)}>
          <option value={prior.sessionId}>Keep previous link</option>
          <option value={sessionId}>Use current import</option>
        </Dropdown>
      </label>}
      {!sessionId && (!!sessions?.length || choice) && <label>Link to saved hands
        <Dropdown aria-label="Link to saved hands" value={choice} onChange={e => choose(e.target.value)}>
          <option value="">Ledger only</option>
          {missing && <option value={choice}>Keep previous link</option>}
          {sessions?.map(s => <option value={s.id} key={s.id}>{sessionName(s)} · {s.hands} hands</option>)}
        </Dropdown>
      </label>}
    </div>
    <p>Save {pro && ledger.opponents.length ? 'your totals and the other players’ names and results' : 'your totals'} to your account.
      {sessionId ? ' Save hands separately to revisit the decisions.' : ' No hands are added to your library.'}</p>
    {error && <LedgerError error={error} reload={reload}/>}
    <div className="lp-actions">
      <button type="submit" className="btn btn-primary" disabled={busy || !label.trim()}>
        {busy ? 'Saving…' : prior ? 'Update bankroll entry' : 'Save to bankroll'}
      </button>
      {cancel && <button type="button" className="btn btn-ghost" disabled={busy} onClick={cancel}>Discard ledger</button>}
    </div>
  </form>;
}

export function SessionLedger({ ledger, sessionId, pro, handNet, handUnit, navigate }) {
  const [saved, setSaved] = useState(false);
  const data = useLedgers(ledger ? '?key=' + ledger.key : '?session=' + encodeURIComponent(sessionId));
  const prior = data.records?.[0];
  const active = ledger || prior;
  const linked = ledger && prior?.sessionId === sessionId &&
    ['unit', 'hero', 'net', 'buyIn', 'buyOut', 'stack', 'start', 'end', 'minutes'].every(k => ledger[k] === prior[k]);
  if (!active && !data.error) return null;
  const paid = pro && data.pro !== false;
  return <section className="st-card lp-panel">
    {active && <LedgerTotals ledger={active} handNet={handNet} handUnit={handUnit} pro={paid}/>}
    {data.error ? <LedgerError {...data}/> : !data.records ? <p role="status">Checking saved ledgers…</p> :
      !ledger || saved || linked ? <div className="lp-actions">
        {(saved || linked) && <span role="status">Saved to bankroll</span>}
        <button className="link-btn" onClick={() => navigate('bankroll')}>View bankroll <ArrowRight size={15}/></button>
      </div> : <SaveLedger ledger={ledger} pro={paid} prior={prior} sessionId={sessionId}
        onSaved={() => setSaved(true)} reload={data.reload}/>}
  </section>;
}
