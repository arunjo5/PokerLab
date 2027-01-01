import { useMemo, useState } from 'react';
import { ChevronRight, Play } from 'lucide-react';
import { rangeKey } from './solverEngine.js';
import { addExample } from './coachingInsights.js';
import { formatLabel } from './handFormat.js';
import './coachingInsights.css';

const hands = n => n.toLocaleString('en-US') + (n === 1 ? ' hand' : ' hands');
const pct = (n, d) => d ? Math.round(n * 100 / d) + '%' : '—';
const amount = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2, signDisplay: 'exceptZero' });
const bb = n => n == null ? '—' : amount.format(n) + ' bb';
const net = row => row.settled ? bb(row.netBb) : '—';
const tone = n => n > 0 ? 'ci-gain' : n < 0 ? 'ci-loss' : '';

function MoreWithPro({ onUpgrade, children }) {
  return <div className="ci-upgrade">
    <p>{children}</p>
    <button className="btn" onClick={onUpgrade}>See Pro</button>
  </div>;
}

function Examples({ items, onOpenHand }) {
  return <div className="ci-examples">
    {items.map(item => <button key={item.id} disabled={item.archived} onClick={() => onOpenHand(item.id, item.frame ?? 0)}>
      <span>
        <strong>{item.label}</strong>
        <small>{[item.pos, item.key, item.action || bb(item.netBb)].filter(Boolean).join(' · ')}</small>
      </span>
      {item.archived ? <small>Replay not saved</small> : <ChevronRight size={15} aria-hidden="true"/>}
    </button>)}
  </div>;
}

function drillFor({ mode, config }, pro) {
  if (mode === 'preflop') {
    if (pro && config.decision === 'vs3bet') return 'Button vs 3-bet · Heads-up';
    if (pro && config.decision === 'vsLimp') return 'Big blind vs limp · Heads-up';
    if (config.position === 'BTN') return pro ? 'Opening the button · Heads-up' : 'Button opens';
    const blind = config.position === 'BB' ? 'Big blind defense' : 'Small blind defense';
    return pro ? blind + ' · ' + (config.seats === 2 ? 'Heads up' : config.seats + '-max') : blind;
  }
  if (mode === 'river') return config.decision === 'facing' ? 'River bluff catching' : 'River value bets';
  return pro ? 'Bet sizing' : 'Pot odds';
}

function Finding({ finding, pro, onPractice, onOpenHand }) {
  const { title, event, hits, sample, confidence, split, hands: examples, guide, threshold, minimum } = finding;
  return <article className="st-card ci-finding">
    <div className="ci-row">
      <h2>{title}</h2>
      <span>{formatLabel(finding.format)} · {confidence} confidence</span>
    </div>
    <div className="ci-stat">
      <strong>{pct(hits, sample)}</strong>
      <div><b>{split ? split.small + ' small and ' + split.large + ' large out of ' + sample : hits + ' of ' + sample}</b>
        <p>{event}</p></div>
    </div>
    <div className="ci-row ci-recommendation">
      <div><b>{drillFor(finding, pro)}</b><p>{guide}</p></div>
      <button className="btn btn-primary" disabled={!onPractice} onClick={() => onPractice(finding)}>
        <Play size={13} fill="currentColor" aria-hidden="true"/>Practice
      </button>
    </div>
    <details>
      <summary>Supporting hands ({examples.length})</summary>
      <Examples items={examples} onOpenHand={onOpenHand}/>
      <small>Screening threshold · {threshold} over at least {minimum} opportunities.</small>
    </details>
  </article>;
}

const day = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
function dates(period) {
  const start = day.format(new Date(period.start));
  return (period.end === period.start ? start : start + ' – ' + day.format(new Date(period.end))) + ' UTC';
}

function Periods({ periods }) {
  return <p className="ci-periods">
    <span>Earlier · {dates(periods.before)}</span>
    <span>Recent · {dates(periods.after)}</span>
  </p>;
}

