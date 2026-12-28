import { ConfirmDialog } from './ConfirmDialog.jsx';
import React, { useState, useRef, useEffect, useMemo } from 'react';
import { useLibrary } from './LibraryContext.jsx';
import { PlayingCard, EmptyCardSlot, SuitGlyph, SUIT_RED, SUIT_NAME, Chevron } from './Cards.jsx';

export const SUIT_ORDER = ['s', 'h', 'c', 'd'];
export const VALUE_ORDER = ['A','K','Q','J','T','9','8','7','6','5','4','3','2'];

// Keep keyboard actions inside the active picker and return focus to its trigger.
export function PickerDialog({ label, onClose, children, className = 'picker', style }) {
  const dialog = useRef(null);
  useEffect(() => {
    const previous = document.activeElement;
    dialog.current.focus({ preventScroll: true });
    return () => previous?.focus?.({ preventScroll: true });
  }, []);
  function handleKey(event) {
    if (event.defaultPrevented) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
    if (event.key !== 'Tab') return;
    const controls = [...dialog.current.querySelectorAll('button, input, a[href], select, textarea, [tabindex]')]
      .filter(el => !el.disabled && el.tabIndex >= 0);
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }
  return (
    <div ref={dialog} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} onKeyDown={handleKey} className={className} style={style}>
      {children}
    </div>
  );
}

