import { SessionSave } from './SessionSave.jsx';
import { ConfirmDialog } from './ConfirmDialog.jsx';
import { playedTime } from './historyDates.js';
import { SavePlayers } from './PlayerManager.jsx';
import { OpponentProfiles } from './OpponentProfiles.jsx';
import { HistoryFilters, filterHistory } from './HistoryFilters.jsx';
import { Dropdown } from './Dropdown.jsx';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, Flag, Play, RotateCw, Search } from 'lucide-react';
import { screenRows } from './sessionScreen.js';
import { SaveHandsDialog } from './UploadModal.jsx';
import { AnalyticsNav } from './Site.jsx';
import { useStatsRevision } from './statsHands.js';
import { sessionName } from './sessionStats.js';
import { PlayingCard, SUIT_GLYPH } from './Cards.jsx';
import { ReplayEngine } from './replayerEngine.js';
import { DecisionAnalysis } from './DecisionAnalysis.jsx';
import { Info } from './Info.jsx';
import { Menu } from './Menu.jsx';
import {
  FREE_PICKS, reviewAmount, reviewPlayers, saveReviewFlag, screenSession, sessionHands, sessionIndex, unitFor,
} from './reviewSession.js';

const count = n => n.toLocaleString('en-US');
const plural = n => count(n) + (n === 1 ? ' hand' : ' hands');
const street = d => ReplayEngine.STREET_NAMES[d.street];
const PAGE = 20;
const SessionReport = React.lazy(() => import('./SessionReport.jsx'));

function Empty({ title, children, action, onClick }) {
  return <div className="stats-empty">
    <div className="stats-empty-title">{title}</div>
    <div className="stats-empty-sub">{children}</div>
    {action && <button className="btn" onClick={onClick}>{action}</button>}
  </div>;
}

function Cards({ cards, label }) {
  if (!cards?.length) return <span className="rv-unknown">{label === 'Board' ? 'Preflop' : 'Unknown'}</span>;
  return <span className="rv-cards" role="img" aria-label={label + ' ' + cards.map(c => c.v + SUIT_GLYPH[c.s]).join(' ')}>
    {cards.map((card, i) => <PlayingCard key={i} card={card} size="preview" />)}
  </span>;
}

function FlagButton({ row, flagged, toggle, busy }) {
  return <button type="button" className="rv-flag" onClick={() => toggle(row)}
    title={flagged ? 'Remove flag' : 'Flag for later'} disabled={busy}
    aria-label={'Flag ' + row.label} aria-pressed={flagged}>
    <Flag size={16} fill={flagged ? 'currentColor' : 'none'} aria-hidden="true"/>
  </button>;
}

function Decision({ row, decision: d, choose, canPreview, pro, onReplay, onSolver, navigate, practice }) {
  const { seat, replay, unit } = row;
  const amount = n => reviewAmount(n, unit);
  const frames = useMemo(() => ReplayEngine.buildReplay(replay.setup, replay.actions, replay.board || []), [replay]);
  return <>
    {d && <div className="rv-streets" aria-label="Decisions" role="group">
      {row.decisions.map(item => <button key={item.frame}
        aria-pressed={item === d} onClick={() => choose(item)}>
        {street(item)} <span>{item.type}</span>
      </button>)}
    </div>}
    <div className="rv-felt">
      <div><span>{seat.pos || 'Player'} · {seat.name || 'Hero'}</span><Cards cards={seat.cards} label="Hole cards" /></div>
      <div><span>Board</span><Cards cards={d?.board || []} label="Board" /></div>
    </div>
    {d && <div className="rv-line">
      <span>{frames[d.frame].label}</span><ChevronRight size={13} aria-hidden="true"/>
      <strong>{frames[d.frame + 1].label}</strong>
    </div>}
    {d && canPreview ? <>
      <div className="rv-price">
        <div>Pot before action<strong>{amount(d.pot)}</strong></div>
        {d.call > 0 ? <>
          <div>To call<strong>{amount(d.call)}</strong></div>
          <div>Pot odds <Info label="Pot odds" text="Break-even equity for a call with no further betting or rake. Your call divided by the pot you can win after calling."/>
            <strong>{d.price == null ? '—' : d.price.toFixed(1) + '%'}</strong></div>
        </> : <div>Your action<strong>{d.type}{d.paid > 0 ? ' ' + amount(d.paid) : ''}</strong></div>}
      </div>
      {d.call > 0 && d.eligiblePot < d.pot && <small>Only {amount(d.eligiblePot)} of the current pot is available to win.</small>}
      <div className="rv-explanation">
        <h3>{d.reason}</h3>
        {d.detail && <p>{d.detail}</p>}
      </div>
    </> : !d && <p className="rv-note">No voluntary decision was recorded for this player.</p>}
    <div className="rv-actions">
      <button className="btn btn-primary" onClick={() => onReplay(row, d?.frame ?? 0)}>
        <Play size={13} fill="currentColor"/>{d ? 'Replay decision' : 'Replay hand'}
      </button>
      {d && canPreview && seat.cards?.length === 2 && practice &&
        <button className="btn" onClick={() => practice([{ ...row, best: d }])}>Practice decision</button>}
    </div>
    {d && (pro ?
      <DecisionAnalysis key={row.id + ':' + row.hero + ':' + d.frame} replay={replay} hero={row.hero} decision={d} onSolver={onSolver}/> :
      <div className="rv-upgrade">
        <p>{canPreview ? 'Pro adds equity and EV comparisons for supported spots.' : 'Free includes the top five picks per session. Pro unlocks every decision breakdown.'}</p>
        <button className="link-btn" onClick={() => navigate('plans')}>See Pro</button>
      </div>)}
  </>;
}

