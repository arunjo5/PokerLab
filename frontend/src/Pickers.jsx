import { ConfirmDialog } from './ConfirmDialog.jsx';
import React, { useState, useRef, useCallback, useEffect, useMemo } from 'react';
import { useLibrary } from './LibraryContext.jsx';
import { PlayingCard, EmptyCardSlot, SuitGlyph, SUIT_RED, SUIT_NAME, Chevron } from './Cards.jsx';
import { expandNotation, POS_6MAX, POS_9MAX, RIDX } from './openingRanges.js';

export { expandNotation };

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
    const controls = [...dialog.current.querySelectorAll('button, input, a[href], select, textarea, summary, [tabindex]')]
      .filter(el => !el.disabled && !el.hidden && el.tabIndex >= 0);
    const first = controls[0], last = controls.at(-1), active = document.activeElement;
    const outside = !dialog.current.contains(active);
    if (event.shiftKey && (outside || active === first || active === dialog.current)) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && (outside || active === last)) {
      event.preventDefault();
      first?.focus();
    }
  }
  // Keys go to the page once the focused button is disabled or removed.
  useEffect(() => {
    const stray = event => {
      const top = [...document.querySelectorAll('[aria-modal="true"]')].at(-1);
      if (event.target === document.body && top === dialog.current) handleKey(event);
    };
    document.addEventListener('keydown', stray);
    return () => document.removeEventListener('keydown', stray);
  });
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

export function rangeKey(r, c) {
  const a = RANK_ORDER[r], b = RANK_ORDER[c];
  if (r === c) return a + b;
  if (r < c) return a + b + 's';
  return b + a + 'o';
}

// grid row and column of a hand key; offsuit hands sit below the diagonal
const cellOf = (key) => (key[2] === 'o' ? [RIDX[key[1]], RIDX[key[0]]] : [RIDX[key[0]], RIDX[key[1]]]);

function comboCount(key) {
  if (key.length === 2) return 6;
  return key.endsWith('s') ? 4 : 12;
}

// strongest first, by all-in equity against three random hands
const HAND_RANKING = (
  'AA KK QQ JJ TT AKs 99 AQs AKo AJs KQs 88 ATs AQo KJs QJs KTs AJo KQo QTs A9s 77 ATo JTs KJo A8s K9s QJo A7s ' +
  'KTo Q9s A5s 66 QTo A6s J9s A9o A4s T9s K8s JTo A3s K7s A8o Q8s K9o A2s J8s K6s 55 T8s A7o 98s Q9o K5s A5o ' +
  'J9o Q7s T9o K4s A6o A4o K8o J7s Q6s T7s K3s 97s 87s A3o 44 Q5s K7o K2s Q8o Q4s J8o A2o T8o K6o J6s 76s 98o ' +
  'T6s 86s Q3s 96s J5s K5o Q2s J4s 33 Q7o 65s K4o 75s J7o J3s T5s T7o 85s Q6o 87o 95s 97o K3o T4s J2s 54s Q5o ' +
  '64s T3s K2o 22 74s Q4o T2s 84s 76o 94s J6o 86o T6o 53s 96o 93s Q3o J5o 63s 43s 92s Q2o 73s J4o 65o 83s 75o ' +
  '52s 82s 85o T5o J3o 95o 42s 54o 62s T4o J2o 72s 64o 32s T3o 74o 84o T2o 94o 53o 93o 63o 43o 92o 73o 83o 52o ' +
  '82o 42o 62o 72o 32o'
).split(' ');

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

const PRESET_GROUPS = [
  { label: '6-max opening ranges', presets: POS_6MAX.map(([label, n]) => ({ label, keys: expandNotation(n) })) },
  { label: '9-max opening ranges', presets: POS_9MAX.map(([label, n]) => ({ label, keys: expandNotation(n) })) },
];

// Escape closes the open menu first. Focus may be on the dialog itself, so listen on the document.
function useMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const trigger = useRef(null);
  const close = useCallback(() => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.target.closest?.('dialog')) return;
      e.preventDefault();
      close();
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open, close]);
  return { open, setOpen, close, ref, trigger };
}

