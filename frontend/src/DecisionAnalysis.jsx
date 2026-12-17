import React, { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { CardChip } from './Cards.jsx';
import { PickerDialog, RangePicker } from './Pickers.jsx';
import { equityMatchup } from './solverEngine.js';
import { analysisAt, riverDraft, reviewJob } from './reviewAnalysis.js';
import './decision-analysis.css';

function bb(value) {
  return (value < -.005 ? '−' : '') + Math.abs(value).toFixed(2) + ' bb';
}

function Comparison({ values }) {
  const best = Math.max(...values.map(a => a.ev));
  const gap = best - values.find(a => a.played).ev;
  return <div className="da-results" aria-live="polite">
    <div className="da-row"><strong>Estimated EV</strong><span>{gap < .01 ? 'Within 0.01 bb of best' : bb(gap) + ' below best'}</span></div>
    {values.map(a => <div key={a.label} className="da-row">
      <span>{a.label}{a.played && <strong> · Played</strong>}</span>
      <span>{bb(a.ev)}</span>
    </div>)}
    <p>Assumes your best continuation against the solved opponent, with the selected river sizes and no rake.</p>
  </div>;
}

function EquityAndSolve({ context, opponent, onSolver }) {
  const { mine, board, reviewNode, note } = context;
  const river = board.length === 5;
  const [estimate, setEstimate] = useState(false);
  const [result, setResult] = useState(null);
  const draft = useMemo(() => riverDraft(context, opponent), [context, opponent]);
  const known = opponent.kind !== 'unset';
  // A complete board is exact and cheap. The earlier streets start a
  // simulation only when the player explicitly asks for an estimate.
  const equity = useMemo(() => known && (river || estimate)
    ? equityMatchup(mine, opponent, board) : null, [known, river, estimate, mine, opponent, board]);

  const solving = result === 'pending';
  useEffect(() => {
    if (!solving) return;
    let worker, active = true;
    const fail = () => { if (active) setResult('error'); };
    try {
      worker = new Worker(new URL('./solverWorker.js', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }) => {
        if (!active || data.type === 'progress') return;
        if (data.type === 'error') fail();
        else setResult(data.result?.actionValues || 'unavailable');
      };
      worker.onerror = fail;
      worker.postMessage(reviewJob(draft, reviewNode));
    } catch { fail(); }
    return () => { active = false; worker?.terminate(); };
  }, [draft, reviewNode, solving]);

  if (equity && !equity.hero) return <p role="status">All selected combinations are blocked. Choose a different range.</p>;
  return <>
    {equity && <div className="da-row">
      <span>{river ? 'Showdown equity' : 'Estimated equity'}</span>
      <strong>{Number(equity.hero.equity.toFixed(1))}%</strong>
    </div>}
    {note && <p>{note}</p>}
    {!known ? <p>Set a range to estimate equity{draft && ' or add one in the river solver'}.</p>
      : opponent.kind === 'hand' ? <p>Hindsight only. This uses the opponent’s recorded cards{river ? ' and treats both hands as known.' : ' and only the board visible then.'}</p>
        : <p>{draft ? 'Equity uses the full range. The solver assumes they know your hand and weights their range by earlier river actions.' : 'Equity uses your chosen range and only the board visible then.'}</p>}
    {Array.isArray(result) && <Comparison values={result} />}
    {result === 'unavailable' && <p role="status">The recorded line falls outside this solve. Open the solver to study the river from the start.</p>}
    {result === 'error' && <p role="alert">The solve could not finish. Try again.</p>}
    <div className="da-buttons">
      {!river && known && !estimate && <button className="btn" onClick={() => setEstimate(true)}>Estimate equity</button>}
      {draft && known && (!result || solving || result === 'error') &&
        <button className="btn" disabled={solving} onClick={() => setResult('pending')}>{solving ? 'Solving…' : 'Compare EV'}</button>}
      {draft && onSolver && <button className="btn btn-ghost" onClick={() => onSolver(draft)}>Open in solver <ArrowUpRight size={14} aria-hidden="true" /></button>}
    </div>
  </>;
}

function Matchup({ context, onSolver }) {
  const [editing, setEditing] = useState(false);
  const [range, setRange] = useState(null);
  const opponent = range || context.theirs;
  return <>
    <div className="da-row">
      <span className="da-side">
        {opponent.kind === 'unset' ? 'Opponent cards unknown' : 'Opponent'}
        {opponent.kind === 'hand' && opponent.cards.map((card, i) => <CardChip card={card} key={i}/>)}
        {range && <strong> · {range.keys.length} hand {range.keys.length === 1 ? 'type' : 'types'}</strong>}
      </span>
      <button className="link-btn" onClick={() => setEditing(true)}>{range ? 'Edit range' : 'Set range'}</button>
    </div>
    {range && context.theirs.kind === 'hand' && <button className="link-btn" onClick={() => setRange(null)}>Use recorded cards</button>}
    <EquityAndSolve key={range?.keys.join(',') || 'recorded'} context={context} opponent={opponent} onSolver={onSolver}/>
    {editing && <div className="picker-overlay" onClick={e => { if (e.currentTarget === e.target) setEditing(false); }}>
      <PickerDialog label="Opponent range" onClose={() => setEditing(false)}>
        <div className="picker-head"><div className="picker-title">Opponent range</div></div>
        <RangePicker initial={range?.keys || []} onCancel={() => setEditing(false)}
          onSave={keys => { setRange({ kind: 'range', keys }); setEditing(false); }}/>
      </PickerDialog>
    </div>}
  </>;
}

export function DecisionAnalysis({ replay, hero, decision, onSolver }) {
  const context = useMemo(() => analysisAt(replay, hero, decision), [replay, hero, decision]);
  return <div className="decision-analysis">
    {context?.mine ? <Matchup key={decision.frame} context={context} onSolver={onSolver} />
      : <p>{context?.note || 'This decision could not be reconstructed.'}</p>}
  </div>;
}
