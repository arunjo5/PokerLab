import { ConfirmDialog } from './ConfirmDialog.jsx';
import { Dropdown } from './Dropdown.jsx';
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, ChevronRight, Clock3, Play, Trash2 } from 'lucide-react';
import { accuracy, answerLabel, allowed, countLabel, foldedBluffCatcher, modeName, reasonFor, reasonLabels, titleCase, FREE_BANK, FREE_HISTORY } from './training.js';
import { TrainingTable } from './TrainingExercise.jsx';
import { focusHeading } from './hooks.js';

const date = iso => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const pace = summary => (summary.ms / summary.count / 1000).toFixed(1) + 's';

function Breakdown({ title, rows, pro }) {
  const grades = rows.some(r => r.graded) || rows[0]?.review == null;
  const ev = pro && rows.some(r => r.solved);
  return <section>
    <h3>{title}</h3>
    <table>
      <thead><tr><th>Group</th><th>Hands</th><th>{grades ? 'Correct' : 'For review'}</th>
        <th>{grades ? 'Accuracy' : 'Avg. time'}</th>{ev && <th>EV loss</th>}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.label}><th>{row.label}</th><td>{row.count}</td>
        <td>{!grades ? row.review : row.graded ? row.correct + ' / ' + row.graded : '—'}</td>
        <td>{grades ? accuracy(row) : pace(row)}</td>
        {ev && <td>{row.solved ? row.evLoss.toFixed(2) + ' bb' : '—'}</td>}</tr>)}</tbody>
    </table>
  </section>;
}

function Strengths({ summary, review, pro }) {
  const categories = [...summary.byStreet, ...summary.byPosition].filter(g => g.graded)
    .sort((a, b) => b.correct / b.graded - a.correct / a.graded || b.graded - a.graded);
  const top = categories[0], low = categories.at(-1);
  return <div className="tr-strengths">
    {top && top.correct / top.graded > low.correct / low.graded &&
      <p>Highest accuracy <strong>{top.label} · {accuracy(top)}</strong> &nbsp; Lowest accuracy <strong>{low.label} · {accuracy(low)}</strong></p>}
    <p>Next practice <strong>{summary.weakest || (review ? 'Revisit the spots you marked.' :
      pro ? 'Try a timed set or a different starting stack.' : 'Practice a decision from your own session.')}</strong></p>
  </div>;
}

export function Summary({ summary, pro }) {
  const review = summary.byStreet.reduce((sum, g) => sum + (g.review || 0), 0);
  return <>
    <div className={'tr-metrics' + (pro && summary.solved ? '' : ' tr-three')}>
      <div>Hands<strong>{summary.count}</strong><small>{modeName(summary.mode)}</small></div>
      {summary.graded ? <div>Accuracy<strong>{accuracy(summary)}</strong><small>{summary.correct} of {summary.graded} graded</small></div>
        : <div>For review<strong>{review}</strong><small>Ungraded decisions</small></div>}
      <div>Avg. decision<strong>{pace(summary)}</strong><small>First attempts</small></div>
      {pro && summary.solved > 0 && <div>Est. EV loss<strong>{summary.evLoss.toFixed(2)} bb</strong>
        <small>{countLabel(summary.solved)} solved</small></div>}
    </div>
    <div className="tr-split">
      <Breakdown title="By street" rows={summary.byStreet} pro={pro}/>
      <Breakdown title="By position" rows={summary.byPosition} pro={pro}/>
    </div>
    <p className="tr-fine">Accuracy counts first attempts on questions with a verifiable answer. Strategy comparisons are ungraded.
      {pro && summary.solved > 0 && ' EV loss sums completed river estimates under the ranges you used.'}</p>
    <Strengths summary={summary} review={review} pro={pro}/>
  </>;
}

