import { Dropdown } from './Dropdown.jsx';
import { useEffect, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { formatAmount, formatDuration, lastDay, snapshot, timed, unitName } from './bankroll.js';
import { dropLedgers, ledgerPayload, ledgerWrite, useLedgers } from './ledgerData.js';
import { dateInName, fitLabel, sessionName } from './sessionStats.js';
import './ledgerPanel.css';

const date = start => new Date(start).toLocaleDateString('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
});
const utcDay = at => Math.floor(Date.parse(at) / 86400000);

// Sessions without a name, and single sittings, already show their date.
function sessionOption(s) {
  const name = sessionName(s);
  return [name, s.playedAt && !dateInName(name, s.playedAt) && date(s.playedAt) + ' UTC', s.hands + (s.hands === 1 ? ' hand' : ' hands')].filter(Boolean).join(' · ');
}

// A date typed by the user can be a day off in UTC.
function otherNight(session, { start, end }) {
  if (!session?.playedAt || !start) return false;
  const day = utcDay(session.playedAt);
  return day < utcDay(start) - 1 || day > utcDay(end || start) + 1;
}

export function LedgerTotals({ ledger, handNet, handUnit, filtered }) {
  const { hero, unit, buyIn, buyOut, stack, net, minutes, start } = ledger;
  const show = value => formatAmount(value, unit, false);
  const diff = handNet == null || handUnit !== unit ? null : net - handNet;
  return <>
    <div className="lp-title">
      <h2>Session ledger</h2>
      <span>{hero} · {start ? date(start) + ' UTC · ' : ''}{unitName(unit)}</span>
    </div>
    <dl>
      <div><dt>Buy-in</dt><dd>{show(buyIn)}</dd></div>
      <div><dt>Buy-out</dt><dd>{show(buyOut)}</dd></div>
      {stack > 0 && <div><dt>At table</dt><dd>{show(stack)}</dd></div>}
      <div><dt>Ledger net</dt><dd>{formatAmount(net, unit)}</dd></div>
      <div><dt>Table time</dt><dd>{formatDuration(minutes)}</dd></div>
      <div><dt>{unit === 'chips' ? 'Chips / hour' : 'Hourly'}</dt>
        <dd>{timed(ledger) ? formatAmount(net * 60 / minutes, unit) : '—'}</dd></div>
    </dl>
    {snapshot(ledger) && <p>Chips still at the table count toward your result. If you played on after this export, import the ledger again.</p>}
    {!timed(ledger) && <p>The ledger has no complete table time. This result won’t count toward your hourly rate.</p>}
    {lastDay(ledger) && <p>This table was open until {date(ledger.end)}. Bankroll counts the whole result on {date(start)}.</p>}
    {handUnit && <p>{handUnit !== unit ? 'The ledger and the hands use different units. Their totals are shown separately.' :
      filtered ? 'The ledger covers the whole session. Clear the filters to compare it with your hands.' :
      diff == null ? 'Some payouts are missing. Check the original log to compare results.' :
      diff === 0 ? 'The ledger matches the result from these hands.' :
      'The ledger differs from these hands by ' + formatAmount(diff, unit) +
        '. Check for missing hands, a partial save or a different player. Only the ledger counts toward your bankroll.'}</p>}
  </>;
}

export function LedgerError({ error, reload }) {
  return <p role="alert">{error} <button type="button" className="link-btn" onClick={reload}>Retry</button></p>;
}

export function SaveLedger({ ledger, prior, spare = [], pro, sessions, formRef, loading, onSaved, cancel, reload }) {
  // Hold only what the user edited. Untouched fields follow the stored entry.
  const kept = formRef?.current?.ledger === ledger ? formRef.current : {};
  const [link, choose] = useState(kept.link ?? null);
  const [name, setLabel] = useState(kept.name ?? null);
  useEffect(() => { if (formRef) formRef.current = { ledger, link, name }; }, [formRef, ledger, link, name]);
  const deleted = link && sessions && !sessions.some(s => s.id === link);
  const choice = link == null || deleted ? prior?.sessionId || '' : link;
  const label = name ?? (prior?.label || ledger.label);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const linked = sessions?.find(s => s.id === choice);
  const entries = prior ? [prior, ...spare] : [];
  const otherUnit = entries.map(r => r.unit).find(unit => unit !== ledger.unit);
  async function save(e) {
    e.preventDefault();
    if (busy || !fitLabel(label)) return;
    setBusy(true);
    setError('');
    try {
      const result = await ledgerWrite('POST', ledgerPayload({ ...ledger, label: fitLabel(label) }, choice, pro, prior));
      if (!result.ok || !result.saved) throw new Error(result.error || 'Couldn’t confirm your save.');
      await dropLedgers(spare);
      onSaved();
    } catch (e) { setError(e.message); }
    setBusy(false);
  }
  return <form className="lp-form" onSubmit={save}>
    {prior && <p className="lp-warning">Already saved as {entries.map(r => r.label + ' (' + formatAmount(r.net, r.unit) + ')').join(' and ')}.
      Updating replaces {spare.length ? 'these results' : 'this result'}{prior.sessionId && prior.sessionId !== choice ? ' and changes the linked session' : ''}.
      {otherUnit && ` This changes the unit from ${unitName(otherUnit)} to ${unitName(ledger.unit)}.`}</p>}
    <div className="lp-inputs">
      <label>Session name<input value={label} maxLength={100} required onChange={e => setLabel(e.target.value)}/></label>
      {(!!sessions?.length || choice) && <label>Link to saved hands
        <Dropdown aria-label="Link to saved hands" value={choice} onChange={e => choose(e.target.value)}>
          <option value="">Ledger only</option>
          {choice && !linked && <option value={choice}>Keep previous link</option>}
          {sessions?.map(s => {
            const taken = s.ledger && s.id !== prior?.sessionId;
            return <option value={s.id} key={s.id} disabled={taken}>{sessionOption(s)}{taken && ' · has a ledger'}</option>;
          })}
        </Dropdown>
      </label>}
    </div>
    {otherNight(linked, ledger) && <p className="lp-warning" role="status">These hands are from {date(linked.playedAt)} and
      the ledger is from {date(ledger.start)} (UTC). Check that you chose the right session.</p>}
    <p>Save {pro && ledger.opponents.length ? 'your totals and the other players’ names and results' : 'your totals'} to your account.
      No hands are added to your library.</p>
    {error && <LedgerError error={error} reload={() => { setError(''); reload(); }}/>}
    <div className="lp-actions">
      <button type="submit" className="btn btn-primary" disabled={busy || loading || !fitLabel(label)}>
        {busy ? 'Saving…' : prior ? 'Update bankroll entry' : 'Save to bankroll'}
      </button>
      {cancel && <button type="button" className="btn btn-ghost" disabled={busy} onClick={cancel}>Discard ledger</button>}
    </div>
  </form>;
}

export function SessionLedger({ sessionId, handNet, handUnit, filtered, navigate }) {
  const data = useLedgers('?session=' + encodeURIComponent(sessionId));
  const ledger = data.records?.[0];
  if (!ledger && !data.error) return null;
  return <section className="st-card lp-panel">
    {data.error ? <LedgerError {...data}/> : <>
      <LedgerTotals ledger={ledger} handNet={handNet} handUnit={handUnit} filtered={filtered}/>
      <div className="lp-actions">
        <button className="link-btn" onClick={() => navigate('bankroll')}>View bankroll <ArrowRight size={15}/></button>
      </div>
    </>}
  </section>;
}
