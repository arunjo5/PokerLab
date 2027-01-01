// Replayer UI — build a hand, then step through it like a hand-history replayer.
import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react';
import * as PokerEngine from './pokerEngine.js';
import { ReplayEngine } from './replayerEngine.js';
import { PlayingCard, CardBack } from './Cards.jsx';
import { CardPicker } from './Pickers.jsx';
import { Backdrop } from './Backdrop.jsx';
import { ShareModal } from './ShareModal.jsx';
import { ConfirmDialog } from './ConfirmDialog.jsx';
import { useFlash } from './hooks.js';
import { encodeReplay, decodeReplay } from './replayShare.js';
import { exampleReplay } from './playgroundExample.js';
import { Play, Upload } from 'lucide-react';

// Seats around the felt with EQUAL ARC LENGTH spacing (same approach as the
// main calculator table) so large plates never bunch up / overlap. Seat 0
// (BTN) sits at the bottom, near the viewer.
function replaySeatPositions(n, compact, cfg) {
  const cx = 50, cy = 50;
  const rx_pct = cfg ? cfg.rx : compact ? 41 : 44, ry_pct = cfg ? cfg.ry : compact ? 42 : 35;
  const STAGE_W = cfg ? cfg.w : compact ? 460 : 1080, STAGE_H = cfg ? cfg.h : compact ? 640 : 600;
  const rxPx = (rx_pct / 100) * STAGE_W;
  const ryPx = (ry_pct / 100) * STAGE_H;
  const SAMPLES = 4000;
  const dtheta = (2 * Math.PI) / SAMPLES;
  const startAngle = Math.PI / 2; // bottom
  const cumLen = [0];
  let total = 0;
  for (let i = 1; i <= SAMPLES; i++) {
    const theta = startAngle + i * dtheta;
    const dx = -rxPx * Math.sin(theta);
    const dy = ryPx * Math.cos(theta);
    total += Math.sqrt(dx * dx + dy * dy) * dtheta;
    cumLen.push(total);
  }
  function thetaAtArc(s) {
    let lo = 0, hi = SAMPLES;
    while (lo < hi) { const m = (lo + hi) >> 1; if (cumLen[m] < s) lo = m + 1; else hi = m; }
    return startAngle + lo * dtheta;
  }
  const out = [];
  for (let k = 0; k < n; k++) {
    const theta = thetaAtArc((k / n) * total);
    out.push({ x: cx + rx_pct * Math.cos(theta), y: cy + ry_pct * Math.sin(theta) });
  }
  return out;
}

// keeps whole numbers clean. Up to 2 decimals.
function fmt(n) {
  if (n == null || isNaN(n)) return '0';
  const r = Math.round(Number(n) * 100) / 100;
  return String(r);
}

// PokerNow hands carry amounts in cents (real money — show 2 decimals);
// hand-built replays are in whole chips.
function fmtMoney(n, setup) {
  if (setup && setup.cents) return (Number(n) / 100).toFixed(2);
  return fmt(n);
}

// Equity among non-folded players. Every active player must have known cards
function computeFrameEquity(setup, board, frame) {
  const seats = setup.seats;
  const active = [];
  for (let i = 0; i < seats.length; i++) if (!frame.folded[i]) active.push(i);
  if (active.length <= 1) {
    const out = {};
    if (active.length === 1) out[active[0]] = { equity: 100, win: 100, tie: 0 };
    return out;
  }
  const visBoard = board.slice(0, frame.boardDealt);
  let ok = true;
  const playersArr = seats.map((s, i) => {
    if (frame.folded[i]) return null;
    if (s.cards && s.cards.length === 2) return { kind: 'hand', hand: s.cards };
    ok = false;
    return null;
  });
  if (!ok) return {};
  // folded cards on show cannot come on the board
  const dead = seats.flatMap((s, i) => (frame.folded[i] && s.cards?.length === 2 ? s.cards : []));
  try {
    const res = PokerEngine.calculate(playersArr, visBoard, { sims: 12000, dead });
    return res.sims ? res.perPlayer : {};
  } catch {
    return {};
  }
}

// Each side pot has its own winner. Unknown cards or an unfinished river leave it open.
function showdownWinners({ setup, board }, frame, active) {
  const known = active.every(i => setup.seats[i].cards?.length === 2);
  if (!known || frame.nextSeat != null || frame.boardDealt !== 5 || board.length !== 5) return null;
  const score = i => PokerEngine.evaluate7(...setup.seats[i].cards.concat(board).map(PokerEngine.cardToId));
  // Decimal stakes leave rounding errors in the totals.
  const paid = frame.committed.map(n => Math.round(n * 100));
  return active.filter(i => active.some(level => paid[level] <= paid[i] &&
    active.every(j => paid[j] < paid[level] || score(j) <= score(i))));
}

function useFrameEquity(setup, board, frame) {
  // The same seats and board can be played with different hole cards.
  const cache = useRef(new Map());
  useEffect(() => { cache.current.clear(); }, [setup]);
  const [eq, setEq] = useState(null);
  const key = useMemo(() => {
    if (!frame) return '';
    const act = [];
    for (let i = 0; i < setup.seats.length; i++) if (!frame.folded[i]) act.push(i);
    const vis = board.slice(0, frame.boardDealt).map(c => c.v + c.s).join('');
    return act.join('-') + ':' + vis;
  }, [frame, board, setup]);

  useEffect(() => {
    if (!frame) { setEq(null); return; }
    if (cache.current.has(key)) { setEq(cache.current.get(key)); return; }
    setEq(null);
    let cancelled = false;
    const t = setTimeout(() => {
      const res = computeFrameEquity(setup, board, frame);
      if (cancelled) return;
      cache.current.set(key, res);
      setEq(res);
    }, 0);
    return () => { cancelled = true; clearTimeout(t); };
  }, [key, setup, board, frame]);

  return eq;
}

// Local stage scaler (keeps the table a fixed canvas, letterboxed).
// The felt is 1060x600, but seats (cards + plates) poke past its top/bottom
// edge. Scale to a taller canvas so those overhangs never get clipped.
// desktop landscape stage vs compact portrait stage for narrow (phone) containers
const DESKTOP_STAGE = { w: 1080, feltH: 600, padY: 36 };
const COMPACT_STAGE = { w: 460, feltH: 640, padY: 54 };