function ReviewQueue({ analytics, rows, hero, player, selection, select, pro, onReplay, onSolver, navigate, flagEdits, setFlagEdits, temporary, report, onPractice, trainingActive, account, session, onTarget }) {
  const { hands, ranked, absent, skipped: unreadable } = useMemo(
    () => report || screenSession(rows, player), [rows, player, report]);
  const skipped = unreadable + (temporary?.scan.skipped || 0);
  const [times, setTimes] = useState(new Map());
  const timeFor = r => temporary?.flaggedAt?.get(r.id)?.[r.hero] || times.get(r.id)?.[r.hero] || r.replay.flaggedAt?.[r.hero];
  const flagged = r => flagEdits.get(r.id)?.[r.hero] ?? r.marked;
  const [busy, setBusy] = useState(null);
  const [failure, setFailure] = useState(null);
  const detail = useRef(null);
  const list = useRef(null);
  const mobile = () => window.matchMedia?.('(max-width: 800px)').matches;
  const unit = selection.unit || hands[0]?.unit;
  const inPlay = useMemo(() => filterHistory(hands.filter(r => r.unit === unit), selection.filters), [hands, unit, selection.filters]);
  const showingReport = selection.section === 'report';
  const eligible = new Set((pro ? ranked : ranked.slice(0, FREE_PICKS)).map(r => r.id));
  const inScope = new Set(inPlay.map(r => r.id));
  const picks = ranked.filter(r => eligible.has(r.id) && inScope.has(r.id));
  const keyCount = ranked.filter(r => inScope.has(r.id)).length;
  const marked = inPlay.filter(flagged);
  const tab = selection.tab || (picks.length ? 'key' : 'all');
  const query = selection.search || '';
  const match = r => [r.label, r.seat.pos, ...(r.seat.cards || []).map(c => c.v + c.s)]
    .join(' ').toLowerCase().includes(query.trim().toLowerCase());
  const filtered = tab === 'key' ? picks : tab === 'flags' ? marked : inPlay.filter(match);
  const practice = onPractice && (rows => onPractice({ session: selection.session, temporary: !!temporary, rows }));
  const practiceRows = tab === 'flags' ? marked.filter(r => pro || eligible.has(r.id)) : picks;
  if (tab === 'all' && selection.sort === 'pot') filtered.sort((a, b) => b.pot - a.pot);
  const found = filtered.findIndex(r => r.id === selection.hand);
  const index = Math.max(found, 0);
  const row = filtered[index];
  const canPreview = pro || eligible.has(row?.id);
  const decision = row?.decisions.find(d => d.frame === selection.frame) || (canPreview ? row?.best : row?.decisions[0]);
  const page = Math.floor(index / PAGE);
  const amount = n => reviewAmount(n, unit);
  const net = inPlay.every(r => r.net != null) ? inPlay.reduce((total, r) => total + r.net, 0) : null;
  const largest = inPlay.reduce((top, r) => !top || r.pot > top.pot ? r : top, null);
  const update = changes => select({ ...selection, ...changes });
  const toList = changes => update({ hand: null, frame: null, detail: false, search: '', ...changes });
  function open(r, changes = {}) {
    if (!r) return;
    update({ hand: r.id, frame: null, detail: true, section: 'hands', ...changes });
    if (mobile() || showingReport) requestAnimationFrame(() => {
      const target = changes.detail === false ? list.current : detail.current;
      target?.focus({ preventScroll: true });
      target?.scrollIntoView?.({ block: 'start' });
    });
  }
  async function toggle(r) {
    if (busy) return;
    setBusy(r.id);
    setFailure(null);
    const next = !flagged(r);
    // Use the database ID only after the save endpoint has identified this hand.
    const id = temporary ? temporary.stored.get(r.id)?.id : r.id;
    if (id) {
      const res = await saveReviewFlag(id, r.hero, next);
      if (!res.ok || res.flagged !== next) {
        setBusy(null);
        setFailure('Couldn’t save the flag. Please try again.');
        return;
      }
    }
    setBusy(null);
    const change = old => new Map(old).set(r.id, { ...old.get(r.id), [r.hero]: next });
    if (temporary) setFlagEdits(change, r, next);
    else {
      setFlagEdits(change);
      const now = new Date().toISOString();
      setTimes(old => new Map(old).set(r.id, { ...old.get(r.id), [r.hero]: next ? now : null }));
    }
    if (tab === 'flags' && !next && r === row) toList({ tab: 'flags' });
  }
  const flag = r => <FlagButton row={r} flagged={flagged(r)} busy={busy !== null || !!temporary?.progress} toggle={toggle}/>;
  const switchTab = (id, label, size) => <button onClick={() => toList({ tab: id })} aria-pressed={tab === id}>
    {label} <span>{count(size)}</span>
  </button>;
  if (!inPlay.length && (selection.filters?.format || selection.filters?.period)) return <Empty
    title="No hands match these filters" action="Clear filters" onClick={() => toList({ filters: {} })}>Try another date range or table size.</Empty>;
  if (!inPlay.length) return <Empty title="No hands to review">
    {skipped ? 'We couldn’t reconstruct any decisions for this player. Check that the log includes the original actions and stacks.' : 'This player wasn’t dealt into these hands.'}
  </Empty>;

  return <>
    <div className="rv-sections">
      <div className="rv-switch" role="group" aria-label="Session view">
        <button aria-pressed={!showingReport} onClick={() => update({ section: 'hands' })}>Hand review</button>
        <button aria-pressed={showingReport} onClick={() => update({ section: 'report' })}>Session report</button>
      </div>
      {practice && practiceRows.length > 0 && <div className="rv-practice">
      <button className="btn" onClick={() => practice(practiceRows)}><Play size={14}/>
        {trainingActive ? 'Resume training' : tab === 'flags' ? 'Practice flagged hands' : 'Practice session'}</button>
      <span>{trainingActive ? 'End your current practice before starting another set.' :
        'Play key decisions with the outcome hidden.'}</span>
      </div>}
    </div>
    {analytics && <p className="rv-note">Showing {plural(rows.length)} with saved replays. Your session report includes all {plural(analytics.length)}.</p>}
    <HistoryFilters value={selection.filters} change={filters => toList({ filters, tab: 'all' })}/>
    {(!analytics || analytics.length === rows.length) && <div className="rv-kpis">
      <div><span>Hands played</span><strong>{count(inPlay.length)}</strong>
        <small>{hero} · {temporary ? count(temporary.scan.total) + ' in file' : count(rows.length) + ' imported'}</small></div>
      <div><span>Net result</span><strong className={net > 0 ? 'rv-gain' : net < 0 ? 'rv-loss' : ''}>{reviewAmount(net, unit, true)}</strong>
        <small>{net == null ? 'Missing payouts' : unit === 'chips' ? 'Chips' : 'Cash'}</small></div>
      <button type="button" onClick={() => open(largest, { tab: 'all', sort: 'pot', search: '' })}>
        <span>Biggest pot <ChevronRight size={13}/></span>
        <strong>{amount(largest?.pot)}</strong><small>{largest?.label}</small>
      </button>
      <div><span>Key hands <Info label="Key hands" text="Ranked by the type of decision and chips at risk in big blinds. Each hand counts once, regardless of who won."/></span>
        <strong>{count(keyCount)}</strong><small>{pro || keyCount === picks.length ? 'Ranked by priority' : picks.length + ' available on Free'}</small></div>
    </div>}
    {(absent > 0 || skipped > 0) && <p className="rv-note">{[
      absent && plural(absent) + ' without this player at the table',
      skipped && plural(skipped) + ' without a usable action history',
    ].filter(Boolean).join(' · ')} excluded.</p>}
    {showingReport ? <React.Suspense fallback={<p role="status" className="rv-note">Preparing session report…</p>}>
      <SessionReport onReplay={onReplay} filters={selection.filters} key={unit} hands={inPlay} handNet={net} {...{ account, session, temporary, unit, pro, navigate, onSolver }}
        onTarget={trainingActive ? null : onTarget}
        onDecision={(hand, d) => open(hand, { tab: 'all', search: '', sort: 'recent', frame: d?.frame ?? null })}/>
    </React.Suspense> : <>
    {failure && <div className="rv-failure" role="alert">{failure}</div>}
    <div className={'rv-workspace' + (selection.detail && row ? ' rv-open' : '')}>
      <section ref={list} tabIndex={-1} className="rv-list st-card" aria-label="Review queue">
        <div className="rv-filters" role="group" aria-label="Filter hands">
          {switchTab('key', 'Key hands', picks.length)}
          {switchTab('flags', 'Flagged', marked.length)}
          {switchTab('all', 'All hands', inPlay.length)}
        </div>
        {tab === 'all' && <div className="rv-tools">
          <label><Search size={15}/><input aria-label="Search hands" type="search" placeholder="Hand number, card or position" value={query}
            onChange={e => toList({ search: e.target.value })}/></label>
          <Dropdown aria-label="Sort hands" value={selection.sort || 'recent'} onChange={e => toList({ sort: e.target.value, search: query })}>
            <option value="recent">Recent</option><option value="pot">Biggest pots</option>
          </Dropdown>
        </div>}
        {filtered.length ? <>
          <div className="rv-head"><span>Hand</span><span>Decision</span><span>Final pot</span></div>
          <ul>{filtered.slice(page * PAGE, (page + 1) * PAGE).map(r => {
            const show = pro || eligible.has(r.id);
            const main = show && r.best?.score ? r.best.reason : r.label;
            return <li key={r.id} className={row === r ? 'selected' : ''}>
              <button className="rv-row" onClick={() => open(r)} aria-pressed={row === r}>
                <Cards cards={r.seat.cards} label="Hole cards"/>
                <span className="rv-row-info"><strong>{main}</strong><small>
                  {[main !== r.label && r.label, r.seat.pos, main === r.label && pluralDecisions(r)].filter(Boolean).join(' · ')}
                </small></span>
                <span className="rv-row-pot">{amount(r.pot)}</span>
              </button>
              {flag(r)}
            </li>;
          })}</ul>
          {filtered.length > PAGE && <div className="rv-paging">
            <button className="icon-btn" aria-label="Previous page" disabled={page === 0}
              onClick={() => open(filtered[(page - 1) * PAGE], { detail: false })}><ChevronLeft size={16}/></button>
            <span>{page * PAGE + 1}–{Math.min(filtered.length, (page + 1) * PAGE)} of {count(filtered.length)}</span>
            <button className="icon-btn" aria-label="Next page" disabled={(page + 1) * PAGE >= filtered.length}
              onClick={() => open(filtered[(page + 1) * PAGE], { detail: false })}><ChevronRight size={16}/></button>
          </div>}
        </> : <div className="rv-list-empty">{tab === 'key' ? 'No key hands in this selection.' :
          tab === 'flags' ? 'Use the flag beside any hand to save it here.' : 'No hands match your search.'}
          <button className="link-btn" onClick={() => toList({ tab: 'all' })}>Browse all hands</button></div>}
        {tab === 'key' && keyCount > picks.length && <div className="rv-upgrade">
          <p>Review {plural(keyCount - picks.length)} more with Pro.</p><button className="link-btn" onClick={() => navigate('plans')}>See Pro</button>
        </div>}
      </section>
      {row && <section className="rv-detail st-card" ref={detail} tabIndex={-1} aria-label="Decision breakdown">
        <button className="rv-back link-btn" onClick={() => {
          update({ detail: false });
          requestAnimationFrame(() => list.current?.focus());
        }}><ArrowLeft size={14}/>Back to hands</button>
        <div className="rv-detail-head">
          <h2>{row.label}</h2>
          {temporary && (!temporary.persist || temporary.receipt?.complete) && (temporary.stored.has(row.id) ? <small className="rv-saved">In library</small> :
            <button className="link-btn" disabled={!temporary.remaining || !!temporary.progress}
              onClick={() => temporary.save([row])}>Save hand</button>)}
          <div className="rv-mobile-flag">{flag(row)}</div>
          <div className="rv-arrows">
            <button className="icon-btn" aria-label="Previous hand" disabled={!index} onClick={() => open(filtered[index - 1])}><ChevronLeft size={16}/></button>
            <button className="icon-btn" aria-label="Next hand" disabled={!filtered[index + 1]} onClick={() => open(filtered[index + 1])}><ChevronRight size={16}/></button>
          </div>
        </div>
        <div className="rv-note pl-hand-date">
          {playedTime(row) ? 'Played ' + playedTime(row).slice(0,10) : 'Playing date unknown'}
          {(session.importedAt || row.createdAt) && ' · Imported ' + (session.importedAt || row.createdAt).slice(0,10)}
          {flagged(row) && timeFor(row) && ' · Flagged ' + timeFor(row).slice(0,10)}
        </div>
        <Decision row={row} decision={decision} choose={d => update({ hand: row.id, frame: d.frame })}
          practice={!trainingActive && practice}
          canPreview={canPreview} pro={pro} onReplay={onReplay} onSolver={onSolver} navigate={navigate}/>
      </section>}
    </div>
    </>}
  </>;
}

