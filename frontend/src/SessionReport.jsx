import { usePlayers } from './PlayerManager.jsx';
import { formatLabel } from './handFormat.js';
import { unitFor } from './reviewSession.js';
import { playedTime } from './historyDates.js';
import { filterHistory } from './HistoryFilters.jsx';
import { Dropdown } from './Dropdown.jsx';
import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, ChevronDown } from 'lucide-react';
import { LedgerTotals, SessionLedger } from './LedgerPanel.jsx';
import { SessionGrade } from './SessionGrade.jsx';
import { OpponentProfiles } from './OpponentProfiles.jsx';
import { missingOpponents } from './opponentProfiles.js';
import { aggregate, sessionKey, sessionName } from './sessionStats.js';
import { cachedStatsHands, loadStatsHands, useStatsRevision } from './statsHands.js';
import { useAnalysis } from './coachingData.js';
import './sessionReport.css';

const pct = value => value == null ? '—' : value.toFixed(1) + '%';
const nice = n => n.toLocaleString('en-US');
const plural = (n, word) => nice(n) + ' ' + word + (n === 1 ? '' : 's');
const isFiltered = filters => !!(filters?.period || filters?.format);
const metrics = [
  ['vpip', 'VPIP', s => nice(s.counts.vpip) + ' of ' + nice(s.counts.acted)],
  ['pfr', 'PFR', s => plural(s.counts.pfr, 'raise')],
  ['threeBet', '3-bet', s => nice(s.counts.tb) + ' of ' + nice(s.counts.tbOpp)],
  ['wtsd', 'To showdown', s => nice(s.counts.sd) + ' of ' + plural(s.counts.flop, 'flop')],
  ['wsd', 'Won at showdown', s => nice(s.counts.wsd) + ' of ' + nice(s.counts.sd)],
  ['af', 'Aggression factor', s => nice(s.counts.agg) + (s.counts.agg === 1 ? ' bet / raise' : ' bets / raises')],
  ['bb100', 'bb/100', () => 'Per 100 hands'],
];
function show(key, v) {
  if (v == null) return '—';
  if (key === 'af') return v === Infinity ? '∞' : v.toFixed(2);
  if (key === 'bb100') return (v > 0 ? '+' : '') + v.toFixed(1);
  return pct(v);
}

function Comparison({ account, session, stats, unit, filters, scan }) {
  const [prior, setPrior] = useState(null);
  const [selected, select] = useState('');
  const [attempt, retry] = useState(0);
  const rev = useStatsRevision();
  useEffect(() => {
    const ac = new AbortController();
    setPrior(null);
    async function compare() {
      const items = cachedStatsHands(account) || await loadStatsHands(account, undefined, ac.signal);
      if (ac.signal.aborted) return;
      const cutoff = Date.parse(session.at);
      // The saved copy of an open import is the same game, not an earlier one.
      const shown = new Set([...scan?.report?.hands || [], ...scan?.extras || []].map(hand => hand.handId));
      const same = new Set([session.id, ...items.filter(row => row.handId && shown.has(row.handId)).map(sessionKey)]);
      const others = filterHistory(items, { format: filters?.format }).filter(row => !same.has(sessionKey(row)) && playedTime(row));
      // An earlier session can overlap this one. Keep all of its hands. An
      // evening of nothing but bomb pots has no playing stats.
      setPrior(aggregate(others, unit).sessions.filter(s => s.hands && Date.parse(s.at) < cutoff));
    }
    compare().catch(() => { if (!ac.signal.aborted) setPrior(false); });
    return () => ac.abort();
  }, [account, session.id, session.at, unit, rev, attempt, filters?.format, scan]);
  if (prior === false) return <p role="alert">Couldn’t read saved sessions. <button className="link-btn" onClick={() => retry(n => n + 1)}>Retry</button></p>;
  if (!prior) return <p role="status">Reading earlier sessions…</p>;
  const other = prior.find(s => s.key === selected) || prior[0];
  if (!other) return <p>No earlier saved session in these units. Save other sessions to compare them here.</p>;
  return <div className="sr-compare">
    <Dropdown aria-label="Compare against" value={other.key} onChange={e => select(e.target.value)}>
      {prior.map(s => <option key={s.key} value={s.key}>{sessionName(s)} · {plural(s.hands, 'hand')}</option>)}
    </Dropdown>
    <table>
      <thead><tr><th>Metric</th><th>Current</th><th>Earlier</th><th>Change</th></tr></thead>
      <tbody>{metrics.map(([key, label]) => {
        const a = stats[key], b = other[key];
        const change = Number.isFinite(a) && Number.isFinite(b) ? +(a - b).toFixed(key === 'af' ? 2 : 1) : null;
        return <tr key={key}><th scope="row">{label}</th><td>{show(key, a)}</td><td>{show(key, b)}</td>
          <td>{change == null ? '—' : (change > 0 ? '+' : '') + change +
            (key === 'af' || key === 'bb100' ? '' : ' pts')}</td></tr>;
      })}</tbody>
    </table>
    <p>Older imports may include only saved replays. Undated hands are excluded.</p>
  </div>;
}

function Rates({ stats, unit, account, session, temporary, pro, filters }) {
  const [compare, setCompare] = useState(false);
  return <section className="st-card sr-rates">
    <h2>Playing stats</h2>
    <p>{isFiltered(filters) ? 'Based on the hands that match your filters.' :
      temporary ? 'Based on all playable hands for your seat in this file, including unsaved hands.' :
      'Based on all recorded hands for this session.'} {stats.hands > stats.counts.acted && 'VPIP and PFR leave out hands where everyone folded to your blind. '}{stats.hands < 200 && 'Small samples can move these rates considerably.'}</p>
    <dl>{(pro ? metrics : metrics.slice(0,3)).map(([key, label, detail]) =>
      <div key={key}><dt>{label}</dt><dd>{show(key, stats[key])}</dd><small>{detail(stats)}</small></div>)}</dl>
    {pro && <details onToggle={e => setCompare(e.currentTarget.open)}>
      <summary>Compare with an earlier session <ChevronDown size={15}/></summary>
      {compare && <Comparison {...{ account, session, stats, unit, filters }} scan={temporary?.scan}/>}
    </details>}
  </section>;
}

