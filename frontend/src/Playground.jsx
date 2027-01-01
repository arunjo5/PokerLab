import { Dropdown } from './Dropdown.jsx';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowDownRight, ArrowUpRight, ChartSpline, ChevronRight, CirclePlay,
  Grid2X2, Pause, Play, RotateCcw, SkipBack, SkipForward, StepBack, StepForward,
} from 'lucide-react';
import { SUIT_NAME, SUIT_RED, SuitGlyph } from './Cards.jsx';
import { equityMatchup, solve } from './solverEngine.js';
import { ReplayEngine } from './replayerEngine.js';
import { aggregate, analyzeHand, cumulativeNet, PRIOR_WEIGHT } from './sessionStats.js';
import { keys, riverBoard, oopKeys, ipKeys, spot } from './playgroundExample.js';
import { sampleSessions } from './playgroundData.js';
import './playground.css';

const tabs = [
  { id: 'exploit', label: 'Exploit solver', short: 'Solver', icon: Grid2X2 },
  { id: 'stats', label: 'Session analytics', short: 'Analytics', icon: ChartSpline },
  { id: 'replay', label: 'Hand replayer', short: 'Replayer', icon: CirclePlay },
];
const signed = (n, digits = 0) => (n < 0 ? '−' : n > 0 ? '+' : '') + Math.abs(n).toFixed(digits);

function Cards({ cards, slots = cards.length }) {
  return (
    <div className="pg-cards">
      {Array.from({ length: slots }, (_, i) => {
        const card = cards[i];
        return card ? (
          <span key={i} className={'pg-card' + (SUIT_RED[card.s] ? ' red' : '')} role="img"
            aria-label={`${card.v === 'T' ? '10' : card.v} of ${SUIT_NAME[card.s]}`}>
            {card.v === 'T' ? '10' : card.v}
            <SuitGlyph size={26} suit={card.s} color="currentColor" />
          </span>
        ) : <span key={i} className="pg-card pg-slot" />;
      })}
    </div>
  );
}

const actions = [['check', 'Check'], ['half', 'Bet 50%'], ['pot', 'Bet 100%']];

function useRiverSolve(folds) {
  const [answer, setAnswer] = useState(null);
  useEffect(() => {
    const opts = { exploit: { villain: 1, model: { fold: { hits: folds, opps: 20 } }, priorWeight: PRIOR_WEIGHT } };
    let worker;
    const timer = setTimeout(() => {
      // The same worker and solver as the main app, with a fixed board and no
      // ability to load, import or change account data.
      const local = () => {
        try {
          setAnswer({ folds, result: solve(riverBoard, oopKeys, ipKeys, spot, opts) });
        } catch {
          setAnswer({ folds, error: true });
        }
      };
      if (typeof Worker === 'undefined') return local();
      try {
        worker = new Worker(new URL('./solverWorker.js', import.meta.url), { type: 'module' });
        worker.onmessage = ({ data }) => {
          if (data.type === 'progress') return;
          worker.terminate();
          if (data.type === 'done') setAnswer({ folds, result: data.result });
          if (data.type === 'error') setAnswer({ folds, error: true });
        };
        worker.onerror = local;
        worker.postMessage({ board: riverBoard, oopKeys, ipKeys, spot, opts });
      } catch { local(); }
    }, 65);
    return () => { clearTimeout(timer); worker?.terminate(); };
  }, [folds]);
  return { result: answer?.result, pending: answer?.folds !== folds, error: answer?.error };
}

function mixGradient(weights) {
  let left = 0;
  const stops = actions.map(([key]) => {
    const start = left;
    left += weights[key] * 100;
    return `var(--pg-${key}) ${start}% ${left}%`;
  });
  return 'linear-gradient(90deg, ' + stops.join(',') + ')';
}

