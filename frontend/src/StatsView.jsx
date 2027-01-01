import { HistoryFilters, filterHistory } from './HistoryFilters.jsx';
import { inPeriod, periodBounds, playedTime } from './historyDates.js';
import { precedingDates } from './bankroll.js';
import { Dropdown } from './Dropdown.jsx';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { aggregate, resultUnits, sessionKey, sessionName, dateInName, handLabel, cumulativeNet, moneyNote } from './sessionStats.js';
import { loadStatsHands, cachedStatsHands, useStatsRevision } from './statsHands.js';
import { Info } from './Info.jsx';
import { Menu } from './Menu.jsx';
import { AnalyticsNav } from './Site.jsx';
import './statsHistory.css';

const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
function money(n, unit) {
  if (n == null) return '—';
  const cents = unit !== 'chips';
  const v = cents ? n / 100 : n;
  const abs = Math.abs(v);
  const s = cents ? abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : abs.toLocaleString('en-US');
  return (v < 0 ? '−' : v > 0 ? '+' : '') + (cents ? unit : '') + s;
}
const fmtPct = (p) => (p == null ? '—' : `${p.toFixed(0)}%`);
const fmtBb = (b) => (b == null ? '—' : `${b > 0 ? '+' : b < 0 ? '−' : ''}${Math.abs(b).toFixed(1)}`);
const fmtAf = (a) => (a == null ? '—' : a === Infinity ? '∞' : a.toFixed(1));
const utcDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const utcMonth = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const fmtDate = iso => iso ? utcDate.format(new Date(iso)) : '';
const dateRange = ([a, b]) => a === b ? fmtDate(a) : fmtDate(a) + ' – ' + fmtDate(b);
const tone = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : '');

const EXPLAIN = {
  hands: 'Hands you were dealt in your imported sessions.',
  net: 'Your total profit or loss. bb/100 shows your average result in big blinds per 100 no-limit hold’em hands. Below several thousand hands it is mostly luck.',
  vpip: 'How often you voluntarily put chips in preflop, excluding blinds. PFR shows how often you raised preflop. Hands where everyone folds to your blind are left out of both.',
  threeBet: 'How often you reraised preflop when facing a single raise.',
  wtsd: 'How often you reached showdown after seeing the flop. Winning any part of the pot counts as a showdown win.',
  af: 'Your bets plus raises divided by your calls, across all streets including preflop.',
};

function Tile({ label, value, sub, valueTone, na, explain }) {
  return (
    <div className="st-tile">
      <div className="st-tile-label">{label}{explain && <Info label={label} text={explain} />}</div>
      <div className={'st-tile-value' + (na ? ' na' : '') + (valueTone ? ' ' + valueTone : '')}>{value}</div>
      {sub && <div className="st-tile-sub">{sub}</div>}
    </div>
  );
}

function SampleNote({ hands }) {
  return hands > 0 && hands < 200 && <div className="st-note">Small sample of {plural(hands, 'hand', 'hands')}. Rates can shift considerably with each new hand.</div>;
}

const threeBets = ({ tb, tbOpp }) => tbOpp ? `${tb} of ${plural(tbOpp, 'opportunity', 'opportunities')}` : 'No opportunities yet';
function showdowns({ wsd, counts: { flop, sd, wsd: won } }) {
  if (!sd) return flop ? 'No showdowns yet' : 'No flops seen yet';
  return `Won at showdown ${fmtPct(wsd)}` + (wsd == null ? '' : ` (${won} of ${sd})`);
}

