import { HistoryFilters, filterHistory } from './HistoryFilters.jsx';
import { ModalDialog } from './ConfirmDialog.jsx';
import { PlayerManager, usePlayers } from './PlayerManager.jsx';
import { Dropdown } from './Dropdown.jsx';
import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, RefreshCw, Upload } from 'lucide-react';
import { apiCall } from './api.js';
import { AnalyticsNav } from './Site.jsx';
import { CoachingInsights } from './CoachingInsights.jsx';
import { OpponentProfiles } from './OpponentProfiles.jsx';
import { missingOpponents } from './opponentProfiles.js';
import { SavedRiverEV } from './SavedRiverEV.jsx';
import { useAnalysis, useSavedImports } from './coachingData.js';
import { unitName } from './bankroll.js';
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
        'Practice a heads-up river to compare your choice with the other available actions.'}</p>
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
    {action && <button className="btn" onClick={onClick}>{action}</button>}
  </section>;
}

export default function CoachingView({ header, view, account, pro, selection, update, navigate, onImport, savedImports, playerCache, temporary,
  onPractice, trainingActive, onReplay, onSolver }) {
  const profiles = view === 'opponents';
  const { groups, paid, count, error, reload } = useSavedImports(account, pro, true, savedImports);
  const people = usePlayers(account, pro, profiles, playerCache);
  const units = [...new Set([...(groups?.keys() || []), ...(profiles && people.archive || []).map(h => h.unit || '$')])];
  const unit = units.includes(selection.unit) ? selection.unit : units[0];
  const rows = useMemo(() => groups && filterHistory(groups.get(unit) || [], selection.filters), [groups, unit, selection.filters]);
  const replays = useMemo(() => rows?.filter(row => row.replay), [rows]);
  const [unavailable, showUnavailable] = useState(false);
  const archive = useMemo(() => filterHistory(people.archive?.filter(h => (h.unit || '$') === unit), selection.filters),
    [people.archive, unit, selection.filters]);
  const { result, error: analysisError } = useAnalysis(profiles ? null : rows, paid);
  const filtering = selection.filters?.period || selection.filters?.format;
  const empty = (!rows?.length && !(profiles && archive?.length)) || result?.hands === 0;
  const refresh = () => { reload(); people.retry(); };
  const upgrade = () => navigate('plans');
  const openHand = (id, frame = 0) => {
    const row = rows.find(item => item.id === id);
    if (row?.replay) onReplay(row, frame);
    else showUnavailable(true);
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
          {rows && unit && <div className="stats-sub">
            {empty ? 'No matching hands' : profiles ? archive?.length ? countLabel(archive.length, 'table observation') : countLabel(replays.length, 'saved hand') :
              result ? countLabel(result.hands, 'hand') + ' played' +
                (result.skipped ? ' · ' + result.skipped.toLocaleString('en-US') + ' excluded' : '') :
                'Analyzing ' + countLabel(rows.length, 'saved hand') + '…'}
            {' · '}{unitName(unit)}
          </div>}
        </div>
        {rows && <div className="coach-controls">
          {units.length > 1 && <Dropdown aria-label="Result unit" value={unit}
            onChange={e => update({ filters: selection.filters, unit: e.target.value })}>
            {units.map(u => <option key={u} value={u}>{unitName(u)}</option>)}
          </Dropdown>}
          <button className="btn btn-ghost" onClick={onImport}><Upload size={15}/>Import hands</button>
          <button className="btn btn-ghost" onClick={refresh} aria-label="Refresh saved hands" title="Refresh saved hands"><RefreshCw size={15}/></button>
        </div>}
      </div>
      {groups && <HistoryFilters value={selection.filters} change={filters => update({ ...selection, filters })}/>}
      {profiles && <PlayerManager directory={people.directory} refresh={people.retry} pro={paid} hasHistory={!!replays?.length} navigate={navigate}
        onReset={temporary?.resetOpponents} saving={!!temporary?.progress || temporary?.sync?.done != null}/>}
      {profiles && people.error && <p className="rv-note">Table observations unavailable. <button className="link-btn" onClick={people.retry}>Retry</button></p>}
      {profiles && !paid && groups && <p className="rv-note">Free includes three opponent profiles. <button className="link-btn" onClick={upgrade}>Compare tendencies with Pro</button></p>}
      {error || analysisError ? <Message title={error || analysisError} action="Retry" onClick={reload}>
          Check your connection and try again.
        </Message> :
        !groups || (profiles && !people.directory && !people.error) ? <p role="status">Loading saved hands…{count ? ' ' + count.toLocaleString('en-US') : ''}</p> :
        empty && filtering ? <Message title="No hands match these filters">Try another date range or table size.</Message> :
        empty ? <Message title={groups.size ? 'No hands to analyze for this player' : 'Start with a saved session'}
          action="Import hands" onClick={onImport}>
          Import a hand history, select your player and choose Save session. Hands where you sat out or can’t be identified are excluded.
        </Message> :
        profiles ? <OpponentProfiles rows={replays} archive={archive} missing={missingOpponents(rows)} directory={people.directory?.profiles} pro={paid} onOpenHand={openHand} onSolver={onSolver}
          selected={selection.player || ''} onSelect={player => update({ ...selection, unit, player })}/> :
        result && <>
          {trainingActive && view === 'leaks' && <div className="coach-resume">
            Finish your current set before starting another. <button className="link-btn" onClick={() => navigate('training')}>Resume training</button>
          </div>}
          <CoachingInsights key={unit} section={view} analysis={result} pro={paid}
            onPractice={trainingActive ? undefined : practice} onOpenHand={openHand} onUpgrade={upgrade}/>
          {view === 'performance' && paid && <SavedRiverEV key={'ev-' + unit} rows={replays}
            onOpenHand={openHand} onSolver={onSolver}/>}
        </>}
      {view === 'performance' && paid && <PracticeEV onProgress={progress} active={trainingActive}/>}
      {unavailable && <ModalDialog title="Replay unavailable" className="pl-confirm" onCancel={() => showUnavailable(false)}>
        <h2>Replay unavailable</h2>
        <p>This hand counts toward your stats. Reimport the original hand history and save the replay to see the action.</p>
        <div className="pl-confirm-actions">
          <button className="btn btn-ghost" data-initial-focus onClick={() => showUnavailable(false)}>Close</button>
          <button className="btn btn-primary" onClick={() => { showUnavailable(false); onImport(); }}>Import hands</button>
        </div>
      </ModalDialog>}
    </main>
  </div>;
}