function Findings({ findings, unit, onTarget, open }) {
  return <section className="st-card sr-focus">
    <h2>What to review</h2>
    {!findings.length && <p>No recurring pattern stood out in this session. Check key hands or compare across sessions in Leaks.</p>}
    {findings.map(({ id, format, title, mode, config, hits, sample, guide, event, hands }) => <div key={format + id}>
      <div className="sr-line">
        <h3>{title}</h3><span>{hits} of {sample} · {pct(100 * hits / sample)}</span>
      </div>
      <p>{format && formatLabel(format) + ' · '}{event}. {guide}</p>
      <div className="sr-line">
        {hands.filter(h => !h.archived).slice(0, 1).map(h =>
          <button key={h.id} className="link-btn" onClick={() => open(h.id, h.frame)}>{h.label} · Review decision</button>)}
        {onTarget && <button className="link-btn" onClick={() => onTarget({ id, title, mode, config, hits, sample, unit })}>
          Practice this spot <ArrowRight size={14}/></button>}
      </div>
    </div>)}
  </section>;
}

function Analysis({ analytics, hands, session, account, unit, handNet, temporary, onDecision, onSolver, onTarget, pro, filters, onReplay }) {
  const [opponents, setOpponents] = useState(false);
  const people = usePlayers(account, pro, opponents && !temporary, null, session.id);
  const archive = useMemo(() => filterHistory(people.archive?.filter(h => (h.unit || '$') === unit), filters),
    [people.archive, filters, unit]);
  const rows = useMemo(() => hands.map(({ id, label, hero, replay }) => ({
    id, name: label, replay: { ...replay, hero, session },
  })), [hands, session]);
  const { result, error } = useAnalysis(analytics || rows, pro, true);
  const measurements = temporary?.measurements;
  const grades = useMemo(() => analytics || (measurements &&
    hands.map(h => ({ ...h, ...measurements.get(h.handId) }))), [analytics, hands, measurements]);
  const table = useMemo(() => {
    const all = temporary?.scan.table;
    return all?.length ? filterHistory(all.filter(r => unitFor(r.replay) === unit), filters) : rows;
  }, [temporary, rows, unit, filters]);
  function open(id, frame) {
    const hand = hands.find(h => h.id === id);
    if (hand) onDecision(hand, hand.decisions.find(d => d.frame === frame));
    else {
      const row = table.find(r => r.id === id);
      if (row) onReplay?.({ ...row, hero: null }, null);
    }
  }
  const stats = result?.stats;
  return <>
    <SessionGrade pro={pro} analytics={grades} hands={hands} onDecision={onDecision}/>
    {error ? <p role="alert">{error}</p> : !stats ? <p className="rv-note" role="status">Calculating playing stats…</p> :
      <Rates {...{ unit, account, session, temporary, pro, filters }} stats={handNet == null ? { ...stats, bb100: null, wsd: null } : stats}/>}
    {result && <Findings {...{ unit, onTarget, open }} findings={result.findings}/>}
    <details className="st-card sr-table" onToggle={e => setOpponents(e.currentTarget.open)}>
      <summary>Opponent strategies <ChevronDown size={16}/></summary>
      {opponents && people.error && <p className="rv-note">Showing saved hands only. <button className="link-btn" onClick={people.retry}>Retry table history</button></p>}
      {opponents && <OpponentProfiles sessionOnly wholeTable={table !== rows} rows={table} archive={archive} missing={missingOpponents(analytics)} pro={pro}
        directory={people.directory?.profiles || temporary?.directory?.profiles || temporary?.scan.people?.map(p => ({
          id: p.profileId || p.group, name: p.name, isSelf: p.isSelf, refs: [p],
        }))} onOpenHand={open} onSolver={onSolver}/>}
    </details>
  </>;
}

export default function SessionReport(props) {
  const { session, temporary, pro, unit, handNet, navigate } = props;
  const filtered = isFiltered(props.filters);
  const ledger = temporary?.scan.ledger;
  return <div className="sr-report">
    {temporary?.persist && ledger ? <section className="st-card lp-panel">
      <LedgerTotals ledger={ledger} handNet={handNet} handUnit={unit} filtered={filtered}/>
      {temporary.receipt?.ledger ? <button className="link-btn" onClick={() => navigate('bankroll')}>View bankroll</button> :
        <p>Save this session to include the ledger in your bankroll.</p>}
    </section> : !temporary && <SessionLedger sessionId={session.id} handNet={handNet} handUnit={unit}
      filtered={filtered} navigate={navigate}/>}
    <Analysis {...props} session={temporary?.receipt?.session || session}/>
    {!pro &&
      <section className="st-card sr-focus">
        <h2>Study the whole session with Pro</h2>
        <p>Review individual grades, compare sessions and test opponent tendencies in the exploit solver.</p>
        <button className="link-btn" onClick={() => navigate('plans')}>See Pro <ArrowRight size={14}/></button>
      </section>}
    {temporary && !ledger && !temporary.scan.textHistory && <p className="rv-note">To include table time and hourly results, import the PokerNow hand log and its ledger CSV together.</p>}
  </div>;
}