// running total in hand order; single series, so the line carries the brand accent
function NetChart({ points, unit }) {
  const fillId = useId();
  const [hover, setHover] = useState(null);
  const svgRef = useRef(null);
  const boxRef = useRef(null);
  // draw at the container's real width so labels stay readable on narrow screens
  const [W, setW] = useState(640);
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return undefined;
    const measure = () => setW(Math.max(300, Math.round(el.clientWidth || 640)));
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const [minY, maxY] = useMemo(() => {
    let min = 0, max = 0;
    for (const p of points) { min = Math.min(min, p.cum); max = Math.max(max, p.cum); }
    return [min, max];
  }, [points]);
  const labelWidth = Math.max(-minY, maxY, 1);
  const H = 208, PAD = { l: Math.max(56, money(labelWidth, unit).length * 6 + 12), r: 18, t: 14, b: 24 };
  const n = points.length;
  if (n < 2) return <div className="st-none" ref={boxRef}>The chart needs at least two hands with playing dates.</div>;
  const x = (i) => PAD.l + (i / (n - 1)) * (W - PAD.l - PAD.r);
  const y = (v) => PAD.t + (1 - (v - minY) / (maxY - minY || 1)) * (H - PAD.t - PAD.b);
  const d = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.cum).toFixed(1)}`).join(' ');
  const last = points[n - 1];
  // an end tick that lands on the zero line would print its label over "0"
  const ticks = [...new Set([minY, 0, maxY])].filter((t) => t === 0 || Math.abs(y(t) - y(0)) >= 14);

  function onMove(e) {
    const rect = svgRef.current.getBoundingClientRect();
    if (!rect.width) return;
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const i = Math.round(((px - PAD.l) / (W - PAD.l - PAD.r)) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  }
  function onKeyDown(e) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (!['Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : (hover ?? n - 1) + (e.key === 'ArrowLeft' ? -1 : 1);
    setHover(Math.max(0, Math.min(n - 1, next)));
  }
  const hp = hover != null ? points[hover] : null;

  return (
    <div className="st-chart" ref={boxRef}>
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img"
        aria-label={`Cumulative net result over ${plural(n, 'hand', 'hands')}, ending at ${money(last.cum, unit)}`}
        tabIndex={0} onKeyDown={onKeyDown} onFocus={() => setHover(n - 1)} onBlur={() => setHover(null)}
        onPointerDown={onMove} onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        <defs>
          <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--gold)" stopOpacity=".18" />
            <stop offset="1" stopColor="var(--gold)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={`${d} L${x(n - 1)},${H - PAD.b} L${x(0)},${H - PAD.b} Z`} fill={`url(#${fillId})`} />
        {ticks.map(t => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} stroke="var(--border-2)" strokeWidth="1" strokeDasharray={t === 0 ? '' : '2 4'} />
            <text x={PAD.l - 8} y={y(t) + 3.5} textAnchor="end" fontSize="10" fill="var(--text-soft)">{money(t, unit)}</text>
          </g>
        ))}
        <text x={PAD.l} y={H - 7} fontSize="10" fill="var(--text-soft)">Hand 1</text>
        <text x={W - PAD.r} y={H - 7} textAnchor="end" fontSize="10" fill="var(--text-soft)">Hand {n.toLocaleString('en-US')}</text>
        <path d={d} fill="none" stroke="var(--gold)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        <circle cx={x(n - 1)} cy={y(last.cum)} r="3.5" fill="var(--gold)" />
        {hp && (
          <g>
            <line x1={x(hover)} x2={x(hover)} y1={PAD.t} y2={H - PAD.b} stroke="var(--text-faint)" strokeWidth="1" />
            <circle cx={x(hover)} cy={y(hp.cum)} r="4.5" fill="var(--bg-elev)" stroke="var(--gold)" strokeWidth="2" />
          </g>
        )}
      </svg>
      {hp && (
        <div className="st-chart-tip" role="status" style={{ left: `clamp(106px, ${(x(hover) / W) * 100}%, 100% - 106px)`, top: `${(y(hp.cum) / H) * 100}%` }}>
          <div className="dim">{fmtDate(hp.playedAt)} · UTC</div>
          <div>{handLabel(hp.name)} <span className="dim">· {money(hp.net, unit)} this hand</span></div>
          <div><strong>{money(hp.cum, unit)}</strong> <span className="dim">after {plural(hp.i, 'hand', 'hands')}</span></div>
        </div>
      )}
    </div>
  );
}