function MixGrid({ strategy, mode, changeMode, pending, error }) {
  const [selected, setSelected] = useState(null);
  const [focus, setFocus] = useState(0);
  const active = strategy?.byKey[selected];
  const mix = useMemo(() => {
    if (!strategy) return null;
    if (active) return active.agg;
    const totals = { check: 0, half: 0, pot: 0 };
    for (const combo of strategy.combos) {
      for (const [id] of actions) totals[id] += combo.weights[id] / strategy.count;
    }
    return totals;
  }, [strategy, active]);

  function move(event, index) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -13, ArrowDown: 13 }[event.key];
    if (!delta) return;
    event.preventDefault();
    for (let i = index + delta; i >= 0 && i < keys.length; i += delta) {
      if (strategy.byKey[keys[i]]) {
        event.currentTarget.parentElement.children[i].focus();
        break;
      }
    }
  }
  return (
    <div className="pg-matrix pg-section" aria-busy={pending}>
      <div className="pg-line">
        <strong>{active ? (
          <button className="pg-back" onClick={() => setSelected(null)}>{selected} · All hands <RotateCcw size={13} /></button>
        ) : 'Big blind strategy'}</strong>
        <div className="pg-modes" role="group" aria-label="Strategy">
          {['GTO', 'Exploit'].map(label => (
            <button key={label} aria-pressed={mode === label} onClick={() => changeMode(label)}>{label}</button>
          ))}
        </div>
      </div>
      <div className="pg-grid" role="group" aria-label="Select a hand to inspect its action mix">
        {keys.map((key, i) => {
          const weights = strategy?.byKey[key]?.agg;
          if (!weights) return <span key={key}>{key}</span>;
          const details = actions.map(([id, label]) => label + ' ' + Math.round(weights[id] * 100) + '%').join(', ');
          return (
            <button key={key} title={key + ' · ' + details} aria-label={key + ', ' + details} aria-pressed={selected === key}
              tabIndex={focus === i ? 0 : -1} onFocus={() => setFocus(i)} onKeyDown={e => move(e, i)}
              onClick={() => setSelected(key === selected ? null : key)}
              style={{ background: mixGradient(weights) }}>{key}</button>
          );
        })}
        {!strategy && <div className="pg-wait" role="status">{error ? 'Couldn’t solve this hand. Select Reset to try again.' : 'Solving river…'}</div>}
      </div>
      <div>
        <div className="pg-band" style={mix ? { background: mixGradient(mix) } : undefined} />
        <div className="pg-summary">
          {actions.map(([id, label]) => (
            <span key={id}><i style={{ background: 'var(--pg-' + id + ')' }} />{label}
              <b>{mix ? (100 * mix[id]).toFixed(1) + '%' : '—'}</b></span>
          ))}
        </div>
      </div>
    </div>
  );
}

function Exploit({ folds, setFolds, mode, setMode }) {
  const { result, pending, error } = useRiverSolve(folds);
  const ev = result?.exploit.ev;
  const strategy = mode === 'GTO' ? result?.nodeSolves : result?.exploit.nodeSolves;
  return (
    <div className="pg-panel pg-solver">
      <div className="pg-section pg-controls">
        <div>
          <div className="pg-line">
            <strong>Heads-up river</strong>
            <span className="pg-muted">BB vs BTN</span>
          </div>
          <Cards cards={riverBoard} />
          <div className="pg-pot">Pot <b>{spot.pot} bb</b><span />Effective stack <b>{spot.stack} bb</b></div>
        </div>
        <label className="pg-folds">
          <span className="pg-line">
            <strong>Opponent fold rate</strong>
            <b>{folds * 5}%</b>
          </span>
          <input type="range" className="pg-slider" min="0" max="20" value={folds}
            aria-label="Opponent fold rate" aria-valuetext={folds * 5 + '%'}
            style={{ '--fill': folds * 5 + '%' }} onChange={e => { setFolds(Number(e.target.value)); setMode('Exploit'); }} />
          <span className="pg-line pg-muted">
            <span>Folded to {folds} of 20 river bets</span>
            <span title="The solver blends the observed fold rate with GTO. Shown for the 50% bet. The 100% bet gets more folds.">
              {pending ? 'Solving…' : result && 'Estimate ' + Math.round(result.exploit.locks.fold.achieved * 100) + '%'}
            </span>
          </span>
        </label>
        <div className="pg-result" aria-live="polite" aria-busy={pending}>
          <div className="pg-values">
            <div>
              <div className="pg-muted">Gain over GTO</div>
              <b className="pg-pos"><ArrowUpRight />{ev ? signed(ev.exploit - ev.gtoVsModel, 2) : '—'} <small>bb</small></b>
            </div>
            <div>
              <div className="pg-muted">If they adjust</div>
              <b className="pg-neg"><ArrowDownRight />{ev ? signed(ev.exploitVsBr - ev.eq, 2) : '—'} <small>bb</small></b>
            </div>
          </div>
          <p>With just 20 bets, the estimate leans toward GTO. The loss assumes your opponent finds the best response.</p>
        </div>
      </div>
      <MixGrid strategy={strategy?.oop_first} mode={mode} changeMode={setMode} pending={pending} error={error} />
    </div>
  );
}

