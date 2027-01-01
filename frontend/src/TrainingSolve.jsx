import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight } from 'lucide-react';
import { PickerDialog, RangePicker } from './Pickers.jsx';
import { Backdrop } from './Backdrop.jsx';
import { trainingRanges, trainingResult, trainingSolve } from './trainingSolve.js';
import { cardsToKey } from './solverEngine.js';
import { EV_THRESHOLD, foldedBluffCatcher } from './training.js';
import './trainingSolve.css';

function bb(value) {
  return (value <= -.005 ? '−' : '') + Math.abs(value).toFixed(2) + ' bb';
}

function useSolve(job, onResult) {
  const [output, setOutput] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const callback = useRef(onResult);
  useEffect(() => { callback.current = onResult; }, [onResult]);
  useEffect(() => {
    if (!job) return;
    let active = true, worker;
    function finish(result, error) {
      if (!active) return;
      active = false;
      worker?.terminate();
      setOutput({ job, result, error });
      callback.current?.(result);
    }
    const fail = () => finish(null, 'The solver could not finish.');
    try {
      worker = new Worker(new URL('./solverWorker.js', import.meta.url), { type: 'module' });
      worker.onerror = fail;
      worker.onmessage = ({ data }) => {
        if (data.type === 'progress') return;
        if (data.type !== 'done') { fail(); return; }
        const result = trainingResult(data.result, job.opts.exploit);
        finish(result, result ? null : 'No reliable EV comparison for these ranges.');
      };
      worker.postMessage(job);
    } catch { fail(); }
    return () => { if (active) worker?.terminate(); active = false; };
  }, [job, attempt]);
  return {
    ...(output?.job === job && output),
    retry() { setOutput(null); setAttempt(n => n + 1); },
  };
}

// Estimate river answers whose feedback was never open long enough. Stop after
// ten seconds so that a long set can still be saved on a slow phone.
export function estimateMissing(records, signal) {
  const jobs = records.map(r => r.loss == null ? trainingSolve(r.drill, r.answer, r.ranges).job : null);
  const todo = jobs.flatMap((job, i) => job ? [i] : []);
  if (!todo.length) return records;
  return new Promise(resolve => {
    const next = records.slice(), workers = [];
    let left = todo.length;
    const stop = () => { clearTimeout(timer); workers.forEach(w => w.terminate()); resolve(next); };
    const timer = setTimeout(stop, 10000);
    signal.addEventListener('abort', stop);
    const send = worker => {
      const i = todo.shift();
      if (i == null) return;
      worker.onmessage = ({ data }) => {
        if (data.type === 'progress') return;
        next[i] = { ...next[i], loss: trainingResult(data.result, jobs[i].opts.exploit)?.loss ?? null };
        if (--left) send(worker);
        else stop();
      };
      worker.postMessage(jobs[i]);
    };
    try {
      // One solve can take a second on a phone, so share a long set among workers.
      while (todo.length && workers.length < Math.min(navigator.hardwareConcurrency || 2, 4)) {
        const worker = new Worker(new URL('./solverWorker.js', import.meta.url), { type: 'module' });
        worker.onerror = stop;
        workers.push(worker);
        send(worker);
      }
    } catch { stop(); }
  });
}

function Assumptions({ ranges, edit, result, modeled, canOpen, personal }) {
  const targets = Object.entries(result?.locks || {}).filter(([, lock]) => lock)
    .map(([key, lock]) => key + ' ' + Math.round(lock.achieved * 100) + '%');
  return <details>
    <summary>Ranges and assumptions</summary>
    <p>{personal
      ? 'The starting ranges are examples and do not depend on the bet size. Against a large bet, remove hands the opponent would rarely bet. The solver ignores recorded opponent cards.'
      : 'The opponent starts with the exercise range. Your range starts with pairs, broadways and suited hands.'}</p>
    <p>Each unblocked combination has equal weight at this decision. Your hand stays in your range when you edit it.</p>
    <button type="button" className="link-btn" onClick={() => edit('hero')}>Edit your range · {ranges.hero.length} hand types</button>
    <p>EV is measured from here in big blinds, before rake. The solver compares the sizes shown and assumes your best continuation.</p>
    {!modeled && <p>The opponent follows the solver’s equilibrium strategy. Exercise guidelines can give a different answer.</p>}
    {modeled && targets.length > 0 && <p>Opponent profile applied to their first reply ({targets.join(', ')}). Bigger bets usually get more folds. Later play follows the equilibrium model.</p>}
    {modeled && result && !targets.length && <p>The opponent has no further decision, so their profile has no effect.</p>}
    {canOpen && <p>The full solver starts at the beginning of the river with these ranges. Its results may differ.</p>}
  </details>;
}

export default function TrainingSolve({ drill, answer, matched, onResult, onSolver, initialRanges }) {
  const [editing, setEditing] = useState(null);
  const [ranges, setRanges] = useState(() => initialRanges || trainingRanges(drill));
  const { job, note, draft, editable } = useMemo(() => trainingSolve(drill, answer, ranges), [drill, answer, ranges]);
  const { result, error, retry } = useSolve(job, onResult);
  const close = () => setEditing(null);
  function saveRange(keys) {
    if (editing === 'hero') keys = [...new Set([...keys, cardsToKey(...drill.seats[drill.hero].cards)])];
    const next = { ...ranges, [editing]: keys };
    setRanges(next);
    onResult?.(null, next);
    close();
  }
  const label = editing === 'hero' ? 'Your range' : 'Opponent range';
  return <section className="tr-solve" aria-label="River EV">
    <div className="tr-solve-line">
      <strong>Estimated river EV</strong>
      {result && <b>{result.loss < .01 ? 'Within 0.01 bb of best' : bb(result.loss) + ' below best'}</b>}
    </div>
    {note && <p role="status">{note}</p>}
    {job && !error && !result && <p role="status">Solving river…</p>}
    {error && <p role="alert">{error} <button type="button" className="link-btn" onClick={retry}>Retry solve</button></p>}
    {result && <div aria-live="polite">
      {result.values.map((a, i) => <div className="tr-solve-line" key={i}>
        <span>{a.label}{a.played && <strong> · You</strong>}</span>
        <span>{bb(a.ev)}</span>
      </div>)}
      {matched && result.loss >= EV_THRESHOLD &&
        <p>This estimate disagrees with the baseline. Your answer matches the baseline, so the gap isn’t counted.</p>}
      {result.loss >= EV_THRESHOLD && foldedBluffCatcher({ drill, answer, loss: result.loss }) &&
        <p>Against a bet this large, calling with this hand relies on bluffs, so a fold isn’t counted as a mistake.</p>}
    </div>}
    {editable && <>
      <div className="tr-solve-line">
        <button type="button" className="link-btn" onClick={() => setEditing('villain')}>Edit opponent range</button>
        {draft && onSolver && <button type="button" className="link-btn" onClick={() => onSolver(draft)}>
          Open river setup <ArrowUpRight size={13} aria-hidden="true"/>
        </button>}
      </div>
      <Assumptions ranges={ranges} edit={setEditing} result={result} modeled={!!job?.opts.exploit}
        canOpen={draft && onSolver} personal={drill.mode === 'personal'}/>
    </>}
    {editing && createPortal(<Backdrop onClose={close}>
      <PickerDialog label={label} onClose={close}>
        <div className="picker-head"><div className="picker-title">{label}</div></div>
        <RangePicker initial={ranges[editing]} onCancel={close} onSave={saveRange}/>
      </PickerDialog>
    </Backdrop>, document.body)}
  </section>;
}