export function CardGrid({ usedCards, selected, onPick }) {
  const usedSet = useMemo(() => new Set(usedCards.map(c => c.v + c.s)), [usedCards]);
  const selSet = useMemo(() => new Set(selected.map(c => c.v + c.s)), [selected]);

  return (
    <div className="picker-grid">
      {SUIT_ORDER.map(s => (
        <div key={s} className="picker-row">
          {VALUE_ORDER.map(v => {
            const card = { v, s };
            const id = v + s;
            const isUsed = usedSet.has(id) && !selSet.has(id);
            const isSelected = selSet.has(id);
            return (
              <button
                key={id}
                className={'pcard ' + (isUsed ? 'used ' : '') + (isSelected ? 'selected ' : '') + (SUIT_RED[s] ? 'red ' : 'ink ')}
                disabled={isUsed}
                aria-pressed={isSelected}
                onClick={() => onPick(card)}
                aria-label={(v === 'T' ? '10' : v) + ' of ' + SUIT_NAME[s]}
              >
                <span className={"pcard-rank" + (v === 'T' ? ' is-ten' : '')}>{v === 'T' ? '10' : v}</span>
                <span className="pcard-suit"><SuitGlyph suit={s} size={19} color="currentColor" /></span>
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

export function CardPicker({
  usedCards,
  selected,
  onPick,
  maxCards = 2,
  onClose,
  onClear,
  onConfirm,
  title = 'Pick 2 cards',
}) {
  return (
    <PickerDialog label={title} onClose={onClose}>
      <div className="picker-head">
        <div>
          <div className="picker-title">{title}</div>
          <div className="picker-sub">{selected.length} / {maxCards} selected</div>
        </div>
        <div className="picker-selected">
          {Array.from({ length: maxCards }).map((_, i) => (
            selected[i]
              ? <PlayingCard key={i} card={selected[i]} size="sm" />
              : <EmptyCardSlot key={i} size="sm" label="" />
          ))}
        </div>
      </div>

      <CardGrid usedCards={usedCards} selected={selected} onPick={onPick}/>

      <div className="picker-foot">
        <button className="btn btn-ghost" onClick={onClear}>Clear</button>
        <div className="picker-foot-right">
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={selected.length !== maxCards} onClick={onConfirm}>Confirm</button>
        </div>
      </div>
    </PickerDialog>
  );
}

export const RANK_ORDER = ['A','K','Q','J','T','9','8','7','6','5','4','3','2'];
const RANK_VAL = {'A':14,'K':13,'Q':12,'J':11,'T':10,'9':9,'8':8,'7':7,'6':6,'5':5,'4':4,'3':3,'2':2};

export function rangeKey(r, c) {
  const a = RANK_ORDER[r], b = RANK_ORDER[c];
  if (r === c) return a + b;
  if (r < c) return a + b + 's';
  return b + a + 'o';
}

function comboCount(key) {
  if (key.length === 2) return 6;
  return key.endsWith('s') ? 4 : 12;
}

function buildHandRanking() {
  const all = [];
  for (let r = 0; r < 13; r++) for (let c = 0; c < 13; c++) all.push(rangeKey(r, c));
  function score(key) {
    const a = RANK_VAL[key[0]], b = RANK_VAL[key[1]];
    if (a === b) return 200 + a * 6;
    const high = Math.max(a, b), low = Math.min(a, b);
    const gap = high - low;
    let s = high * 4 + low * 2;
    if (key[2] === 's') s += 20;
    if (gap === 1) s += 8;
    else if (gap === 2) s += 4;
    else if (gap === 3) s += 2;
    return s;
  }
  all.sort((a, b) => score(b) - score(a));
  return all;
}
const HAND_RANKING = buildHandRanking();

function topRangeByPercent(pct) {
  if (pct <= 0) return [];
  const target = (pct / 100) * 1326;
  const out = [];
  let combos = 0;
  for (const k of HAND_RANKING) {
    out.push(k);
    combos += comboCount(k);
    if (combos >= target) break;
  }
  return out;
}

function combosFromKeys(keys) {
  let n = 0;
  for (const k of keys) n += comboCount(k);
  return n;
}

// Expand standard range notation ("44+, A2s+, K9s+, T9s, ATo+, A4s-A5s") into hand keys.
const RIDX = Object.fromEntries(RANK_ORDER.map((r, i) => [r, i])); // A=0 (best) … 2=12

function expandToken(tok) {
  tok = tok.trim();
  if (!tok) return [];
  if (tok.includes('-')) { // dash range, e.g. 55-99 or A4s-A5s
    const [a, b] = tok.split('-').map(s => s.trim());
    const out = [];
    if (a.length === 2 && a[0] === a[1]) {
      for (let i = Math.min(RIDX[a[0]], RIDX[b[0]]); i <= Math.max(RIDX[a[0]], RIDX[b[0]]); i++) out.push(RANK_ORDER[i] + RANK_ORDER[i]);
    } else {
      const hi = a[0], suit = a[2]; // same high card + suitedness, varying low card
      for (let i = Math.min(RIDX[a[1]], RIDX[b[1]]); i <= Math.max(RIDX[a[1]], RIDX[b[1]]); i++) out.push(hi + RANK_ORDER[i] + suit);
    }
    return out;
  }
  const plus = tok.endsWith('+');
  const core = plus ? tok.slice(0, -1) : tok;
  if (core.length === 2 && core[0] === core[1]) { // pair
    if (!plus) return [core];
    const out = [];
    for (let i = RIDX[core[0]]; i >= 0; i--) out.push(RANK_ORDER[i] + RANK_ORDER[i]);
    return out;
  }
  const hi = core[0], lo = core[1], suit = core[2]; // suited / offsuit
  if (!plus) return [hi + lo + suit];
  const out = [];
  for (let i = RIDX[lo]; i > RIDX[hi]; i--) out.push(hi + RANK_ORDER[i] + suit);
  return out;
}

export function expandNotation(notation) {
  const out = new Set();
  for (const tok of notation.split(',')) for (const k of expandToken(tok)) out.add(k);
  return [...out];
}

// Standard RFI (raise-first-in) opening ranges by position.
const POS_6MAX = [
  ['UTG',         '44+, A2s+, K9s+, Q9s+, J9s+, T9s, 98s, 87s, 76s, ATo+, KJo+'],
  ['UTG+1',       '22+, A2s+, K8s+, Q9s+, J9s+, T9s, 98s, 87s, 76s, 65s, 54s, ATo+, KTo+, QJo, JTo'],
  ['Cutoff',      '22+, A2s+, K6s+, Q8s+, J8s+, T8s+, 97s+, 86s+, 75s+, 65s, 54s, 43s, 32s, A8o+, A5o, KTo+, QTo+, JTo, T9o, 98o'],
  ['Button',      '22+, A2s+, K2s+, Q4s+, J6s+, T6s+, 95s+, 85s+, 74s+, 63s+, 53s+, 43s, 32s, A2o+, K7o+, Q9o+, J9o+, T9o, 98o'],
  ['Small Blind', '22+, A2s+, K2s+, Q3s+, J4s+, T4s+, 94s+, 84s+, 73s+, 63s+, 53s+, 43s, 32s, A2o+, K4o+, Q8o+, J9o+, T9o, 98o'],
];
const POS_9MAX = [
  ['UTG',         '77+, ATs+, A5s, KTs+, QTs+, J9s+, T9s, 98s, AQo+'],
  ['UTG+1',       '77+, ATs+, A5s, KTs+, QTs+, J9s+, T9s, 98s, AQo+'],
  ['UTG+2',       '77+, A8s+, A4s-A5s, K9s+, Q9s+, J9s+, T9s, 98s, AJo+'],
  ['Lojack',      '44+, A2s+, K9s+, Q9s+, J9s+, T9s, 98s, 87s, 76s, ATo+, KJo+'],
  ['Hijack',      '22+, A2s+, K8s+, Q9s+, J9s+, T9s, 98s, 87s, 76s, 65s, 54s, ATo+, KTo+, QJo, JTo'],
  ['Cutoff',      '22+, A2s+, K6s+, Q8s+, J8s+, T8s+, 97s+, 86s+, 75s+, 65s, 54s, 43s, 32s, A8o+, A5o, KTo+, QTo+, JTo, T9o, 98o'],
  ['Button',      '22+, A2s+, K2s+, Q4s+, J6s+, T6s+, 95s+, 85s+, 74s+, 63s+, 53s+, 43s, 32s, A2o+, K7o+, Q9o+, J9o+, T9o, 98o'],
  ['Small Blind', '22+, A2s+, K2s+, Q3s+, J4s+, T4s+, 94s+, 84s+, 73s+, 63s+, 53s+, 43s, 32s, A2o+, K4o+, Q8o+, J9o+, T9o, 98o'],
];

const PRESET_GROUPS = [
  { label: '6-max opening ranges', presets: POS_6MAX.map(([label, n]) => ({ label, keys: expandNotation(n) })) },
  { label: '9-max opening ranges', presets: POS_9MAX.map(([label, n]) => ({ label, keys: expandNotation(n) })) },
];

// Themed preset dropdown (replaces the native <select> so it matches the app).
function PresetMenu({ groups, onPick }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);
  return (
    <div className="preset-menu-wrap" ref={ref}>
      <button type="button" className="preset-trigger" onClick={() => setOpen(o => !o)}>
        Preset… <Chevron className="preset-caret" />
      </button>
      {open && (
        <div className="preset-menu">
          {groups.map(g => (
            <div key={g.label} className="preset-group">
              <div className="preset-group-label">{g.label}</div>
              {g.presets.map(p => (
                <button type="button" key={p.label} className="preset-item" onClick={() => { onPick(p); setOpen(false); }}>
                  {p.label}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// saved ranges dropdown, next to the presets
function MyRangesMenu({ lib, onPick }) {
  const [pending, setPending] = useState(null);
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);
  return (
    <div className="preset-menu-wrap" ref={ref}>
      <button type="button" className="preset-trigger" onClick={() => setOpen(o => !o)}>
        My ranges <Chevron className="preset-caret" />
      </button>
      {pending && <ConfirmDialog title="Delete saved range?" action="Delete range" onCancel={() => setPending(null)}
        onConfirm={async () => {
          const result = await lib.deleteRange(pending.id);
          if (result?.ok !== false) setPending(null);
          return result;
        }}>
        “{pending.name}” will be permanently removed from your saved ranges.
      </ConfirmDialog>}
      {open && (
        <div className="preset-menu myranges-menu">
          {lib.ranges.length === 0 ? (
            <div className="myranges-empty">{lib.rangesLoaded ? 'No saved ranges yet' : 'Loading…'}</div>
          ) : lib.ranges.map(r => (
            <div key={r.id} className="myrange-row">
              <button type="button" className="myrange-item" onClick={() => { onPick(r); setOpen(false); }}>
                <span className="myrange-name">{r.name}</span>
                <span className="myrange-count">{combosFromKeys(r.keys)} combos</span>
              </button>
              <button type="button" className="myrange-del" aria-label={`Delete ${r.name}`} title="Delete" onClick={() => setPending(r)}>×</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function RangePicker({ initial, onCancel, onSave }) {
  const [keys, setKeys] = useState(() => new Set(initial || []));
  const drag = useRef(null);
  const [focusIndex, setFocusIndex] = useState(0);
  const grid = useRef(null);
  const [scrollable, setScrollable] = useState(false);

  // In short windows a swipe must expose the lower rows without also
  // painting them. A tap still produces the normal mouse activation.
  useEffect(() => {
    const element = grid.current;
    const measure = () => setScrollable(element.scrollHeight > element.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  function toggle(k, mode) {
    setKeys(prev => {
      const n = new Set(prev);
      if (mode === 'on') n.add(k);
      else if (mode === 'off') n.delete(k);
      else { if (n.has(k)) n.delete(k); else n.add(k); }
      return n;
    });
  }

  useEffect(() => {
    const up = () => { drag.current = null; };
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  }, []);

  function startStroke(event, key, active) {
    if (event.button !== 0) return;
    event.preventDefault();
    const mode = active ? 'off' : 'on';
    drag.current = { mode, last: key };
    toggle(key, mode);
  }

  function paint(key) {
    if (key && drag.current && drag.current.last !== key) {
      drag.current.last = key;
      toggle(key, drag.current.mode);
    }
  }

  function moveFocus(event, index) {
    const step = { ArrowUp: -13, ArrowDown: 13, ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step) return;
    event.preventDefault();
    event.currentTarget.parentElement.children[index + step]?.focus();
  }

  const total = 1326;
  const totalCombos = useMemo(() => combosFromKeys(keys), [keys]);
  const pct = (totalCombos / total) * 100;

  function applyPreset(p) {
    if (p.keys === 'ALL') {
      const all = new Set();
      for (let r = 0; r < 13; r++) for (let c = 0; c < 13; c++) all.add(rangeKey(r, c));
      setKeys(all);
    } else {
      setKeys(new Set(p.keys));
    }
  }

  function onSliderChange(value) {
    const v = parseFloat(value);
    setKeys(new Set(topRangeByPercent(v)));
  }

  // account library: pick a saved range, or save this one
  const lib = useLibrary();
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [saveMsg, setSaveMsg] = useState(null); // { kind: 'ok' | 'err' | 'limit', text }
  const [saving, setSaving] = useState(false);
  const { available: libAvailable, rangesLoaded, refreshRanges } = lib;
  useEffect(() => { if (libAvailable && !rangesLoaded) refreshRanges(); }, [libAvailable, rangesLoaded, refreshRanges]);

  async function saveToLibrary(e) {
    e.preventDefault();
    const name = saveName.trim();
    if (!name || saving) return;
    setSaving(true);
    const res = await lib.saveRange(name, Array.from(keys));
    setSaving(false);
    if (res.ok) { setSaveMsg({ kind: 'ok', text: `Saved “${name}”` }); setSaveOpen(false); setSaveName(''); }
    else setSaveMsg({ kind: res.code === 'limit_reached' ? 'limit' : 'err', text: res.error || 'Could not save' });
  }

  return (
    <div className="picker-range">
      <div className="range-bar">
        <div className="picker-sub">{totalCombos} combos · {pct.toFixed(1)}%<span className="range-bar-tail"> of all hands</span></div>
        <div className="range-presets">
          <PresetMenu groups={PRESET_GROUPS} onPick={applyPreset} />
          {lib.available && <MyRangesMenu lib={lib} onPick={(r) => setKeys(new Set(r.keys))} />}
        </div>
      </div>

      <div className="range-slider-row">
        <span className="range-slider-label">Top</span>
        <input
          type="range"
          aria-label="Top percentage of hands"
          min="0"
          max="100"
          step="0.5"
          value={pct.toFixed(1)}
          onChange={e => onSliderChange(e.target.value)}
          className="range-slider"
        />
        <span className="range-slider-val">{pct.toFixed(1)}%</span>
      </div>

      <div ref={grid} className="rg-grid" role="group" aria-label="Starting hands. Use arrow keys to move and space to toggle."
        style={scrollable ? { touchAction: 'pan-y' } : undefined}
        onMouseLeave={() => { drag.current = null; }}
        onPointerUp={() => { drag.current = null; }}
        onPointerCancel={() => { drag.current = null; }}
        onPointerMove={event => {
          if (!drag.current || event.pointerType === 'mouse') return;
          const cell = document.elementFromPoint(event.clientX, event.clientY)?.closest('.rg-cell');
          if (cell && event.currentTarget.contains(cell)) paint(cell.dataset.hand);
        }}>
        {Array.from({ length: 13 }).map((_, r) => (
          Array.from({ length: 13 }).map((_, c) => {
            const k = rangeKey(r, c);
            const active = keys.has(k);
            const isPair = r === c;
            const isSuited = r < c;
            const baseClass = 'rg-cell ' + (isPair ? 'pair' : isSuited ? 'suited' : 'offsuit');
            let style = {};
            if (active) {
              if (isPair) style = { background: 'var(--gold-fill)', color: '#1a1208', fontWeight: 600 };
              else if (isSuited) style = { background: 'var(--blue)', color: 'var(--bg)', fontWeight: 500 };
              else style = { background: 'var(--rg-offsuit-on)', color: '#1a1208', fontWeight: 500 };
            }
            return (
              <button
                key={k}
                type="button"
                data-hand={k}
                tabIndex={focusIndex === r * 13 + c ? 0 : -1}
                onFocus={() => setFocusIndex(r * 13 + c)}
                onKeyDown={event => moveFocus(event, r * 13 + c)}
                aria-pressed={active}
                className={baseClass}
                style={style}
                onMouseDown={event => startStroke(event, k, active)}
                onMouseEnter={() => paint(k)}
                onPointerDown={event => {
                  if (event.pointerType === 'mouse' || (event.pointerType === 'touch' && scrollable)) return;
                  startStroke(event, k, active);
                }}
                onClick={event => { if (event.detail === 0) toggle(k); }}
              >
                <span>{k}</span>
              </button>
            );
          })
        ))}
      </div>

      {lib.available && (saveOpen || saveMsg) && (
        <div className="range-save-row">
          {saveOpen && (
            <form className="range-save-form" onSubmit={saveToLibrary}>
              <input
                className="range-save-input"
                value={saveName}
                onChange={e => setSaveName(e.target.value)}
                placeholder="Range name"
                maxLength={60}
                autoFocus
                aria-label="Range name"
              />
              <button type="submit" className="btn btn-primary" disabled={!saveName.trim() || saving}>{saving ? 'Saving…' : 'Save'}</button>
              <button type="button" className="btn btn-ghost" onClick={() => { setSaveOpen(false); setSaveMsg(null); }}>Cancel</button>
            </form>
          )}
          {saveMsg && (
            <div className={'range-save-msg ' + saveMsg.kind} role={saveMsg.kind === 'ok' ? 'status' : 'alert'}>
              {saveMsg.text}
              {saveMsg.kind === 'limit' && <button type="button" className="link-btn" onClick={lib.openPlans}>Upgrade to Pro</button>}
            </div>
          )}
        </div>
      )}

      <div className="picker-foot">
        <div className="picker-foot-left">
          <button className="btn btn-ghost" onClick={() => setKeys(new Set())}>Clear</button>
          {lib.available && (
            <button className="btn btn-ghost" disabled={keys.size === 0} onClick={() => { setSaveMsg(null); setSaveOpen(o => !o); }}>
              Save to My ranges
            </button>
          )}
        </div>
        <div className="picker-foot-right">
          <button className="btn btn-ghost" onClick={onCancel}>Cancel</button>
          <button className="btn btn-primary" disabled={keys.size === 0} onClick={() => onSave(Array.from(keys))}>Save range</button>
        </div>
      </div>
    </div>
  );
}