// Compare the same currency, format and session. An explicit selection
// compares against the preceding window, even if those hands are off-chart.
function periodsFor({ interval, source, filters, sessionFilter, unit, selected, days }) {
  const summarize = (label, rows) => ({ label, ...aggregate(rows, unit) });
  if (interval === 'compare') {
    const bounds = periodBounds(filters);
    const prior = bounds && precedingDates(...bounds);
    if (prior) {
      const pool = filterHistory(source, { format: filters.format });
      const previous = pool.filter(row => inPeriod(row, prior) && (sessionFilter === 'all' || sessionKey(row) === sessionFilter));
      return [summarize(dateRange(prior), previous), summarize(dateRange(bounds), selected)];
    }
    if (days.length < 2) return [];
    const middle = Math.floor(days.length / 2);
    return [[days[0], days[middle - 1]], [days[middle], days.at(-1)]].map(range =>
      summarize(dateRange(range), selected.filter(row => inPeriod(row, range))));
  }
  const groups = new Map();
  for (const row of selected) {
    const key = playedTime(row).slice(0, interval === 'month' ? 7 : 4);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.keys()].sort().reverse().map(key => summarize(
    interval === 'month' ? utcMonth.format(new Date(key + '-01')) : key, groups.get(key),
  )).filter(group => group.played);
}

function Periods({ source, filters, sessionFilter, unit, selected, days }) {
  const [interval, setGrouping] = useState('compare');
  const rows = useMemo(() => periodsFor({ interval, source, filters, sessionFilter, unit, selected, days }),
    [interval, source, filters, sessionFilter, unit, selected, days]);
  const bounds = periodBounds(filters);
  return <div className="st-periods">
    <div>
      <Dropdown value={interval} aria-label="Compare by" onChange={e => setGrouping(e.target.value)}>
        <option value="compare">Before and after</option>
        <option value="month">By month</option>
        <option value="year">By year</option>
      </Dropdown>
      <span className="st-note">{interval !== 'compare' ? 'Only selected playing dates count.' :
        bounds && precedingDates(...bounds) ? 'Selected dates compared with the preceding period of equal length.' :
        rows.length ? 'Earlier and later halves of your playing days.' : 'Select at least two playing days to compare.'}</span>
    </div>
    {!!rows.length && <div className="st-scroll" role="region" aria-label="Period comparison" tabIndex={0}>
      <table className="st-table">
        <thead><tr><th>Period (UTC)</th><th>Hands</th><th>VPIP</th><th>PFR</th><th>3-bet</th><th>Net result</th><th>bb/100</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.label}>
          <td>{r.label}</td><td>{r.played}</td><td>{fmtPct(r.vpip)}</td><td>{fmtPct(r.pfr)}</td>
          <td>{fmtPct(r.threeBet)}</td><td className={tone(r.net)}>{r.played ? money(r.net, unit) : '—'}</td>
          <td>{fmtBb(r.bb100)}</td>
        </tr>)}</tbody>
      </table>
    </div>}
  </div>;
}

function ResultsHistory({ source, filtered, filters, sessionFilter, unit, total }) {
  const [compare, setCompare] = useState(false);
  const selected = useMemo(() => filtered.filter(row => playedTime(row)), [filtered]);
  const series = useMemo(() => cumulativeNet(selected, unit), [selected, unit]);
  const days = useMemo(() => [...new Set(series.map(p => p.playedAt.slice(0, 10)))], [series]);
  const incomplete = selected.some(row => row.stats?.unsettled && resultUnits([row])[0] === unit);
  const missing = total - series.length;
  return <section className="st-card wide">
    <div className="st-card-title">Cumulative net result
      {!!days.length && <span className="st-card-hint">{dateRange([days[0], days.at(-1)])} · UTC</span>}
      {!!days.length && <span className="st-card-hint st-period-toggle">
        <button className="link-btn" aria-expanded={compare} onClick={() => setCompare(!compare)}>
          {compare ? 'Hide comparison' : 'Compare periods'}
        </button>
      </span>}
    </div>
    {incomplete ? <div className="st-note">Some payouts are unknown. The chart includes settled hands only.</div> : !!missing && <div className="st-note">{plural(missing, 'undated hand counts', 'undated hands count')} toward totals. Charts and comparisons use dated hands only.</div>}
    <NetChart points={series} unit={unit}/>
    {compare && !!days.length && <Periods {...{ source, filters, sessionFilter, unit, selected, days }}/>}
  </section>;
}