// The chart and replay list use the actual outcomes of these example hands.
function Analytics({ session, changeSession, openReplay }) {
  const [index, setIndex] = useState(null);
  const gradient = useId();
  const { series, summary, largest } = useMemo(() => {
    const rows = sampleSessions[session].hands.map(hand => ({ ...hand, stats: analyzeHand(hand.replay) }));
    const series = cumulativeNet(rows);
    const largest = [...rows].sort((a, b) => b.stats.pot - a.stats.pot).slice(0, 5);
    return { series, summary: aggregate(rows), largest };
  }, [session]);
  const i = index ?? series.length - 1;
  const values = series.map(point => point.cum);
  const max = Math.max(0, ...values), min = Math.min(0, ...values);
  const x = n => (n + 1) / values.length * 100;
  const y = result => (max - result) / (max - min || 1) * 90 + 5;
  const points = values.map((v, n) => x(n) + ',' + y(v)).join(' ');
  const heroHand = sampleSessions[session].hands[i];
  const chartPosition = e => {
    const rect = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(series.length - 1, Math.round((e.clientX - rect.left) / rect.width * values.length) - 1));
  };
  return (
    <div className="pg-panel pg-stats">
      <div className="pg-section pg-chart">
        <div className="pg-line">
          <strong>Session results</strong>
          <div className="pg-select">
            <Dropdown value={session} aria-label="Sample session" onChange={e => { setIndex(null); changeSession(Number(e.target.value)); }}>
              {sampleSessions.map(({ label }, k) => <option key={label} value={k}>{label}</option>)}
            </Dropdown>
          </div>
        </div>
        <div className="pg-values">
          {[['Net chips', signed(summary.net)], ['Hands', summary.hands], ['VPIP', Math.round(summary.vpip) + '%'],
            ['PFR', Math.round(summary.pfr) + '%']].map(([name, value]) => (
            <div key={name}>
              <div className="pg-muted">{name}</div>
              <b className={name === 'Net chips' ? (summary.net >= 0 ? 'pg-pos' : 'pg-neg') : ''}>{value}</b>
            </div>
          ))}
        </div>
        <div className="pg-line pg-chart-title">
          <span>Running total</span>
          <span>Hand {i + 1} · <b>{signed(values[i])} chips</b></span>
        </div>
        <div className="pg-plot" style={{ color: summary.net >= 0 ? 'var(--pg-up)' : 'var(--pg-down)' }}>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <linearGradient id={gradient} x2="0" y2="1">
                <stop stopColor="currentColor" stopOpacity=".15" />
                <stop offset="1" stopColor="currentColor" stopOpacity="0" />
              </linearGradient>
            </defs>
            <path d={`M0 ${y(0)} L${points} L100 100 L0 100 Z`} fill={`url(#${gradient})`} />
            <path d={`M0 ${y(0)} H100 M${x(i)} 0 V100`} stroke="currentColor" opacity=".55"
              strokeDasharray="3 4" strokeWidth="1" vectorEffect="non-scaling-stroke" />
            <polyline points={`0,${y(0)} ${points}`} stroke="currentColor" fill="none" strokeWidth="2.3"
              strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          </svg>
          <i style={{ left: x(i) + '%', top: y(values[i]) + '%' }} />
          <input type="range" min={0} max={series.length - 1} value={i} aria-label="Inspect sample hand"
            aria-valuetext={`Hand ${i + 1}, ${signed(values[i])} chips total`}
            onPointerMove={e => setIndex(chartPosition(e))} onChange={e => setIndex(Number(e.target.value))} />
        </div>
        <button className="pg-link" onClick={() => openReplay(heroHand)}><CirclePlay size={17} />Replay hand #{heroHand.number}</button>
      </div>
      <div className="pg-section pg-pots">
        <div className="pg-line"><strong>Largest pots</strong><span className="pg-muted">Net chips</span></div>
        {largest.map(row => (
          <button key={row.id} onClick={() => openReplay(row)}>
            <Cards cards={row.replay.setup.seats[row.replay.hero].cards} />
            <span>#{row.number}<small>{row.stats.pot} chips</small></span>
            <b className={row.stats.net < 0 ? 'pg-neg' : 'pg-pos'}>{signed(row.stats.net)}</b>
            <ChevronRight size={16} />
          </button>
        ))}
      </div>
    </div>
  );
}

