import { act, render, screen, fireEvent } from '@testing-library/react';
import { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { ModalDialog } from './ConfirmDialog.jsx';
import { CardPicker, PickerDialog, RangePicker, rangeKey, expandNotation } from './Pickers.jsx';

const comboCount = (k) => (k.length === 2 ? 6 : k.endsWith('s') ? 4 : 12);

const cellEls = (container) => [...container.querySelectorAll('.rg-cell')];
const cellFor = (container, key) => cellEls(container).find((el) => el.textContent === key);
// active cells carry inline fontWeight, inactive ones no inline style
const activeKeys = (container) =>
  cellEls(container).filter((el) => el.style.fontWeight !== '').map((el) => el.textContent);
const subText = (container) => container.querySelector('.picker-sub').textContent;
const setSlider = (container, value) =>
  fireEvent.change(container.querySelector('.range-slider'), { target: { value } });
// React synthesizes onMouseEnter from native mouseover
const enterCell = (container, key) => fireEvent.mouseOver(cellFor(container, key));

function renderRange(initial = []) {
  const onCancel = vi.fn();
  const onSave = vi.fn();
  const utils = render(<RangePicker initial={initial} onCancel={onCancel} onSave={onSave} />);
  return { ...utils, onCancel, onSave };
}

describe('RangePicker', () => {
  it('is a body for the seat picker, with no frame or title of its own', () => {
    const { container } = renderRange(['AA']);
    expect(container.querySelector('.picker')).toBeNull();
    expect(container.querySelector('.picker-title')).toBeNull();
    expect(container.querySelector('.picker-range > .range-bar .picker-sub')).not.toBeNull();
    expect(container.querySelector('.range-bar .range-presets')).not.toBeNull();
  });

  it('renders the 13x13 grid and the combo/percent readout for the initial range', () => {
    const { container } = renderRange(['AA', 'AKs']);
    expect(cellEls(container)).toHaveLength(169);
    expect(subText(container)).toBe('10 combos · 0.8% of all hands');
    expect(activeKeys(container).sort()).toEqual(['AA', 'AKs']);
  });

  it('gates Save on a non-empty selection and saves the picked keys', () => {
    const { container, onSave } = renderRange([]);
    const save = screen.getByRole('button', { name: 'Save range' });
    expect(save).toBeDisabled();
    fireEvent.mouseDown(cellFor(container, 'AA'));
    fireEvent.mouseUp(window);
    expect(save).toBeEnabled();
    fireEvent.click(save);
    expect(onSave).toHaveBeenCalledWith(['AA']);
  });

  it('Clear empties the selection and disables Save', () => {
    const { container } = renderRange(['AA', 'KK']);
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(activeKeys(container)).toEqual([]);
    expect(subText(container)).toBe('0 combos · 0.0% of all hands');
    expect(screen.getByRole('button', { name: 'Save range' })).toBeDisabled();
  });

  it('Cancel calls onCancel without saving', () => {
    const { onCancel, onSave } = renderRange(['AA']);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('mouseDown toggles a cell on, a second mouseDown toggles it off', () => {
    const { container } = renderRange([]);
    fireEvent.mouseDown(cellFor(container, 'AA'));
    fireEvent.mouseUp(window);
    expect(activeKeys(container)).toEqual(['AA']);
    fireEvent.mouseDown(cellFor(container, 'AA'));
    fireEvent.mouseUp(window);
    expect(activeKeys(container)).toEqual([]);
  });

  it('lets touch scroll a clipped range without painting and restores painting when it fits', () => {
    let resize;
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback) { resize = callback; }
      observe() {}
      disconnect() {}
    });
    try {
      const { container } = renderRange();
      const grid = container.querySelector('.rg-grid');
      const touch = () => fireEvent(cellFor(container, 'AA'), Object.assign(
        new Event('pointerdown', { bubbles: true, cancelable: true }),
        { pointerType: 'touch', button: 0 },
      ));
      Object.defineProperty(grid, 'scrollHeight', { value: 400 });
      act(() => resize());
      expect(grid.style.touchAction).toBe('pan-y');
      touch();
      fireEvent.pointerCancel(grid);
      expect(activeKeys(container)).toEqual([]);

      Object.defineProperty(grid, 'clientHeight', { value: 400 });
      act(() => resize());
      expect(grid.style.touchAction).toBe('');
      touch();
      expect(activeKeys(container)).toEqual(['AA']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('drag-paints cells until mouseup, after which hover does nothing', () => {
    const { container } = renderRange([]);
    fireEvent.mouseDown(cellFor(container, 'AA'));
    enterCell(container, 'KK');
    expect(activeKeys(container).sort()).toEqual(['AA', 'KK']);
    fireEvent.mouseUp(window);
    enterCell(container, 'QQ');
    expect(activeKeys(container).sort()).toEqual(['AA', 'KK']);
  });

  it('a fast drag also paints the cells it jumps over', () => {
    const { container } = renderRange([]);
    fireEvent.mouseDown(cellFor(container, 'AA'));
    enterCell(container, 'A2s');
    expect(activeKeys(container)).toHaveLength(13);
    enterCell(container, '22');
    fireEvent.mouseUp(window);
    expect(activeKeys(container)).toHaveLength(25);
    fireEvent.mouseDown(cellFor(container, '22')); // erase the last column again
    enterCell(container, 'A2s');
    fireEvent.mouseUp(window);
    expect(activeKeys(container)).toEqual(Array.from({ length: 12 }, (_, i) => rangeKey(0, i)));
  });

  it('a fast diagonal drag stays on the line', () => {
    const { container } = renderRange([]);
    fireEvent.mouseDown(cellFor(container, '32o'));
    enterCell(container, 'AKo');
    fireEvent.mouseUp(window);
    expect(activeKeys(container)).toEqual(Array.from({ length: 12 }, (_, i) => rangeKey(i + 1, i)));
  });

  it('drag starting on an active cell erases instead of painting', () => {
    const { container } = renderRange(['AA', 'KK', 'QQ']);
    fireEvent.mouseDown(cellFor(container, 'AA'));
    enterCell(container, 'KK');
    fireEvent.mouseUp(window);
    expect(activeKeys(container)).toEqual(['QQ']);
  });

  it('counts 6 combos for a pair, 4 suited, 12 offsuit', () => {
    const { container } = renderRange([]);
    fireEvent.mouseDown(cellFor(container, 'AA'));
    fireEvent.mouseUp(window);
    expect(subText(container)).toBe('6 combos · 0.5% of all hands');
    fireEvent.mouseDown(cellFor(container, 'AKs'));
    fireEvent.mouseUp(window);
    expect(subText(container)).toBe('10 combos · 0.8% of all hands');
    fireEvent.mouseDown(cellFor(container, 'AKo'));
    fireEvent.mouseUp(window);
    expect(subText(container)).toBe('22 combos · 1.7% of all hands');
  });

  it('slider at 100 selects all 169 hands (1326 combos), at 0 clears', () => {
    const { container } = renderRange([]);
    setSlider(container, '100');
    expect(activeKeys(container)).toHaveLength(169);
    expect(subText(container)).toBe('1326 combos · 100.0% of all hands');
    expect(container.querySelector('.range-slider-val').textContent).toBe('100.0%');
    setSlider(container, '0');
    expect(activeKeys(container)).toEqual([]);
    expect(subText(container)).toBe('0 combos · 0.0% of all hands');
  });

  it('slider boundaries pin the head of the hand ranking', () => {
    const { container } = renderRange([]);
    setSlider(container, '0.1');
    expect(activeKeys(container)).toEqual(['AA']);
    setSlider(container, '0'); // ['AA'] already reads 0.5%, so a 0.5 change would be deduped
    setSlider(container, '0.5');
    expect(activeKeys(container).sort()).toEqual(['AA', 'KK']);
    setSlider(container, '1.3');
    expect(activeKeys(container).sort()).toEqual(['AA', 'KK', 'QQ']);
  });

  it('ranks hands by strength, not every pair first', () => {
    const { container } = renderRange([]);
    setSlider(container, '5');
    expect(activeKeys(container).sort()).toEqual(expandNotation('88+, AJs+, KQs, AKo').sort());
    setSlider(container, '10');
    expect(activeKeys(container).sort()).toEqual(expandNotation('77+, A9s+, KTs+, QTs+, AJo+, KQo').sort());
  });

  it('larger top-% ranges contain smaller ones', () => {
    const { container } = renderRange([]);
    let prev = [];
    for (const pct of ['1', '5', '20', '60', '100']) {
      setSlider(container, pct);
      const cur = new Set(activeKeys(container));
      expect(prev.every((k) => cur.has(k))).toBe(true);
      prev = [...cur];
    }
  });

  it('top-% ranges meet the combo target minimally and match the readout', () => {
    const { container } = renderRange([]);
    for (const pct of [1, 5, 25, 50]) {
      setSlider(container, String(pct));
      const keys = activeKeys(container);
      const sum = keys.reduce((n, k) => n + comboCount(k), 0);
      const target = (pct / 100) * 1326;
      expect(parseInt(subText(container), 10)).toBe(sum);
      expect(sum).toBeGreaterThanOrEqual(target);
      // dropping the last-ranked key must fall below the target
      expect(Math.max(...keys.map(comboCount))).toBeGreaterThan(sum - target);
    }
  });

  it('leaves the slider where it was put until the range is edited another way', () => {
    const { container } = renderRange([]);
    const slider = container.querySelector('.range-slider');
    for (const pct of ['5', '8', '20', '40']) {
      setSlider(container, pct);
      expect(slider.value).toBe(pct);
    }
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(Number(slider.value)).toBe(0);
  });

  it('preset menu lists both table sizes and closes on outside mousedown', () => {
    const { container } = renderRange(['AA']);
    fireEvent.click(screen.getByRole('button', { name: /preset/i }));
    const groups = [...container.querySelectorAll('.preset-group')];
    expect(groups.map((g) => g.querySelector('.preset-group-label').textContent)).toEqual([
      '6-max opening ranges',
      '9-max opening ranges',
    ]);
    expect(groups.map((g) => g.querySelectorAll('.preset-item').length)).toEqual([5, 8]);
    fireEvent.mouseDown(document.body);
    expect(container.querySelector('.preset-menu')).toBeNull();
    expect(activeKeys(container)).toEqual(['AA']);
  });

  it('applies the 6-max UTG preset, replacing the selection, and closes the menu', () => {
    const { container } = renderRange(['72o']);
    fireEvent.click(screen.getByRole('button', { name: /preset/i }));
    fireEvent.click(screen.getAllByRole('button', { name: 'UTG' })[0]);
    const expected = expandNotation('44+, A2s+, K9s+, Q9s+, J9s+, T9s, 98s, 87s, 76s, ATo+, KJo+');
    expect(activeKeys(container).sort()).toEqual(expected.sort());
    expect(container.querySelector('.preset-menu')).toBeNull();
  });

  it('every position preset paints a non-empty range of valid keys that matches the readout', () => {
    const { container } = renderRange([]);
    const trigger = screen.getByRole('button', { name: /preset/i });
    const valid = new Set();
    for (let r = 0; r < 13; r++) for (let c = 0; c < 13; c++) valid.add(rangeKey(r, c));
    const labels = [];
    const combosAt = [];
    for (let i = 0; i < 13; i++) {
      fireEvent.click(trigger);
      const items = [...container.querySelectorAll('.preset-item')];
      expect(items).toHaveLength(13);
      labels.push(items[i].textContent);
      fireEvent.click(items[i]);
      const keys = activeKeys(container);
      expect(keys.length).toBeGreaterThan(0);
      expect(keys.every((k) => valid.has(k))).toBe(true);
      const sum = keys.reduce((n, k) => n + comboCount(k), 0);
      // a typo key (e.g. 'AKundefined') would inflate the readout past the painted cells
      expect(parseInt(subText(container), 10)).toBe(sum);
      combosAt.push(sum);
    }
    expect(labels).toEqual([
      'UTG', 'UTG+1', 'Cutoff', 'Button', 'Small Blind',
      'UTG', 'UTG+1', 'UTG+2', 'Lojack', 'Hijack', 'Cutoff', 'Button', 'Small Blind',
    ]);
    // later positions open wider within each table size
    expect(combosAt[3]).toBeGreaterThan(combosAt[0]);
    expect(combosAt[4]).toBeGreaterThan(combosAt[0]);
    expect(combosAt[11]).toBeGreaterThan(combosAt[5]);
    expect(combosAt[12]).toBeGreaterThan(combosAt[5]);
  });
});

const AS = { v: 'A', s: 's' };
const KD = { v: 'K', s: 'd' };

function renderCards(props = {}) {
  const fns = { onPick: vi.fn(), onClose: vi.fn(), onClear: vi.fn(), onConfirm: vi.fn() };
  const utils = render(<CardPicker usedCards={[]} selected={[]} {...fns} {...props} />);
  return { ...utils, ...fns };
}

describe('CardPicker', () => {
  it('renders 52 card buttons, the default title and the selection count', () => {
    const { container } = renderCards();
    expect(container.querySelectorAll('.pcard')).toHaveLength(52);
    expect(screen.getByText('Pick 2 cards')).toBeInTheDocument();
    expect(screen.getByText('0 / 2 selected')).toBeInTheDocument();
  });

  it('disables used cards and ignores clicks on them', () => {
    const { onPick } = renderCards({ usedCards: [AS] });
    const btn = screen.getByRole('button', { name: 'A of spades' });
    expect(btn).toBeDisabled();
    expect(btn.className).toContain('used');
    fireEvent.click(btn);
    expect(onPick).not.toHaveBeenCalled();
  });

  it('keeps a used card clickable when it is part of the current selection', () => {
    const { onPick } = renderCards({ usedCards: [AS], selected: [AS] });
    const btn = screen.getByRole('button', { name: 'A of spades' });
    expect(btn).toBeEnabled();
    expect(btn.className).toContain('selected');
    expect(btn.className).not.toContain('used');
    fireEvent.click(btn);
    expect(onPick).toHaveBeenCalledWith({ v: 'A', s: 's' });
  });

  it('calls onPick with the clicked card', () => {
    const { onPick } = renderCards();
    fireEvent.click(screen.getByRole('button', { name: 'K of diamonds' }));
    expect(onPick).toHaveBeenCalledWith({ v: 'K', s: 'd' });
  });

  it('renders the T rank as 10', () => {
    renderCards();
    const rank = screen.getByRole('button', { name: '10 of hearts' }).querySelector('.pcard-rank');
    expect(rank.textContent).toBe('10');
    expect(rank.className).toContain('is-ten');
  });

  it('enables Confirm only at exactly maxCards selections', () => {
    const onConfirm = vi.fn();
    const noop = vi.fn();
    const { rerender } = render(
      <CardPicker usedCards={[]} selected={[AS]} onPick={noop} onClose={noop} onClear={noop} onConfirm={onConfirm} />
    );
    const confirm = screen.getByRole('button', { name: 'Confirm' });
    expect(confirm).toBeDisabled();
    expect(screen.getByText('1 / 2 selected')).toBeInTheDocument();
    rerender(
      <CardPicker usedCards={[]} selected={[AS, KD]} onPick={noop} onClose={noop} onClear={noop} onConfirm={onConfirm} />
    );
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('fills the selected tray and leaves remaining slots empty', () => {
    const { container } = renderCards({ selected: [AS] });
    const tray = container.querySelector('.picker-selected');
    expect(tray.children).toHaveLength(2);
    expect(tray.children[0].textContent).toBe('A');
    expect(tray.children[1].textContent).toBe('');
  });

  it('Clear and Cancel call onClear and onClose', () => {
    const { onClear, onClose } = renderCards();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

it('exposes the range as keyboard-accessible pressed buttons with one tab stop', () => {
  const { container } = renderRange(['AA']);
  const cell = key => cellFor(container, key);
  expect(cell('AA')).toHaveAttribute('aria-pressed', 'true');
  expect(cellEls(container).filter(el => el.tabIndex === 0)).toEqual([cell('AA')]);
  fireEvent.keyDown(cell('AA'), { key: 'ArrowRight' });
  expect(cell('AKs')).toHaveFocus();
  fireEvent.keyDown(cell('AKs'), { key: 'ArrowDown' });
  expect(cell('KK')).toHaveFocus();
  fireEvent.click(cell('KK'), { detail: 0 });
  expect(cell('KK')).toHaveAttribute('aria-pressed', 'true');
  expect(cellEls(container).filter(el => el.tabIndex === 0)).toEqual([cell('KK')]);
});

describe('PickerDialog keyboard', () => {
  const onClose = vi.fn();
  function Example({ covered }) {
    const [created, create] = useState(false);
    return <>
      <button>Behind</button>
      <PickerDialog label="Share" onClose={onClose}>
        <button>Copy</button>
        {!created && <button onClick={() => create(true)}>Create</button>}
        <input type="file" hidden/>
      </PickerDialog>
      {covered && <ModalDialog title="On top" onCancel={() => {}}>Preview</ModalDialog>}
    </>;
  }
  const press = (key, target = document.body) => fireEvent.keyDown(target, { key });

  it('keeps working after the focused button is removed', () => {
    onClose.mockClear();
    render(<Example/>);
    const create = screen.getByRole('button', { name: 'Create' });
    create.focus();
    fireEvent.click(create);
    expect(document.body).toHaveFocus();
    press('Tab');
    expect(screen.getByRole('button', { name: 'Copy' })).toHaveFocus();
    document.activeElement.blur();
    press('Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('skips the hidden file input when Tab wraps around', () => {
    render(<Example/>);
    const create = screen.getByRole('button', { name: 'Create' });
    create.focus();
    press('Tab', create);
    expect(screen.getByRole('button', { name: 'Copy' })).toHaveFocus();
  });

  it('leaves keys alone while another dialog is on top', () => {
    onClose.mockClear();
    render(<Example covered/>);
    document.activeElement.blur();
    press('Escape');
    expect(onClose).not.toHaveBeenCalled();
  });
});