function LeakTrends({ analysis }) {
  const { periods, trends } = analysis;
  return <section className="st-card">
    <h2>Patterns over time</h2>
    {!trends?.length ? <p>Save hands from multiple playing days to compare patterns. Each half needs
      enough opportunities in the same format, with at least one half above the threshold.</p> : <>
      <Periods periods={periods}/>
      {trends.map(({ id, format, title, before, after, delta, recurring, changed, cleared, threshold }) =>
        <div className="ci-comparison" key={format + id}>
          <div>
            <b>{title} · {formatLabel(format)}</b>
            <small>{recurring ? 'Recurring' : !changed ? 'No clear change' : cleared ? 'Below threshold now' : 'Newly above threshold'} · {threshold}</small>
          </div>
          {[before, after].map((part, i) => <div key={i}>
            <small>{i ? 'Recent' : 'Earlier'} · {part.hits}/{part.sample}</small>
            {part.small != null && <small>{part.small} small · {part.large} large</small>}
            <b>{pct(part.hits, part.sample)}</b>
          </div>)}
          <div><small>Change</small><b>{delta > 0 ? '+' : ''}{delta} pts</b></div>
        </div>)}
      <p className="ci-note">We split the selected playing days into two groups and exclude undated hands.
        A lower rate alone does not establish better play.</p>
    </>}
  </section>;
}

function Leaks({ analysis, pro, onOpenHand, onPractice, onUpgrade }) {
  const findings = pro ? analysis.findings : analysis.findings.slice(0, 2);
  const coverage = analysis.coverage || [];
  return <>
    {findings.length ? <>
      <p>We check each table format separately. Recurring patterns come first, followed by the largest samples.</p>
      {findings.map(finding => <Finding key={finding.format + finding.id} {...{ finding, pro, onPractice, onOpenHand }}/>)}
    </> : <section className="st-card">
      <h2>No recurring patterns yet</h2>
      <p>{analysis.hasSample
        ? 'None of the situations with enough observations stood out.'
        : 'Each pattern needs at least six comparable decisions. Save more hands to build a sample.'}</p>
    </section>}
    <p className="ci-note">Confidence reflects sample size. Fewer than 20 opportunities give low confidence, 20–49 moderate and 50 or more higher. Saving only unusual hands can skew these rates.</p>
    {pro && <LeakTrends analysis={analysis}/>}
    {pro ? <details className="ci-method" open={!findings.length}>
      <summary>How we screen decisions</summary>
      <p>These thresholds help you choose what to study. A high frequency alone cannot establish a mistake.
        We leave out preflop patterns that match our study guide.</p>
      {coverage.map(rule => <div key={rule.format + rule.id} className="ci-row">
        <div><b>{rule.title} · {formatLabel(rule.format)}</b><p>{rule.event}</p></div>
        <div><b>{rule.sample} {rule.sample === 1 ? 'opportunity' : 'opportunities'}</b><p>{rule.threshold} over at least {rule.minimum}</p></div>
      </div>)}
    </details> : <MoreWithPro onUpgrade={onUpgrade}>Free shows up to two patterns. Pro includes all findings and changes over time.</MoreWithPro>}
  </>;
}

function PlayingRates({ total, comparisons }) {
  const columns = [['VPIP', 'vpip', 'acted'], ['PFR', 'pfr', 'acted'], ['3-bet', 'tb', 'tbOpp']];
  return <section className="st-card">
    <h2>Preflop decisions</h2>
    <div className="ci-rates">{columns.map(([title, key, base]) => <div key={key}>
      <b>{title}</b><strong>{pct(total[key], total[base])}</strong>
      <small>{total[key]} of {total[base]} {key === 'tb' ? 'opportunities' : 'hands'}</small>
    </div>)}</div>
    <p className="ci-note">VPIP counts voluntary calls and raises. PFR counts raises. Both leave out hands where everyone folds to your blind. A 3-bet opportunity requires room to reraise.</p>
    {comparisons?.length > 0 && <details>
      <summary>Compare playing periods</summary>
      {comparisons.map(({ format, before, after }) => <div key={format}>
        <h3>{formatLabel(format)}</h3>
        <Periods periods={{ before, after }}/>
        {columns.map(([title, key, base]) => {
          const delta = before[base] && after[base] ? Math.round(100 * (after[key] / after[base] - before[key] / before[base])) : null;
          return <div key={key} className="ci-comparison">
            <b>{title}</b>
            {[before, after].map((part, i) => <div key={i}>
              <small>{i ? 'Recent' : 'Earlier'} · {part[key]}/{part[base]}</small>
              <b>{pct(part[key], part[base])}</b>
            </div>)}
            <div><small>Change</small><b>{delta == null ? '—' : (delta > 0 ? '+' : '') + delta + ' pts'}</b></div>
          </div>;
        })}
      </div>)}
      <p className="ci-note">For each table format, earlier and recent split its playing days in half. Each half needs
        at least 50 hands. Undated hands are excluded.</p>
    </details>}
  </section>;
}