function Replay({ hand, session, showStats }) {
  const { setup, board, actions, won } = hand.replay;
  const frames = useMemo(() => ReplayEngine.buildReplay(setup, actions, board), [setup, actions, board]);
  const [idx, setIdx] = useState(() => Math.max(0, frames.findIndex(f => f.street === 1)));
  const [playing, setPlaying] = useState(false);
  const timeline = useRef(null);
  const frame = frames[idx];
  const end = frames.length - 1;
  const equities = useMemo(() => {
    const [a, b] = setup.seats.map(seat => ({ kind: 'hand', cards: seat.cards }));
    const eq = equityMatchup(a, b, board.slice(0, frame.boardDealt));
    return [eq.hero.equity, eq.villain.equity];
  }, [setup, board, frame.boardDealt]);

  useEffect(() => {
    if (!playing) return;
    if (idx >= end) { setPlaying(false); return; }
    const timer = setTimeout(() => setIdx(idx + 1), 1100);
    return () => clearTimeout(timer);
  }, [idx, end, playing]);
  useEffect(() => {
    const scroll = timeline.current;
    const current = scroll.children[idx];
    scroll.scrollTop = current.offsetTop - (scroll.clientHeight - current.offsetHeight) / 2;
  }, [idx]);
  function seek(to) { setPlaying(false); setIdx(to); }
  const controls = [
    ['First action', SkipBack, 0],
    ['Previous action', StepBack, idx - 1],
    [playing ? 'Pause hand' : 'Play hand', playing ? Pause : Play, null],
    ['Next action', StepForward, idx + 1],
    ['Last action', SkipForward, end],
  ];
  const hasFold = frame.folded.includes(true);
  return (
    <div className="pg-panel pg-replay">
      <div className="pg-section pg-review">
        <div className="pg-line">
          <strong>Hand #{hand.number}</strong>
          <button className="pg-link" onClick={showStats}>{sampleSessions[session].label} <ChevronRight size={16} /></button>
        </div>
        <div className="pg-felt">
          {setup.seats.map((seat, k) => (
            <div key={k} className="pg-seat">
              <span>{seat.name} · {seat.pos}</span>
              <Cards cards={seat.cards} />
              <b>{frame.folded[k] ? 'Folded' : (hasFold ? 'Winner' : equities[k].toFixed(1) + '%')}</b>
            </div>
          ))}
          <div className="pg-runout">
            <span>Pot · {frame.pot} chips</span>
            <Cards cards={board.slice(0, frame.boardDealt)} slots={5} />
            <b>{idx === end
              ? (Object.keys(won).length === 2 ? 'Split pot' : setup.seats[Object.keys(won)[0]].name + ' wins')
              : frame.label}</b>
          </div>
        </div>
        <div className="pg-streets">
          {ReplayEngine.STREET_NAMES.map((label, n) => {
            const index = frames.findIndex(f => f.street === n);
            return <button key={label} aria-pressed={frame.street === n} disabled={index < 0} onClick={() => seek(index)}>{label}</button>;
          })}
        </div>
        <input type="range" className="pg-slider" aria-label="Hand timeline" aria-valuetext={frame.label}
          min={0} max={end} value={idx} onChange={e => seek(Number(e.target.value))} style={{ '--fill': 100 * idx / end + '%' }} />
        <div className="pg-transport">
          {controls.map(([label, Icon, to]) => (
            <button key={label} aria-label={label} title={label} className={to == null ? 'pg-play' : ''}
              disabled={to != null && (to < 0 || to > end || to === idx)}
              onClick={() => {
                if (to != null) seek(to);
                else { if (idx === end) setIdx(0); setPlaying(!playing); }
              }}><Icon size={17} /></button>
          ))}
        </div>
      </div>
      <div className="pg-section pg-history">
        <div className="pg-line"><strong>Hand history</strong><span className="pg-muted">{idx + 1} of {frames.length}</span></div>
        <div className="pg-steps" ref={timeline}>
          {frames.map((f, k) => (
            <button key={k} onClick={() => seek(k)} aria-current={idx === k ? 'step' : undefined}>
              <span>{f.streetName}</span> {f.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function Panel({ active, navigate }) {
  const [session, setSession] = useState(0);
  const [hand, setHand] = useState(sampleSessions[0].hands[0]);
  const [folds, setFolds] = useState(10);
  const [mode, setMode] = useState('Exploit');
  if (active === 'stats') return (
    <Analytics session={session} changeSession={i => { setSession(i); setHand(sampleSessions[i].hands[0]); }}
      openReplay={row => { setHand(row); navigate('replay'); }} />
  );
  if (active === 'replay') return <Replay hand={hand} session={session} showStats={() => navigate('stats')} />;
  return <Exploit folds={folds} setFolds={setFolds} mode={mode} setMode={setMode} />;
}

export default function Playground({ initialTab = 'exploit' }) {
  const [active, setActive] = useState(initialTab);
  const [reset, setReset] = useState(0);
  const id = useId();
  const list = useRef(null);
  function navigate(tab) {
    setActive(tab);
    list.current.querySelector('[data-tab="' + tab + '"]').focus({ preventScroll: true });
    if (list.current.getBoundingClientRect().top < 0) list.current.scrollIntoView({ block: 'start' });
  }
  function move(event, i) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const next = { ArrowRight: (i + 1) % tabs.length, ArrowLeft: (i + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
    if (next !== undefined) { event.preventDefault(); navigate(tabs[next].id); }
  }
  return (
    <div className="pg">
      <div className="pg-toolbar">
        <div className="pg-tabs" role="tablist" aria-label="Sample hands" ref={list}>
          {tabs.map(({ id: tab, label, short, icon: Icon }, i) => (
            <button role="tab" id={id + tab} aria-label={label} aria-controls={id} aria-selected={tab === active}
              tabIndex={tab === active ? 0 : -1} key={tab} data-tab={tab} onKeyDown={e => move(e, i)} onClick={() => setActive(tab)}>
              <Icon size={16} /><span>{label}</span><span>{short}</span>
            </button>
          ))}
        </div>
        <button className="pg-reset" aria-label="Reset demo" title="Reset demo" onClick={() => setReset(n => n + 1)}><RotateCcw size={15} /><span>Reset</span></button>
      </div>
      <div role="tabpanel" aria-labelledby={id + active} id={id}>
        <Panel key={reset} active={active} navigate={navigate} />
      </div>
    </div>
  );
}
