import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { apiCall, jsonBody } from './api.js';
import { allowed, combinedBank, countLabel, finishPayload, recordAnswer, FREE_BANK, FREE_DAILY, FREE_HISTORY } from './training.js';
import { exercise, loadExercise, makeSet } from './trainingDrills.js';
import { Practice, PersonalSetup } from './TrainingSetup.jsx';
import TrainingExercise from './TrainingExercise.jsx';
import { estimateMissing } from './TrainingSolve.jsx';
import { Bank, History, Recent, Report } from './TrainingReport.jsx';
import { TrainingProgress } from './TrainingProgress.jsx';
import { DailyPractice, usePracticeFocus } from './DailyPractice.jsx';
import { dailyEntries } from './dailyPractice.js';
import { keepPractice } from './navigation.js';
import './training.css';

const post = (body, signal) => apiCall('/api/training', { method: 'POST', signal, ...jsonBody(body) });
const tabs = { practice: 'Practice', bank: 'Mistake bank', history: 'History', progress: 'Progress' };
const uuid = () => crypto.randomUUID();

function useTrainingData(isPro) {
  const [data, setData] = useState(null);
  const [loadError, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const active = useRef(null);
  const seen = useRef(new Set());
  const load = useCallback(async (cursor = null) => {
    if (!cursor) seen.current.clear();
    active.current?.abort();
    const ac = new AbortController();
    active.current = ac;
    setLoading(true);
    setError('');
    const result = await apiCall('/api/training' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''), { signal: ac.signal, retryLimit: 2 });
    if (ac.signal.aborted) return;
    setLoading(false);
    if (!result.ok || !Array.isArray(result.history) || !Array.isArray(result.bank)) {
      setError(result.error || 'Could not read your training sessions.');
      return;
    }
    if (cursor) seen.current.add(cursor);
    if (result.nextCursor && seen.current.has(result.nextCursor)) {
      setError('Could not load the rest of your history.');
      return;
    }
    // The allowance renews on the server's clock. An older API does not send the time left.
    result.resetAt = Date.now() + (result.resetIn ?? 86400000 - Date.now() % 86400000);
    setData(prev => cursor && prev ? {
      ...result, months: prev.months, history: [...prev.history, ...result.history],
      bank: combinedBank(prev.bank, result.bank),
    } : result);
  }, []);
  useEffect(() => {
    load();
    return () => active.current?.abort();
  }, [load, isPro]);
  useEffect(() => {
    if (data?.plan !== 'free') return;
    // One long timer can stall while a laptop sleeps.
    const timer = setInterval(() => { if (Date.now() >= data.resetAt) load(); }, 30000);
    return () => clearInterval(timer);
  }, [data, load]);
  return { data, load, setData, loading, loadError };
}

function Play({ run, changeRun, finish, quit, pro, onSolver }) {
  const record = run.records[run.index];
  const entry = run.entries[run.index];
  const drill = useMemo(() => record?.drill || exercise(entry), [entry, record?.drill]);
  const setRecord = fields => changeRun(old => ({
    ...old, records: old.records.map((r, i) => i === run.index ? { ...r, ...fields } : r),
  }));
  return <TrainingExercise key={run.index + run.phase} run={run} record={record} drill={drill}
    pro={pro} onSolver={onSolver} quit={quit} setRecord={setRecord} finish={finish}
    submit={value => changeRun(old => recordAnswer(old, { ...value, entry }))}
    next={() => changeRun(old => ({ ...old, index: old.index + 1, phase: old.deferred ? 'feedback' : 'question', since: Date.now() }))}
    stepBack={() => changeRun(old => ({ ...old, index: old.index - 1 }))}/>;
}