function pluralDecisions(r) {
  return r.decisions.length === 1 ? '1 decision' : r.decisions.length + ' decisions';
}

function useLoad(fetchData) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const ac = new AbortController();
    fetchData(ac.signal).then(result => {
      if (!ac.signal.aborted) setData(result);
    }).catch(e => {
      if (!ac.signal.aborted) setError(e.message);
    });
    return () => ac.abort();
  }, [fetchData, attempt]);
  return { data, error, tryAgain: () => { setError(null); retry(n => n + 1); } };
}

function StoredReport({ session, onImport, rows, analytics, selection, select, isPro, previewLimit, account, navigate, onReplay, onSolver, onTarget, trainingActive }) {
  const units = [...new Set(analytics.map(r => unitFor({ setup: r.stats })))];
  const unit = units.includes(selection.unit) ? selection.unit : units[0];
  const filtered = useMemo(() => filterHistory(analytics.filter(r => unitFor({ setup: r.stats }) === unit),
    selection.filters), [analytics, selection.filters, unit]);
  const hands = useMemo(() => screenSession(filtered.filter(r => r.replay)).hands, [filtered]);
  const net = filtered.some(r => r.insight?.[2]) ? null : filtered.reduce((sum, r) => sum + r.stats.net, 0);
  const update = changes => select({ ...selection, session: session.id, unit, ...changes });
  const replay = (hand, d) => update({ hand: hand.id, detail: true, section: 'hands', frame: d?.frame ?? null,
    tab: 'all', sort: 'recent', search: '' });
  return <>
    <div className="rv-sections">
      <div className="rv-switch" role="group" aria-label="Session view">
        <button aria-pressed="false" disabled={!rows.length} onClick={() => update({ section: 'hands', filters: {} })}>Hand review</button>
        <button aria-pressed="true">Session report</button>
      </div>
      <span className="rv-note">{count(rows.length)} of {plural(analytics.length)} available to replay</span>
    </div>
    {!rows.length && <p className="rv-note">Reimport the original file to add replays or practice your decisions.{' '}
      <button className="link-btn" onClick={onImport}>Import replays</button></p>}
    {units.length > 1 && <Menu label="Results in" value={unit} onChange={unit => update({ unit })}
      options={units.map(value => ({ value, label: value }))}/>}
    <HistoryFilters value={selection.filters} change={filters => update({ filters })}/>
    {!filtered.length ? <Empty title="No hands match these filters">Try another date range or table size.</Empty> : <>
      <div className="rv-kpis">
        <div><span>Hands played</span><strong>{count(filtered.length)}</strong></div>
        <div><span>Net result</span><strong className={net > 0 ? 'rv-gain' : net < 0 ? 'rv-loss' : ''}>{reviewAmount(net, unit, true)}</strong></div>
        <div><span>Biggest pot</span><strong>{reviewAmount(filtered.reduce((n,r) => Math.max(n,r.stats.pot),0),unit)}</strong></div>
        <div><span>Key hands</span><strong>{count(filtered.filter(r => r.insight?.[9] > 0).length)}</strong></div>
      </div>
      <React.Suspense fallback={<p role="status" className="rv-note">Preparing session report…</p>}>
        <SessionReport analytics={filtered} hands={hands} filters={selection.filters} handNet={net}
          pro={isPro && previewLimit === null} {...{ account, session, unit, navigate, onSolver, onReplay }}
          onDecision={replay} onTarget={trainingActive ? null : onTarget}/>
      </React.Suspense>
    </>}
  </>;
}