function ReplayStage({ seatCount, children }) {
  const ref = useRef(null);
  const [scale, setScale] = useState(1);
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    function update() {
      const el = ref.current;
      if (!el || !el.parentElement) return;
      const w = el.parentElement.clientWidth - 8;
      const h = el.parentElement.clientHeight - 8;
      const c = w > 0 && w < 600 && w < h;
      const S = c ? COMPACT_STAGE : DESKTOP_STAGE;
      const H = S.feltH + S.padY * 2;
      // At the sides, seat plates and the dealer button extend past the felt.
      const sideRoom = seatCount >= 4 ? 48 : 0;
      const s = Math.min(w / (S.w + sideRoom), h / H, 1.15);
      setCompact(c);
      setScale(s > 0 ? s : 1);
    }
    update();
    const ro = new ResizeObserver(update);
    if (ref.current && ref.current.parentElement) ro.observe(ref.current.parentElement);
    window.addEventListener('resize', update);
    return () => { ro.disconnect(); window.removeEventListener('resize', update); };
  }, [seatCount]);
  const S = compact ? COMPACT_STAGE : DESKTOP_STAGE;
  const H = S.feltH + S.padY * 2;
  return (
    <div ref={ref} className="replay-stage-scaler" style={{ width: Math.floor(S.w * scale), height: Math.floor(H * scale) }}>
      <div className="replay-stage-inner" style={{ width: S.w, height: H, transform: `scale(${scale})` }}>
        {children(compact, S)}
      </div>
    </div>
  );
}

// Chip stack glyph for bets in front of players.
function BetChip({ amount, money }) {
  if (!amount) return null;
  return (
    <div className="replay-bet">
      <span className="replay-bet-dot" />
      {(money || fmt)(amount)}
    </div>
  );
}

function ReplaySeat({ pos, seat, setup, frame, equity, isActing, isWinner, resultWon, twice, cardSize = 'mdr' }) {
  const s = setup.seats[seat];
  const folded = frame.folded[seat];
  const allin = frame.allin[seat];
  const known = s.cards && s.cards.length === 2;
  const eqPct = equity && equity[seat] ? equity[seat].equity : null;
  const money = (n) => fmtMoney(n, setup);
  // When a result is on screen, swap the equity bar for the amount won; hide
  // equity entirely while the boards are being run out (it would be misleading).
  const wonAmt = resultWon && resultWon[seat] ? resultWon[seat] : 0;
  const showResult = !!resultWon;
  const showEq = !folded && eqPct != null && !showResult && !twice;
  return (
    <div
      className={'replay-seat' + (folded ? ' folded' : '') + (isActing ? ' acting' : '') + (isWinner ? ' winner' : '')}
      style={{ left: pos.x + '%', top: pos.y + '%' }}
    >
      <div className="replay-seat-cards">
        {known
          ? s.cards.map((c, i) => <PlayingCard key={i} card={c} size={cardSize} dim={folded} />)
          : <><CardBack size={cardSize} /><CardBack size={cardSize} /></>}
      </div>
      <div className="replay-seat-plate">
        <div className="replay-seat-top">
          <span className="replay-seat-pos">{s.pos}</span>
          <span className="replay-seat-name">{s.name || `Player ${seat + 1}`}</span>
        </div>
        <div className="replay-seat-stack">
          {allin && !folded ? <span className="replay-allin">ALL-IN</span> : null}
          <span className="replay-stack-num">{money(frame.stacks[seat])}</span>
        </div>
        {showResult && wonAmt > 0 && (
          <div className="replay-seat-win">{'+' + (setup.cents ? setup.currency || '$' : '') + money(wonAmt)}</div>
        )}
        {showEq && (
          <div className="replay-seat-eq">
            <div className="replay-eq-bar"><div className="replay-eq-fill" style={{ width: eqPct + '%' }} /></div>
            <span className="replay-eq-num">{eqPct.toFixed(0)}%</span>
          </div>
        )}
        {seat === 0 && <span className="replay-dealer-btn" title="Dealer">D</span>}
      </div>
      <BetChip amount={frame.streetContrib[seat]} money={money} />
    </div>
  );
}

const STREET_OF = { 3: 'Flop', 4: 'Turn', 5: 'River' };
// Run-it-twice playback: only after the action is done, reveal the boards and
// run them one after the other; tag each result frame with that board's payout.
// Older saves can lack the split, so they end on the total.
function buildRunTwiceFrames(base, { board3, runResults, won }) {
  const steps = [3, 4, 5].filter(c => c > base.boardDealt);
  const dealt = Array(board3 ? 3 : 2).fill(base.boardDealt);
  const times = board3 ? 'three times' : 'twice';
  // the all-in bets are in the pot by now
  const streetContrib = base.streetContrib.map(() => 0);
  const frames = [];
  const add = (extra) => frames.push({ ...base, actingSeat: null, kind: 'deal', twice: true, streetContrib, dealt: dealt.slice(), ...extra });
  add({ activeRun: 0, streetName: `Run it ${times}`, label: `Running it ${times}` });
  for (let i = 0; i < dealt.length; i++) {
    const run = i + 1;
    for (const c of steps) {
      dealt[i] = c;
      add({ activeRun: run, streetName: STREET_OF[c], label: `Run ${run} · ${STREET_OF[c]}` });
    }
    if (runResults) add({ activeRun: run, kind: 'result', runResult: runResults[i], streetName: `Run ${run}`, label: `Run ${run} result` });
  }
  if (!runResults) add({ activeRun: dealt.length, kind: 'result', runResult: { won }, streetName: 'Result', label: 'Total won' });
  return frames;
}

// One community-card row. `dim` marks a run that hasn't been dealt out yet.
function BoardRow({ cards, vis, size, label, dim }) {
  const small = size !== 'lgr';
  const cls = 'replay-board' + (small ? ' small' : '') + (size === 'md' || size === 'bd' ? ' sz-' + size : '') + (dim ? ' pending' : '');
  return (
    <div className={cls}>
      {label && <span className="replay-run-tag">{label}</span>}
      {Array.from({ length: 5 }).map((_, i) => (
        i < vis && cards[i]
          ? <PlayingCard key={i} card={cards[i]} size={size} />
          : <div key={i} className="replay-board-empty" />
      ))}
    </div>
  );
}

function ReplayTable(props) {
  return (
    <ReplayStage seatCount={props.setup.seats.length}>
      {(compact, S) => <ReplayTableBody {...props} compact={compact} S={S} />}
    </ReplayStage>
  );
}

