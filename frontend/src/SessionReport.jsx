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
import { aggregate, sessionKey, sessionName } from './sessionStats.js';
import { cachedStatsHands, loadStatsHands, useStatsRevision } from './statsHands.js';
import { useAnalysis } from './coachingData.js';
import './sessionReport.css';

const pct = value => value == null ? '—' : value.toFixed(1) + '%';
const nice = n => n.toLocaleString('en-US');
const metrics = [
  ['vpip', 'VPIP', s => nice(s.counts.vpip) + ' of ' + nice(s.hands)],
  ['pfr', 'PFR', s => nice(s.counts.pfr) + ' raises'],
  ['threeBet', '3-bet', s => nice(s.counts.tb) + ' of ' + nice(s.counts.tbOpp)],
  ['wtsd', 'To showdown', s => nice(s.counts.sd) + ' of ' + nice(s.counts.flop) + ' flops'],
  ['wsd', 'Won at showdown', s => nice(s.counts.wsd) + ' of ' + nice(s.counts.sd)],
  ['af', 'Aggression factor', s => nice(s.counts.agg) + ' bets / raises'],
  ['bb100', 'bb/100', () => 'Per 100 hands'],
];
function show(key, v) {
  if (v == null) return '—';
  if (key === 'af') return v === Infinity ? '∞' : v.toFixed(2);
  if (key === 'bb100') return (v > 0 ? '+' : '') + v.toFixed(1);
  return pct(v);
}

function Comparison({ account, session, stats, unit, filters }) {
  const [prior, setPrior] = useState(null);
  const [selected, select] = useState('');
  const [attempt, retry] = useState(0);
  const rev = useStatsRevision();
  useEffect(() => {
    let active = true;
    setPrior(null);
    async function compare() {
      const items = cachedStatsHands(account) || await loadStatsHands(account);
      if (!active) return;
      const cutoff = Date.parse(session.at);
      const earlier = filterHistory(items, { format: filters?.format }).filter(row => sessionKey(row) !== session.id &&
        Date.parse(playedTime(row)) < cutoff);
      setPrior(aggregate(earlier, unit).sessions);
    }
    compare().catch(() => { if (active) setPrior(false); });
    return () => { active = false; };
  }, [account, session.id, session.at, unit, rev, attempt, filters?.format]);
  if (prior === false) return <p role="alert">Couldn’t read saved sessions. <button className="link-btn" onClick={() => retry(n => n + 1)}>Retry</button></p>;
  if (!prior) return <p role="status">Reading earlier sessions…</p>;
  const other = prior.find(s => s.key === selected) || prior[0];
  if (!other) return <p>No earlier saved session in these units. Save other sessions to compare them here.</p>;
  return <div className="sr-compare">
    <Dropdown aria-label="Compare against" value={other.key} onChange={e => select(e.target.value)}>
      {prior.map(s => <option key={s.key} value={s.key}>{sessionName(s)} · {nice(s.hands)} hands</option>)}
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
    <p>{temporary ? 'Based on all playable hands for your seat in this file, including unsaved hands.' :
      'Based on all recorded hands for this session.'} {stats.hands < 200 && 'Small samples can move these rates considerably.'}</p>
    <dl>{(pro ? metrics : metrics.slice(0,3)).map(([key, label, detail]) =>
      <div key={key}><dt>{label}</dt><dd>{show(key, stats[key])}</dd><small>{detail(stats)}</small></div>)}</dl>
    {pro && <details onToggle={e => setCompare(e.currentTarget.open)}>
      <summary>Compare with an earlier session <ChevronDown size={15}/></summary>
      {compare && <Comparison {...{ account, session, stats, unit, filters }}/>}
    </details>}
  </section>;
}

function Findings({ findings, unit, onTarget, open }) {
  return <section className="st-card sr-focus">
    <h2>What to review</h2>
    {!findings.length && <p>No recurring pattern met its screening threshold in this session. Check key hands or compare across sessions in Leaks.</p>}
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
      {opponents && <OpponentProfiles sessionOnly wholeTable={table !== rows} rows={table} archive={archive} pro={pro}
        directory={people.directory?.profiles || temporary?.directory?.profiles || temporary?.scan.people?.map(p => ({
          id: p.profileId || p.group, name: p.name, isSelf: p.isSelf, refs: [p],
        }))} onOpenHand={open} onSolver={onSolver}/>}
    </details>
  </>;
}

export default function SessionReport(props) {
  const { session, temporary, pro, unit, handNet, navigate } = props;
  const ledger = temporary?.scan.ledger;
  return <div className="sr-report">
    {temporary?.persist && ledger ? <section className="st-card lp-panel">
      <LedgerTotals ledger={ledger} handNet={handNet} handUnit={unit}/>
      {temporary.receipt?.ledger ? <button className="link-btn" onClick={() => navigate('bankroll')}>View bankroll</button> :
        <p>Save this session to include the ledger in your bankroll.</p>}
    </section> : (!temporary || ledger) && <SessionLedger ledger={ledger} sessionId={session.id} pro={pro}
      handNet={handNet} handUnit={unit} navigate={navigate}/>}
    <Analysis {...props} session={temporary?.receipt?.session || session}/>
    {!pro &&
      <section className="st-card sr-focus">
        <h2>Study the whole session with Pro</h2>
        <p>Review individual grades, compare sessions and test opponent tendencies in the exploit solver.</p>
        <button className="link-btn" onClick={() => navigate('plans')}>See Pro <ArrowRight size={14}/></button>
      </section>}
    {temporary && !ledger && <p className="rv-note">To include time played and hourly results, import the PokerNow hand log and its ledger CSV together.</p>}
  </div>;
}