function Session({ session, ...props }) {
  const fetchHands = React.useCallback(signal => sessionHands(session.id, signal), [session.id]);
  const { data, error, tryAgain } = useLoad(fetchHands);
  if (error) return <Empty title="Couldn’t open this session" action="Try again" onClick={tryAgain}>{error}</Empty>;
  if (!data) return <p className="rv-note" role="status">Reviewing {plural(session.hands)}…</p>;
  if (session.complete === false) return <Empty title="Session save interrupted" action="Import hand history" onClick={props.onImport}>
    {session.hands} of {session.expected} hands received. Reimport the original log to finish saving. Incomplete results are excluded from your stats.
  </Empty>;
  if (data.analytics?.length && (!data.rows.length || props.selection.section !== 'hands')) {
    return <StoredReport session={session} {...data} {...props}/>;
  }
  return <>
    {session.legacy && <p className="rv-note">Older import · Only saved replays are available. Reimport the original log to save the full report.</p>}
    <SessionData session={session} {...data} {...props}/>
  </>;
}

function PlayerReview({ rows, player, ...props }) {
  const fetchReport = React.useCallback(signal => screenRows(rows, player, { signal }), [rows, player]);
  const { data, error, tryAgain } = useLoad(fetchReport);
  if (error) return <Empty title="Couldn’t screen these hands" action="Try again" onClick={tryAgain}>{error}</Empty>;
  if (!data) return <p className="rv-note" role="status">Screening {plural(rows.length)}…</p>;
  return <ReviewQueue rows={rows} player={player} report={data} {...props}/>;
}