export default function TrainingView({ header, account, isPro, refreshPlan, temporary, workspace, update, navigate, onSolver, onImport, savedImports }) {
  const { data, load, setData, loading, loadError } = useTrainingData(isPro);
  const { page = 'practice', run, starting, report, mode = 'preflop', source, focus, localBank = [] } = workspace;
  const [error, setError] = useState(null);
  const [activity, setActivity] = useState('');
  const active = useRef(null);
  const resumed = useRef(false);
  // The server's answer is newer than the plan this tab remembers.
  const pro = data?.plan === 'pro';
  const outdated = !!data && pro !== isPro;
  useEffect(() => { if (outdated) refreshPlan(); }, [outdated, refreshPlan]);
  const recommendation = usePracticeFocus(account, pro,
    !!data && page === 'practice' && !focus && (pro || data.remaining > 0), savedImports);
  useEffect(() => {
    if (page === 'progress' && pro && data.nextCursor && !loading && !loadError) load(data.nextCursor);
  }, [page, pro, data, loading, loadError, load]);
  const saved = data?.bank || [];
  const history = pro ? data.history : data?.history.slice(0, FREE_HISTORY);
  const bank = combinedBank(pro ? saved : saved.slice(0, Math.max(0, FREE_BANK - localBank.length)),
    pro ? localBank : localBank.slice(0, FREE_BANK));
  // Later pages on Pro. On Free, spots from Pro beyond the 25 shown.
  const unloaded = Math.max(0, (data?.saved ?? 0) - saved.length);
  const upgrade = () => navigate('plans');
  const patch = values => update(old => ({ ...old, ...values }));
  const show = values => { keepPractice(null); patch(values); };
  const changeRun = change => update(prev => prev.run?.id === run.id ? { ...prev, run: change(prev.run) } : prev);
  useEffect(() => () => active.current?.abort(), []);
  // Runs only after the page was drawn. A set that can't be drawn is not
  // stored again and is gone after the next reload.
  useEffect(() => {
    if (data && !run?.restored) keepPractice(account, workspace);
  }, [data, run, account, workspace]);
  useEffect(() => {
    document.documentElement.scrollTop = 0;
  }, [page, run?.index]);

  function go(page, chosen = mode) {
    if (active.current) return;
    setError(null);
    patch({ page, mode: chosen, run: null, report: null, source: null, focus: null });
  }
  function begin(message) {
    const ac = new AbortController();
    active.current = ac;
    setActivity(message);
    setError(null);
    return ac.signal;
  }
  function end(signal) {
    if (signal.aborted) return;
    active.current = null;
    setActivity('');
  }

  async function start(options, id) {
    if (active.current) return;
    const signal = begin('Preparing hands…');
    try {
      const { mode, count = options.plan?.count ?? options.entries.length, config, seconds, deferred, custom } = options;
      // The server may have counted a start whose answer was lost. Its ID is not charged again.
      id ??= starting?.mode === mode && starting.count === count && starting.custom === custom ? starting.id : uuid();
      let entries = options.plan ? dailyEntries(options.plan, pro, id) : options.entries || makeSet(mode, config, count, id);
      // Validate the set before reserving daily exercises. A deleted replay
      // or a hand with missing action data must never cost a training slot.
      if (options.entries || options.plan) {
        const valid = [];
        const onWait = seconds => setActivity('Too many requests. Continuing in ' + countLabel(seconds, 'second') + '…');
        for (let i = 0; i < entries.length; i += 4) {
          const batch = entries.slice(i, i + 4);
          const drills = await Promise.all(batch.map(item => loadExercise(item, signal, onWait)));
          if (signal.aborted) return;
          setActivity('Preparing hands…');
          drills.forEach((drill, j) => { if (drill) valid.push({ ...batch[j], drill }); });
        }
        entries = valid;
      }
      if (!entries.length) {
        load();
        throw new Error('These decisions couldn’t be reconstructed. Choose another session.');
      }
      patch({ starting: { id, mode, count, entries, seconds, deferred, custom } });
      const result = await post({ op: 'start', id, mode, count: entries.length, custom }, signal);
      if (signal.aborted) return;
      // Without a code the answer was lost and the set may be counted.
      if (result.ok || result.code) show({ starting: null });
      if (!result.ok) {
        if (result.code === 'daily_limit' || result.code === 'pro_required') load();
        throw new Error(result.error);
      }
      setData(prev => ({ ...prev, remaining: result.remaining, plan: result.plan }));
      patch({ page: 'play', report: null, source: null, focus: null,
        run: { id, mode, entries, seconds, deferred, index: 0, phase: 'question', records: [], since: Date.now() } });
    } catch (e) {
      if (!signal.aborted) setError({ message: e.message, retry: () => start(options, id) });
    } finally { end(signal); }
  }

  // Continue what a reload or another page interrupted, a start only once per
  // visit and not over practice that was chosen elsewhere since.
  useEffect(() => {
    if (data && run?.restored) show({ run: { ...run, restored: false, since: Date.now() } });
    if (!data || !starting || run || resumed.current) return;
    resumed.current = true;
    if (!focus && !source) start(starting, starting.id);
  });

  async function finish(withoutLinks = false, records = run.records) {
    if (active.current) return;
    const signal = begin('Saving report…');
    changeRun(old => ({ ...old, sent: true }));
    if (pro) records = await estimateMissing(records, signal);
    if (signal.aborted) return;
    changeRun(old => ({ ...old, records }));
    const { body, local } = finishPayload({ ...run, records }, bank, Date.now(), pro);
    if (withoutLinks) body.changes = body.changes.filter(change => !change.item.ref.handId);
    const result = await post(body, signal);
    if (signal.aborted) return;
    end(signal);
    if (!result.ok) {
      const missing = result.code === 'hand_unavailable';
      setError({ message: result.error, finishing: true,
        label: missing ? 'Save report without hand links' : 'Try again',
        retry: () => finish(missing || withoutLinks, records) });
      return;
    }
    const items = combinedBank(localBank, local);
    patch({ page: 'report', run: null, source: null, localBank: pro ? items : items.slice(0, FREE_BANK),
      report: { records, summary: body.summary, skipped: result.skipped } });
    load();
  }

  // After leaving while the report was being saved, show it on return. The
  // server keeps the first one, so more answers would be lost.
  useEffect(() => { if (data && run?.sent && !error) finish(); });

  async function remove(item) {
    if (active.current) return;
    if (item.local) {
      patch({ localBank: localBank.filter(x => x.key !== item.key) });
      return;
    }
    const signal = begin('Updating mistake bank…');
    const result = await post({ op: 'remove', key: item.key }, signal);
    if (signal.aborted) return;
    end(signal);
    if (!result.ok) throw new Error(result.error || 'Could not remove this spot.');
    load();
  }

  const busy = !!activity || loading;
  const back = () => go('practice');
  const personal = () => go('personal');
  const remaining = data?.remaining ?? FREE_DAILY;
  const play = run && page === 'play';
  const finishing = play && (activity || error?.finishing || run.sent);
  return <>
    {header}
    <main className="training site-width">
      {!play && page !== 'report' && <div className="tr-heading">
        <h1>Training</h1>
        <nav aria-label="Training sections">
          {Object.entries(tabs).map(([id, title]) => <button key={id} disabled={!!activity}
            aria-current={(page === 'personal' ? 'practice' : page) === id ? 'page' : undefined}
            onClick={() => go(id)}>{title}{id === 'bank' && bank.length > 0 && <span>{(bank.length + unloaded).toLocaleString('en-US')}</span>}</button>)}
        </nav>
        {data && !pro && <span>{remaining} of {FREE_DAILY} left today</span>}
      </div>}
      {loadError && <div className="tr-notice" role="alert">{loadError}
        <button className="tr-text" onClick={() => load()}>Reload</button></div>}
      {error && <div className="tr-notice" role="alert">{error.message}
        <button className="tr-text" onClick={error.retry}>{error.label || 'Try again'}</button>
        {error.finishing && <button className="tr-text" onClick={back}>Leave without saving</button>}</div>}
      {activity && <p role="status">{activity}</p>}
      {!data && loading && <p role="status">Loading training…</p>}
      {data && !play && <>
        {page === 'practice' && <>
          <DailyPractice {...{ account, focus, recommendation, pro, remaining, bank, busy, start, navigate }}
            history={history} clear={() => patch({ focus: null })}/>
          <Practice mode={mode} choose={mode => patch({ mode })} start={start} account={account}
            pro={pro} remaining={remaining} personal={personal} upgrade={upgrade} busy={busy}/>
          <Recent history={history} open={() => go('history')}/>
        </>}
        {page === 'personal' && <>
          <button className="tr-back" onClick={back}><ArrowLeft size={15}/>All exercises</button>
          <PersonalSetup key={temporary?.session.id || 'library'} source={source} temporary={temporary}
            pro={pro} start={start} busy={busy} onImport={onImport} navigate={navigate}/>
        </>}
        {page === 'bank' && <Bank bank={bank} unloaded={unloaded} pro={pro} remaining={remaining} busy={busy} start={start}
          remove={remove} upgrade={upgrade} home={back}/>}
        {page === 'history' && <History history={history} months={data.months} pro={pro} more={pro && !!data.nextCursor} home={back} upgrade={upgrade}/>}
        {page === 'progress' && !loadError && <TrainingProgress account={account} history={history} months={data.months} bank={bank}
          pro={pro} onUpgrade={upgrade} onPractice={chosen => go('practice', chosen || mode)}
          onBank={() => go('bank')} more={!!data.nextCursor}/>}
        {['history', 'bank'].includes(page) && pro && data.nextCursor &&
          <button className="btn tr-load" disabled={busy} onClick={() => load(data.nextCursor)}>Load more</button>}
        {page === 'report' && report && <Report {...report} pro={pro} home={back} mistakes={() => go('bank')}
          due={bank.some(item => allowed(item, pro) && item.due <= new Date().toISOString())}
          next={() => report.summary.mode === 'personal' ? personal() : go('practice', ['daily', 'mistakes'].includes(report.summary.mode) ? mode : report.summary.mode)}/>}
      </>}
      {play && data && !finishing && !run.restored && <Play run={run} pro={pro} onSolver={onSolver} changeRun={changeRun}
        finish={() => finish()} quit={back}/>}
    </main>
  </>;
}