function AnswerDetails({ row, index, pro }) {
  const [open, setOpen] = useState(false);
  const { drill, grade, answer, loss } = row;
  const reason = reasonFor(row);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><b>{String(index + 1).padStart(2, '0')}</b>
      <span>{titleCase(drill.street)} · {drill.seats[drill.hero].pos}</span>
      <span>{answerLabel(drill, answer)}</span>
      <span>{reason ? reasonLabels[reason] : grade.correct ? 'Correct' : 'Reviewed'}</span>
      <ChevronRight size={15}/></summary>
    {open && <div className="tr-answer-detail">
      <TrainingTable drill={drill} preview/>
      <div>
        <strong>{drill.prompt}</strong>
        <p>{grade.verdict}{grade.target && ' · ' + grade.target}
          {pro && Number.isFinite(loss) && ' · ' + loss.toFixed(2) + ' bb below best' + (loss >= .005 && (grade.matched || foldedBluffCatcher(row)) ? ' (not counted)' : '')}</p>
        <p>{grade.detail}</p>
      </div>
    </div>}
  </details>;
}

export function Report({ summary, records, skipped, pro, next, mistakes, due, home }) {
  const title = useRef(null);
  useEffect(() => focusHeading(title.current), []);
  return <>
    <div className="tr-between tr-wrap">
      <div><h1 ref={title} tabIndex={-1}>Session report</h1><p>{date(summary.at)} · {modeName(summary.mode)}</p></div>
      <div className="tr-row tr-report-actions">
        <button className="btn btn-ghost" onClick={home}>Back to training</button>
        <button className="btn btn-primary" onClick={due ? mistakes : next}>{due ? 'Practice mistakes' : 'New session'}<ArrowRight size={15}/></button>
      </div>
    </div>
    {skipped > 0 && <div className="tr-notice" role="status">
      Couldn’t add {countLabel(skipped, 'new spot')} to your mistake bank. Free keeps {FREE_BANK} spots.
      <button className="tr-text" onClick={mistakes}>Open mistake bank</button></div>}
    <Summary summary={summary} pro={pro}/>
    <section className="tr-results">
      <h2>Decisions</h2>
      {records.map((row, i) => <AnswerDetails key={row.entry.key} row={row} index={i} pro={pro}/>)}
    </section>
  </>;
}

export function Recent({ history, open }) {
  if (!history.length) return null;
  const last = history[0];
  return <button className="tr-recent" onClick={open}><Clock3 size={16}/>
    <span>Last session</span><b>{modeName(last.mode)} · {countLabel(last.count)}</b>
    <span>{last.graded ? accuracy(last) + ' accuracy' : 'Ungraded'} · {pace(last)} per hand</span>
    <ChevronRight size={16}/></button>;
}

const monthName = iso => new Date(iso).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });

export function History({ history, months = [], more, pro, home, upgrade }) {
  if (!history.length) return <Empty action="Choose an exercise" onClick={home}>Finish your first session to see your results here.</Empty>;
  const latest = history.filter(r => r.graded).slice(0, 12).reverse();
  const older = more ? [] : months; // Free sessions without a stored report
  const total = [...history, ...older].reduce((sum, r) => sum + r.count, 0);
  const sessions = older.reduce((sum, r) => sum + r.sessions, history.length);
  return <>
    <div className="tr-between tr-wrap">
      <div><h2>{pro ? 'Training history' : 'Last ' + FREE_HISTORY + ' sessions'}</h2>
        <p>{countLabel(total)} across {countLabel(sessions, 'session')}{more ? ' loaded' : ''}</p></div>
      {!pro && <button className="tr-text" onClick={upgrade}>Full history with Pro <ArrowRight size={14}/></button>}
    </div>
    {latest.length >= 2 && <section className="tr-trend">
      <h3>Accuracy over your last {latest.length} graded sessions</h3>
      <div>{latest.map(item => <span key={item.id} title={modeName(item.mode) + ' · ' + date(item.at) + ' · ' + accuracy(item)}>
        <b>{accuracy(item)}</b><i style={{ height: Math.max(2, 80 * item.correct / item.graded) + 'px' }}/>
      </span>)}</div>
    </section>}
    <div className="tr-results">
      {history.map((item, i) => <details key={item.id} open={i === 0}>
        <summary><span>{date(item.at)}</span><strong>{modeName(item.mode)}</strong>
          <span>{countLabel(item.count)}</span><span>{accuracy(item)}</span><ChevronRight size={15}/></summary>
        <div><Summary summary={item} pro={pro}/></div>
      </details>)}
    </div>
    {older.length > 0 && <div className="tr-split"><Breakdown title="Earlier sessions by month" rows={older.map(row => ({ ...row,
      label: monthName(row.month) + ' · ' + modeName(row.mode) + ' · ' + countLabel(row.sessions, 'session') }))}/></div>}
  </>;
}

