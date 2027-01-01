import { Dropdown } from './Dropdown.jsx';
import { useId, useMemo, useState } from 'react';
import { ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, Trash2 } from 'lucide-react';
import { Info } from './Info.jsx';
import {
  bankrollSummary, formatAmount, formatDuration, lastDay, orderedLedgers, periodResults, playDay,
  previousMonth, sharedTables, snapshot, timed,
} from './bankroll.js';
import { dateInName, withZone } from './sessionStats.js';
import './bankroll.css';
import './people.css';

const sessions = n => n.toLocaleString('en-US') + (n === 1 ? ' session' : ' sessions');
const tone = n => n > 0 ? 'bk-up' : n < 0 ? 'bk-down' : '';
const formatDate = date => date ? new Date(date).toLocaleDateString('en-US', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
}) : 'Undated';
const monthName = month => new Date(month + '-01').toLocaleDateString('en-US', {
  month: 'long', year: 'numeric', timeZone: 'UTC',
});
const forMonth = (days, month) => [...days].filter(([date]) => date.startsWith(month));
const sumDays = days => days.reduce((n, [, value]) => n + value.net, 0);
const windows = ['7', '30', '90'];

function Metric({ label, value, detail, hint, direction }) {
  return <div>
    <dt>{label}{hint && <Info label={label} text={hint}/>}</dt>
    <dd className={tone(direction)}>{value}</dd>
    <small>{detail}</small>
  </div>;
}

function Totals({ stats, unit, pro, previous, label }) {
  const amount = n => formatAmount(n, unit);
  const prior = previous && bankrollSummary(previous);
  const wide = [stats.net, stats.buyIn, stats.hourly, stats.maxDrop].some(n => amount(n).length > 12);
  const comparison = (now, then) => prior?.count && now != null && then != null
    ? <small>{amount(now - then)} vs. {label}</small> : null;
  return <dl className={'bk-totals' + (wide ? ' bk-wide' : '')} aria-label="Ledger totals">
    <Metric label="Net result" value={amount(stats.net)} direction={stats.net}
      detail={<>{stats.wins} of {sessions(stats.count)} profitable{comparison(stats.net, prior?.net)}</>}/>
    <Metric label="Buy-ins" value={formatAmount(stats.buyIn, unit, false)}
      detail={'Cashed out ' + formatAmount(stats.buyOut, unit, false)}/>
      <Metric label="Hourly" hint="Net from completed, timed sessions divided by their total table hours. A seat counts until you quit the game or are removed, even after your last hand. Playing two tables simultaneously adds time for both."
        value={amount(stats.hourly)} detail={stats.timedCount
          ? <>{formatDuration(stats.minutes)} · {stats.timedCount} of {sessions(stats.count)}{comparison(stats.hourly, prior?.hourly)}</>
          : 'No timed sessions'}/>
    {pro && <>
      <Metric label="Max drawdown" hint="Largest drop from a prior peak in your cumulative result, starting at zero for the selected period. Only dated sessions count."
        value={amount(stats.maxDrop == null ? null : -stats.maxDrop)}
        detail={stats.currentDrop == null ? 'No dated sessions' : 'Current ' + amount(-stats.currentDrop)}/>
    </>}
  </dl>;
}