function HandList({ hands, unit, empty, onOpenHand }) {
  if (hands.length === 0) return <div className="st-none">{empty}</div>;
  return (
    <ul className="st-list">
      {hands.map(h => (
        <li key={h.id}>
          <button className="st-hand" disabled={h.archived} onClick={() => onOpenHand(h.id)} title={h.archived ? "Replay not saved" : "Open in the replayer"}>
            <span className="st-hand-main">
              <span className="st-hand-name">{handLabel(h.name)}</span>
              <span className="st-hand-ctx">{[h.pos, h.archived && 'Replay not saved', h.playedAt ? fmtDate(h.playedAt) + ' UTC' : 'Date unknown'].filter(Boolean).join(' · ')}</span>
            </span>
            <span className={'st-hand-net ' + tone(h.net)}>{money(h.net, unit)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function StatsView(props) {
  const revision = useStatsRevision();
  const account = props.user?.id || props.user?.email;
  // Remount on account or history change. Late responses from the old account
  // can never put its data back on screen.
  // The Free endpoint projects fewer columns. Loading those before a
  // billing refresh must not leave a newly unlocked Pro report incomplete.
  const key = props.plan.plan === 'pro' ? account : JSON.stringify(['free', account]);
  return <StatsContent key={`${key}:${revision}`} {...props} account={key} />;
}

function StatsContent({ header, onExit, onNavigate, onReview, themeToggle, userMenu, account: key, user, plan, onUpgrade, onOpenHand, onImport }) {
  const isPro = plan.plan === 'pro';
  const [filters, changeFilters] = useState({});
  const [source, setItems] = useState(() => cachedStatsHands(key));
  const items = useMemo(() => filterHistory(source, filters), [source, filters]);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const [selectedUnit, setSelectedUnit] = useState(null);
  const [selectedSession, setSessionFilter] = useState('all');
  const loading = useRef(null);

  async function load() {
    if (loading.current) return;
    const controller = loading.current = new AbortController();
    const { signal } = controller;
    setError(null);
    setProgress('Loading hands…');
    try {
      setItems(await loadStatsHands(key, setProgress, signal));
    } catch (e) {
      if (!signal.aborted) setError(e.message || 'Could not load hands');
    } finally {
      if (loading.current === controller) {
        loading.current = null;
        setProgress(null);
      }
    }
  }

  useEffect(() => {
    if (user && source == null) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, isPro]);
  // Leaving the page or a late plan must not keep spending the read limit.
  useEffect(() => () => {
    loading.current?.abort();
    loading.current = null;
  }, []);

  const units = useMemo(() => resultUnits(items || []), [items]);
  const unit = units.includes(selectedUnit) ? selectedUnit : units[0];
  const all = useMemo(() => (items ? aggregate(items, unit) : null), [items, unit]);
  const sessionFilter = all?.sessions.some(s => s.key === selectedSession) ? selectedSession : 'all';
  const filtered = useMemo(() => {
    if (!items) return null;
    return sessionFilter === 'all' ? items : items.filter(it => sessionKey(it) === sessionFilter);
  }, [items, sessionFilter]);
  const summary = useMemo(() => (filtered === items ? all : aggregate(filtered, unit)), [all, items, filtered, unit]);
  const filtering = sessionFilter !== 'all';
  const scope = filtering || filters.period || filters.format ? 'in this selection' : 'recorded';
  // saved imports, but none with the user's own seat
  const unidentified = !all?.played && items?.some(it => it.handId || it.session) &&
    'Import the hand history again, select your player and choose Save session. Hands where you sat out or can’t be identified are excluded.';

  return (
    <div className="app stats-page">
      {header ?? <div className="topbar">
        <div className="brand">
          <button className="brand-mark brand-link" onClick={onExit}><span className="accent">Poker</span>Lab</button>
        </div>
        <div className="toolbar">
          <button className="btn btn-ghost" onClick={() => onNavigate('calc')}>Calculator</button>
          <button className="btn btn-ghost btn-replayer" onClick={() => onNavigate('replayer')}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><polygon points="5 3 19 12 5 21 5 3" /></svg>
            Replayer
          </button>
          <button className="btn btn-ghost btn-solver" onClick={() => onNavigate('solver')}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 3v18h18" /><path d="M7 14l3-4 3 2 4-6" /></svg>
            Solver
          </button>
        </div>
        <div className="topbar-account">
          {themeToggle}
          {userMenu}
        </div>
      </div>}

      <main className="stats">
        {onReview && <AnalyticsNav view="stats" navigate={to => to === 'review' ? onReview(filtering ? sessionFilter : null) : onNavigate(to)} />}
        <div className="stats-head">
          <div>
            <h1 className="stats-title">Session stats</h1>
            <div className="stats-sub">{units.length > 1 ? 'Each currency and chip balance is tracked separately.' : unit === 'chips' ? 'Results in chips from your imported hands.' : 'Results from your imported hands.'}</div>
          </div>
          {all && all.played > 0 && (
            <div className="stats-controls">
              {units.length > 1 && (
                <Dropdown aria-label="Result unit" className="btn stats-unit" value={unit}
                  onChange={e => { setSelectedUnit(e.target.value); setSessionFilter('all'); }}>
                  {units.map(u => <option key={u} value={u}>{u === 'chips' ? 'Chips' : `Cash (${u})`}</option>)}
                </Dropdown>
              )}
              {isPro && <Menu label="Session"
                value={sessionFilter}
                onChange={setSessionFilter}
                options={[
                  { value: 'all', label: 'All sessions', count: plural(all.played, 'hand', 'hands') },
                  ...all.sessions.map(sx => ({ value: sx.key, label: sessionName(sx), count: plural(sx.played, 'hand', 'hands') })),
                ]}
              />}
              <button className="btn btn-ghost" onClick={load} disabled={!!progress}>{progress ? 'Refreshing…' : 'Refresh'}</button>
            </div>
          )}
        </div>

        {user && source && <HistoryFilters value={filters} change={value => { changeFilters(value); setSessionFilter('all'); }}/>}
        {!user ? (
          <div className="stats-empty">
            <div className="stats-empty-title">Sign in to see your stats</div>
            <div className="stats-empty-sub">With Pro, you can track your play across sessions and open specific hands in the replayer.</div>
          </div>
        ) : source && !items.length && (filters.period || filters.format) ? (
          <div className="stats-empty">No hands match these filters.</div>
        ) : !isPro ? (
          <div className="stats-empty">
            <div className="stats-empty-title">Playing stats</div>
            {error ? <p role="alert">{error} <button className="link-btn" onClick={load}>Retry</button></p> :
              !summary ? <p role="status">Loading hands…</p> :
              summary.played ? <><div className="st-tiles">
                <Tile label="Hands" value={summary.played.toLocaleString('en-US')} explain={EXPLAIN.hands}/>
                <Tile label="VPIP" value={fmtPct(summary.vpip)} explain={EXPLAIN.vpip}/>
                <Tile label="PFR" value={fmtPct(summary.pfr)} sub="Preflop raise" explain={EXPLAIN.vpip}/>
                <Tile label="3-bet" value={summary.counts.tbOpp ? fmtPct(summary.threeBet) : '—'}
                  sub={threeBets(summary.counts)} explain={EXPLAIN.threeBet}/>
              </div><SampleNote hands={summary.hands}/></> : <p>{unidentified || 'Save a session to see your playing stats.'}</p>}
            {summary?.extra > 0 && <div className="st-note">{moneyNote(summary.extra)}</div>}
            <div className="stats-empty-sub">Pro adds position breakdowns, session comparisons and results over time.</div>
            {onReview && <button className="btn btn-primary" onClick={() => onReview(null)}>Review up to 5 hands per session for free</button>}
            <button className="btn" onClick={onUpgrade}>See Pro</button>
          </div>
        ) : error ? (
          <div className="stats-empty">
            <div className="stats-empty-title">Couldn’t load your hands</div>
            <div className="stats-empty-sub">{error}</div>
            <button className="btn" onClick={load}>Try again</button>
          </div>
        ) : !summary ? (
          <div className="stats-empty"><div className="stats-empty-sub">{progress || 'Loading…'}</div></div>
        ) : all.played === 0 ? (
          <div className="stats-empty">
            <div className="stats-empty-title">{unidentified ? 'No hands for your player yet' : 'No imported hands yet'}</div>
            <div className="stats-empty-sub">{unidentified || 'Import a hand history and choose Save session. All playable hands for your seat count, even if you keep no replays.'}</div>
            {onImport && <button className="btn btn-primary" onClick={onImport}>Import hand history</button>}
          </div>
        ) : (
          <>
            <div className="st-tiles">
              <Tile label="Hands" value={summary.played.toLocaleString('en-US')} sub={`Across ${plural(summary.sessions.length, 'session', 'sessions')}`} explain={EXPLAIN.hands} />
              <Tile label="Net result" value={money(summary.net, unit)} valueTone={tone(summary.net)}
                sub={summary.bb100 == null ? 'bb/100 unavailable' : `${fmtBb(summary.bb100)} bb/100`} explain={EXPLAIN.net} />
              <Tile label="VPIP" value={fmtPct(summary.vpip)} sub={`PFR ${fmtPct(summary.pfr)}`} explain={EXPLAIN.vpip} />
              <Tile label="3-bet" value={summary.counts.tbOpp ? fmtPct(summary.threeBet) : '—'} na={!summary.counts.tbOpp}
                sub={threeBets(summary.counts)} explain={EXPLAIN.threeBet} />
              <Tile label="WTSD" value={summary.counts.flop ? fmtPct(summary.wtsd) : '—'} na={!summary.counts.flop}
                sub={showdowns(summary)} explain={EXPLAIN.wtsd} />
              <Tile label="Aggression factor" value={fmtAf(summary.af)} na={summary.af == null}
                sub={summary.af == null ? 'No bets, raises, or calls yet' : '(Bets + raises) / calls'} explain={EXPLAIN.af} />
            </div>
            {summary.extra > 0 && <div className="st-note">{moneyNote(summary.extra)}</div>}
            <SampleNote hands={summary.hands}/>

            <div className="st-grid">
              <ResultsHistory {...{ source, filtered, filters, sessionFilter, unit }} total={summary.played}/>

              <section className="st-card">
                <div className="st-card-title">By position</div>
                <div className="st-scroll" role="region" aria-label="Results by position" tabIndex={0}><table className="st-table">
                  <thead><tr><th>Position</th><th>Hands</th><th>VPIP</th><th>PFR</th><th>Net result</th><th>bb/100</th></tr></thead>
                  <tbody>
                    {summary.positions.map(p => (
                      <tr key={p.pos}>
                        <td className="st-pos">{p.pos}</td>
                        <td>{p.hands}</td>
                        <td>{fmtPct(p.vpip)}</td>
                        <td>{fmtPct(p.pfr)}</td>
                        <td className={tone(p.net)}>{money(p.net, unit)}</td>
                        <td className={tone(p.bb100)}>{fmtBb(p.bb100)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table></div>
              </section>

              <section className="st-card">
                <div className="st-card-title">By session</div>
                <div className="st-scroll" role="region" aria-label="Results by session" tabIndex={0}><table className="st-table">
                  <thead><tr><th>Session</th><th>Hands</th><th>VPIP</th><th>Net result</th><th>bb/100</th></tr></thead>
                  <tbody>
                    {summary.sessions.map(sx => {
                      const name = sessionName(sx), dated = dateInName(name, sx.at);
                      return (
                        <tr key={sx.key}>
                          <td className="st-session">
                            <span className={'st-session-label' + (dated ? ' st-dated' : '')} title={sx.label}>{name}</span>
                            {!dated && <span className="st-date">{sx.at ? fmtDate(sx.at) + ' UTC' : 'Date unknown'}</span>}
                          </td>
                          <td>{sx.played}</td>
                          <td>{fmtPct(sx.vpip)}</td>
                          <td className={tone(sx.net)}>{money(sx.net, unit)}</td>
                          <td className={tone(sx.bb100)}>{fmtBb(sx.bb100)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table></div>
              </section>

              <section className="st-card">
                <div className="st-card-title">Biggest wins<span className="st-card-hint">by your net result</span></div>
                <HandList hands={summary.biggest.won} unit={unit} empty={`No winning hands ${scope}`} onOpenHand={onOpenHand} />
              </section>

              <section className="st-card">
                <div className="st-card-title">Biggest losses<span className="st-card-hint">by your net result</span></div>
                <HandList hands={summary.biggest.lost} unit={unit} empty={`No losing hands ${scope}`} onOpenHand={onOpenHand} />
              </section>
            </div>

          </>
        )}
      </main>
    </div>
  );
}
