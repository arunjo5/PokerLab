// Solver — full-screen view (setup → solving → results). Drives the real CFR
// solve in a Web Worker and streams its progress into the solving screen.
import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import './solver.css';
import { PlayingCard, ThemeIcon } from './Cards.jsx';
import { sideToRangeKeys, liveCombos, fmt } from './solverEngine.js';
import { SetupView } from './SolverSetup.jsx';
import { ResultsView } from './SolverResults.jsx';
import { useLibrary } from './LibraryContext.jsx';
import { SavedSolvesPanel } from './SolverSaved.jsx';
import { ConfirmDialog } from './ConfirmDialog.jsx';
import { opponentModel, PRIOR_WEIGHT } from './sessionStats.js';
import { loadOpponentReads } from './opponentReads.js';
import { useStatsRevision } from './statsHands.js';

const DEFAULT_BOARD = [null, null, null, null, null];
const DEFAULT_SPOT = { pot: 20, stack: 80, betSizes: [{ id: 'b33', pct: 33, on: true }, { id: 'b75', pct: 75, on: true }, { id: 'b125', pct: 125, on: true }], allIn: true };
// villain model: GTO, or the villain's first river decisions locked to custom rates / an opponent's record
export const DEFAULT_EXPLOIT = { mode: 'gto', villain: 'IP', source: { kind: 'custom' }, custom: { bet: 50, fold: 50, raise: 8 } };
// Solve is at the bottom of the page, the error at the top.
const reveal = el => el?.scrollIntoView?.({ block: 'center' });
const NO_OPPONENTS = { key: '', list: [], loading: false, error: null, loaded: false };

export function exploitLabel(exploit) {
  return exploit.source.kind === 'opponent' ? exploit.source.name : 'custom villain';
}

// what the worker gets: fixed rates, or observed counts the engine shrinks toward GTO.
// an opponent's counts are the snapshot taken when they were picked (so a saved
// solve re-solves the same way); the live list only fills in when there is none
export function exploitOpts(exploit, opponents) {
  if (!exploit || exploit.mode !== 'exploit') return null;
  const villain = exploit.villain === 'OOP' ? 0 : 1;
  if (exploit.source.kind === 'custom') {
    const rate = (v) => ({ rate: Math.max(0, Math.min(100, Number(v) || 0)) / 100 });
    const c = exploit.custom || {};
    return { villain, model: { bet: rate(c.bet), fold: rate(c.fold), raise: rate(c.raise) }, priorWeight: PRIOR_WEIGHT };
  }
  const row = exploit.source.obs || (opponents || []).find((o) => o.name === exploit.source.name) || null;
  return { villain, model: opponentModel(row) || {}, priorWeight: PRIOR_WEIGHT };
}

function restrictFor(side) {
  if (side && side.kind === 'hand' && (side.cards || []).filter(Boolean).length === 2) {
    const [a, b] = side.cards;
    return new Set([a.v + a.s + b.v + b.s, b.v + b.s + a.v + a.s]);
  }
  return null;
}

function Header({ onBack, theme, onToggleTheme, userMenu }) {
  return (
    <div className="view-header sv-header">
      <button className="btn btn-ghost view-back sv-back" onClick={onBack}>
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M19 12H5M12 19l-7-7 7-7" /></svg>
        <span className="view-back-label">Back</span>
      </button>
      <span className="sv-header-sep" />
      <div className="brand-mark"><span className="accent">Poker</span>Lab</div>
      <span className="sv-mode-badge">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 3v18h18" /><path d="M7 14l3-4 3 2 4-6" /></svg>
        <span className="view-title">Solver</span>
      </span>
      <div className="view-header-end sv-header-right">
        <button className="icon-btn" onClick={onToggleTheme} aria-label="Toggle theme" title="Toggle theme"><ThemeIcon theme={theme} /></button>
        {userMenu}
      </div>
    </div>
  );
}