function ResultChart({ series, unit, pro }) {
  const [index, setIndex] = useState(null);
  const [loss, setLoss] = useState(false);
  const fill = useId();
  const drawdown = pro && loss;
  const heading = drawdown ? 'Drawdown' : 'Cumulative result';
  const amount = n => formatAmount(n, unit);
  const { low, high, path, points, zero } = useMemo(() => {
    const values = [0, ...series.map(p => drawdown ? p.drop : p.total)];
    const low = values.reduce((a, b) => Math.min(a, b));
    const high = values.reduce((a, b) => Math.max(a, b));
    const points = values.map((n, i) => ({
      x: 100 * i / series.length,
      y: high === low ? 50 : (high - n) / (high - low) * 100,
    }));
    return { low, high, points, zero: points[0].y,
      path: 'M' + points.map(p => p.x.toFixed(3) + ',' + p.y.toFixed(3)).join(' L') };
  }, [series, drawdown]);
  const idx = Math.min(index ?? series.length, series.length);
  const active = points[idx];
  const point = series[idx - 1];
  const context = point ? formatDate(playDay(point.row)) + ' UTC · ' + amount(point.row.net) + ' this session' : 'Starting result';
  const value = point ? (drawdown ? point.drop : point.total) : 0;
  return <section className="st-card bk-chart">
    <div className="bk-row">
      <h2>{heading}</h2>
      {pro && <button className="link-btn" onClick={() => setLoss(!drawdown)}>
        {drawdown ? 'Show result' : 'Show drawdown'}
      </button>}
    </div>
    <div className="bk-plot">
      <div className="bk-axis" aria-hidden="true">
        <span aria-hidden="true">{amount(Math.max(Math.abs(low), Math.abs(high)))}</span>
        {high !== low && <><span style={{ top: 0 }}>{amount(high)}</span><span style={{ top: '100%' }}>{amount(low)}</span></>}
        {zero > 12 && zero < 88 && <span style={{ top: zero + '%' }}>{amount(0)}</span>}
      </div>
      <div className="bk-line">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <defs><linearGradient id={fill} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--gold)" stopOpacity=".2"/>
            <stop offset="1" stopColor="var(--gold)" stopOpacity="0"/>
          </linearGradient></defs>
          <path d={path + ' L100,100 L0,100 Z'} fill={'url(#' + fill + ')'}/>
          <path d={'M0,' + zero + ' H100'} stroke="var(--border-2)" vectorEffect="non-scaling-stroke"/>
          <path d={path} fill="none" stroke="var(--gold)" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>
          <path d={'M' + active.x + ',0 V100'} stroke="var(--text-soft)" strokeDasharray="2 3" vectorEffect="non-scaling-stroke"/>
        </svg>
        <span className="bk-dot" style={{ left: active.x + '%', top: active.y + '%' }}/>
        <input aria-label={heading + ' by session'} type="range" min={0} max={series.length} value={idx}
          aria-valuetext={context + ', ' + heading + ' ' + amount(value)}
          onChange={e => setIndex(Number(e.target.value))} onPointerMove={e => {
            if (e.pointerType !== 'mouse') return;
            const box = e.currentTarget.getBoundingClientRect();
            if (box.width) setIndex(Math.max(0, Math.round((e.clientX - box.left) / box.width * series.length)));
          }}/>
      </div>
    </div>
    <div className="bk-row bk-readout"><span>{context}</span><strong>{amount(value)}</strong></div>
    <small>From zero across {sessions(series.length)} in start order. Drag or use arrow keys to inspect.</small>
  </section>;
}