function ReplayTableBody({ setup, board, board2, board3, frame, equity, winners, resultWon, compact, S }) {
  const positions = useMemo(() => replaySeatPositions(setup.seats.length, compact), [setup.seats.length, compact]);
  const crowded = compact && setup.seats.length >= 7;
  return (
    <div
      className={'replay-table' + (compact ? ' compact' : '') + (crowded ? ' crowded' : '')}
      style={{ top: S.padY, width: S.w, height: S.feltH }}
    >
        <div className="felt-rim" />
        <div className="felt" />
        <div className="replay-center">
          <div className="replay-pot">
            <span className="replay-pot-label">POT</span>
            <span className="replay-pot-val">{fmtMoney(frame.pot, setup)}</span>
          </div>
          {frame.twice ? (
            <div className="replay-boards-twice">
              {[board, board2, board3].filter(Boolean).map((cards, i) => (
                <BoardRow key={i} cards={cards} vis={frame.dealt[i]} size={compact || board3 ? 'bd' : 'mdr'}
                  label={`RUN ${i + 1}`} dim={i > 0 && frame.activeRun <= i} />
              ))}
            </div>
          ) : (
            <BoardRow cards={board} vis={frame.boardDealt} size={compact ? (crowded ? 'bd' : 'md') : 'lgr'} />
          )}
          <div className="replay-street-tag">{frame.streetName}</div>
        </div>
        {positions.map((pos, k) => (
          <ReplaySeat
            key={k}
            pos={pos}
            seat={k}
            setup={setup}
            frame={frame}
            equity={equity}
            isActing={frame.actingSeat === k}
            isWinner={winners && winners.includes(k)}
            resultWon={resultWon}
            twice={!!frame.twice}
            cardSize={compact ? (crowded ? 'sm' : 'md') : 'mdr'}
          />
        ))}
    </div>
  );
}

// Transport controls + action log.
function TransportBar({ idx, total, frame, onFirst, onPrev, onNext, onLast }) {
  return (
    <div className="replay-transport">
      <div className="replay-action-readout">
        <span className={'replay-action-chip ' + (frame.kind === 'deal' ? 'deal' : frame.kind === 'init' ? 'init' : 'act')}>
          {frame.streetName}
        </span>
        <span className="replay-action-label">{frame.label}</span>
      </div>
      <div className="replay-controls">
        <button className="replay-ctrl" onClick={onFirst} disabled={idx === 0} aria-label="First" title="First (Home)">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M7 5H5v14h2z" /><path d="M18 5v14l-9-7z" /></svg>
        </button>
        <button className="replay-ctrl" onClick={onPrev} disabled={idx === 0} aria-label="Back" title="Back (←)">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M15 5v14l-9-7z" /></svg>
        </button>
        <div className="replay-step-count">{idx + 1} <span>/ {total}</span></div>
        <button className="replay-ctrl" onClick={onNext} disabled={idx >= total - 1} aria-label="Forward" title="Forward (→)">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M9 5v14l9-7z" /></svg>
        </button>
        <button className="replay-ctrl" onClick={onLast} disabled={idx >= total - 1} aria-label="Last" title="Last (End)">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M17 5h2v14h-2z" /><path d="M6 5v14l9-7z" /></svg>
        </button>
      </div>
    </div>
  );
}

// Card-select overlay (wraps CardPicker for hole cards / board deal).
function CardSelectOverlay({ title, maxCards, usedCards, onConfirm, onClose, onClear }) {
  const [selected, setSelected] = useState([]);
  function pick(c) {
    setSelected(prev => {
      const ix = prev.findIndex(x => x.v === c.v && x.s === c.s);
      if (ix >= 0) { const n = prev.slice(); n.splice(ix, 1); return n; }
      if (prev.length < maxCards) return [...prev, c];
      return prev;
    });
  }
  return (
    <Backdrop onClose={onClose}>
      <CardPicker
        title={title}
        usedCards={usedCards}
        selected={selected}
        maxCards={maxCards}
        onPick={pick}
        onConfirm={() => selected.length === maxCards && onConfirm(selected)}
        onClear={() => { setSelected([]); if (onClear) onClear(); }}
        onClose={onClose}
      />
    </Backdrop>
  );
}

// Live felt preview for the hand builder.
const BT_STAGE = { w: 660, h: 400, rx: 40, ry: 36 };
const BT_STAGE_COMPACT = { w: 400, h: 470, rx: 36, ry: 40 };