function SessionData({ session, rows, previewLimit, selection, select, isPro, temporary, ...props }) {
  const [flagEdits, setFlagEdits] = useState(() => new Map());
  const players = useMemo(() => reviewPlayers(rows), [rows]);
  const report = temporary?.scan.report;
  const Queue = temporary && !report ? PlayerReview : ReviewQueue;
  const units = useMemo(() => [...new Set(rows.map(r => unitFor(r.replay)))], [rows]);
  const unit = units.includes(selection.unit) ? selection.unit : units[0];
  const player = players.choices.find(p => p.key === selection.player);
  const hero = players.hero || player?.label;
  if (!rows.length) return <Empty title="No saved hands in this session">Refresh the list or select another session.</Empty>;
  if (!hero && !players.choices.length) return <Empty title="No hands to review">
    {rows.every(r => r.replay?.heroAbsent) ? 'You weren’t dealt into any hands in this selection.' :
      'The log has no player names. Choose your seat when importing a hand history.'}
  </Empty>;

  return <>
    {(!players.hero || units.length > 1) && <div className="rv-settings">
      {!players.hero && <label>Review as
        <Dropdown aria-label="Review as" value={player?.key || ''} onChange={e => select({ session: session.id, section: selection.section, player: e.target.value })}>
          <option value="">Choose your player</option>
          {players.choices.map(p => <option key={p.key} value={p.key}>{p.label} · {plural(p.count)}</option>)}
        </Dropdown>
      </label>}
      {units.length > 1 && <label>Results in
        <Dropdown aria-label="Results in" value={unit} onChange={e => select({ session: session.id, section: selection.section, player: player?.key, unit: e.target.value })}>
          {units.map(u => <option key={u} value={u}>{u === 'chips' ? 'Chips' : 'Cash (' + u + ')'}</option>)}
        </Dropdown>
      </label>}
    </div>}
    {hero ? <Queue key={player?.key || 'imported'} rows={rows} player={player?.key} hero={hero}
      report={report} temporary={temporary} session={session}
      flagEdits={temporary?.flags || flagEdits} setFlagEdits={temporary?.setFlags || setFlagEdits}
      selection={{ ...selection, session: session.id, unit }} select={select}
      pro={isPro && previewLimit === null} {...props}/> :
      <Empty title="Which player were you?">This import doesn’t identify your seat. Choose a name above to review only the hands you played.</Empty>}
  </>;
}

