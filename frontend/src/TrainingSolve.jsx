import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight } from 'lucide-react';
import { PickerDialog, RangePicker } from './Pickers.jsx';
import { trainingRanges, trainingResult, trainingSolve } from './trainingSolve.js';
import { cardsToKey } from './solverEngine.js';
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

function Assumptions({ ranges, edit, result, modeled, canOpen, personal }) {
  const targets = Object.entries(result?.locks || {}).filter(([, lock]) => lock)
    .map(([key, lock]) => key + ' ' + Math.round(lock.achieved * 100) + '%');
  return <details>
    <summary>Ranges and assumptions</summary>
    <p>{personal
      ? 'The starting ranges are examples. The solver ignores recorded opponent cards.'
      : 'The opponent starts with the exercise range. Your range starts with pairs, broadways and suited hands.'}</p>
    <p>Each unblocked combination has equal weight at this decision. Your hand stays in your range when you edit it.</p>
    <button type="button" className="link-btn" onClick={() => edit('hero')}>Edit your range · {ranges.hero.length} hand types</button>
    <p>EV is measured from here in big blinds, before rake. The solver compares the sizes shown and assumes your best continuation.</p>
    {!modeled && <p>The opponent follows the solver’s equilibrium strategy. Exercise guidelines can give a different answer.</p>}
    {modeled && targets.length > 0 && <p>Opponent profile applied to their first reply ({targets.join(', ')}). Later play follows the equilibrium model.</p>}
    {modeled && result && !targets.length && <p>The opponent has no further decision, so their profile has no effect.</p>}
    {canOpen && <p>The full solver starts at the beginning of the river with these ranges. Its results may differ.</p>}
  </details>;
}

export default function TrainingSolve({ drill, answer, onResult, onSolver, initialRanges }) {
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
    {editing && createPortal(<div className="picker-overlay" onClick={e => { if (e.target === e.currentTarget) close(); }}>
      <PickerDialog label={label} onClose={close}>
        <div className="picker-head"><div className="picker-title">{label}</div></div>
        <RangePicker initial={ranges[editing]} onCancel={close} onSave={saveRange}/>
      </PickerDialog>
    </div>, document.body)}
  </section>;
}
