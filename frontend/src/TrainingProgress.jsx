import { Dropdown } from './Dropdown.jsx';
import { useMemo, useState } from 'react';
import { ArrowRight, Pencil } from 'lucide-react';
import { accuracy, countLabel, EV_THRESHOLD, FREE_HISTORY, modeName, modes } from './training.js';
import {
  readStudyGoal, saveStudyGoal, trainingWeeks, trainingTotals, trendPoints, WEEK, weeklyStats, weeklyValue, weekOf,
} from './trainingProgress.js';
import './trainingProgress.css';

const labels = {
  'equity-range': 'Equity vs. a range', 'equity-hand': 'Equity vs. a hand',
  odds: 'Pot odds', texture: 'Board texture', ranges: 'Range reading', sizing: 'Bet sizing',
  unraised: 'Unraised pot', 'bb-defense': 'Big blind defense', raised: 'Facing a preflop raise',
  'vs-3bet': 'Button vs 3-bet', 'vs-limp': 'Big blind vs limp',
  'flop-facing': 'Facing a flop bet', 'turn-facing': 'Facing a turn bet', 'river-facing': 'Facing a river bet',
  'flop-bet': 'Flop betting', 'turn-bet': 'Turn betting', 'river-bet': 'River betting',
  legacy: 'Earlier sessions',
};
const metrics = { count: 'Hands', accuracy: 'Accuracy', loss: 'EV loss' };
const date = (start, year = false) => new Date(start).toLocaleDateString('en-US', {
  timeZone: 'UTC', month: 'short', day: 'numeric', ...(year && { year: 'numeric' }),
});
const finished = (at, year) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year && { year: 'numeric' }) });
const range = start => date(start) + ' – ' + date(start + WEEK - 1, true);
const number = value => value.toLocaleString('en-US');
const valueText = (value, metric) => value === null ? '—' : metric === 'accuracy'
  ? Math.round(value) + '%' : metric === 'loss' ? value.toFixed(2) : number(value);

function skillOptions() {
  return <>
    <option value="all">All exercises</option>
    {Object.entries(modes).map(([key, item]) => <option key={key} value={key}>{item.group}</option>)}
  </>;
}

function Goal({ account, week, onPractice }) {
  const [goal, setGoal] = useState(() => readStudyGoal(account));
  const [draft, setDraft] = useState(null);
  const [unsaved, setUnsaved] = useState(false);
  const count = goal.mode === 'all' ? week.count : week.skills.get(goal.mode)?.count || 0;
  const selected = goal.mode === 'all' ? 'All exercises' : modes[goal.mode].group;
  function save(event) {
    event.preventDefault();
    const next = { ...draft, target: Number(draft.target) };
    setUnsaved(!saveStudyGoal(account, next));
    setGoal(next);
    setDraft(null);
  }
  return <section className="tr-panel tp-goal">
    <div className="tr-between">
      <h3>This week’s goal</h3>
      {!draft && <button className="tr-text" onClick={() => setDraft(goal)} aria-label="Edit weekly goal">
        <Pencil size={13}/>Edit
      </button>}
    </div>
    {draft ? <form onSubmit={save}>
      <div className="tp-goal-settings">
        <label className="tr-field">Focus
          <Dropdown aria-label="Focus" value={draft.mode} onChange={e => setDraft({ ...draft, mode: e.target.value })}>{skillOptions()}</Dropdown>
        </label>
        <label className="tr-field">Hands
          <input required type="number" inputMode="numeric" min={1} max={700} step={1} value={draft.target}
            onChange={e => setDraft({ ...draft, target: e.target.value })}/>
        </label>
      </div>
      <small>Saved for your account in this browser.</small>
      <div className="tr-row">
        <button className="btn btn-ghost" type="button" onClick={() => setDraft(null)}>Cancel</button>
        <button className="btn btn-primary">Save goal</button>
      </div>
    </form> : <>
      <div className="tp-goal-line"><strong>{number(count)} / {goal.target} hands</strong><small>{selected}</small></div>
      <progress aria-label="Weekly goal" value={Math.min(count, goal.target)} max={goal.target}/>
      <div className="tr-between tr-wrap">
        <small>{count >= goal.target ? 'Goal reached' : countLabel(goal.target - count) + ' to go'}</small>
        <button className="tr-text" onClick={() => onPractice(goal.mode === 'all' ? undefined : goal.mode)}>
          Practice goal <ArrowRight size={14}/>
        </button>
      </div>
      {unsaved && <small role="status">Browser storage is unavailable. This goal will reset when you leave.</small>}
    </>}
  </section>;
}

