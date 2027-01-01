import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Bookmark, Check, ChevronLeft, CircleHelp, Clock3, Flag, RotateCcw } from 'lucide-react';
import { PlayingCard, SUIT_GLYPH } from './Cards.jsx';
import { answerLabel, modeName, titleCase } from './training.js';
import { focusHeading } from './hooks.js';
import { grade } from './trainingDrills.js';
import TrainingSolve from './TrainingSolve.jsx';

const fmt = n => Number(n.toFixed(2));
const suits = cards => cards.map(c => c.v + SUIT_GLYPH[c.s]).join(' ');

function Cards({ cards, label }) {
  return <div className="tr-cards" role="img" aria-label={label + ' ' + (cards?.length ? suits(cards) : 'hidden')}>
    {cards?.length
      ? cards.map(c => <PlayingCard key={c.v + c.s} card={c} size="preview"/>)
      : <><i/><i/></>}
  </div>;
}

// Always seat the trainee at the bottom and keep opponents clockwise.
export function TrainingTable({ drill, preview = false }) {
  const { seats, hero, board, street, pot } = drill;
  const dealt = seats.flatMap((seat, i) => seat.sittingOut ? [] : [i]);
  const full = dealt.length >= 8;
  return <div className={'tr-table' + (preview ? ' tr-preview' : '') + (full ? ' tr-full' : '')} aria-label="Poker table">
    <div className="tr-felt"/>
    <div className="tr-board">
      <span>Pot <strong>{fmt(pot)} bb</strong></span>
      {board.length > 0 && <Cards cards={board} label="Board"/>}
      <small>{titleCase(street)}</small>
    </div>
    {dealt.map((i, order) => {
      const seat = seats[i];
      const angle = (order - dealt.indexOf(hero)) * 2 * Math.PI / dealt.length;
      const x = 50 - Math.sin(angle) * 40, y = 50 + Math.cos(angle) * (full ? 37 : 35);
      const name = i === hero ? 'You' : seat.name && seat.name !== seat.pos ? seat.name : '';
      return <div key={i} style={{ left: x + '%', top: y + '%' }}
        className={'tr-seat' + (i === hero ? ' tr-hero' : '') + (seat.folded ? ' tr-out' : '')}>
        <div className="tr-seat-name"><b>{seat.pos}</b>{name && <span>{name}</span>}</div>
        {seat.folded ? <span className="tr-folded">Folded</span> : <>
          <Cards cards={seat.cards} label={i === hero ? 'Your cards' : seat.pos + ' cards'}/>
          <strong>{seat.stack ? fmt(seat.stack) + ' bb' : 'All-in'}</strong>
        </>}
        {seat.bet > 0 && !seat.folded && <span className="tr-chips" style={{
          left: (50 + 82 * Math.sin(angle)) + '%', top: (50 - 74 * Math.cos(angle)) + '%',
        }}><i/>{fmt(seat.bet)}</span>}
      </div>;
    })}
  </div>;
}

function BetControl({ sizing, size, setSize }) {
  const { min, max, step = .01 } = sizing;
  return <div className="tr-bet">
    <label>{sizing.action === 'raise' ? 'Raise to' : 'Bet'}
      <span><input type="number" min={min} max={max} step="any" value={size} inputMode="decimal"
        aria-label="Bet size in big blinds" onChange={e => setSize(e.target.value)}/> bb</span>
    </label>
    <input type="range" min={min} max={max} step="any" value={size || min}
      aria-label="Adjust bet size" onChange={e => {
        const ticks = Math.round((+e.target.value - min) / step);
        setSize(Math.min(max, +(min + ticks * step).toPrecision(12)));
      }}/>
    <div className="tr-between">
      <button type="button" onClick={() => setSize(min)}>Min {fmt(min)}</button>
      <button type="button" onClick={() => setSize(max)}>Max {fmt(max)}</button>
    </div>
  </div>;
}

function Percent({ value, setValue }) {
  return <div className="tr-percent">
    <label><input aria-label="Answer in percent" placeholder="0–100" required type="number" step="any" min="0" max="100"
      inputMode="decimal" value={value} onChange={e => setValue(e.target.value)}/> %</label>
    <input type="range" min="0" max="100" step="any" aria-label="Adjust percentage" value={value || 0}
      onChange={e => setValue(String(Math.round(+e.target.value * 10) / 10))}/>
  </div>;
}