function Calendar({ days, unit, allDays, onDay, selected }) {
  const [chosen, setChosen] = useState('');
  const options = [...new Set([...days.keys()].map(date => date.slice(0, 7)))].reverse();
  const month = options.includes(chosen) ? chosen : options[0];
  const first = new Date(month + '-01');
  const offset = (first.getUTCDay() + 6) % 7;
  const length = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const previous = allDays ? forMonth(allDays, previousMonth(month)) : [];
  const total = sumDays(forMonth(days, month));
  const amount = n => formatAmount(n, unit);
  return <section className="st-card bk-calendar">
    <div className="bk-row stats-controls">
      <h2>Calendar</h2>
      <Dropdown aria-label="Calendar month" value={month} onChange={e => { setChosen(e.target.value); onDay(''); }}>
        {options.map(m => <option key={m} value={m}>{monthName(m)}</option>)}
      </Dropdown>
    </div>
    <div className="bk-days">
      {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map(d => <span key={d}>{d}</span>)}
      {Array.from({ length }, (_, i) => {
        const date = month + '-' + String(i + 1).padStart(2, '0');
        const info = days.get(date);
        const style = i ? undefined : { gridColumnStart: offset + 1 };
        return info ? <button key={date} style={style} className={tone(info.net)}
          aria-label={[formatDate(date), sessions(info.count), amount(info.net)].join(', ')}
          aria-pressed={date === selected} onClick={() => onDay(date === selected ? '' : date)}>
          {i + 1}<span>{info.net > 0 ? '+' : info.net < 0 ? '−' : '='}</span>
        </button> : <span key={date} style={style}>{i + 1}</span>;
      })}
    </div>
    {selected && days.has(selected) ?
      <div className="bk-row"><span>{formatDate(selected)} · {amount(days.get(selected).net)}</span>
        <button className="link-btn" onClick={() => onDay('')}>Clear day</button></div> :
      <div className="bk-row"><strong>{amount(total)}</strong>
        {!allDays && <small>Selected dates</small>}
        {previous.length > 0 && <small>Prior month {amount(sumDays(previous))}</small>}</div>}
    <small>Choose a day to filter the session list. Dates use UTC.</small>
  </section>;
}

function Pages({ page, setPage, pages, name }) {
  if (pages <= 1) return null;
  return <div className="bk-pages">
    <button className="btn" disabled={!page} aria-label={'Previous ' + name} onClick={() => setPage(page - 1)}><ChevronLeft size={16}/></button>
    <span>{page + 1} of {pages}</span>
    <button className="btn" disabled={page + 1 >= pages} aria-label={'Next ' + name} onClick={() => setPage(page + 1)}><ChevronRight size={16}/></button>
  </div>;
}

function History({ rows, unit, onDelete, onOpen, selected, onDay, pro }) {
  const [offset, setOffset] = useState(0);
  const list = rows.filter(row => !selected || playDay(row) === selected).reverse();
  const pages = Math.ceil(list.length / 7);
  const page = Math.max(0, Math.min(offset, pages - 1));
  return <section className="st-card bk-history">
    <div className="bk-row"><h2>Session history</h2>
      {selected ? <button className="link-btn" onClick={() => onDay('')}>{formatDate(selected)} · Clear</button>
        : <small>{sessions(list.length)}</small>}
    </div>
    {list.slice(page * 7, page * 7 + 7).map(row => {
      const amount = n => formatAmount(n, unit, false);
      const name = withZone(row.label), played = playDay(row), last = lastDay(row);
      return <details key={row.key}>
        <summary>
          <span><b>{name}</b><small>{last ? formatDate(played) + ' – ' + formatDate(last) + ' UTC · ' :
            !dateInName(name, played) && formatDate(played) + (played && ' UTC') + ' · '}{row.hero}{snapshot(row) && ' · Chips at table'}</small></span>
          <strong className={tone(row.net)}>{formatAmount(row.net, unit)}</strong>
          <ChevronDown size={16}/>
        </summary>
        <dl>
          <div><dt>Buy-in</dt><dd>{amount(row.buyIn)}</dd></div>
          <div><dt>Buy-out</dt><dd>{amount(row.buyOut)}</dd></div>
          <div><dt>Stack</dt><dd>{amount(row.stack)}</dd></div>
          {pro && <div><dt>Table time</dt><dd>{timed(row) ? formatDuration(row.minutes) : '—'}</dd></div>}
          <div><dt>Hourly</dt><dd>{timed(row) ? formatAmount(row.net * 60 / row.minutes, unit) : '—'}</dd></div>
        </dl>
        <div className="bk-row">
          {row.sessionId && <button className="link-btn" onClick={() => onOpen(row)}>Review hands <ArrowUpRight size={14}/></button>}
          <button className="link-btn" onClick={() => onDelete(row)}><Trash2 size={14}/>Delete ledger</button>
        </div>
      </details>;
    })}
    <Pages {...{ page, pages, setPage: setOffset }} name="sessions"/>
  </section>;
}

