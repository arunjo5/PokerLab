import { useEffect, useState } from 'react';
import { ArrowRight, RefreshCw, Upload } from 'lucide-react';
import { apiCall } from './api.js';
import { AnalyticsNav } from './Site.jsx';
import { CoachingInsights } from './CoachingInsights.jsx';
import { OpponentProfiles } from './OpponentProfiles.jsx';
import { SavedRiverEV } from './SavedRiverEV.jsx';
import { useAnalysis, useSavedImports, unitName } from './coachingData.js';
import { countLabel } from './training.js';
import './coaching.css';

const titles = { leaks: 'Leak detection', performance: 'Performance', opponents: 'Opponent profiles' };

// EV belongs to completed practice solves. Comparing the actual payout to
// a baseline would count variance as a decision error.
function PracticeEV({ onProgress, active }) {
  const [page, setPage] = useState(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const ac = new AbortController();
    apiCall('/api/training', { signal: ac.signal }).then(data => {
      if (!ac.signal.aborted) setPage(data);
    });
    return () => ac.abort();
  }, [reload]);
  if (!page) return <p role="status">Reading practice results…</p>;
  if (!page.ok || !Array.isArray(page.history)) return <p role="alert">Couldn’t read your practice results.{' '}
    <button className="link-btn" onClick={() => setReload(n => n + 1)}>Retry</button></p>;
  if (page.plan !== 'pro') return null;
  const history = page.history.slice(0, 50);
  const solved = history.reduce((n, r) => n + r.solved, 0);
  const loss = history.reduce((n, r) => n + r.evLoss, 0);
  return <section className="coach-ev">
    <div>
      <h2>River decisions in training</h2>
      <p>{solved ? <>Across your latest {countLabel(history.length, 'training session')}, {countLabel(solved, 'decision')} had a completed solve.
        The gap compares your choice with the highest estimated EV at the ranges and sizes used in practice.</> :
        'Practice a heads-up river and let the solve finish to compare your choice with the other available actions.'}</p>
      <button className="link-btn" onClick={onProgress}>{active ? 'Resume training' : 'View training progress'} <ArrowRight size={15}/></button>
    </div>
    {solved > 0 && <dl>
      <div><dt>Est. EV loss</dt><dd>{loss.toFixed(2)} bb</dd></div>
      <div><dt>Per decision</dt><dd>{(loss / solved).toFixed(2)} bb</dd></div>
    </dl>}
  </section>;
}

function Message({ title, children, action, onClick }) {
  return <section className="stats-empty">
    <h2 className="stats-empty-title">{title}</h2>
    <p className="stats-empty-sub">{children}</p>
    <button className="btn" onClick={onClick}>{action}</button>
  </section>;
}

export default function CoachingView({ header, view, account, pro, selection, update, navigate, onImport, savedImports,
  onPractice, trainingActive, onReplay, onSolver }) {
  const profiles = view === 'opponents';
  const { groups, paid, count, error, reload } = useSavedImports(account, pro, !profiles || pro, savedImports);
  const unit = groups?.has(selection.unit) ? selection.unit : groups?.keys().next().value;
  const rows = groups?.get(unit);
  const { result, error: analysisError } = useAnalysis(profiles ? null : rows, paid);
  const denied = profiles && (!pro || paid === false);
  const upgrade = () => navigate('plans');
  const openHand = (id, frame = 0) => {
    const row = rows.find(item => item.id === id);
    if (row) onReplay(row, frame);
  };
  const practice = ({ id, title, mode, config, hits, sample }) =>
    onPractice({ id, title, mode, config, hits, sample, unit });
  const progress = () => onPractice(null, 'progress');

  return <div className="app stats-page">
    {header}
    <main className="stats coach">
      <AnalyticsNav view={view} navigate={navigate}/>
      <div className="coach-head">
        <div>
          <h1 className="stats-title">{titles[view]}</h1>
          {rows && !denied && <div className="stats-sub">
            {profiles ? countLabel(rows.length, 'saved hand') :
              result ? countLabel(result.hands, 'hand') + ' played' +
                (result.skipped ? ' · ' + result.skipped.toLocaleString('en-US') + ' excluded' : '') :
                'Analyzing ' + countLabel(rows.length, 'saved hand') + '…'}
            {' · '}{unitName(unit)}
          </div>}
        </div>
        {!denied && rows && <div className="coach-controls">
          {groups.size > 1 && <select aria-label="Result unit" value={unit}
            onChange={e => update({ unit: e.target.value })}>
            {[...groups.keys()].map(u => <option key={u} value={u}>{unitName(u)}</option>)}
          </select>}
          <button className="btn btn-ghost" onClick={onImport}><Upload size={15}/>Import hands</button>
          <button className="btn btn-ghost" onClick={reload} aria-label="Refresh saved hands" title="Refresh saved hands"><RefreshCw size={15}/></button>
        </div>}
      </div>
      {denied ?
        <Message title="Study individual opponents with Pro" action="See Pro" onClick={upgrade}>
          See how often a player bets, folds or raises. Compare positions and sizes, then use their river tendencies in the exploit solver.
        </Message> :
        error || analysisError ? <Message title={error || analysisError} action="Retry" onClick={reload}>
          Check your connection and try again.
        </Message> :
        !groups ? <p role="status">Loading saved hands…{count ? ' ' + count.toLocaleString('en-US') : ''}</p> :
        !rows || result?.hands === 0 ? <Message title={rows ? 'No hands to analyze for this player' : 'Start with a saved session'}
          action="Import hands" onClick={onImport}>
          Import a hand history, select your player and save the hands you want to study. Hands where you sat out or can’t be identified are excluded.
        </Message> :
        profiles ? <OpponentProfiles rows={rows} onOpenHand={openHand} onSolver={onSolver}
          selected={selection.player || ''} onSelect={player => update({ unit, player })}/> :
        result && <>
          {trainingActive && view === 'leaks' && <div className="coach-resume">
            Finish your current set before starting another. <button className="link-btn" onClick={() => navigate('training')}>Resume training</button>
          </div>}
          <CoachingInsights key={unit} section={view} analysis={result} pro={paid}
            onPractice={trainingActive ? undefined : practice} onOpenHand={openHand} onUpgrade={upgrade}/>
          {view === 'performance' && paid && <SavedRiverEV key={'ev-' + unit} rows={rows}
            onOpenHand={openHand} onSolver={onSolver}/>}
        </>}
      {view === 'performance' && paid && <PracticeEV onProgress={progress} active={trainingActive}/>}
    </main>
  </div>;
}