function Deadline({ seconds, since, expire }) {
  const [now, setNow] = useState(Date.now);
  const left = Math.max(0, seconds - Math.floor((now - since) / 1000));
  useEffect(() => {
    if (!left) { expire(); return; }
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [left, expire]);
  return <span className={'tr-time' + (left <= 5 ? ' urgent' : '')} role="timer"><Clock3 size={15}/>{left}s</span>;
}

function Question({ drill, since, seconds, submit, retry }) {
  const [value, setValue] = useState(drill.kind === 'range' ? [] : '');
  // In a sizing exercise the size is the question, so do not suggest one.
  const [size, setSize] = useState(drill.mode === 'sizing' ? '' : drill.sizing?.suggested ?? '');
  const [unsure, setUnsure] = useState(false);
  const [bookmark, setBookmark] = useState(false);
  const sent = useRef(false);
  const multiple = drill.kind === 'range';
  const percent = drill.kind === 'percent';
  const sizing = drill.sizing?.action === value ? drill.sizing : null;
  const numeric = drill.chipsPerBb ? Math.round(+size * drill.chipsPerBb) / drill.chipsPerBb : Number(size);
  const increment = sizing?.step || .01;
  const ticks = sizing && (numeric - sizing.min) / increment;
  const badSize = sizing && (!size || +size < sizing.min || +size > sizing.max || numeric < sizing.min || numeric > sizing.max ||
    (numeric !== sizing.max && Math.abs(ticks - Math.round(ticks)) > 1e-6));
  const ready = !badSize && (multiple ? value.length > 0 :
    value !== '' && (!percent || (+value >= 0 && +value <= 100)));
  function choose(next) {
    if (!multiple) setValue(next);
    else setValue(old => old.includes(next) ? old.filter(x => x !== next) : [...old, next]);
  }
  function send() {
    if (sent.current) return;
    const elapsed = Math.max(0, Date.now() - since);
    const timeout = !!seconds && elapsed >= seconds * 1000;
    if (!ready && !timeout) return;
    sent.current = true;
    const answer = timeout ? null : { value: percent ? +value : value, ...(sizing && { size: numeric }) };
    const result = grade(drill, answer);
    if (timeout) {
      result.verdict = 'Time expired';
      result.correct = null;
      result.detail += ' Marked for untimed review.';
    }
    submit({ drill, grade: result, answer, timeout, ms: Math.min(elapsed, seconds ? seconds * 1000 : 86400000), unsure, bookmark });
  }

  return <form className="tr-question" onSubmit={e => { e.preventDefault(); send(); }}>
    <div className="tr-between">
      <span className="tr-kicker">{retry ? 'Retry' : modeName(drill.mode)}</span>
      {!!seconds && <Deadline seconds={seconds} since={since} expire={send}/>}
    </div>
    <h2 tabIndex={-1}>{drill.prompt}</h2>
    {drill.call > 0 && <p className="tr-amount">To call <b>{fmt(drill.call)} bb</b></p>}
    {drill.eligiblePot < drill.pot && <small>Only {fmt(drill.eligiblePot)} bb of the current pot is available to win.</small>}
    {percent ? <Percent value={value} setValue={setValue}/> :
      <div className={'tr-options tr-' + drill.kind} role="group" aria-label={multiple ? 'Choose all that apply' : 'Your decision'}>
        {drill.options.map(opt => <button key={opt.value} type="button"
          aria-pressed={multiple ? value.includes(opt.value) : value === opt.value} onClick={() => choose(opt.value)}>
          {opt.label}
        </button>)}
      </div>}
    {sizing && <BetControl sizing={sizing} size={size} setSize={setSize}/>}
    {sizing && !badSize && Math.abs(numeric - size) > 1e-8 &&
      <small>Rounded to whole chips · {+numeric.toFixed(3)} bb</small>}
    {badSize && <p className={size === '' ? 'tr-fine' : 'tr-error'} role={size === '' ? undefined : 'alert'}>Choose {fmt(sizing.min)} to {fmt(sizing.max)} bb in {drill.chipsPerBb ? 'whole chips' : fmt(increment) + ' bb increments'}.</p>}
    {!retry && <div className="tr-toggles">
      <button type="button" aria-pressed={unsure} onClick={() => setUnsure(!unsure)}><CircleHelp size={16}/>Unsure</button>
      <button type="button" aria-pressed={bookmark} onClick={() => setBookmark(!bookmark)}><Bookmark size={15} fill={bookmark ? 'currentColor' : 'none'}/>Bookmark</button>
    </div>}
    <button className="btn btn-primary tr-wide" disabled={!ready}>Submit answer <ArrowRight size={15}/></button>
  </form>;
}

function Feedback({ record, pro, onSolver, onResult, onBookmark, onRetry, onNext, nextLabel, trial }) {
  const { drill, grade: result, answer } = record;
  const solve = pro && drill.mode !== 'sizing' && drill.street === 'river' && drill.kind === 'action' && !!answer;
  return <div className="tr-feedback">
    <div className="tr-between">
      <span className="tr-kicker">{trial ? 'Retry · first answer counts' :
        result.category === 'math' ? 'Calculation' : result.category === 'strategy' ? 'Strategy guidance' : 'Hand review'}</span>
      {!trial && <button className="tr-icon" onClick={onBookmark} aria-pressed={record.bookmark} aria-label="Bookmark">
        <Bookmark size={17} fill={record.bookmark ? 'currentColor' : 'none'}/>
      </button>}
    </div>
    <h2 tabIndex={-1} className={result.correct === false ? 'tr-error' : result.correct ? 'tr-success' : ''}>{result.verdict}</h2>
    <dl className="tr-answer">
      <div><dt>Your answer</dt><dd>{answerLabel(drill, answer)}</dd></div>
      {result.target && <div><dt>{drill.mode === 'personal' ? 'As played' : result.category === 'strategy' ? 'Baseline' : 'Answer'}</dt><dd>{result.target}</dd></div>}
    </dl>
    <p>{result.detail}</p>
    {solve && <TrainingSolve key={trial ? 'trial' : record.entry.key} drill={drill} answer={answer} matched={result.matched}
      initialRanges={record.ranges} onResult={onResult} onSolver={onSolver}/>}
    <div className="tr-row">
      <button className="btn btn-ghost" onClick={onRetry}><RotateCcw size={14}/>Retry</button>
      <button className="btn btn-primary" onClick={onNext}>{nextLabel}<ArrowRight size={15}/></button>
    </div>
  </div>;
}

export default function TrainingExercise({ run, record, drill, pro, onSolver, submit, setRecord, next, finish, stepBack, quit }) {
  const [ending, setEnding] = useState(false);
  const [trial, setTrial] = useState(null);
  const retry = trial === 'retry';
  const feedback = run.phase === 'feedback';
  const decision = useRef(null);
  useEffect(() => {
    // Keep the table in view when it fits and reveal the answer on short screens.
    if (feedback && (!run.deferred || trial)) {
      decision.current?.scrollIntoView?.({ block: 'nearest' });
    }
    // The pressed button is gone. Continue at the new question or verdict.
    focusHeading(decision.current.querySelector('h2'));
  }, [feedback, run.deferred, trial]);
  const last = run.index + 1 === run.entries.length;
  const total = run.entries.length;
  const shown = trial && !retry ? trial : record;
  return <>
    <div className="tr-play-head">
      <button className="tr-back" onClick={() => setEnding(!ending)}><ChevronLeft size={17}/>End session</button>
      <div className="tr-progress">
        <div><b>{feedback && run.deferred ? 'Review' : modeName(run.mode)}</b><span>{run.index + 1} / {total}</span></div>
        <progress value={run.index + 1} max={total}/>
      </div>
    </div>
    {ending && <div className="tr-notice" role="alert">
      <span>{run.records.length ? 'Finish with your answers so far?' : 'Leave this session?'}
        {!pro && run.mode !== 'personal' ? ' Started exercises count toward today’s limit.' : ''}</span>
      <div className="tr-row"><button className="btn" onClick={() => setEnding(false)}>Continue</button>
      <button className="btn btn-primary" onClick={run.records.length ? finish : quit}>
        {run.records.length ? 'Finish now' : 'Leave session'}</button></div>
    </div>}
    <div className="tr-play">
      <div>
        <TrainingTable drill={drill}/>
        {drill.history.length > 0 && <section className="tr-line" aria-label="Prior action">
          <h3>Action so far</h3>
          <ol>{drill.history.map((line, i) => <li key={i}>{line}</li>)}</ol>
        </section>}
      </div>
      <section ref={decision} className="tr-panel tr-decision" aria-label="Training decision">
        {!feedback || retry
          ? <Question key={retry ? 'retry' : 'first'} drill={drill} since={run.since} seconds={retry ? 0 : run.seconds}
              submit={retry ? setTrial : submit} retry={retry}/>
          : <Feedback record={shown} pro={pro} onSolver={onSolver} onResult={(result, ranges) => {
              if (!trial && (ranges || record.loss !== (result?.loss ?? null))) {
                setRecord({ loss: result?.loss ?? null, ...(ranges && { ranges }) });
              }
            }} onBookmark={() => setRecord({ bookmark: !record.bookmark })}
            onRetry={() => setTrial('retry')} onNext={last ? finish : next}
            nextLabel={last ? 'View report' : feedback && run.deferred ? 'Next answer' : 'Next hand'} trial={!!trial}/>}
        {feedback && run.deferred && run.index > 0 &&
          <button className="tr-back" onClick={stepBack}><ChevronLeft size={14}/>Previous answer</button>}
        {!feedback && <small>{run.deferred ? 'Answers are reviewed at the end.' : 'Feedback after each answer.'}</small>}
        {trial && <button className="tr-back" onClick={() => setTrial(null)}>Back to first answer</button>}
        {feedback && !trial && record.unsure && <small><Flag size={13}/> Marked unsure</small>}
        {feedback && !trial && record.bookmark && <small><Check size={14}/> Bookmarked for your mistake bank</small>}
      </section>
    </div>
  </>;
}
