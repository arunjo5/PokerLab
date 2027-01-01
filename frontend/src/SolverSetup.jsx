// Solver — Setup screen. Compact heads-up felt + configuration panel: board,
// both ranges/hands, pot, stack, and the discretised bet-size set, then Solve.
import React, { useState, useMemo, useRef, useEffect } from 'react';
import { PlayingCard, EmptyCardSlot, SuitGlyph, CardChip, SUIT_RED, BoardStrip } from './Cards.jsx';
import { PickerDialog, RangePicker } from './Pickers.jsx';
import { Backdrop } from './Backdrop.jsx';
import { RangeThumbnail } from './solverBits.jsx';
import { combosFromKeys, equityMatchup, fmt } from './solverEngine.js';
import { Info } from './Info.jsx';
import { Menu } from './Menu.jsx';
import { PRIOR_WEIGHT } from './sessionStats.js';
import { selectedRead, tableLabel } from './opponentReads.js';
import { riverBoard, oopKeys, ipKeys, spot as exampleSpot } from './playgroundExample.js';
import { Play } from 'lucide-react';
import { useReturnFocus } from './hooks.js';

// the villain's first river decisions the exploit mode can lock
export const TENDENCIES = [
  { id: 'bet', label: 'Bets when checked to', hits: 'bet', opps: 'betOpp', explain: 'How often the villain bets the river when nobody has bet yet, including when first to act.' },
  { id: 'fold', label: 'Folds to a bet', hits: 'fold', opps: 'faced', explain: 'How often the villain folds the first time they face a river bet.' },
  { id: 'raise', label: 'Raises a bet', hits: 'raise', opps: 'faced', explain: 'How often the villain raises the first time they face a river bet. Calls are the rest.' },
];

const SUIT_ORDER_S = ['s', 'h', 'c', 'd'];
const SUIT_NAMES = { s: 'spades', h: 'hearts', c: 'clubs', d: 'diamonds' };
const VALUE_ORDER_S = ['A', 'K', 'Q', 'J', 'T', '9', '8', '7', '6', '5', '4', '3', '2'];

// Deal a whole street at once (flop = 3 cards, turn/river = 1) instead of
// opening a separate picker per board slot.
function BoardDealModal({ street, need, used, onConfirm, onCancel }) {
  const [cards, setCards] = useState([]);
  function toggle(c) {
    setCards((prev) => {
      const i = prev.findIndex((x) => x.v === c.v && x.s === c.s);
      if (i >= 0) { const n = [...prev]; n.splice(i, 1); return n; }
      if (prev.length < need) return [...prev, c];
      return prev;
    });
  }
  return (
    <Backdrop onClose={onCancel}>
      <PickerDialog label={'Deal ' + street} onClose={onCancel} style={{ width: 760 }}>
        <div className="picker-head">
          <div>
            <div className="picker-title">Deal {street}</div>
            <div className="picker-sub">{cards.length} / {need} card{need === 1 ? '' : 's'} selected</div>
          </div>
          <div className="picker-selected">
            {Array.from({ length: need }).map((_, i) => (cards[i] ? <PlayingCard key={i} card={cards[i]} size="sm" /> : <EmptyCardSlot key={i} size="sm" label="" />))}
          </div>
        </div>
        <HandCardGrid used={used} selected={cards} onToggle={toggle} />
        <div className="picker-foot">
          <button className="btn btn-ghost" onClick={() => setCards([])}>Clear</button>
          <div className="picker-foot-right">
            <button className="btn btn-ghost" onClick={onCancel}>Cancel</button>
            <button className="btn btn-primary" disabled={cards.length !== need} onClick={() => onConfirm(cards)}>Deal {street}</button>
          </div>
        </div>
      </PickerDialog>
    </Backdrop>
  );
}