function Delta({ week, previous, metric }) {
  const now = weeklyValue(week, metric), before = weeklyValue(previous, metric);
  if (before === null || now === null) return null;
  const round = metric === 'loss' ? 2 : 0;
  const change = +(now.toFixed(round) - before.toFixed(round)).toFixed(round);
  const unit = metric === 'accuracy' ? ' pts' : metric === 'loss' ? ' bb' : '';
  const text = change === 0 ? 'No change' : (change > 0 ? '+' : '−') + Math.abs(change).toFixed(round) + unit;
  return <small className="tp-delta">{text} vs. prior week</small>;
}

function Totals({ week, previous, pro }) {
  return <dl className="tp-metrics">
    <div>
      <dt>Hands</dt><dd>{number(week.count)}</dd>
      <small>{countLabel(week.sessions, 'session')}</small>
      <Delta week={week} previous={previous} metric="count"/>
    </div>
    <div>
      <dt>Accuracy</dt><dd>{accuracy(week)}</dd>
      <small>{week.graded ? number(week.correct) + ' of ' + number(week.graded) + ' graded' : 'No graded answers'}</small>
      <Delta week={week} previous={previous} metric="accuracy"/>
    </div>
    {pro && <div>
      <dt>EV loss per solve</dt><dd>{week.solved ? valueText(weeklyValue(week, 'loss'), 'loss') + ' bb' : '—'}</dd>
      <small>{week.solved ? week.evLoss.toFixed(2) + ' bb over ' + countLabel(week.solved, 'solve') : 'No river estimates'}</small>
      <Delta week={week} previous={previous} metric="loss"/>
    </div>}
  </dl>;
}

function Trend({ weeks, current, selected, select }) {
  const [metric, setMetric] = useState('count');
  const [skill, setSkill] = useState('all');
  const end = selected < current - 7 * WEEK ? selected : current;
  const points = trendPoints(weeks, end, skill, metric);
  const high = metric === 'accuracy' ? 100 : Math.max(.01, ...points.map(p => p.value));
  const empty = !points.some(p => p.value !== null);
  return <section className="tr-panel tp-trend">
    <div className="tr-between tr-wrap">
      <h3>Skill trends</h3>
      <div className="tp-chart-options">
        <Dropdown className="tr-select" aria-label="Filter trends by exercise" value={skill} onChange={e => setSkill(e.target.value)}>
          {skillOptions()}<option value="personal">Personal hands</option>
        </Dropdown>
        <div className="tp-switch" role="group" aria-label="Trend metric">
          {Object.entries(metrics).map(([id, name]) => <button key={id} onClick={() => setMetric(id)}
            aria-pressed={metric === id}>{name}</button>)}
        </div>
      </div>
    </div>
    {empty ? <p className="tp-empty">No {metric === 'accuracy' ? 'graded answers' : metric === 'loss'
      ? 'river estimates' : 'practice'} for this selection in these eight weeks.</p> :
      <div className="tp-bars" role="group" aria-label="Weekly trend">
        {points.map(({ start, count, value }) => {
          const formatted = valueText(value, metric);
          return <button key={start} disabled={!weeks.has(start) && start !== current} aria-pressed={start === selected}
            aria-label={'Week of ' + date(start, true) + ', ' + (value === null ? 'no data' :
              metric === 'count' ? countLabel(count) : formatted + (metric === 'loss' ? ' bb per solve' : ' accuracy'))}
            onClick={() => select(start)}>
            <b>{formatted}</b>
            <span>{value !== null && <i style={{ height: Math.max(2, 100 * value / high) + '%' }}/>}</span>
            <small>{date(start).replace(' ', '\n')}</small>
          </button>;
        })}
      </div>}
    <small>Weeks start Monday UTC. {metric === 'loss' ? 'Estimated loss in bb per solved river. Lower is better.' :
      metric === 'accuracy' ? 'First attempts with a verifiable answer only.' : 'Completed hands, including ungraded decisions.'}
      {!empty && ' Select a week for its full report.'}</small>
  </section>;
}

function Decisions({ week, pro }) {
  const rows = [...week.decisions].sort((a, b) => b[1].count - a[1].count);
  if (!rows.length) return null;
  const showEV = pro && week.solved > 0;
  return <section className="tp-decisions">
    <h3>By decision</h3>
    <table>
      <thead><tr><th scope="col">Type</th><th scope="col">Hands</th>
        <th scope="col">Accuracy</th>{showEV && <th scope="col">EV loss</th>}</tr></thead>
      <tbody>{rows.map(([label, row]) => <tr key={label}>
        <th scope="row">{labels[label] || 'Other'}</th><td>{number(row.count)}</td>
        <td>{row.graded > 0 && <span>{number(row.correct)} / {number(row.graded)}</span>}{accuracy(row)}</td>
        {showEV && <td>{row.solved ? row.evLoss.toFixed(2) + ' bb' : '—'}</td>}
      </tr>)}</tbody>
    </table>
    <small>Only graded first attempts count toward accuracy. {showEV && 'Estimated EV loss sums solved river decisions using the selected ranges. '}
      {week.decisions.has('legacy') && 'Earlier sessions have no decision breakdown.'}</small>
  </section>;
}