// Themed preset dropdown (replaces the native <select> so it matches the app).
function PresetMenu({ groups, onPick }) {
  const { open, setOpen, close, ref, trigger } = useMenu();
  return (
    <div className="preset-menu-wrap" ref={ref}>
      <button ref={trigger} type="button" className="preset-trigger" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        Preset… <Chevron className="preset-caret" />
      </button>
      {open && (
        <div className="preset-menu">
          {groups.map(g => (
            <div key={g.label} className="preset-group">
              <div className="preset-group-label">{g.label}</div>
              {g.presets.map(p => (
                <button type="button" key={p.label} className="preset-item" onClick={() => { onPick(p); close(); }}>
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
  const { open, setOpen, close, ref, trigger } = useMenu();
  return (
    <div className="preset-menu-wrap" ref={ref}>
      <button ref={trigger} type="button" className="preset-trigger" aria-expanded={open} onClick={() => setOpen(o => !o)}>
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
          {lib.rangesError && <div className="myranges-empty" role="alert">
            Couldn’t load your ranges. <button type="button" className="link-btn" onClick={lib.refreshRanges}>Try again</button>
          </div>}
          {lib.ranges.length === 0 ? (
            !lib.rangesError && <div className="myranges-empty">{lib.rangesLoaded ? 'No saved ranges yet' : 'Loading…'}</div>
          ) : lib.ranges.map(r => (
            <div key={r.id} className="myrange-row">
              <button type="button" className="myrange-item" onClick={() => { onPick(r); close(); }}>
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

export function RangePicker({ initial, draftRef, onCancel, onSave }) {
  const [keys, setKeys] = useState(() => new Set(draftRef?.current || initial || []));
  // keeps the painted range while the Hand tab is open
  useEffect(() => { if (draftRef) draftRef.current = [...keys]; }, [draftRef, keys]);
  const [top, setTop] = useState(null); // slider position behind the current selection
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

  // the browser reports about one position per frame, so fill the line from the last cell
  function paint(key) {
    const stroke = drag.current;
    if (!key || !stroke || stroke.last === key) return;
    const [r, c] = cellOf(stroke.last), [r2, c2] = cellOf(key);
    const steps = Math.max(Math.abs(r2 - r), Math.abs(c2 - c));
    for (let i = 1; i <= steps; i++) {
      toggle(rangeKey(r + Math.round((r2 - r) * i / steps), c + Math.round((c2 - c) * i / steps)), stroke.mode);
    }
    stroke.last = key;
  }

  function moveFocus(event, index) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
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
    const next = new Set(topRangeByPercent(parseFloat(value)));
    setKeys(next);
    setTop({ value, keys: next });
  }

  // account library: pick a saved range, or save this one
  const lib = useLibrary();
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [saveMsg, setSaveMsg] = useState(null); // { kind: 'ok' | 'err' | 'limit', text, pro }
  const [saving, setSaving] = useState(false);
  const saveButton = useRef(null);
  function closeSave() {
    setSaveOpen(false);
    saveButton.current?.focus({ preventScroll: true });
  }
  const { available: libAvailable, rangesLoaded, refreshRanges } = lib;
  useEffect(() => { if (libAvailable && !rangesLoaded) refreshRanges(); }, [libAvailable, rangesLoaded, refreshRanges]);

  async function saveToLibrary(e) {
    e.preventDefault();
    const name = saveName.trim();
    if (!name || saving) return;
    setSaving(true);
    const res = await lib.saveRange(name, Array.from(keys));
    setSaving(false);
    if (res.ok) { setSaveMsg({ kind: 'ok', text: `Saved “${name}”` }); closeSave(); setSaveName(''); }
    else setSaveMsg({ kind: res.code === 'limit_reached' ? 'limit' : 'err', text: res.error || 'Could not save', pro: res.plan === 'pro' });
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
          value={top?.keys === keys ? top.value : pct.toFixed(1)}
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
            <form className="range-save-form" onSubmit={saveToLibrary}
              onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setSaveMsg(null); closeSave(); } }}>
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
              <button type="button" className="btn btn-ghost" onClick={() => { setSaveMsg(null); closeSave(); }}>Cancel</button>
            </form>
          )}
          {saveMsg && (
            <div className={'range-save-msg ' + saveMsg.kind} role={saveMsg.kind === 'ok' ? 'status' : 'alert'}>
              {saveMsg.text}
              {saveMsg.kind === 'limit' && (saveMsg.pro ? '. Delete one in My ranges to make space.' :
                <button type="button" className="link-btn" onClick={lib.openPlans}>Upgrade to Pro</button>)}
            </div>
          )}
        </div>
      )}

      <div className="picker-foot">
        <div className="picker-foot-left">
          <button className="btn btn-ghost" onClick={() => setKeys(new Set())}>Clear</button>
          {lib.available && (
            <button ref={saveButton} className="btn btn-ghost" disabled={keys.size === 0} onClick={() => { setSaveMsg(null); setSaveOpen(o => !o); }}>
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