function DecisionStats({ total, aggression, pro }) {
  return <div className="ci-pair">
    <section className="st-card">
      <h2>Aggression by street</h2>
      <p>Bets and raises as a share of your decisions.</p>
      {aggression.map(({ street, aggressive, decisions }) => <div className="ci-street" key={street}>
        <span>{street}</span>
        <span className="ci-track"><i style={{ width: decisions ? pct(aggressive, decisions) : 0 }}/></span>
        <small>{aggressive} of {decisions}</small>
        <b>{pct(aggressive, decisions)}</b>
      </div>)}
    </section>
    <section className="st-card">
      <h2>Showdown</h2>
      <p>Split pots count as collecting a share.</p>
      <div className="ci-row ci-numbers">
        <div><small>Reached after seeing the flop</small><strong>{pct(total.showdowns, total.flops)}</strong>
          <small>{total.showdowns} of {hands(total.flops)}</small></div>
        <div><small>Collected at showdown</small><strong>{pct(total.paid, total.settledShowdowns)}</strong>
          <small>{total.paid} of {hands(total.settledShowdowns)} with payouts</small></div>
      </div>
      {pro && <p>Net at showdown <b className={tone(total.showdownNet)}>{total.settledShowdowns ? bb(total.showdownNet) : '—'}</b></p>}
    </section>
  </div>;
}

const keys = Array.from({ length: 169 }, (_, i) => rangeKey(Math.floor(i / 13), i % 13));
function byHolding(items, position) {
  const groups = new Map();
  for (const item of items) {
    if (position && item.pos !== position) continue;
    if (!groups.has(item.key)) groups.set(item.key, { hands: 0, settled: 0, netBb: 0, examples: [] });
    const group = groups.get(item.key);
    group.hands++;
    if (item.netBb != null) {
      group.settled++;
      group.netBb += item.netBb;
    }
    addExample(group.examples, item, 4);
  }
  return groups;
}

function tint(row, max) {
  if (!row?.settled || !row.netBb) return undefined;
  const strength = 7 + 25 * Math.sqrt(Math.abs(row.netBb) / max);
  const color = row.netBb > 0 ? 'var(--green)' : 'var(--red)';
  return { backgroundColor: 'color-mix(in srgb, ' + color + ' ' + strength + '%, var(--bg-elev))' };
}

function Matrix({ groups, selected, select }) {
  const max = Math.max(1, ...Array.from(groups.values(), group => Math.abs(group.netBb)));
  function move(e, index) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowDown: 13, ArrowUp: -13 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = index + step;
    if (!keys[next] || (Math.abs(step) === 1 && Math.floor(next / 13) !== Math.floor(index / 13))) return;
    select(keys[next]);
    e.currentTarget.parentElement.children[next].focus();
  }
  return <div className="ci-matrix" role="group" aria-label="Starting hand results. Use arrow keys to move between hands.">
    {keys.map((key, i) => {
      const row = groups.get(key);
      const description = row ? hands(row.hands) + ', ' + (row.settled ? net(row) : 'no payout data') : 'No hands';
      return <button key={key} aria-label={key + ', ' + description} title={key + ' · ' + description}
        className={row ? 'ci-dealt' : ''} style={tint(row, max)} tabIndex={selected === key ? 0 : -1}
        aria-pressed={key === selected} onClick={() => select(key)} onKeyDown={e => move(e, i)}>{key}</button>;
    })}
  </div>;
}