function Opponents({ rows, unit }) {
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const { players, ambiguous } = useMemo(() => sharedTables(rows), [rows]);
  const matches = players.filter(p => p.name.toLowerCase().includes(query.toLowerCase().trim()));
  const pages = Math.ceil(matches.length / 7);
  const page = Math.max(0, Math.min(offset, pages - 1));
  return <section className="st-card bk-players">
    <h2>Shared tables</h2>
    <small>Each player’s full result in the sessions you shared, as of the saved ledger. Names can repeat across games. Import a ledger again after you rename or merge a player, or if the game went on.</small>
    {players.length > 0 && <input type="search" value={query} placeholder="Find a player" aria-label="Find a player"
      onChange={e => { setQuery(e.target.value); setOffset(0); }}/>}
    {matches.length ? <table>
      <thead><tr><th>Player</th><th>Games</th><th>Their net</th><th>Your net</th></tr></thead>
      <tbody>{matches.slice(page * 7, page * 7 + 7).map(p => <tr key={p.name}>
        <th scope="row">{p.name}</th><td>{p.sessions}<span aria-hidden="true">{p.sessions === 1 ? ' game' : ' games'}</span></td>
        <td className={tone(p.net)}><span aria-hidden="true">Their net </span>{formatAmount(p.net, unit)}</td>
        <td className={tone(p.heroNet)}><span aria-hidden="true">Your net </span>{formatAmount(p.heroNet, unit)}</td>
      </tr>)}</tbody>
    </table> : <p>{players.length ? 'No matching players.' : 'No opponents recorded.'}</p>}
    <Pages {...{ page, pages, setPage: setOffset }} name="players"/>
    {ambiguous && <small>Names shared by multiple players at a table are excluded from that session.</small>}
  </section>;
}