function HandCardGrid({ used, selected, onToggle }) {
  const usedSet = new Set(used.map((c) => c.v + c.s));
  const selSet = new Set(selected.map((c) => c.v + c.s));
  return (
    <div className="picker-grid">
      {SUIT_ORDER_S.map((s) => (
        <div key={s} className="picker-row">
          {VALUE_ORDER_S.map((v) => {
            const id = v + s;
            const isUsed = usedSet.has(id) && !selSet.has(id);
            const isSel = selSet.has(id);
            return (
              <button key={id} disabled={isUsed} aria-label={(v === 'T' ? '10' : v) + ' of ' + SUIT_NAMES[s]} aria-pressed={isSel}
                className={'pcard ' + (isUsed ? 'used ' : '') + (isSel ? 'selected ' : '') + (SUIT_RED[s] ? 'red ' : 'ink ')}
                onClick={() => onToggle({ v, s })}>
                <span className={'pcard-rank' + (v === 'T' ? ' is-ten' : '')}>{v === 'T' ? '10' : v}</span>
                <span className="pcard-suit"><SuitGlyph suit={s} size={19} color="currentColor" /></span>
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function SidePickerModal({ side, label, used, initialMode, onCancel, onSave }) {
  const [mode, setMode] = useState(initialMode || (side.kind === 'hand' ? 'hand' : 'range'));
  const [cards, setCards] = useState(side.kind === 'hand' ? (side.cards || []).filter(Boolean) : []);
  const painted = useRef(null);
  function toggleCard(c) {
    setCards((prev) => {
      const i = prev.findIndex((x) => x.v === c.v && x.s === c.s);
      if (i >= 0) { const n = [...prev]; n.splice(i, 1); return n; }
      if (prev.length < 2) return [...prev, c];
      return prev;
    });
  }
  return (
    <Backdrop onClose={onCancel}>
      <PickerDialog label={label} onClose={onCancel} style={{ width: mode === 'range' ? 820 : 760 }}>
        <div className="picker-head">
          <div>
            <div className="picker-title">{label}</div>
            <div className="picker-sub">{mode === 'hand' ? `${cards.length} / 2 cards selected` : 'Drag to paint cells · click to toggle'}</div>
          </div>
          <div className="picker-mode">
            <button aria-pressed={mode === 'hand'} className={'picker-tab ' + (mode === 'hand' ? 'active' : '')} onClick={() => setMode('hand')}>Hand</button>
            <button aria-pressed={mode === 'range'} className={'picker-tab ' + (mode === 'range' ? 'active' : '')} onClick={() => setMode('range')}>Range</button>
          </div>
        </div>
        {mode === 'hand' ? (
          <>
            <div className="sv-hand-sel-row">
              {Array.from({ length: 2 }).map((_, i) => (cards[i] ? <PlayingCard key={i} card={cards[i]} size="sm" /> : <EmptyCardSlot key={i} size="sm" label="" />))}
            </div>
            <HandCardGrid used={used} selected={cards} onToggle={toggleCard} />
            <div className="picker-foot">
              <button className="btn btn-ghost" onClick={() => setCards([])}>Clear</button>
              <div className="picker-foot-right">
                <button className="btn btn-ghost" onClick={onCancel}>Cancel</button>
                <button className="btn btn-primary" disabled={cards.length !== 2} onClick={() => onSave({ kind: 'hand', cards })}>Confirm hand</button>
              </div>
            </div>
          </>
        ) : (
          <RangePicker initial={side.kind === 'range' ? side.keys : []} draftRef={painted} onCancel={onCancel} onSave={(keys) => onSave({ kind: 'range', keys })} />
        )}
      </PickerDialog>
    </Backdrop>
  );
}

function SeatHolding({ side }) {
  if (side.kind === 'hand' && (side.cards || []).filter(Boolean).length === 2) {
    return (
      <>
        <div className="sv-seat-cards"><PlayingCard card={side.cards[0]} size="sm" /><PlayingCard card={side.cards[1]} size="sm" /></div>
        <div className="sv-seat-meta">specific hand</div>
      </>
    );
  }
  return (
    <>
      <div className="sv-seat-thumb"><RangeThumbnail keys={side.keys || []} /></div>
      <div className="sv-seat-meta">{(side.keys || []).length ? combosFromKeys(side.keys) + ' combos' : 'not set'}</div>
    </>
  );
}

function SetupFelt({ board, oopSide, ipSide, pot, onDeal, onClearFrom }) {
  return (
    <div className="sv-felt-card">
      <div className="sv-felt">
        <div className="sv-felt-rim" />
        <div className="sv-felt-inner" />
        <div className="sv-seat sv-seat-oop">
          <div className="sv-seat-head"><span className="sv-pos-badge oop">OOP</span><span className="sv-seat-name">Out of position</span></div>
          <SeatHolding side={oopSide} />
        </div>
        <div className="sv-felt-center">
          <div className="sv-pot-pill"><span className="sv-pot-label">POT</span><span className="sv-pot-val">{fmt(pot)} bb</span></div>
          <div className="sv-board">
            <BoardStrip board={board} onDeal={onDeal} onClearFrom={onClearFrom} size="md" />
          </div>
        </div>
        <div className="sv-seat sv-seat-ip">
          <div className="sv-seat-head"><span className="sv-pos-badge ip">IP</span><span className="sv-seat-name">In position</span></div>
          <SeatHolding side={ipSide} />
        </div>
      </div>
    </div>
  );
}

function BetSizeChip({ size, onChange, onRemove }) {
  const [editing, setEditing] = useState(false);
  const shown = String(fmt(size.pct));
  const [val, setVal] = useState(shown);
  const ref = useRef(null);
  const [valueButton, returnFocus] = useReturnFocus(editing);
  useEffect(() => { if (editing && ref.current) ref.current.select(); }, [editing]);
  // leaving the field unchanged must keep the exact size
  function commit() {
    const n = parseFloat(val);
    if (n && val !== shown) onChange(Math.max(1, Math.min(900, Math.round(n))));
    setEditing(false);
  }
  return (
    <span className="sv-size-chip">
      {editing ? (
        <input ref={ref} className="sv-size-input" aria-label="Bet size as a percentage of the pot" inputMode="numeric" value={val} onChange={(e) => setVal(e.target.value)} onBlur={commit}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== 'Escape') return;
            e.preventDefault(); // Enter would press the button that gets the focus
            returnFocus();
            if (e.key === 'Enter') commit(); else setEditing(false);
          }} />
      ) : (
        <button ref={valueButton} className="sv-size-val" onClick={() => { setVal(shown); setEditing(true); }}>{shown}%</button>
      )}
      <button className="sv-size-x" onClick={onRemove} aria-label={`Remove ${shown}%`} title={`Remove ${shown}%`}>×</button>
    </span>
  );
}

const MAX_SIZES = 8; // the server saves no more

function BetSizeEditor({ spot, setSpot }) {
  const PRESETS = [33, 50, 75, 100, 125, 150];
  const full = spot.betSizes.length >= MAX_SIZES;
  function setSizes(next) { setSpot((s) => ({ ...s, betSizes: next.sort((a, b) => a.pct - b.pct) })); }
  function updateSize(id, pct) { setSizes(spot.betSizes.filter((b) => b.id === id || b.pct !== pct).map((b) => b.id === id ? { ...b, pct } : b)); }
  function removeSize(id) { setSizes(spot.betSizes.filter((b) => b.id !== id)); }
  function addSize(pct) {
    if (spot.betSizes.some((b) => b.pct === pct)) return;
    let n = 0; // strategies are stored by id, so take one that is free
    while (spot.betSizes.some((b) => b.id === 'b' + n)) n++;
    setSizes([...spot.betSizes, { id: 'b' + n, pct, on: true }]);
  }
  const present = new Set(spot.betSizes.map((b) => b.pct));
  return (
    <div className="sv-field">
      <div className="sv-field-label">Bet sizes <span className="sv-field-hint">{full ? `Up to ${MAX_SIZES} bet sizes` : 'Select a percentage to edit it'}</span></div>
      <div className="sv-size-chips">
        {spot.betSizes.slice().sort((a, b) => a.pct - b.pct).map((b) => (
          <BetSizeChip key={b.id} size={b} onChange={(p) => updateSize(b.id, p)} onRemove={() => removeSize(b.id)} />
        ))}
        <button aria-pressed={spot.allIn} className={'sv-allin-chip' + (spot.allIn ? ' on' : '')} onClick={() => setSpot((s) => ({ ...s, allIn: !s.allIn }))}>All-in</button>
      </div>
      <div className="sv-preset-row">
        <span className="sv-preset-lbl">Add</span>
        {PRESETS.map((p) => (<button key={p} className="sv-preset-chip" disabled={full || present.has(p)} onClick={() => addSize(p)}>{p}%</button>))}
      </div>
    </div>
  );
}

function NumField({ label, hint, value, onChange, suffix }) {
  return (
    <div className="sv-field sv-field-num">
      <div className="sv-field-label">{label}{hint && <span className="sv-field-hint">{hint}</span>}</div>
      <div className="sv-num-wrap">
        <input className="sv-num-input" aria-label={label} type="number" min="0" value={value === '' ? '' : Number(value.toFixed(4))}
          onChange={(e) => onChange(e.target.value === '' ? '' : Math.max(0, parseFloat(e.target.value) || 0))} />
        {suffix && <span className="sv-num-suffix">{suffix}</span>}
      </div>
    </div>
  );
}

function SideRow({ side, label, onEdit }) {
  const isHand = side.kind === 'hand' && (side.cards || []).filter(Boolean).length === 2;
  const hasRange = (side.keys || []).length > 0;
  const combos = isHand ? null : combosFromKeys(side.keys || []);
  const pct = isHand ? null : (combos / 1326 * 100).toFixed(0);
  return (
    <div className="sv-range-row">
      <div className="sv-range-thumb">
        {isHand
          ? <div className="sv-row-cards"><PlayingCard card={side.cards[0]} size="sm" /><PlayingCard card={side.cards[1]} size="sm" /></div>
          : <RangeThumbnail keys={side.keys || []} />}
      </div>
      <div className="sv-range-info">
        <div className="sv-range-title">
          <span className={'sv-pos-badge ' + (label === 'OOP' ? 'oop' : 'ip')}>{label}</span>
          {label === 'OOP' ? 'Out of position' : 'In position'}
        </div>
        <div className="sv-range-meta">{isHand ? 'Specific hand · 1 combo · solved as if the other player knew it' : hasRange ? `Range · ${combos} combos · ${pct}% of hands` : 'Choose a hand or range'}</div>
        {isHand ? (
          <button className="btn btn-ghost sv-edit-range" onClick={() => onEdit('hand')}>Edit hand</button>
        ) : hasRange ? (
          <button className="btn btn-ghost sv-edit-range" onClick={() => onEdit('range')}>Edit range</button>
        ) : (
          <div className="sv-set-btns">
            <button className="btn btn-ghost sv-edit-range" onClick={() => onEdit('hand')}>Hand</button>
            <button className="btn btn-ghost sv-edit-range" onClick={() => onEdit('range')}>Range</button>
          </div>
        )}
      </div>
    </div>
  );
}

const hasHolding = (side) => (side.kind === 'hand' ? (side.cards || []).filter(Boolean).length === 2 : (side.keys || []).length > 0);

function EquityReadout({ oopSide, ipSide, board }) {
  const eq = useMemo(() => equityMatchup(oopSide, ipSide, board), [oopSide, ipSide, board]);
  const live = (board || []).filter(Boolean).length;
  if (!eq.hero) {
    return (
      <div className="sv-equity-card">
        <div className="sv-equity-head"><div className="sv-field-label">Equity</div></div>
        <div className="sv-equity-empty">
          {hasHolding(oopSide) && hasHolding(ipSide)
            ? 'Nothing to run. All combos are blocked by the board or the opposing hand.'
            : 'Set a hand or range for both players to see their equity.'}
        </div>
      </div>
    );
  }
  const rows = [
    { label: 'OOP', side: oopSide, r: eq.hero, count: eq.heroCount },
    { label: 'IP', side: ipSide, r: eq.villain, count: eq.villCount },
  ];
  return (
    <div className="sv-equity-card">
      <div className="sv-equity-head">
        <div className="sv-field-label">Equity</div>
        <div className="sv-equity-meta">
          <span className={'sv-method ' + eq.method}>{eq.method === 'exact' ? 'exact' : 'simulated'}</span>
          {eq.method === 'simulated' && <span className="sv-equity-samples">{(eq.samples / 1000).toFixed(0)}k runouts</span>}
        </div>
      </div>
      <table className="sv-equity-table">
        <thead><tr><th>Player</th><th>Holding</th><th className="num">Win</th><th className="num">Tie</th><th className="num">Equity</th><th className="sv-eqbar-col"></th></tr></thead>
        <tbody>
          {rows.map(({ label, side, r, count }) => {
            const isHand = side.kind === 'hand' && (side.cards || []).filter(Boolean).length === 2;
            return (
              <tr key={label}>
                <td><span className="sv-eq-player"><span className={'sv-pos-badge ' + (label === 'OOP' ? 'oop' : 'ip')}>{label}</span></span></td>
                <td className="sv-eq-holding">
                  {isHand
                    ? <span className="sv-eq-cards"><CardChip card={side.cards[0]} /><CardChip card={side.cards[1]} /></span>
                    : <span className="sv-eq-rangelabel">Range · {count} combo{count === 1 ? '' : 's'}</span>}
                </td>
                <td className="num">{r.win.toFixed(1)}%</td>
                <td className="num">{r.tie.toFixed(1)}%</td>
                <td className="num sv-eq-equity">{r.equity.toFixed(1)}%</td>
                <td className="sv-eqbar-col"><div className="eq-track"><div className="eq-track-fill" style={{ width: r.equity + '%' }} /></div></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="sv-equity-foot">
        {live === 5
          ? 'Exact showdown equity on the complete board, after removing combos blocked by the board and the opposing hand.'
          : `Estimated over ${(eq.samples / 1000).toFixed(0)}k random runouts — set all 5 board cards for an exact result.`}
      </div>
    </div>
  );
}

const pct = (n, d) => (d > 0 ? Math.round((100 * n) / d) : null);
const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

function LockIcon() {
  return (
    <svg className="sv-tab-lock" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </svg>
  );
}

// GTO, or lock the villain's river tendencies (custom rates or an imported opponent) and best-respond
function VillainModel({ exploit, setExploit, pro, signedIn, opponents, openPlans }) {
  const on = exploit.mode === 'exploit';
  const set = (patch) => setExploit((e) => ({ ...e, ...patch }));
  const src = exploit.source;
  const list = opponents.list || [];
  // A profile is scoped to a selected unit and excludes ambiguous seats.
  // The all-imports list can legitimately differ even on the same day.
  const profile = src.kind === 'opponent' && src.profile && src.obs;
  const player = src.kind === 'opponent' && list.find(o => o.name === src.name);
  const latest = selectedRead(player, src.players);
  const live = src.kind === 'opponent' ? (src.obs || latest) : null;
  // the snapshot is what gets solved; newer imports need a re-pick
  const updated = !profile && src.obs && latest && Object.keys(latest).some(k => latest[k] !== src.obs[k]);
  const sizes = Object.entries(player?.tables || {});
  const options = [{ value: 'custom', label: 'Custom rates' }, ...list.map((o) => ({ value: 'opp:' + o.name, label: o.name, count: plural(o.hands, 'hand', 'hands') }))];
  if (profile) options.splice(1, 0, { value: 'profile', label: src.name, count: 'profile' });
  else if (src.kind === 'opponent' && !list.some((o) => o.name === src.name)) options.push({ value: 'opp:' + src.name, label: src.name, count: 'saved' });
  function pick(v, players) {
    if (v === 'profile') return;
    if (v === 'custom') { set({ source: { kind: 'custom' } }); return; }
    const name = v.slice(4);
    const record = list.find((x) => x.name === name);
    if (!record && src.kind === 'opponent' && src.name === name) return;
    set({ source: { kind: 'opponent', name, obs: selectedRead(record, players), ...(players && {players}) } });
  }
  return (
    <div className="sv-field sv-villain">
      <div className="sv-field-label">Villain model <span className="sv-field-hint">what the solver assumes about the other player</span></div>
      <div className="sv-villain-head">
        <div className="sv-layout-switch" role="tablist" aria-label="Villain model">
          <button type="button" role="tab" aria-selected={!on} className={'sv-layout-btn' + (!on ? ' active' : '')} onClick={() => set({ mode: 'gto' })}>GTO</button>
          <button type="button" role="tab" aria-selected={on} className={'sv-layout-btn' + (on ? ' active' : '')} onClick={() => set({ mode: 'exploit' })}>Exploit{!pro && <LockIcon />}</button>
        </div>
        {on && pro && (
          <div className="sv-villain-side">
            <span className="sv-villain-lbl">Villain is</span>
            <div className="sv-layout-switch" role="tablist" aria-label="Villain seat">
              {['OOP', 'IP'].map((seat) => (
                <button key={seat} type="button" role="tab" aria-selected={exploit.villain === seat} className={'sv-layout-btn' + (exploit.villain === seat ? ' active' : '')} onClick={() => set({ villain: seat })}>{seat}</button>
              ))}
            </div>
          </div>
        )}
      </div>
      {on && !pro && (
        <div className="share-pro-tease">
          <span>Pro models the villain using real river tendencies from your imports and solves your best response.</span>
          <button type="button" className="link-btn" onClick={openPlans}>{signedIn ? 'Upgrade' : 'See Pro'}</button>
        </div>
      )}
      {on && pro && (
        <>
          <div className="sv-villain-src">
            <span className="sv-villain-lbl">Tendencies from</span>
            <Menu label="Villain tendencies" value={profile ? 'profile' : src.kind === 'custom' ? 'custom' : 'opp:' + src.name} options={options} onChange={pick} />
            {!profile && (sizes.length > 1 || src.players) && <Menu label="Starting table size" value={src.players || ''}
              options={[{value:'',label:'All table sizes'},
                ...sizes.map(([n,row]) => ({value:n,label:tableLabel(n),count:plural(row.hands,'hand','hands')})),
                ...(src.players && !latest ? [{value:src.players,label:tableLabel(src.players),count:'saved'}] : [])]}
              onChange={size => pick('opp:' + src.name, size)}/>}
            {profile && <span className="sv-field-hint">Profile snapshot · {plural(profile.hands, 'hand', 'hands')}
              {src.context ? ' · ' + src.context : ''}. Other entries use all imports.</span>}
            {opponents.loading && <span className="sv-field-hint">Loading your imports…</span>}
            {!opponents.loading && opponents.error && <span className="sv-field-hint">{opponents.error}</span>}
            {!profile && !opponents.loading && !opponents.error && opponents.loaded && list.length === 0 && <span className="sv-field-hint">Import hands to model real opponents.</span>}
            {updated && <span className="sv-field-hint">Imports changed. <button type="button" className="link-btn" onClick={() => pick('opp:' + src.name, src.players)}>Use latest stats</button></span>}
            {!profile && src.obs && opponents.loaded && !opponents.error && !latest && <span className="sv-field-hint">Using saved stats. This opponent is no longer in your imports.</span>}
          </div>
          <div className="sv-tend-list">
            {TENDENCIES.map((t) => {
              if (src.kind === 'custom') {
                const v = exploit.custom[t.id];
                // folds, calls and raises share one decision
                const max = t.id === 'bet' ? 100 : 100 - exploit.custom[t.id === 'fold' ? 'raise' : 'fold'];
                return (
                  <div key={t.id} className="sv-tend-row">
                    <span className="sv-tend-label">{t.label}<Info label={t.label} text={t.explain} /></span>
                    <input type="range" className="sv-range" min="0" max={max} value={v} aria-label={t.label}
                      onChange={(e) => set({ custom: { ...exploit.custom, [t.id]: Number(e.target.value) } })} />
                    <span className="sv-tend-val">{v}%</span>
                  </div>
                );
              }
              const opps = live ? live[t.opps] : 0, hits = live ? live[t.hits] : 0;
              const p = pct(hits, opps);
              return (
                <div key={t.id} className="sv-tend-row">
                  <span className="sv-tend-label">{t.label}<Info label={t.label} text={t.explain} /></span>
                  <span className="sv-tend-obs">{p == null ? 'No data · uses GTO' : `${hits} of ${opps} · ${p}%`}</span>
                </div>
              );
            })}
          </div>
          <div className="sv-villain-note">
            {src.kind === 'custom'
              ? 'These rates lock the villain’s first river decision. Their later decisions stay at GTO. Fold and raise rates are for the bet nearest 75% pot. Bigger bets usually get more folds.'
              : `Small samples are pulled toward the GTO rate: rate = (n × observed + ${PRIOR_WEIGHT} × GTO) ÷ (n + ${PRIOR_WEIGHT}). The villain’s later decisions stay at GTO. Fold and raise rates are for the bet nearest 75% pot. Bigger bets usually get more folds.`}
          </div>
        </>
      )}
    </div>
  );
}

export function SetupView({ spot, setSpot, board, setBoard, oopSide, setOopSide, ipSide, setIpSide, onSolve,
  exploit = null, setExploit = () => {}, pro = false, signedIn = false, opponents = { list: [], loading: false, error: null, loaded: false }, openPlans = () => {} }) {
  const [boardDeal, setBoardDeal] = useState(false);
  const [sideEdit, setSideEdit] = useState(null);
  const filled = board.filter(Boolean).length;
  const boardComplete = filled === 5;
  const nextTarget = filled < 3 ? 3 : filled < 4 ? 4 : 5;
  const dealNeed = nextTarget - filled;
  const streetLabel = nextTarget === 3 ? 'flop' : nextTarget === 4 ? 'turn' : 'river';
  function dealBoard(cards) {
    setBoard((prev) => { const n = [...prev]; let k = prev.filter(Boolean).length; for (const c of cards) { if (k < 5) n[k++] = c; } return n; });
    setBoardDeal(false);
  }
  const onDealBoard = () => setBoardDeal(true);
  const onClearBoardFrom = (i) => setBoard((prev) => prev.map((c, j) => (j >= i ? null : c)));
  const sizeCount = spot.betSizes.length + (spot.allIn ? 1 : 0);
  const warning = !boardComplete ? 'Set all 5 board cards to solve.'
    : !hasHolding(oopSide) || !hasHolding(ipSide) ? 'Set a hand or range for both players.'
    : !(spot.pot > 0 && spot.stack > 0) ? 'Enter a positive pot and effective stack.'
    : !sizeCount ? 'Choose at least one bet size.' : '';
  const empty = !filled && !hasHolding(oopSide) && !hasHolding(ipSide);
  function tryExample() {
    setBoard(riverBoard);
    setOopSide({ kind: 'range', keys: oopKeys });
    setIpSide({ kind: 'range', keys: ipKeys });
    setSpot(exampleSpot);
  }
  function usedForSide(which) {
    const out = board.filter(Boolean);
    const other = which === 'OOP' ? ipSide : oopSide;
    if (other.kind === 'hand') out.push(...(other.cards || []).filter(Boolean));
    return out;
  }
  return (
    <div className="sv-setup">
      <div className="sv-setup-title">
        <h1>{exploit?.mode === 'exploit' && pro ? 'Exploit solver' : 'GTO river solver'}</h1>
        {empty && <button className="btn btn-ghost" onClick={tryExample}><Play size={14} aria-hidden="true" />Try sample spot</button>}
      </div>
      <div className="sv-setup-grid">
        <div className="sv-setup-left">
          <div className="sv-section-label">Spot preview</div>
          <SetupFelt board={board} oopSide={oopSide} ipSide={ipSide} pot={spot.pot} onDeal={onDealBoard} onClearFrom={onClearBoardFrom} />
          <EquityReadout oopSide={oopSide} ipSide={ipSide} board={board} />
          <div className="sv-scope-note">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="9" /><path d="M12 8h.01M11 12h1v4h1" />
            </svg>
            <div><strong>Heads-up river spots only.</strong> The solver compares both players’ strategies using the bet sizes you choose. Raises are pot-sized or all-in.</div>
          </div>
        </div>
        <div className="sv-setup-right">
          <div className="sv-section-label">Spot configuration</div>
          <div className="sv-config-card">
            <div className="sv-field">
              <div className="sv-field-label sv-board-label">
                <span>Board <span className="sv-field-hint">Deal all five cards</span></span>
                <button className="sv-clear-board" onClick={() => setBoard([null, null, null, null, null])}>Clear all</button>
              </div>
              <div className="sv-board-row">
                <BoardStrip board={board} onDeal={onDealBoard} onClearFrom={onClearBoardFrom} size="sm" />
              </div>
            </div>
            <div className="sv-divider" />
            <div className="sv-field sv-players-field">
              <div className="sv-field-label">Players <span className="sv-field-hint">Choose a hand or range for each player</span></div>
              <SideRow side={oopSide} label="OOP" onEdit={(mode) => setSideEdit({ which: 'OOP', mode })} />
              <SideRow side={ipSide} label="IP" onEdit={(mode) => setSideEdit({ which: 'IP', mode })} />
            </div>
            <div className="sv-divider" />
            <div className="sv-num-grid">
              <NumField label="Pot size" value={spot.pot} suffix="bb" onChange={(v) => setSpot((s) => ({ ...s, pot: v }))} />
              <NumField label="Effective stack" value={spot.stack} suffix="bb" onChange={(v) => setSpot((s) => ({ ...s, stack: v }))} />
            </div>
            <BetSizeEditor spot={spot} setSpot={setSpot} />
            {exploit && (
              <>
                <div className="sv-divider" />
                <VillainModel exploit={exploit} setExploit={setExploit} pro={pro} signedIn={signedIn} opponents={opponents} openPlans={openPlans} />
              </>
            )}
            <div className="sv-solve-row">
              <div className="sv-tree-summary">Tree · <strong>{sizeCount}</strong> bet size{sizeCount === 1 ? '' : 's'} · SPR {spot.pot ? (spot.stack / spot.pot).toFixed(1) : '—'}</div>
              <button className="btn btn-primary sv-solve-btn" disabled={!!warning} onClick={onSolve}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 3l14 9-14 9V3z" /></svg>
                Solve
              </button>
            </div>
            {warning && <div className="sv-solve-warn">{warning}</div>}
          </div>
        </div>
      </div>
      {boardDeal && (
        <BoardDealModal street={streetLabel} need={dealNeed} used={[...board, ...(oopSide.cards || []), ...(ipSide.cards || [])].filter(Boolean)}
          onConfirm={dealBoard} onCancel={() => setBoardDeal(false)} />
      )}
      {sideEdit && (
        <SidePickerModal label={sideEdit.which === 'OOP' ? 'Out-of-position holding' : 'In-position holding'}
          side={sideEdit.which === 'OOP' ? oopSide : ipSide} initialMode={sideEdit.mode} used={usedForSide(sideEdit.which)}
          onCancel={() => setSideEdit(null)}
          onSave={(next) => { (sideEdit.which === 'OOP' ? setOopSide : setIpSide)(next); setSideEdit(null); }} />
      )}
    </div>
  );
}