function Empty({ action, onClick, children }) {
  return <div className="tr-panel tr-empty"><p>{children}</p><button className="btn" onClick={onClick}>{action}</button></div>;
}

export function Bank({ bank, unloaded = 0, pro, remaining, busy, start, remove, upgrade, home }) {
  const [filter, setFilter] = useState('all');
  const [confirm, setConfirm] = useState(null);
  const today = new Date().toISOString();
  const due = bank.filter(item => !item.archived && item.due <= today);
  // Pages arrive in order of the due date.
  const moreDue = pro && unloaded > 0 && bank.filter(item => !item.local).at(-1)?.due <= today;
  const list = filter === 'due' ? due : filter === 'all' ? bank : bank.filter(item => item.reason === filter);
  const eligible = list.filter(item => allowed(item, pro));
  const limit = pro ? 100 : remaining;
  const launch = entries => start({ mode: 'mistakes', entries, seconds: 0, deferred: false, custom: false });
  return <>
    <div className="tr-between tr-wrap">
      <div><h2>Mistake bank</h2>
        <p>{due.length.toLocaleString('en-US')}{moreDue && '+'} due · {(bank.length + unloaded).toLocaleString('en-US')} saved{!pro && ' · Free keeps ' + FREE_BANK + ' spots'}</p></div>
      <div className="tr-row">
        <Dropdown className="tr-select" aria-label="Filter mistakes" value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="all">All spots</option><option value="due">Due now</option>
          {Object.entries(reasonLabels).map(([v, name]) => <option key={v} value={v}>{name}</option>)}
        </Dropdown>
        <button className="btn btn-primary" disabled={!eligible.length || busy || !limit}
          onClick={() => launch(eligible.slice(0, limit))}><Play size={13} fill="currentColor"/>Practice mistakes</button>
      </div>
    </div>
    {!pro && unloaded > 0 && <div className="tr-notice" role="status">
      New mistakes and bookmarks aren’t saved while you have more than {FREE_BANK} spots. Remove {unloaded} to make room.</div>}
    <p className="tr-fine">Incorrect, uncertain and bookmarked hands go here{pro && ', along with estimated EV gaps of at least 0.5 bb'}. Review them again after 1, 3, 7 and 14 days, then at longer intervals.</p>
    {!pro && <p className="tr-fine">{countLabel(remaining, 'exercise')} left today, including mistake practice. <button className="tr-text" onClick={upgrade}>See Pro</button></p>}
    {!list.length ? <Empty action="Choose an exercise" onClick={home}>
      {pro && unloaded > 0 && filter !== 'due' ? 'No loaded hands match this filter. Load more to check the rest.' :
        bank.length ? 'No hands match this filter.' : 'Your first saved spot will appear here when you finish a session.'}
    </Empty> :
      <ul className="tr-bank">{list.map(item => <li key={item.key}>
        <div><strong>{item.title}</strong><small>{reasonLabels[item.reason]}{item.local && ' · This tab only'}</small></div>
        <span>{item.archived ? 'Replay archived' : item.due <= today ? 'Due now' : date(item.due)}</span>
        <div className="tr-row">
          {!item.archived && (allowed(item, pro) ? <button className="tr-text" disabled={busy || !limit} onClick={() => launch([item])}>Practice</button>
            : <button className="tr-text" onClick={upgrade}>See Pro</button>)}
          <button className="tr-icon" aria-label={'Remove ' + item.title} disabled={busy} onClick={() => setConfirm(item)}><Trash2 size={14}/></button>
        </div>
      </li>)}</ul>}
    {confirm && <ConfirmDialog title="Remove this spot?" action="Remove" onCancel={() => setConfirm(null)}
      onConfirm={async () => { await remove(confirm); setConfirm(null); }}>
      “{confirm.title}” will be removed from your mistake bank. Past training results will stay in your history.
    </ConfirmDialog>}
    {!!due.length && <small className="tr-fine"><Check size={13}/> Due spots are served first.</small>}
  </>;
}