function BuilderTable({ setup, board, live, actingSeat, street, onSeatClick }) {
  const ref = useRef(null);
  const [scale, setScale] = useState(1);
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    function update() {
      const el = ref.current;
      if (!el || !el.parentElement) return;
      const w = el.parentElement.clientWidth;
      const c = w > 0 && w < 520;
      const S = c ? BT_STAGE_COMPACT : BT_STAGE;
      const s = Math.min(w / S.w, 1);
      setCompact(c);
      setScale(s > 0 ? s : 1);
    }
    update();
    const ro = new ResizeObserver(update);
    if (ref.current && ref.current.parentElement) ro.observe(ref.current.parentElement);
    window.addEventListener('resize', update);
    return () => { ro.disconnect(); window.removeEventListener('resize', update); };
  }, []);
  const S = compact ? BT_STAGE_COMPACT : BT_STAGE;
  const n = setup.seats.length;
  const positions = useMemo(
    () => replaySeatPositions(n, compact, { rx: S.rx, ry: S.ry, w: S.w, h: S.h }),
    [n, compact, S.rx, S.ry, S.w, S.h]
  );
  return (
    <div ref={ref} className="bt-scaler" style={{ width: Math.floor(S.w * scale), height: Math.floor(S.h * scale) }}>
      <div className="bt-inner" style={{ width: S.w, height: S.h, transform: `scale(${scale})` }}>
        <div className={'bt-table' + (compact ? ' compact' : '')} style={{ width: S.w, height: S.h }}>
          <div className="bt-rim" />
          <div className="bt-felt" />
          <div className="bt-center">
            <div className="bt-pot"><span>POT</span><b>{live ? fmt(live.pot) : 0}</b></div>
            {board.length > 0 && (
              <div className="bt-board">{board.map((c, i) => <PlayingCard key={i} card={c} size="xs" />)}</div>
            )}
            <div className="bt-street">{ReplayEngine.STREET_NAMES[street]}</div>
          </div>
          {positions.map((pos, i) => {
            const seat = setup.seats[i];
            const folded = live ? live.folded[i] : false;
            const allin = live ? live.allin[i] : false;
            const stack = live ? live.stacks[i] : seat.stack;
            const bet = live ? live.streetContrib[i] : 0;
            const known = seat.cards && seat.cards.length === 2;
            return (
              <div key={i}
                className={'bt-seat' + (folded ? ' folded' : '') + (actingSeat === i ? ' acting' : '')}
                style={{ left: pos.x + '%', top: pos.y + '%' }}>
                <button type="button" className="bt-plate" disabled={!onSeatClick}
                  onClick={onSeatClick ? () => onSeatClick(i) : undefined}
                  title={onSeatClick ? 'Set hole cards' : undefined}>
                  <span className="bt-cards">
                    {known
                      ? seat.cards.map((c, k) => <PlayingCard key={k} card={c} size="xs" dim={folded} />)
                      : <><CardBack size="xs" /><CardBack size="xs" /></>}
                  </span>
                  <span className="bt-info">
                    <span className="bt-top"><span className="bt-pos">{seat.pos}</span><span className="bt-name">{seat.name || `P${i + 1}`}</span></span>
                    <span className="bt-stack">{allin && !folded ? 'ALL-IN' : fmt(stack)}</span>
                  </span>
                </button>
                {bet > 0 && !folded && <span className="bt-bet">{fmt(bet)}</span>}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// Builder live-state: process actions street by street up to currentStreet.
function builderState(setup, actions, board, currentStreet) {
  const st = ReplayEngine.initState(setup);
  let ai = 0;
  for (let s = 0; s <= currentStreet; s++) {
    while (ai < actions.length && (actions[ai].street || 0) === s) {
      ReplayEngine.applyAction(st, actions[ai]);
      ai++;
      if (st.handOver) return st;
    }
    if (s < currentStreet && !st.handOver) ReplayEngine.advanceStreet(st, board);
  }
  return st;
}

const DEFAULT_BB = 2, DEFAULT_SB = 1;

// The arrow keys move an amount with decimals by a cent, not to the next whole unit.
export const stepFor = (...amounts) => amounts.every(n => Number.isInteger(+n)) ? 1 : 0.01;

function HandBuilder({ onComplete, onCancel, onImport, onSample, draftRef }) {
  const draft = draftRef?.current?.builder;
  const [phase, setPhase] = useState(draft?.phase ?? 'setup');
  const [sb, setSb] = useState(draft?.sb ?? String(DEFAULT_SB));
  const [bb, setBb] = useState(draft?.bb ?? String(DEFAULT_BB));
  const [ante, setAnte] = useState(draft?.ante ?? '0');
  const [count, setCount] = useState(draft?.count ?? 6);
  const [seats, setSeats] = useState(() => draft?.seats ?? makeSeats(6, DEFAULT_BB));
  const [cardTarget, setCardTarget] = useState(null); // seat index for hole-card pick
  const [actions, setActions] = useState(draft?.actions ?? []);
  const [board, setBoard] = useState(draft?.board ?? []);
  const [currentStreet, setCurrentStreet] = useState(draft?.currentStreet ?? 0);
  const [dealing, setDealing] = useState(false);
  const [betAmt, setBetAmt] = useState(draft?.betAmt ?? '');
  const [played, setPlayed] = useState(draft?.played); // blinds and stacks the actions were entered for

  useEffect(() => {
    if (draftRef) draftRef.current = { builder: { phase, sb, bb, ante, count, seats, actions, board, currentStreet, betAmt, played } };
  }, [draftRef, phase, sb, bb, ante, count, seats, actions, board, currentStreet, betAmt, played]);

  function changeCount(n) {
    setCount(n);
    setSeats(prev => {
      const labels = ReplayEngine.positionsForCount(n);
      const next = makeSeats(n, parseFloat(bb) || DEFAULT_BB);
      // preserve existing names/stacks/cards where possible
      for (let i = 0; i < n; i++) {
        if (prev[i]) {
          next[i].name = prev[i].name;
          next[i].stack = prev[i].stack;
          next[i].cards = prev[i].cards;
        }
        next[i].pos = labels[i];
      }
      return next;
    });
  }

  const usedCards = useMemo(() => {
    const out = [];
    seats.forEach(s => { if (s.cards) out.push(...s.cards); });
    out.push(...board);
    return out;
  }, [seats, board]);

  const missingCount = seats.filter(s => !(s.cards && s.cards.length === 2)).length;
  // A seat without chips isn't dealt in, which shifts the labels after it.
  const noStack = seats.filter(s => !(parseFloat(s.stack) > 0)).length;

  function setupSetup() {
    // re-label positions in case bb changed default stacks
    const labels = ReplayEngine.positionsForCount(count);
    setSeats(prev => prev.map((s, i) => ({ ...s, pos: labels[i] })));
  }

  function startActions() {
    setupSetup();
    if (played !== stakes) {
      setActions([]);
      setBoard([]);
      setCurrentStreet(0);
      setPlayed(stakes);
    }
    setPhase('actions');
  }

  // live betting state for action phase
  const setup = useMemo(() => ({
    sb: parseFloat(sb) || 0,
    bb: parseFloat(bb) || 0,
    ante: parseFloat(ante) || 0,
    seats: seats.map(s => ({ ...s, stack: parseFloat(s.stack) || 0 })),
  }), [sb, bb, ante, seats]);
  // An emptied big blind is a mistake. A typed 0 is allowed for hands with only antes.
  const badBlinds = setup.sb < 0 || !(parseFloat(bb) >= setup.sb);
  // Names and hole cards have no effect on the betting, so the action can stay.
  const stakes = JSON.stringify([setup.sb, setup.bb, setup.ante, ...setup.seats.map(s => s.stack)]);

  const live = useMemo(() => {
    if (phase !== 'actions') return null;
    try { return builderState(setup, actions, board, currentStreet); }
    catch { return null; }
  }, [phase, setup, actions, board, currentStreet]);

  const liveSetup = useMemo(() => {
    if (phase !== 'setup') return null;
    try { return ReplayEngine.initState(setup); }
    catch { return null; }
  }, [phase, setup]);

  const opts = live && !live.handOver ? ReplayEngine.legalOptions(live, setup) : null;
  const handDone = live && (live.handOver || (currentStreet === 3 && live.nextSeat == null));
  const needsDeal = live && !live.handOver && live.nextSeat == null && currentStreet < 3 && ReplayEngine.activeCount(live) > 1;

  // Each step replaces the buttons. Continue at the title if the focused one is gone.
  const title = useRef(null);
  const step = [phase, currentStreet, actions.length].join();
  const shown = useRef(step);
  useEffect(() => {
    const { activeElement: active, body } = document;
    if (shown.current !== step && (active === body || active.disabled)) title.current.focus({ preventScroll: true });
    shown.current = step;
  }, [step]);

  function pushAction(type, amount) {
    if (!opts) return;
    setActions(prev => [...prev, { seat: opts.seat, type, amount: amount || 0, street: currentStreet }]);
    setBetAmt('');
  }
  function undo() {
    // a street dealt after the last action is a step of its own
    if (currentStreet > (actions.at(-1)?.street ?? 0)) {
      setCurrentStreet(currentStreet - 1);
      setBoard(prev => prev.slice(0, ReplayEngine.STREET_BOARD[currentStreet - 1]));
    } else {
      setActions(prev => prev.slice(0, -1));
    }
  }
  function dealNext() {
    const need = currentStreet === 0 ? 3 : 1;
    setDealing({ need });
  }
  function confirmDeal(cards) {
    setBoard(prev => [...prev, ...cards]);
    setCurrentStreet(s => s + 1);
    setDealing(false);
  }

  function finish() {
    onComplete(setup, actions, board);
  }

  // Quick bet sizes
  function quickSizes() {
    if (!opts) return [];
    const out = [];
    const potNow = opts.pot;
    const unit = Number.isInteger(setup.sb) && Number.isInteger(setup.bb) ? 1 : 100;
    const round = n => Math.round(n * unit) / unit;
    if (opts.canBet) {
      [['½ pot', round(potNow * 0.5)], ['¾ pot', round(potNow * 0.75)], ['Pot', potNow]].forEach(([lbl, amt]) => {
        const t = Math.max(opts.minBet, Math.min(amt, opts.maxTo));
        out.push([lbl, t]);
      });
    } else if (opts.canRaise) {
      const callTotal = opts.toCall;
      const potAfterCall = potNow + opts.callAmt;
      [['½ pot', round(callTotal + potAfterCall * 0.5)], ['¾ pot', round(callTotal + potAfterCall * 0.75)], ['Pot', round(callTotal + potAfterCall)]].forEach(([lbl, amt]) => {
        const t = Math.max(opts.minRaiseTo, Math.min(amt, opts.maxTo));
        out.push([lbl, t]);
      });
    }
    out.push(['All-in', opts.maxTo]);
    return out;
  }

  // render
  if (phase === 'setup') {
    return (
      <div className="builder-layout builder-setup">
      <div className="builder-table-col">
        <BuilderTable setup={setup} board={[]} live={liveSetup} actingSeat={null} street={0}
          onSeatClick={(i) => setCardTarget(i)} />
      </div>
      <div className="builder">
        <div className="builder-head">
          <div>
            <h1 ref={title} tabIndex={-1} className="builder-title">New hand</h1>
            <div className="builder-sub">Start with a hand history or enter the details below.</div>
          </div>
          <button className="btn btn-ghost" onClick={onCancel}>{actions.length ? 'Discard' : 'Cancel'}</button>
        </div>
        <div className="builder-shortcuts">
          {onImport && <button className="btn btn-ghost" onClick={onImport}><Upload size={14} aria-hidden="true" />Import file</button>}
          <button className="btn btn-ghost" onClick={onSample}><Play size={14} aria-hidden="true" />Try sample hand</button>
        </div>

        <div className="builder-section">
          <div className="builder-section-title">Stakes</div>
          <div className="builder-stakes">
            <label className="builder-field"><span>Small blind</span>
              <input type="number" min="0" step={stepFor(sb)} value={sb} onChange={e => setSb(e.target.value)} /></label>
            <label className="builder-field"><span>Big blind</span>
              <input type="number" min="0" step={stepFor(bb)} value={bb} onChange={e => setBb(e.target.value)} /></label>
            <label className="builder-field"><span>Ante <em>(opt)</em></span>
              <input type="number" min="0" step={stepFor(ante)} value={ante} onChange={e => setAnte(e.target.value)} /></label>
          </div>
        </div>

        <div className="builder-section">
          <div className="builder-section-title">Players</div>
          <div className="builder-count">
            {[2,3,4,5,6,7,8,9].map(n => (
              <button key={n} aria-pressed={count === n} className={'builder-count-btn ' + (count === n ? 'active' : '')} onClick={() => changeCount(n)}>{n}</button>
            ))}
          </div>
          <div className="builder-seats">
            {seats.map((s, i) => (
              <div className="builder-seat-row" key={i}>
                <span className="builder-seat-pos">{ReplayEngine.positionsForCount(count)[i]}</span>
                <input
                  className="builder-seat-name"
                  aria-label={'Player ' + (i + 1) + ' name'}
                  placeholder={`Player ${i + 1}`}
                  value={s.name}
                  maxLength={16}
                  onChange={e => setSeats(prev => prev.map((x, j) => j === i ? { ...x, name: e.target.value } : x))}
                />
                <label className="builder-seat-stack">
                  <span>Stack</span>
                  <input
                    type="number" min="0" step={stepFor(s.stack)} value={s.stack} aria-label={'Player ' + (i + 1) + ' stack'}
                    onChange={e => setSeats(prev => prev.map((x, j) => j === i ? { ...x, stack: e.target.value } : x))}
                  />
                </label>
                <span className="builder-cards-slot">
                  <button
                    className={'builder-cards-btn' + (s.cards ? ' has' : ' missing')}
                    aria-label={s.cards ? undefined : 'Add cards for player ' + (i + 1)}
                    onClick={() => setCardTarget(i)}
                  >
                    {s.cards
                      ? s.cards.map((c, k) => <PlayingCard key={k} card={c} size="xs" />)
                      : <span className="builder-cards-empty">+ cards</span>}
                  </button>
                  {s.cards && (
                    <button className="builder-cards-clear" onClick={() => setSeats(prev => prev.map((x, j) => j === i ? { ...x, cards: null } : x))} aria-label="Clear cards">×</button>
                  )}
                </span>
              </div>
            ))}
          </div>
          <div className="builder-hint">Equity appears when all active players have known hole cards.</div>
        </div>

        <div className="builder-foot">
          {badBlinds ? (
            <span className="builder-foot-note">Check the blinds</span>
          ) : noStack > 0 ? (
            <span className="builder-foot-note">{noStack} player{noStack === 1 ? '' : 's'} without a stack</span>
          ) : actions.length > 0 && played !== stakes ? (
            <span className="builder-foot-note">New blinds or stacks clear the recorded action</span>
          ) : missingCount > 0 && (
            <span className="builder-foot-note">{missingCount} player{missingCount === 1 ? '' : 's'} without cards</span>
          )}
          <button className="btn btn-primary" onClick={startActions} disabled={badBlinds || noStack > 0}>Enter action →</button>
        </div>

        {cardTarget != null && (
          <CardSelectOverlay
            title={`${seats[cardTarget].pos} hole cards`}
            maxCards={2}
            usedCards={usedCards.filter(c => !(seats[cardTarget].cards || []).some(x => x.v === c.v && x.s === c.s))}
            onConfirm={(cards) => { setSeats(prev => prev.map((x, j) => j === cardTarget ? { ...x, cards } : x)); setCardTarget(null); }}
            onClose={() => setCardTarget(null)}
          />
        )}
      </div>
      </div>
    );
  }

  // phase === 'actions'
  return (
    <div className="builder-layout">
    <div className="builder-table-col">
      <BuilderTable setup={setup} board={board} live={live} actingSeat={opts ? opts.seat : null} street={currentStreet} />
    </div>
    <div className="builder builder-actions">
      <div className="builder-head">
        <div>
          <div ref={title} tabIndex={-1} className="builder-title">Enter action · {ReplayEngine.STREET_NAMES[currentStreet]}</div>
          <div className="builder-sub">{actions.length} action{actions.length === 1 ? '' : 's'} recorded · pot {live ? fmt(live.pot) : 0}</div>
        </div>
        <div className="builder-head-btns">
          <button className="btn btn-ghost" onClick={() => setPhase('setup')}>← Setup</button>
          <button className="btn btn-ghost" onClick={undo} disabled={actions.length === 0 && currentStreet === 0}>Undo</button>
        </div>
      </div>

      <div className="builder-board-strip">
        <span className="builder-board-label">Board</span>
        {board.length === 0 && <span className="builder-board-empty">- preflop -</span>}
        {board.map((c, i) => <PlayingCard key={i} card={c} size="sm" />)}
      </div>

      {handDone ? (
        <div className="builder-finish">
          <div className="builder-finish-title">Hand complete</div>
          <div className="builder-finish-sub">
            {ReplayEngine.activeCount(live) === 1
              ? 'Everyone folded to the last player standing.'
              : 'Action reached showdown.'}
          </div>
          <div className="builder-finish-actions">
            <button className="btn btn-ghost" onClick={() => setPhase('setup')}>Edit setup</button>
            <button className="btn btn-primary" onClick={finish}>Watch replay →</button>
          </div>
        </div>
      ) : needsDeal ? (
        <div className="builder-deal">
          <div className="builder-deal-msg">Betting complete for the {ReplayEngine.STREET_NAMES[currentStreet].toLowerCase()}.</div>
          <button className="btn btn-primary" onClick={dealNext}>
            Deal {ReplayEngine.STREET_NAMES[currentStreet + 1]} {currentStreet === 0 ? '(3 cards)' : '(1 card)'}
          </button>
        </div>
      ) : opts ? (
        <div className="builder-action-panel">
          <div className="builder-acting">
            Action on <strong>{ReplayEngine.nameOrPos(setup, opts.seat)}</strong>
            {setup.seats[opts.seat].name ? <span className="builder-acting-pos">{setup.seats[opts.seat].pos}</span> : null}
            {opts.toCall > opts.streetContrib && <span className="builder-tocall">to call {fmt(opts.callAmt)}</span>}
          </div>
          <div className="builder-action-btns">
            <button className="act-btn act-fold" onClick={() => pushAction('fold')}>Fold</button>
            {opts.canCheck
              ? <button className="act-btn act-check" onClick={() => pushAction('check')}>Check</button>
              : <button className="act-btn act-call" onClick={() => pushAction('call')}>Call {fmt(opts.callAmt)}</button>}
            {(opts.canBet || opts.canRaise) && (
              <div className="builder-bet-group">
                <div className="builder-quick">
                  {quickSizes().map(([lbl, amt]) => (
                    <button key={lbl} className="quick-btn" onClick={() => setBetAmt(String(amt))}>{lbl}<em>{fmt(amt)}</em></button>
                  ))}
                </div>
                <div className="builder-bet-commit">
                  <input
                    type="number"
                    className="builder-bet-input"
                    aria-label={opts.canBet ? 'Bet size' : 'Raise to'}
                    placeholder={opts.canBet ? `bet ≥ ${opts.minBet}` : `raise to ≥ ${opts.minRaiseTo}`}
                    value={betAmt}
                    min={opts.canBet ? opts.minBet : opts.minRaiseTo}
                    max={opts.maxTo}
                    step={stepFor(betAmt, opts.canBet ? opts.minBet : opts.minRaiseTo)}
                    onChange={e => setBetAmt(e.target.value)}
                  />
                  <button
                    className="act-btn act-raise"
                    disabled={!betAmt || parseFloat(betAmt) < (opts.canBet ? opts.minBet : opts.minRaiseTo)}
                    onClick={() => {
                      const amt = Math.min(parseFloat(betAmt), opts.maxTo);
                      pushAction(opts.canBet ? 'bet' : 'raise', amt);
                    }}
                  >
                    {opts.canBet ? 'Bet' : 'Raise to'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="builder-deal"><div className="builder-deal-msg">…</div></div>
      )}

      <ActionLog setup={setup} actions={actions} />

      <div className="builder-foot">
        <button className="btn btn-ghost" onClick={onCancel}>Discard</button>
        <button className="btn btn-primary" onClick={finish} disabled={actions.length === 0}>Finish & replay →</button>
      </div>

      {dealing && (
        <CardSelectOverlay
          title={`Deal the ${ReplayEngine.STREET_NAMES[currentStreet + 1].toLowerCase()}`}
          maxCards={dealing.need}
          usedCards={usedCards}
          onConfirm={confirmDeal}
          onClose={() => setDealing(false)}
        />
      )}
    </div>
    </div>
  );
}

function ActionLog({ setup, actions }) {
  if (actions.length === 0) return null;
  const byStreet = {};
  actions.forEach(a => { (byStreet[a.street] = byStreet[a.street] || []).push(a); });
  return (
    <div className="builder-log">
      {Object.keys(byStreet).map(st => (
        <div key={st} className="builder-log-street">
          <span className="builder-log-name">{ReplayEngine.STREET_NAMES[st]}</span>
          <div className="builder-log-items">
            {byStreet[st].map((a, i) => (
              <span key={i} className="builder-log-item">
                {ReplayEngine.nameOrPos(setup, a.seat)} {a.type}{(a.type === 'bet' || a.type === 'raise') ? ' ' + a.amount : ''}
              </span>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function makeSeats(n, bb) {
  const labels = ReplayEngine.positionsForCount(n);
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({ name: '', stack: String(100 * (bb || 2)), cards: null, pos: labels[i] });
  }
  return out;
}

// Top-level: builder → playback.
export function ReplayerView({ initialHand, onExit, onSaveToHistory, onSetFavorite, userMenu, themeToggle, historyDrawer, shareShort, header, onImport, draftRef, ownDraft, onNew }) {
  const draft = draftRef?.current;
  const loadedHand = useRef(initialHand);
  const [hand, setHand] = useState(() => draft ? draft.hand ?? null : initialHand ?? null);
  const [idx, setIdx] = useState(draft?.idx ?? 0);
  const [savedId, setSavedId] = useState(draft?.savedId ?? hand?.savedId ?? null);
  const [favorited, setFavorited] = useState(draft?.favorited ?? !!hand?.favorited);
  const favoriteRequest = useRef(null);
  const [saving, setSaving] = useState(false);
  const [toast, flashToast, clearToast] = useFlash(2600);
  const [showShare, setShowShare] = useState(false);
  const [shareUrl, setShareUrl] = useState('');
  const [leaving, setLeaving] = useState(false);

  const frames = useMemo(() => {
    if (!hand) return [];
    const twice = hand.board?.length === 5 && hand.board2?.length === 5 && !!(hand.runResults || hand.won);
    try {
      const base = ReplayEngine.buildReplay(hand.setup, hand.actions, hand.board, twice);
      const last = base[base.length - 1];
      if (twice && !last.handOver) return base.concat(buildRunTwiceFrames(last, hand));
      return base;
    } catch { return []; }
  }, [hand]);

  const frame = frames[idx] || null;
  const equity = useFrameEquity(hand ? hand.setup : { seats: [] }, hand ? hand.board : [], frame);

  // Amount won shown on this frame: per-board on a run-twice result frame,
  // otherwise the total on the final frame.
  const resultWon = useMemo(() => {
    if (!frame) return null;
    if (frame.runResult) return frame.runResult.won;
    if (hand.won && idx === frames.length - 1) return hand.won;
    return null;
  }, [frame, idx, frames.length, hand]);

  // Winner highlight: from the recorded payout when we have one, else the best hand at showdown.
  const winners = useMemo(() => {
    if (!frame) return null;
    if (resultWon) return Object.keys(resultWon).filter(k => resultWon[k] > 0).map(Number);
    if (idx !== frames.length - 1 || hand.won) return null;
    const active = [];
    for (let i = 0; i < hand.setup.seats.length; i++) if (!frame.folded[i]) active.push(i);
    return active.length === 1 ? active : showdownWinners(hand, frame, active);
  }, [frame, idx, frames.length, hand, resultWon]);

  const go = useCallback((n) => {
    setIdx(Math.max(0, Math.min(frames.length - 1, n)));
  }, [frames.length]);

  // Keyboard navigation
  useEffect(() => {
    if (!hand || showShare) return;
    function onKey(e) {
      // Alt+Left and Cmd+Left are the browser's Back. An open dialog keeps its own keys.
      if (e.altKey || e.ctrlKey || e.metaKey || document.querySelector('[role="dialog"], dialog[open]')) return;
      const tag = (document.activeElement && document.activeElement.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); go(idx - 1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); go(idx + 1); }
      else if (e.key === 'Home') { e.preventDefault(); go(0); }
      else if (e.key === 'End') { e.preventDefault(); go(frames.length - 1); }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hand, idx, frames.length, go, showShare]);

  // entered here and stored nowhere else
  const unsaved = !!hand && !savedId && !hand.sample && !hand.temporary && hand !== initialHand;
  useEffect(() => {
    // A look at another hand should leave an unfinished one intact.
    if (draftRef && hand) draftRef.current = { hand, idx, savedId, favorited, unsaved, builder: draftRef.current?.builder };
  }, [draftRef, hand, idx, savedId, favorited, unsaved]);

  const openHand = useCallback(next => {
    favoriteRequest.current = null;
    setSaving(false);
    clearToast(null);
    setShowShare(false);
    setHand(next);
    setIdx(0);
    setSavedId(next?.savedId ?? null);
    setFavorited(!!next?.favorited);
  }, [clearToast]);

  // History can replace the current hand without leaving this view.
  useEffect(() => {
    if (initialHand && loadedHand.current !== initialHand) openHand(initialHand);
    loadedHand.current = initialHand;
  }, [initialHand, openHand]);

  function startNew() {
    setLeaving(false);
    onNew?.();
    openHand(null);
  }

  async function toggleFavorite() {
    if (!hand || favoriteRequest.current) return;
    const request = {};
    favoriteRequest.current = request;
    setSaving(true);
    let reason;
    try {
      if (savedId && onSetFavorite) {
        const ok = await onSetFavorite(savedId, !favorited);
        if (ok === false) throw new Error();
      } else {
        const summary = buildReplaySummary(hand, frames, equity);
        const id = await onSaveToHistory({ ...hand }, summary);
        if (id === undefined) return; // signed out, the sign-in dialog is open
        if (typeof id !== 'string') { reason = id?.error; throw new Error(); }
        if (favoriteRequest.current !== request) return;
        setSavedId(id);
      }
      if (favoriteRequest.current !== request) return;
      setFavorited(!favorited);
      flashToast(favorited ? 'Removed from favorites' : 'Added to favorites');
    } catch {
      if (favoriteRequest.current === request) flashToast(reason || 'Could not update favorites. Try again.');
    } finally {
      if (favoriteRequest.current === request) {
        favoriteRequest.current = null;
        setSaving(false);
      }
    }
  }

  function openShare() {
    if (!hand) return;
    setShareUrl(buildReplayShareUrl(hand));
    setShowShare(true);
  }

  const accountEl = (
    <>
      {themeToggle}
      {userMenu}
    </>
  );

  if (!hand) {
    return (
      <div className="replayer">
        <ReplayerHeader header={header} onExit={onExit} title="Hand Replayer" shortTitle="Replayer" account={accountEl} />
        <div className="replayer-builder-wrap">
          <HandBuilder draftRef={draftRef} onImport={onImport}
            onSample={() => openHand({ ...exampleReplay, sample: true })}
            onComplete={(setup, actions, board) => {
              if (draftRef) draftRef.current = null;
              openHand({ setup, actions, board });
            }}
            onCancel={() => { if (draftRef) draftRef.current = null; onExit(); }} />
        </div>
        {historyDrawer}
      </div>
    );
  }

  return (
    <div className="replayer">
      <ReplayerHeader
        header={header}
        sample={hand.sample}
        onExit={onExit}
        title="Hand Replayer"
        shortTitle="Replayer"
        account={accountEl}
        actions={
          <>
            <button className="btn btn-ghost btn-share" onClick={openShare} title="Share this hand via link">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" />
                <path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4" />
              </svg>
              Share
            </button>
            <button className="btn btn-ghost" onClick={() => unsaved || ownDraft?.current?.unsaved ? setLeaving(true) : startNew()}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 5v14" /><path d="M5 12h14" />
              </svg>
              New hand
            </button>
            {!hand.temporary && <button
              className={'btn ' + (favorited ? 'btn-primary' : 'btn-ghost')}
              onClick={toggleFavorite}
              disabled={saving}
              aria-busy={saving}
              title={favorited ? 'Remove from favorites' : 'Add to favorites'}
            >
              {favorited ? '✓ Favorited' : (
                <>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
                  </svg>
                  Favorite
                </>
              )}
            </button>}
          </>
        }
      />
      <div className="replayer-body">
        <div className="replayer-table-wrap">
          {frame && <ReplayTable setup={hand.setup} board={hand.board} board2={hand.board2} board3={hand.board3} frame={frame} equity={equity} winners={winners} resultWon={resultWon} />}
        </div>
        {frame && (
          <TransportBar
            idx={idx}
            total={frames.length}
            frame={frame}
            onFirst={() => go(0)}
            onPrev={() => go(idx - 1)}
            onNext={() => go(idx + 1)}
            onLast={() => go(frames.length - 1)}
          />
        )}
      </div>
      {toast && <div className="shared-toast" role="status">{toast}</div>}
      <ShareModal open={showShare} onClose={() => setShowShare(false)} url={shareUrl} short={shareShort} />
      {leaving && <ConfirmDialog title="Start a new hand?" action="Discard hand" onCancel={() => setLeaving(false)} onConfirm={startNew}>
        The hand you built isn’t in your library. Add it to favorites to keep it.
      </ConfirmDialog>}
      {historyDrawer}
    </div>
  );
}

// actions and account render in separate containers so phones can wrap the
// actions row while the account menu stays pinned on-screen
function ReplayerHeader({ header, onExit, title, shortTitle, actions, account, sample }) {
  if (header != null) return (
    <>
      {header}
      {actions && <div className="replayer-header-actions replay-actions-bar">
        <h1>{sample ? 'Sample hand' : title}</h1>
        {actions}
      </div>}
    </>
  );
  return (
    <div className="view-header replayer-header">
      <button className="btn btn-ghost view-back replayer-back" onClick={onExit}>
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M19 12H5" /><path d="M12 19l-7-7 7-7" /></svg>
        <span className="view-back-label">Back</span>
      </button>
      <span className="sv-header-sep" />
      <div className="brand-mark"><span className="accent">Poker</span>Lab</div>
      <span className="sv-mode-badge">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4" /></svg>
        <span className="view-title">
          <span className="view-title-long">{title}</span>
          {/* phones get the short name so the bar stays on one line */}
          <span className="view-title-short">{shortTitle || title}</span>
        </span>
      </span>
      {actions && <div className="replayer-header-actions">{actions}</div>}
      <div className="view-header-end replayer-header-account">{account}</div>
    </div>
  );
}

export function blindsLabel(setup) {
  const unit = setup.cents ? setup.currency || '$' : '';
  return `${unit}${fmtMoney(setup.sb, setup)}/${unit}${fmtMoney(setup.bb, setup)}`;
}

// Build the history-row summary for a saved replay.
export function buildReplaySummary(hand, _frames, equity) {
  const setup = hand.setup;
  const board = hand.board;
  // Imported hands specify a hero. For hand-built replays use the first known seat.
  const heroSeat = hand.hero != null && setup.seats[hand.hero] ? hand.hero : setup.seats.findIndex(s => s.cards?.length === 2);
  const nameOf = (i) => setup.seats[i].name || setup.seats[i].pos || `Player ${i + 1}`;
  const heroCards = heroSeat >= 0 ? setup.seats[heroSeat].cards : null;
  const heroEquity = (equity && heroSeat >= 0 && equity[heroSeat]) ? equity[heroSeat].equity : null;
  let topName = null, topEquity = -1;
  if (equity) {
    Object.keys(equity).forEach(i => {
      if (equity[i].equity > topEquity) { topEquity = equity[i].equity; topName = nameOf(Number(i)); }
    });
  }
  return {
    isReplay: true,
    playerCount: setup.seats.length,
    boardLen: board.length,
    boardPreview: board.slice(0, 5),
    heroCards,
    heroName: heroSeat >= 0 ? nameOf(heroSeat) : null,
    heroEquity,
    topName,
    topEquity: topEquity >= 0 ? topEquity : null,
    blindsLabel: blindsLabel(setup),
    actionCount: hand.actions.length,
  };
}

// re-exported from replayShare.js for back-compat
export { encodeReplay, decodeReplay };
export function readReplayFromUrl() {
  const h = window.location.hash || '';
  if (h.startsWith('#r=')) return decodeReplay(h.slice(3));
  return null;
}
export function buildReplayShareUrl(hand) {
  return window.location.origin + window.location.pathname + '#r=' + encodeReplay(hand);
}