function StartingHands({ analysis, onOpenHand }) {
  const [seat, setSeat] = useState('');
  const [chosen, choose] = useState('');
  const { positions, holdings, total } = analysis;
  const position = positions.some(row => row.pos === seat) ? seat : '';
  const groups = useMemo(() => byHolding(holdings, position), [holdings, position]);
  const selected = chosen || groups.keys().next().value || 'AA';
  const group = groups.get(selected);
  const max = Math.max(1, ...positions.map(row => Math.abs(row.netBb)));
  if (!total.hands) return null;
  return <section className="st-card ci-starting">
    <div>
      <h2>Results by position</h2>
      <p>Choose a seat to filter your starting hands.</p>
      <div className="ci-seats" role="group" aria-label="Filter by position">
        {[{ ...total, pos: '' }, ...positions].map(row =>
          <button key={row.pos} style={row.pos ? tint(row, max) : undefined} aria-pressed={position === row.pos}
            onClick={() => { setSeat(row.pos); choose(''); }}>
            <b>{row.pos || 'All seats'}</b>
            <span>{net(row)}</span>
            <small>{hands(row.hands)}</small>
          </button>)}
      </div>
      <p className="ci-note">Colors show net big blinds. Suited hands are above the diagonal and offsuit hands below. A few hands can heavily influence results.
        {total.hands > holdings.length && ' The grid excludes ' + hands(total.hands - holdings.length) + ' without hole cards.'}
        {total.hands > total.settled && ' Net results exclude ' + hands(total.hands - total.settled) + ' without payouts.'}</p>
    </div>
    <div className="ci-range">
      <div className="ci-row">
        <h2>Starting hands</h2>
        <small className="ci-legend"><span>Loss</span><i/><span>Profit</span></small>
      </div>
      {groups.size ? <Matrix groups={groups} selected={selected} select={choose}/> :
        <p>No hole cards were recorded for this selection.</p>}
    </div>
    {groups.size > 0 && <div>
      <div className="ci-row ci-detail" aria-live="polite">
        <b>{selected} · {position || 'All seats'}</b>
        <span>{group ? hands(group.hands) + ' · ' + (group.settled ? net(group) : 'No payouts') : 'No hands'}</span>
      </div>
      {group && <Examples items={group.examples} onOpenHand={onOpenHand}/>}
    </div>}
  </section>;
}

function Sessions({ sessions }) {
  const [page, setPage] = useState(0);
  const perPage = 8;
  const last = Math.ceil(sessions.length / perPage) - 1;
  const current = Math.min(page, last);
  const max = Math.max(1, ...sessions.map(row => Math.abs(row.netBb)));
  return <section className="st-card">
    <h2>Session trends</h2>
    <p>Newest first. VPIP measures how often you voluntarily put chips in preflop.</p>
    <div className="ci-scroll" role="region" tabIndex={0} aria-label="Session results">
      <table className="ci-sessions">
        <thead><tr><th>Session</th><th>Hands</th><th>VPIP</th><th>Showdowns</th><th>Net bb</th></tr></thead>
        <tbody>{sessions.slice(current * perPage, (current + 1) * perPage).map(s =>
          <tr key={s.id}>
            <th scope="row">{s.label}{!s.at && ' · Date unknown'}</th>
            <td><small aria-hidden="true">Hands</small>{s.hands}</td>
            <td><small aria-hidden="true">VPIP</small>{pct(s.vpip, s.acted)}</td>
            <td><small aria-hidden="true">Showdowns</small>{s.showdowns}</td>
            <td className={tone(s.netBb)}>
              <span className="ci-balance">{s.settled > 0 && <i style={{
                width: 50 * Math.abs(s.netBb) / max + '%', [s.netBb > 0 ? 'left' : 'right']: '50%',
              }}/>}</span>
              <span>{s.settled ? amount.format(s.netBb) : '—'}<small aria-hidden="true"> bb</small></span>
            </td>
          </tr>)}</tbody>
      </table>
    </div>
    {last > 0 && <div className="ci-row ci-pages">
      <button className="btn" disabled={current === 0} onClick={() => setPage(current - 1)}>Newer</button>
      <span>{current + 1} of {last + 1}</span>
      <button className="btn" disabled={current === last} onClick={() => setPage(current + 1)}>Older</button>
    </div>}
  </section>;
}

export function CoachingInsights({ analysis, pro, section, onPractice, onOpenHand, onUpgrade }) {
  return <div className="ci-insights">
    {section === 'leaks'
      ? <Leaks {...{ analysis, pro, onPractice, onOpenHand, onUpgrade }}/>
      : <>
        <PlayingRates total={analysis.total} comparisons={pro && analysis.comparisons}/>
        {pro && <StartingHands analysis={analysis} onOpenHand={onOpenHand}/>}
        <DecisionStats total={analysis.total} aggression={analysis.aggression} pro={pro}/>
        {pro ? analysis.sessions.length > 0 && <Sessions sessions={analysis.sessions}/>
          : <MoreWithPro onUpgrade={onUpgrade}>Pro includes position and starting hand results, showdown earnings and trends across sessions.</MoreWithPro>}
      </>}
  </div>;
}