function SolvingView({ spot, board, oopSide, ipSide, progress, exploitName, onCancel }) {
  const pct = Math.round((progress.pct || 0) * 100);
  const sizeCount = spot.betSizes.length + (spot.allIn ? 1 : 0);
  return (
    <div className="sv-solving">
      <div className="sv-solving-card">
        <div className="sv-solving-top">
          <div className="sv-solving-cards">{board.map((c, i) => c && <PlayingCard key={i} card={c} size="sm" />)}</div>
          <div className="sv-solving-title">{exploitName ? `Solving exploit vs ${exploitName}` : 'Solving heads-up river'}</div>
          <div className="sv-solving-sub"><span>{liveCombos(oopSide, ipSide, board).length} × {liveCombos(ipSide, oopSide, board).length} combos</span>{' · '}<span>{sizeCount}-size tree</span>{' · '}<span>pot {fmt(spot.pot)} bb</span></div>
        </div>
        <div className="sv-solving-bar-wrap">
          <div className="sv-solving-bar-head">Running CFR iterations<span className="sv-solving-pct">{pct}%</span></div>
          <div className="sv-progress" role="progressbar" aria-label="Running CFR iterations" aria-valuenow={pct}><div className="sv-progress-fill" style={{ width: pct + '%' }} /></div>
        </div>
        <div className="sv-solving-stats">
          <div className="sv-solving-stat"><div className="sv-solving-stat-label">Iterations</div><div className="sv-solving-stat-val">{(progress.iter || 0).toLocaleString()}</div></div>
          <div className="sv-solving-stat"><div className="sv-solving-stat-label">Exploitability</div><div className="sv-solving-stat-val accent">{(progress.exploit ?? 0).toFixed(2)}<span className="sv-stat-unit">% pot</span></div></div>
          <div className="sv-solving-stat"><div className="sv-solving-stat-label">Target iters</div><div className="sv-solving-stat-val">{(progress.total || 256).toLocaleString()}</div></div>
        </div>
        <div className="sv-solving-note">This solve is limited to your <strong>selected bet tree</strong>. Convergence only applies to those bet sizes.</div>
        <button className="btn btn-ghost sv-cancel" onClick={onCancel}>Cancel solve</button>
      </div>
    </div>
  );
}

