import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Play } from 'lucide-react';
import { cardsToKey } from './solverEngine.js';
import { openRange, facingRange } from './trainingSolve.js';
import { AUTO_CHECKS, MIN_SCORE, MIN_STREET, gradeSummary, gradingInputs, runChecks } from './sessionGrading.js';
import './sessionGrade.css';

const reports = new WeakMap();
const count = n => n.toLocaleString('en-US');
const bb = n => n.toFixed(2) + ' bb';
const pageSize = 4;
const streetNames = ['Preflop', 'Flop', 'Turn', 'River'];

// Cancel instantly by terminating this report's worker. Keep only finished
// checks when leaving the tab and resume at their exact place in the queue.
function useReport(hands) {
  const [snapshot, setSnapshot] = useState(null);
  const report = snapshot?.hands === hands ? snapshot.report : null;
  const job = useRef(null);
  const save = useCallback(next => {
    reports.set(hands, next);
    setSnapshot({ hands, report: next });
  }, [hands]);

  const stop = useCallback(() => {
    job.current?.terminate();
    job.current = null;
  }, []);

  const analyze = useCallback(limit => {
    stop();
    const previous = reports.get(hands);
    let current = { ...previous, checked: previous?.checked || 0, failed: previous?.failed || 0, busy: true, error: false };
    function update(fields) {
      current = { ...current, ...fields };
      save(current);
    }
    function receive(data) {
      if (data.type === 'plan') update({ entries: data.entries, totals: data.totals, unknown: data.unknown, queued: data.queued });
      if (data.type === 'check') update({
        checked: current.checked + 1,
        entries: data.entry ? [...current.entries, data.entry] : current.entries,
        failed: current.failed + Number(!data.entry),
      });
      if (data.type === 'done') {
        stop();
        update({ busy: false });
      }
    }
    const rows = gradingInputs(hands);
    let worker;
    function fallback() {
      stop();
      // No solver or runout enumeration on the UI thread.
      if (!current.totals) runChecks(rows, 0, 0, receive);
      update({ busy: false, error: current.checked < current.queued });
    }
    update({});
    try {
      if (typeof Worker !== 'function' || !Worker.prototype?.addEventListener) return fallback();
      worker = new Worker(new URL('./sessionGradeWorker.js', import.meta.url), { type: 'module' });
      job.current = worker;
      worker.onmessage = ({ data }) => { if (job.current === worker) receive(data); };
      worker.onerror = worker.onmessageerror = e => {
        e.preventDefault();
        if (job.current === worker) fallback();
      };
      worker.postMessage({ rows, start: current.checked, count: limit });
    } catch { fallback(); }
  }, [hands, save, stop]);

  useEffect(() => {
    const prior = reports.get(hands);
    if (prior?.totals) save({ ...prior, busy: false });
    else analyze(AUTO_CHECKS);
    return stop;
  }, [analyze, hands, save, stop]);

  function pause() {
    stop();
    save({ ...report, busy: false });
  }
  return { report, pause, analyze };
}

function Method() {
  return <details className="sg-method">
    <summary>Scoring method <ChevronDown size={16}/></summary>
    <p>Each graded decision counts equally toward the average. Winnings, opponents’ hole cards and later actions
      have no effect. A session needs {MIN_SCORE} graded decisions and each street needs {MIN_STREET} for its own score.</p>
    <p><b>Preflop.</b> The training guide groups hands into nine strength bands. Compare entering or folding
      based on position, players behind and opening size. A match earns 100 points. A difference in either band at
      the cutoff earns 50, larger differences earn 0. Covers first-in decisions and a single 2–4 bb open,
      with stacks of at least 20 bb and no antes. Calls and raises both count as continuing.</p>
    <p><b>Flop and turn.</b> For heads-up all-in calls or folds, compare the price before rake with equity
      over every legal runout against each example range. Both must favor the same choice by at least three
      percentage points. That choice earns 100 points, the other earns 0. Other prices are for review only.</p>
    <p><b>River.</b> We solve the first supported heads-up decision in each hand, excluding solves with
      exploitability above 1% of the pot. A gap within 1% of the pot
      (minimum 0.10 bb) earns 100 points, within 5% (minimum 0.50 bb) earns 50, larger gaps earn 0.
      Estimated EV loss adds the gaps for solved decisions before rake. The solver compares only the sizes shown.</p>
    <p><b>Example ranges.</b> Every legal combination has equal weight. On the river, your range includes the wider
      set plus your hand. The opponent uses the narrower set when you face a bet and the wider set otherwise.</p>
    <p>Wider · {openRange.join(' ')}</p>
    <p>Narrower · {facingRange.join(' ')}</p>
    <p><b>Confidence.</b> Based on sample size and coverage. Moderate starts at 20 graded decisions and 25%
      coverage, higher at 50 and 50%. Selectively saving hands can skew results.</p>
  </details>;
}