function SaveWait({ resumeAt }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.ceil((resumeAt - now) / 1000);
  return <span aria-live="off">{seconds > 0 ? 'Saving resumes automatically in ' + seconds + 's.' : 'Resuming…'}</span>;
}

function TemporaryReview({ temporary, selection, select, navigate, playerCache, ...props }) {
  const { scan, session, stored, remaining, save, flags, progress, failure, close } = temporary;
  const [picking, setPicking] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const { persist, receipt, saveIssue } = temporary;
  const total = persist ? scan.report.hands.length : scan.rows.length;
  const unsaved = scan.observe ? 0 : total - stored.size;
  const pending = persist && !receipt?.complete;
  const storedLabel = receipt?.session?.label || sessionName(session);
  const syncing = temporary.sync?.done != null;
  function finish() {
    close();
    select({});
  }
  return <>
    <AnalyticsNav view="review" navigate={navigate}/>
    <div className="stats-head">
      <div>
        <h1 className="stats-title">Session review</h1>
        <div className="stats-sub rv-file">{storedLabel} · {session.at ? session.at.slice(0,10) : 'Date unknown'} · {scan.observe ? 'Observation only' : count(stored.size) + ' of ' + plural(total) + ' in library'}</div>
      </div>
      <div className="rv-actions">
        <button className="link-btn" onClick={() => select({ saved: true })}>Saved sessions</button>
        {pending ? <button className="btn btn-primary" disabled={!!progress} onClick={() => setPicking(true)}>Save session</button> :
          !!unsaved && !!remaining && <button className="btn btn-primary" disabled={!!progress}
          onClick={() => setPicking(true)}>Save hands</button>}
        <button className="btn btn-ghost" disabled={!!progress || syncing} onClick={() => unsaved || (scan.observe && !temporary.sync?.added && !temporary.sync?.duplicates) ? setConfirm(true) : finish()}>Close session</button>
      </div>
    </div>
    {confirm && <ConfirmDialog title="Close this review?" action="Discard unsaved hands" onCancel={() => setConfirm(false)} onConfirm={finish}>
      {scan.observe ? 'Unsaved player statistics will be cleared from this tab.' :
        count(unsaved) + ' unsaved ' + (unsaved === 1 ? 'hand' : 'hands') + ' will be cleared from this tab.'}
      {receipt?.session && ' Your saved report will remain available.'}
    </ConfirmDialog>}
    {progress ? <div className="rv-actions rv-status" role="status">
      {progress.label || 'Saving'}{progress.total ? ' · ' + count(progress.done) + ' of ' + count(progress.total) : ''}…
      {progress.resumeAt && <SaveWait resumeAt={progress.resumeAt}/>}
      {!!progress.total && <progress aria-label="Saving hands" value={progress.done} max={progress.total}/>}
    </div> : saveIssue ? <div className="rv-failure rv-actions" role="alert">
      <span>{receipt?.session && 'Report saved. '}{receipt?.ledger && 'Ledger linked. '}{saveIssue.stage} incomplete. {saveIssue.message}</span>
      <button className="link-btn" onClick={() => persist(saveIssue.options)}>Retry save</button>
    </div> : failure ? <div className="rv-failure rv-actions" role="alert">
      <span>{count([...failure.stored.values()].filter(r => !r.duplicate).length)} saved · {count(failure.failed.length)} remaining. {failure.error}</span>
      <button className="link-btn" onClick={() => save(failure.failed)}>Retry failed hands</button>
    </div> : receipt?.complete ? <div className="rv-actions rv-status" role="status">
      <span>Session saved · {plural(total)} in report{receipt.ledger && ' · Ledger linked'}
        {receipt.players && <> · Table history · {count(temporary.sync.added)} added · {count(temporary.sync.duplicates)} already tracked
          {!!temporary.sync.skipped && ' · ' + count(temporary.sync.skipped) + ' skipped'}</>}
      </span>
      <button className="link-btn" onClick={() => select({ saved: true, session: receipt.session.id, section: 'report' })}>View saved report</button>
    </div> : pending ? <div className="rv-note">
      Save your report for all {plural(total)}. Choose which replays to keep in your library.
      {scan.table?.length > 0 && ' Player stats include all ' + plural(scan.table.length) + ' at the table.'}
    </div> : !!unsaved && <div className="rv-note">
      Unsaved hands stay in this tab until you close the session or reload.
      {remaining ? ' Room for ' + plural(remaining) + ' in your library.' :
        <> Your library is full. <button className="link-btn" onClick={() => navigate('library')}>Manage saved hands</button></>}
    </div>}
    {!!scan.duplicates && <p className="rv-note">{plural(scan.duplicates)} repeated in this file and counted once.</p>}
    {!persist && <SavePlayers temporary={temporary} onSaved={() => { if (playerCache) playerCache.current = null; }}/>}
    {scan.observe ? <>
      <p className="rv-note">Observation only. This table won’t affect your score, results or bankroll.</p>
      <OpponentProfiles rows={scan.table} directory={temporary.directory?.profiles || scan.people.map(p => ({
        id: p.profileId || p.group, name: p.name, isSelf: p.isSelf, refs: [p],
      }))} wholeTable sessionOnly pro={props.isPro} onSolver={props.onSolver}
        onOpenHand={id => {
          const row = scan.table.find(r => r.id === id);
          if (row) props.onReplay({ ...row, hero: null }, null);
        }}/>
    </> : <SessionData rows={scan.rows} previewLimit={null} session={session} temporary={temporary}
      selection={selection} select={select} navigate={navigate} {...props}/>}
    {picking && pending && <SessionSave temporary={temporary} pro={props.isPro} onClose={() => setPicking(false)}/>}
    {picking && !pending && <SaveHandsDialog scan={persist ? { ...scan, rows: scan.report.hands } : scan} stored={stored} flags={flags} maxHands={remaining}
      onClose={() => setPicking(false)} onConfirm={rows => { setPicking(false); save(rows); }}/>}
  </>;
}