function Reviews({ week, bank, onBank }) {
  const due = bank.filter(item => !item.archived && Date.parse(item.due) <= Date.now()).length;
  return <section className="tp-reviews">
    <h3>Mistake reviews</h3>
    {week.tracked ? <>
      <dl className="tp-metrics">
        <div><dt>Recurring</dt><dd>{number(week.recurring)}</dd></div>
        <div><dt>Resolved</dt><dd>{number(week.resolved)}</dd></div>
      </dl>
      <small>A repeat miss or estimated EV gap of {EV_THRESHOLD} bb or more counts as recurring.
        The first clean review with a correct answer, the baseline or a smaller gap resolves the miss. Spots stay scheduled for practice.</small>
      {week.tracked < week.sessions && <small>Earlier sessions have no review counts.</small>}
    </> : <p>No tracked reviews for this week.</p>}
    <button className="tr-text" onClick={onBank}>{due ? countLabel(due, 'spot') + ' due now' : 'Open mistake bank'} <ArrowRight size={14}/></button>
  </section>;
}

function WeeklyReport({ history, months = [], account, bank, onPractice, onBank }) {
  const current = weekOf(Date.now());
  const [choice, select] = useState(null);
  const weeks = useMemo(() => trainingWeeks(history), [history]);
  const dates = [current, ...[...weeks.keys()].filter(start => start < current).sort((a, b) => b - a)];
  const selected = dates.includes(choice) ? choice : current;
  const week = weeks.get(selected) || weeklyStats();
  const previous = weeks.get(selected - WEEK);
  return <div className="tp-progress">
    <div className="tp-overview">
      <section>
        <div className="tr-between tr-wrap tp-title">
          <h2>Weekly report</h2>
          {dates.length > 1 && <Dropdown className="tr-select" aria-label="Report week" value={selected}
            onChange={e => select(Number(e.target.value))}>
            {dates.map(start => <option key={start} value={start}>{start === current ? 'This week' : date(start, true)}</option>)}
          </Dropdown>}
        </div>
        <p>{range(selected)} · UTC</p>
        {week.sessions ? <Totals week={week} previous={previous} pro/> :
          <p className="tp-empty">Finish a practice set to see this week’s results.</p>}
      </section>
      <Goal key={account} account={account} week={weeks.get(current) || weeklyStats()} onPractice={onPractice}/>
    </div>
    {weeks.size > 0 && <Trend weeks={weeks} current={current} selected={selected} select={select}/>}
    <div className="tp-summary">
      <Decisions week={week} pro/>
      <Reviews week={week} bank={bank} onBank={onBank}/>
    </div>
    {months.length > 0 && <small>Some earlier Free sessions count only in the monthly totals under History.</small>}
  </div>;
}

function RecentProgress({ history, onUpgrade }) {
  const [selected, setSelected] = useState('');
  const sessions = history.slice(0, FREE_HISTORY);
  const choice = sessions.find(item => item.id === selected);
  const stats = trainingTotals(choice ? [choice] : sessions);
  return <div className="tp-progress">
    <section>
      <div className="tr-between tr-wrap tp-title">
        <h2>Recent sessions</h2>
        {sessions.length > 1 && <Dropdown className="tr-select" aria-label="Training session"
          value={choice?.id || ''} onChange={e => setSelected(e.target.value)}>
          <option value="">Last {sessions.length} sessions</option>
          {sessions.map((item, i) => <option value={item.id} key={item.id}>
            {i + 1} · {finished(item.at)} · {modeName(item.mode)}
          </option>)}
        </Dropdown>}
      </div>
      {sessions.length === 1 && <p>{finished(sessions[0].at, true)} · {modeName(sessions[0].mode)}</p>}
      {stats ? <Totals week={stats}/> : <p>Complete a training set to see your results.</p>}
    </section>
    {stats && <Decisions week={stats}/>}
    <div className="tr-notice">
      <p>Pro adds weekly reports, skill trends, mistake reviews and practice goals.</p>
      <button className="tr-text" onClick={onUpgrade}>See Pro <ArrowRight size={14}/></button>
    </div>
  </div>;
}

export function TrainingProgress({ history, pro, more, onUpgrade, ...props }) {
  if (!pro) return <RecentProgress history={history} onUpgrade={onUpgrade}/>;
  if (more) return <p role="status">Preparing weekly reports…</p>;
  return <WeeklyReport {...props} history={history}/>;
}