export function SolverView({ onExit, theme, onToggleTheme, userMenu, header, draftRef }) {
  const [stage, setStage] = useState('setup'); // setup | solving | results
  const [spot, setSpot] = useState(() => draftRef?.current?.spot ?? DEFAULT_SPOT);
  const [board, setBoard] = useState(() => draftRef?.current?.board ?? DEFAULT_BOARD);
  const [oopSide, setOopSide] = useState(() => draftRef?.current?.oopSide ?? { kind: 'unset' });
  const [ipSide, setIpSide] = useState(() => draftRef?.current?.ipSide ?? { kind: 'unset' });
  const [exploit, setExploit] = useState(() => draftRef?.current?.exploit ?? DEFAULT_EXPLOIT);
  const [kept, setKept] = useState(draftRef?.current?.kept); // the last setup loaded or saved
  const [replacing, setReplacing] = useState(null);
  useEffect(() => {
    if (draftRef) draftRef.current = { spot, board, oopSide, ipSide, exploit, kept };
  }, [draftRef, spot, board, oopSide, ipSide, exploit, kept]);
  const [progress, setProgress] = useState({ iter: 0, total: 256, exploit: 0, pct: 0 });
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  const oopKeys = useMemo(() => sideToRangeKeys(oopSide), [oopSide]);
  const ipKeys = useMemo(() => sideToRangeKeys(ipSide), [ipSide]);

  const workerRef = useRef(null);
  const jobRef = useRef(0);
  const [workerVersion, setWorkerVersion] = useState(0);
  function editSpot() {
    if (stage === 'solving') {
      ++jobRef.current;
      setWorkerVersion(version => version + 1);
    }
    setStage('setup');
  }
  useEffect(() => {
    const w = new Worker(new URL('./solverWorker.js', import.meta.url), { type: 'module' });
    workerRef.current = w;
    w.onmessage = (e) => {
      const m = e.data;
      if (m.jobId !== jobRef.current) return;
      if (m.type === 'progress') setProgress({ iter: m.iter, total: m.total, exploit: m.exploit, pct: m.pct });
      else if (m.type === 'done') {
        if (m.result && m.result.empty) { setError('No live combos to solve — check the board and ranges.'); setStage('setup'); }
        else { setResult(m.result); setStage('results'); }
      }
      else if (m.type === 'error') { setError(m.message || 'Solve failed'); setStage('setup'); }
    };
    // The file could not be loaded. The next solve starts a new worker.
    w.onerror = () => {
      w.terminate();
      workerRef.current = null;
      setError('The solver could not load. Check your connection and try again, or reload the page.');
      setStage('setup');
    };
    return () => { w.terminate(); workerRef.current = null; };
  }, [workerVersion]);

  // account library: saved spots reload and re-solve
  const lib = useLibrary();
  const { available: libAvailable, solvesLoaded, refreshSolves, userKey } = lib;
  useEffect(() => { if (libAvailable && !solvesLoaded) refreshSolves(); }, [libAvailable, solvesLoaded, refreshSolves]);
  const [pendingRun, setPendingRun] = useState(false);
  const pro = libAvailable && lib.plan === 'pro';

  // opponents come from the imported hands, fetched once per user the first time exploit mode opens
  const [opponents, setOpponents] = useState(NO_OPPONENTS);
  const revision = useStatsRevision();
  const oppFor = useRef('');
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    const request = userKey + ':' + revision;
    if (exploit.mode !== 'exploit' || !pro || !userKey || oppFor.current === request) return;
    oppFor.current = request;
    setOpponents({ key: userKey, list: [], loading: true, error: null, loaded: false });
    loadOpponentReads(userKey)
      .then((list) => { if (alive.current && oppFor.current === request) setOpponents({ key: userKey, list, loading: false, error: null, loaded: true }); })
      .catch((e) => {
        if (oppFor.current !== request) return;
        oppFor.current = ''; // let a later open retry
        if (alive.current) setOpponents({ key: userKey, list: [], loading: false, error: e.message || 'Could not load your imports', loaded: true });
      });
  }, [exploit.mode, pro, userKey, revision]);

  const exploitOn = pro && exploit.mode === 'exploit';

  const runSolve = useCallback(() => {
    if (!workerRef.current) {
      setWorkerVersion(version => version + 1);
      setPendingRun(true);
      return;
    }
    // The gain compares two strategies, so leftover solver error would show up as gain.
    const iterations = exploitOn ? 1024 : 256;
    setError(null);
    setProgress({ iter: 0, total: iterations, exploit: 0, pct: 0 });
    setResult(null);
    setStage('solving');
    const jobId = ++jobRef.current;
    const ex = exploitOn ? exploitOpts(exploit, opponents.list) : null;
    workerRef.current.postMessage({
      jobId, board, oopKeys, ipKeys, spot,
      opts: { oopRestrict: restrictFor(oopSide), ipRestrict: restrictFor(ipSide), iterations, ...(ex ? { exploit: ex } : {}) },
    });
  }, [board, oopKeys, ipKeys, spot, oopSide, ipSide, exploitOn, exploit, opponents.list]);

  useEffect(() => {
    if (pendingRun && stage === 'setup') { setPendingRun(false); runSolve(); }
  }, [pendingRun, stage, runSolve]);

  const setup = JSON.stringify([spot, board, oopSide, ipSide, exploit]);
  function openSolve(saved) {
    const empty = !board.some(Boolean) && oopSide.kind === 'unset' && ipSide.kind === 'unset';
    if (empty || setup === kept) loadSolve(saved);
    else setReplacing(saved);
  }

  function loadSolve(saved) {
    setReplacing(null);
    const c = saved.config;
    const b = (c.board || []).slice(0, 5);
    while (b.length < 5) b.push(null);
    const sp = JSON.parse(JSON.stringify(c.spot));
    // older saves can hold two sizes with one id
    if (new Set(sp.betSizes.map((s) => s.id)).size < sp.betSizes.length) sp.betSizes.forEach((s, i) => { s.id = 'b' + i; });
    setSpot(sp);
    setBoard(b);
    setOopSide(c.oopSide);
    setIpSide(c.ipSide);
    const ex = { ...DEFAULT_EXPLOIT, ...c.exploit };
    // older saves can ask for more than 100%; the raises were cut to fit
    const model = { ...ex, custom: { ...ex.custom, raise: Math.min(ex.custom.raise, 100 - ex.custom.fold) } };
    setExploit(model);
    setKept(JSON.stringify([sp, b, c.oopSide, c.ipSide, model]));
    setError(null);
    setStage('setup');
    setPendingRun(true);
  }

  async function saveSolve(name) {
    if (!result) return { ok: false, error: 'Nothing to save' };
    const meta = result.meta, ex = result.exploit;
    const saved = await lib.saveSolve(name, { board, oopSide, ipSide, spot, ...(ex ? { exploit } : {}) }, {
      exploit: meta.exploitPctPot, evOOP: meta.evOOP, evIP: meta.evIP, iterations: meta.iterations, sizes: meta.sizeCount,
      oopCombos: result.oopCount, ipCombos: result.ipCount,
      // the server takes a villain name of up to 60 characters
      ...(ex ? { villain: { seat: ex.villain, name: exploitLabel(exploit).slice(0, 60), gain: spot.pot > 0 ? (ex.ev.exploit - ex.ev.gtoVsModel) / spot.pot * 100 : 0 } } : {}),
    });
    if (saved.ok) setKept(setup);
    return saved;
  }

  return (
    <div className="sv-app">
      {header ? (stage === 'setup' ? header : React.cloneElement(header, { onBack: editSpot }))
        : <Header onBack={stage === 'setup' ? onExit : editSpot} theme={theme} onToggleTheme={onToggleTheme} userMenu={userMenu} />}
      <div className="sv-body">
        {error && <div className="sv-error-banner" role="alert" ref={reveal}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9" /><path d="M12 8v4M12 16h.01" /></svg>{error}</div>}
        {stage === 'setup' && (
          <>
            <SetupView spot={spot} setSpot={setSpot} board={board} setBoard={setBoard}
              oopSide={oopSide} setOopSide={setOopSide} ipSide={ipSide} setIpSide={setIpSide}
              onSolve={runSolve}
              exploit={exploit} setExploit={setExploit} pro={pro} signedIn={libAvailable} opponents={opponents} openPlans={lib.openPlans} />
            {lib.available && <SavedSolvesPanel lib={lib} onLoad={openSolve} />}
            {replacing && <ConfirmDialog title="Replace this spot?" action="Open saved solve"
              onCancel={() => setReplacing(null)} onConfirm={() => loadSolve(replacing)}>
              The spot you set up isn’t saved.
            </ConfirmDialog>}
          </>
        )}
        {stage === 'solving' && (
          <SolvingView spot={spot} board={board} oopSide={oopSide} ipSide={ipSide} progress={progress} exploitName={exploitOn ? exploitLabel(exploit) : null} onCancel={editSpot} />
        )}
        {stage === 'results' && result && (
          <ResultsView spot={spot} board={board} oopSide={oopSide} ipSide={ipSide}
            result={result} onResolve={runSolve} onBackToSetup={() => setStage('setup')}
            onSaveSolve={lib.available ? saveSolve : null} openPlans={lib.openPlans}
            exploitName={result.exploit ? exploitLabel(exploit) : null}
            modelUnused={exploit.mode === 'exploit' && !result.exploit} pro={pro} />
        )}
      </div>
    </div>
  );
}