function ReviewContent({ selection, select, navigate, onImport, reload, resume, ...props }) {
  const { data: sessions, error, tryAgain } = useLoad(sessionIndex);
  const selected = sessions?.find(s => s.id === selection.session);
  const session = selected || sessions?.[0];
  return <>
    <AnalyticsNav view="review" navigate={navigate}/>
    <div className="stats-head">
      <div>
        <h1 className="stats-title">Session review</h1>
        <div className="stats-sub">Start with the biggest decisions or flag a hand to revisit.</div>
      </div>
      {session && <div className="stats-controls">
        <Menu label="Session" value={session.id} onChange={id => select({ session: id, section: selection.section })}
          options={sessions.map(s => ({ value: s.id, label: sessionName(s), count: (s.playedAt ? s.playedAt.slice(0,10) + ' · ' : '') + plural(s.hands) }))}/>
        <button className="icon-btn" onClick={reload} aria-label="Refresh sessions" title="Refresh sessions"><RotateCw size={15}/></button>
      </div>}
    </div>
    {resume && <div className="rv-note"><button className="link-btn" onClick={resume}>Return to current review</button></div>}
    {error ? <Empty title="Couldn’t load your sessions" action="Try again" onClick={tryAgain}>{error}</Empty>
      : !sessions ? <p role="status" className="rv-note">Loading sessions…</p>
      : !session ? <Empty title="No sessions to review" action="Import hand history" onClick={onImport}>
          Import a PokerNow, PokerStars or GGPoker session. Select your player to review the hands you were dealt.
        </Empty>
      : <>
        {selection.session && !selected && <p className="rv-note" role="status">That session is no longer available. Showing the latest import.</p>}
        <Session key={session.id} onImport={onImport} session={session} selection={selected ? selection : {}} select={select} navigate={navigate} {...props}/>
      </>}
  </>;
}

export default function ReviewView({ header, account, temporary, ...props }) {
  const revision = useStatsRevision();
  const [refresh, setRefresh] = useState(0);
  return <div className="app stats-page">
    {header}
    <main className="stats review">
      {temporary && !props.selection.saved && props.selection.session === temporary.session.id
        ? <TemporaryReview key={temporary.session.id} temporary={temporary} account={account} {...props}/>
        : <ReviewContent account={account} key={[account, props.isPro, revision, refresh].join(':')} reload={() => setRefresh(n => n + 1)}
            {...props} select={value => props.select({ ...value, saved: true })}
            resume={temporary && (() => props.select({ session: temporary.session.id }))}/>}
    </main>
  </div>;
}
