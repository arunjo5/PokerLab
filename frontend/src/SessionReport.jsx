import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, ChevronDown } from 'lucide-react';
import { SessionLedger } from './LedgerPanel.jsx';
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

function Comparison({ account, session, stats, unit }) {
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
      const earlier = items.filter(row => sessionKey(row) !== session.id &&
        Date.parse(row.session?.at || row.createdAt) < cutoff);
      setPrior(aggregate(earlier, unit).sessions);
    }
    compare().catch(() => { if (active) setPrior(false); });
    return () => { active = false; };
  }, [account, session.id, session.at, unit, rev, attempt]);
  if (prior === false) return <p role="alert">Couldn’t read saved sessions. <button className="link-btn" onClick={() => retry(n => n + 1)}>Retry</button></p>;
  if (!prior) return <p role="status">Reading earlier sessions…</p>;
  const other = prior.find(s => s.key === selected) || prior[0];
  if (!other) return <p>No earlier saved session in these units. Save hands from other sessions to compare them here.</p>;
  return <div className="sr-compare">
    <select aria-label="Compare against" value={other.key} onChange={e => select(e.target.value)}>
      {prior.map(s => <option key={s.key} value={s.key}>{sessionName(s)} · {nice(s.hands)} hands</option>)}
    </select>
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
    <p>Earlier sessions include saved hands only. Dates use the import time when the playing date is unavailable.</p>
  </div>;
}

function Rates({ stats, unit, account, session, temporary }) {
  const [compare, setCompare] = useState(false);
  return <section className="st-card sr-rates">
    <h2>Playing stats</h2>
    <p>{temporary ? 'Based on all playable hands for your seat in this file, including unsaved hands.' :
      'Based on the hands saved for this session.'} {stats.hands < 200 && 'Small samples can move these rates considerably.'}</p>
    <dl>{metrics.map(([key, label, detail]) =>
      <div key={key}><dt>{label}</dt><dd>{show(key, stats[key])}</dd><small>{detail(stats)}</small></div>)}</dl>
    <details onToggle={e => setCompare(e.currentTarget.open)}>
      <summary>Compare with an earlier session <ChevronDown size={15}/></summary>
      {compare && <Comparison {...{ account, session, stats, unit }}/>}
    </details>
  </section>;
}

function Findings({ findings, unit, onTarget, open }) {
  return <section className="st-card sr-focus">
    <h2>What to review</h2>
    {!findings.length && <p>No recurring pattern met its screening threshold in this session. Check key hands or compare across sessions in Leaks.</p>}
    {findings.map(({ id, title, mode, config, hits, sample, guide, event, hands }) => <div key={id}>
      <div className="sr-line">
        <h3>{title}</h3><span>{hits} of {sample} · {pct(100 * hits / sample)}</span>
      </div>
      <p>{event}. {guide}</p>
      <div className="sr-line">
        <button className="link-btn" onClick={() => open(hands[0].id, hands[0].frame)}>{hands[0].label} · Review decision</button>
        {onTarget && <button className="link-btn" onClick={() => onTarget({ id, title, mode, config, hits, sample, unit })}>
          Practice this spot <ArrowRight size={14}/></button>}
      </div>
    </div>)}
  </section>;
}

function Analysis({ hands, session, account, unit, handNet, temporary, onDecision, onSolver, onTarget }) {
  const [opponents, setOpponents] = useState(false);
  const rows = useMemo(() => hands.map(({ id, label, hero, replay }) => ({
    id, name: label, replay: { ...replay, hero, session },
  })), [hands, session]);
  const { result, error } = useAnalysis(rows, true, true);
  function open(id, frame) {
    const hand = hands.find(h => h.id === id);
    if (hand) onDecision(hand, hand.decisions.find(d => d.frame === frame));
  }
  const stats = result?.stats;
  return <>
    <SessionGrade hands={hands} onDecision={onDecision}/>
    {error ? <p role="alert">{error}</p> : !stats ? <p className="rv-note" role="status">Calculating playing stats…</p> :
      <Rates {...{ unit, account, session, temporary }} stats={handNet == null ? { ...stats, bb100: null, wsd: null } : stats}/>}
    {result && <Findings {...{ unit, onTarget, open }} findings={result.findings}/>}
    <details className="st-card sr-table" onToggle={e => setOpponents(e.currentTarget.open)}>
      <summary>Opponent strategies <ChevronDown size={16}/></summary>
      {opponents && <OpponentProfiles sessionOnly rows={rows} onOpenHand={open} onSolver={onSolver}/>}
    </details>
  </>;
}

export default function SessionReport(props) {
  const { session, temporary, pro, unit, handNet, navigate } = props;
  const ledger = temporary?.scan.ledger;
  return <div className="sr-report">
    {(!temporary || ledger) && <SessionLedger ledger={ledger} sessionId={session.id} pro={pro}
      handNet={handNet} handUnit={unit} navigate={navigate}/>}
    {pro ? <Analysis {...props}/> :
      <section className="st-card sr-focus">
        <h2>Study the whole session with Pro</h2>
        <p>Compare VPIP, PFR and 3-bet rates, review scored decisions and explore how each opponent played.</p>
        <button className="link-btn" onClick={() => navigate('plans')}>See Pro <ArrowRight size={14}/></button>
      </section>}
    {temporary && !ledger && <p className="rv-note">To include time played and hourly results, import the PokerNow hand log and its ledger CSV together.</p>}
  </div>;
}