function Evidence({ entries, hands, onDecision }) {
  const [filter, setFilter] = useState('all');
  const [page, setPage] = useState(0);
  const filtered = useMemo(() => entries.filter(row => filter === 'all' || (filter === 'notes'
    ? row.points == null : row.street === Number(filter))).sort((a, b) =>
    (a.points ?? 101) - (b.points ?? 101) || (b.loss || 0) - (a.loss || 0) ||
    a.index - b.index || a.frame - b.frame), [entries, filter]);
  const pages = Math.ceil(filtered.length / pageSize);
  const index = Math.max(0, Math.min(page, pages - 1));
  if (!entries.length) return null;
  return <details className="sg-evidence">
    <summary>Review decisions ({count(entries.length)}) <ChevronDown size={16}/></summary>
    <div className="sg-row">
      <span>Lowest scores first</span>
      <select aria-label="Filter score explanations" value={filter}
        onChange={e => { setFilter(e.target.value); setPage(0); }}>
        <option value="all">All decisions</option>
        {streetNames.map((street, i) => <option key={street} value={i}>{street}</option>)}
        <option value="notes">Ungraded notes</option>
      </select>
    </div>
    {!filtered.length && <p>No checks for this selection.</p>}
    {filtered.slice(index * pageSize, (index + 1) * pageSize).map(item => {
      const row = hands[item.index];
      const d = row.decisions.find(d => d.frame === item.frame);
      const played = item.values?.find(a => a.played)?.label || d.type[0].toUpperCase() + d.type.slice(1);
      return <article key={item.index + '-' + item.frame}>
        <div className="sg-row">
          <b>{row.label} · {cardsToKey(...row.seat.cards)} · {streetNames[item.street]}</b>
          <span>{item.points == null ? 'Ungraded' : item.points + ' / 100'}</span>
        </div>
        <p>Played <span>{played}</span>{item.target && <> · Benchmark <span>{item.target}</span></>}</p>
        <p>{item.explanation}</p>
        {item.tier != null && <small>Hand band {item.tier + 1} · Continue in {item.limit ? 'bands 1–' + (item.limit + 1) : 'band 1'}</small>}
        {item.values && <dl className="sg-values">
          {item.values.map(a => <div key={a.label}><dt>{a.label}{a.played && ' · You'}</dt><dd>{bb(a.ev)}</dd></div>)}
        </dl>}
        <button className="link-btn" onClick={() => onDecision(row, d)}><Play size={13}/>Review decision</button>
      </article>;
    })}
    {pages > 1 && <div className="sg-row sg-pages">
      <button className="btn" aria-label="Previous explanations" disabled={!index} onClick={() => setPage(index - 1)}><ChevronLeft size={16}/></button>
      {index + 1} / {pages}
      <button className="btn" aria-label="Next explanations" disabled={index + 1 === pages} onClick={() => setPage(index + 1)}><ChevronRight size={16}/></button>
    </div>}
  </details>;
}

export function SessionGrade({ hands, onDecision }) {
  const { report, pause, analyze } = useReport(hands);
  if (!report?.totals) return <p role="status" className="rv-note">Checking your decisions…</p>;
  const { score, graded, total, streets, confidence, solved, loss, coverage, complete } = gradeSummary(report);
  const { queued, checked, unknown, failed, error, busy, entries } = report;
  const left = queued - checked;
  return <section className="st-card sg-grade" aria-label="Session score">
    <div className="sg-overview">
      <div>
        <h3>Session score{!complete && ' · Partial'}</h3>
        <strong>{score ?? '—'} <small>/ 100</small></strong>
        <p>{score == null ? 'Requires ' + MIN_SCORE + ' graded decisions' : confidence + ' confidence'}</p>
      </div>
      <div>
        <h3>Coverage</h3>
        <strong>{total ? coverage + '%' : '—'}</strong>
        <p>{count(graded)} of {count(total)} decisions graded</p>
      </div>
      <div>
        <h3>Est. river EV loss</h3>
        <strong>{solved ? bb(loss) : '—'}</strong>
        <p>{solved ? count(solved) + (solved === 1 ? ' decision' : ' decisions') + ' solved' : 'No completed solves'}</p>
      </div>
    </div>
    <p>The score measures how closely your decisions match study benchmarks. Only supported spots count. River estimates use example ranges.</p>
    <div className="sg-streets">
      {streets.map(s => <div key={s.street}>
        <div className="sg-row"><b>{s.street}</b><b>{s.score ?? '—'}</b></div>
        <div className="sg-track"><i style={{ width: (s.score ?? 0) + '%' }}/></div>
        <span>{count(s.graded)} of {count(s.total)} graded</span>
      </div>)}
    </div>
    {!!unknown && <p>{count(unknown)} {unknown === 1 ? 'decision lacks' : 'decisions lack'} recorded hole cards.</p>}
    {!!failed && <p>{count(failed)} {failed === 1 ? 'comparison was' : 'comparisons were'} unavailable and excluded.</p>}
    {error && <p role="alert">Couldn’t run background analysis. Your completed checks are still available.</p>}
    {(busy || left > 0) && <div className="sg-row sg-progress">
      <span role="status">{checked} of {queued} checks · Largest pots first</span>
      {busy ? <button className="btn" onClick={pause}>Pause</button> :
        <button className="btn" onClick={() => analyze(left)}>{error ? 'Retry analysis' : 'Analyze remaining ' + count(left)}</button>}
    </div>}
    <Method/>
    <Evidence key={hands[0]?.id} {...{ hands, entries, onDecision }}/>
  </section>;
}