function LedgerResults({ records, unit, units, onUnit, pro, onUpgrade, onOpen, onDelete }) {
  const [alias, setAlias] = useState('');
  const [period, setPeriod] = useState('all');
  const [dates, setDates] = useState({ from: '', through: '' });
  const [day, setDay] = useState('');
  const rows = useMemo(() => orderedLedgers(records, unit), [records, unit]);
  const aliases = [...new Set(rows.map(r => r.hero))];
  const hero = pro && aliases.includes(alias) ? alias : '';
  const pool = hero ? rows.filter(r => r.hero === hero) : rows;
  const months = [...new Set(pool.map(row => playDay(row).slice(0, 7)))].reverse();
  const years = [...new Set(months.filter(Boolean).map(month => month.slice(0, 4)))];
  const filter = pro && (period === 'custom' || windows.includes(period) || months.includes(period) || years.includes(period) ||
    (months.includes('') && period === 'undated')) ? period : 'all';
  const custom = filter === 'custom';
  const invalid = custom && dates.from && dates.through && dates.through < dates.from;
  const field = key => ({ value: dates[key], onChange: e => {
    setDates({ ...dates, [key]: e.target.value });
    setDay('');
  } });
  const { current, previous, label, priorDates } = periodResults(pool, custom ? dates : filter);
  const scope = custom ? [filter, dates.from, dates.through].join(':') : filter;
  const stats = bankrollSummary(current);
  const selected = pro && stats.days.has(day) ? day : '';
  const snapshots = current.filter(snapshot).length;
  return <div className="bk">
    <div className="stats-controls bk-filters">
      {units.length > 1 ? <Dropdown value={unit} aria-label="Results unit" onChange={e => onUnit(e.target.value)}>
        {units.map(u => <option value={u} key={u}>{u === 'chips' ? 'Chips' : 'Cash (' + u + ')'}</option>)}
      </Dropdown> : <span>{unit === 'chips' ? 'Chips' : 'Cash (' + unit + ')'}</span>}
      {pro && aliases.length > 1 && <Dropdown value={hero} aria-label="Your player name"
        onChange={e => { setAlias(e.target.value); setPeriod('all'); setDay(''); }}>
        <option value="">All my names</option>
        {aliases.map(name => <option value={name} key={name}>{name}</option>)}
      </Dropdown>}
      {pro && <Dropdown aria-label="Report period" value={filter} onChange={e => { setPeriod(e.target.value); setDay(''); }}>
        <option value="all">All dates</option>
        {windows.map(n => <option key={n} value={n}>Last {n} days</option>)}
        <option value="custom">Custom dates</option>
        {years.map(y => <option key={y} value={y}>{y}</option>)}
        {months.map(m => m ? <option key={m} value={m}>{monthName(m)}</option> : <option key="undated" value="undated">Undated</option>)}
      </Dropdown>}
      {pro && (hero || filter !== 'all') && <button className="link-btn" onClick={() => {
        setAlias(''); setPeriod('all'); setDates({ from: '', through: '' }); setDay('');
      }}>Reset filters</button>}
    </div>
    {custom && <div className="pl-filters">
      <label>From<input type="date" {...field('from')} max={dates.through || undefined}/></label>
      <label>Through<input type="date" {...field('through')} min={dates.from || undefined}/></label>
      {invalid ? <small role="alert">Choose an end date on or after the start date.</small> :
        <small>UTC · Undated sessions excluded{priorDates && ' · Prior period ' + priorDates.map(formatDate).join(' – ')}</small>}
    </div>}
    {!!snapshots && <p>{sessions(snapshots)} with chips still at the table. They count toward the result. If you played on, import the ledger again.</p>}
    {stats.series.length < stats.count && <p>Undated results count toward totals. Charts and drawdowns use dated sessions only.</p>}
    {stats.count > 0 && <Totals {...{ stats, unit, pro, previous, label }}/>}
    {!invalid && !current.length && <p>No sessions in this period. Choose another date range or reset your filters.</p>}
    {!!stats.series.length && <div className="bk-grid" key={hero + ':' + scope}>
      <ResultChart series={stats.series} {...{ unit, pro }}/>
      {pro && <Calendar days={stats.days} allDays={filter === 'all' ? stats.days : filter.includes('-') ? bankrollSummary(pool).days : null}
        unit={unit} onDay={setDay} selected={selected}/>}
    </div>}
    {!!current.length && <div className="bk-grid">
      <History rows={current} {...{ pro, unit, onDelete, onOpen, selected }} onDay={setDay} key={JSON.stringify([scope, hero, selected])}/>
      {pro && stats.count > 0 && <Opponents rows={current} unit={unit}/>}
    </div>}
    {!pro && <div className="bk-row">
      <p>Pro adds drawdowns, date filters, a calendar and shared table results.</p>
      <button className="btn" onClick={onUpgrade}>See Pro</button>
    </div>}
  </div>;
}

export function Bankroll({ records, pro, onUpgrade, onImport, onOpen, onDelete }) {
  const [chosen, choose] = useState('');
  if (!records.length) return <section className="stats-empty">
    <h2 className="stats-empty-title">Start with a PokerNow ledger</h2>
    <p className="stats-empty-sub">Save a ledger CSV to track results across sessions. You can include a hand log to review the same game.</p>
    <button className="btn" onClick={onImport}>Choose files</button>
  </section>;
  // Records arrive in key order. Start with the unit that has the most sessions.
  const played = unit => records.filter(row => row.unit === unit).length;
  const units = [...new Set(records.map(row => row.unit))]
    .sort((a, b) => played(b) - played(a) || (a === 'chips') - (b === 'chips'));
  const unit = units.includes(chosen) ? chosen : units[0];
  // Stay on this unit when entries are added or removed.
  if (unit !== chosen) choose(unit);
  return <LedgerResults key={unit} onUnit={choose} {...{ records, unit, units, pro, onUpgrade, onOpen, onDelete }}/>;
}
