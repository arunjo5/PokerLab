import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SiteHeader } from './Site.jsx';
import { SolverView } from './SolverView.jsx';

class FakeWorker {
  constructor() { FakeWorker.instances.push(this); this.onmessage = null; this.posted = []; this.terminated = false; }
  postMessage(m) { this.posted.push(m); }
  terminate() { this.terminated = true; }
}
FakeWorker.instances = [];

const VALS = ['A', 'K', 'Q', 'J', 'T', '9', '8', '7', '6', '5', '4', '3', '2'];
const SUIT_ROWS = ['s', 'h', 'c', 'd'];
const c = (v, s) => ({ v, s });
const BOARD = [c('2', 's'), c('7', 'h'), c('9', 'c'), c('J', 'd'), c('K', 's')];

function clickPickerCard(v, s) {
  const grid = document.querySelector('.picker-grid');
  fireEvent.click(grid.querySelectorAll('.pcard')[SUIT_ROWS.indexOf(s) * 13 + VALS.indexOf(v)]);
}

function dealStreet(slotIdx, cards) {
  fireEvent.click(document.querySelectorAll('.sv-board-row .board-strip-btn')[slotIdx]);
  cards.forEach((card) => clickPickerCard(card.v, card.s));
  fireEvent.click(document.querySelector('.picker-foot .btn-primary'));
}
function setBoard() {
  dealStreet(0, BOARD.slice(0, 3)); // flop button
  dealStreet(1, BOARD.slice(3, 4)); // turn
  dealStreet(2, BOARD.slice(4, 5)); // river
}

function setOopHandAhKh() {
  fireEvent.click(within(document.querySelectorAll('.sv-range-row')[0]).getByRole('button', { name: 'Hand' }));
  clickPickerCard('A', 'h');
  clickPickerCard('K', 'h');
  fireEvent.click(screen.getByRole('button', { name: 'Confirm hand' }));
}

function setIpRangeAA() {
  fireEvent.click(within(document.querySelectorAll('.sv-range-row')[1]).getByRole('button', { name: 'Range' }));
  fireEvent.mouseDown(screen.getByText('AA'));
  fireEvent.click(screen.getByRole('button', { name: 'Save range' }));
}

function renderReady() {
  const utils = render(<SolverView onExit={() => {}} theme="dark" onToggleTheme={() => {}} />);
  setBoard();
  setOopHandAhKh();
  setIpRangeAA();
  return utils;
}

const worker = () => FakeWorker.instances[0];
const msg = (data) => act(() => { worker().onmessage({ data }); });
const solveBtn = () => screen.getByRole('button', { name: 'Solve' });
const pctText = () => document.querySelector('.sv-solving-pct').textContent;

const fixtureResult = () => ({
  nodes: [{
    id: 'oop_first', actor: 'OOP', label: 'OOP — first to act',
    actions: [
      { id: 'check', kind: 'check', label: 'Check' },
      { id: 'b75', kind: 'bet', sizePct: 75, label: 'Bet 75%' },
    ],
  }],
  nodeSolves: { oop_first: { byKey: {}, combos: [], count: 0 } },
  meta: { potBb: 20, evOOP: 10, evIP: 9.9, exploitPctPot: 0.42, iterations: 256, sizeCount: 4 },
  trace: [5, 3, 1, 0.4],
});

beforeEach(() => {
  FakeWorker.instances = [];
  vi.stubGlobal('Worker', FakeWorker);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SolverView worker lifecycle', () => {
  it('creates one worker on mount and terminates it on unmount', () => {
    const { unmount } = render(<SolverView onExit={() => {}} theme="dark" onToggleTheme={() => {}} />);
    expect(FakeWorker.instances).toHaveLength(1);
    expect(worker().terminated).toBe(false);
    unmount();
    expect(worker().terminated).toBe(true);
  });
});

describe('runSolve', () => {
  it('posts the job and switches to the solving stage', () => {
    renderReady();
    fireEvent.click(solveBtn());
    expect(worker().posted).toHaveLength(1);
    const m = worker().posted[0];
    expect(m.jobId).toBe(1);
    expect(m.board).toEqual(BOARD);
    expect(m.oopKeys).toEqual(['AKs']);
    expect(m.ipKeys).toEqual(['AA']);
    expect(m.spot).toMatchObject({ pot: 20, stack: 80, allIn: true });
    expect(m.spot.betSizes.map((b) => b.pct)).toEqual([33, 75, 125]);
    expect(screen.getByText(/Running CFR iterations/)).toBeInTheDocument();
    expect(screen.queryByText('Spot configuration')).toBeNull();
  });

  it('posts an edited size in its place, not in its old one', () => {
    renderReady();
    fireEvent.click(document.querySelector('.sv-size-val')); // 33%
    const input = screen.getByLabelText('Bet size as a percentage of the pot');
    fireEvent.change(input, { target: { value: '150' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(solveBtn());
    expect(worker().posted[0].spot.betSizes.map((b) => b.pct)).toEqual([75, 125, 150]);
  });

  it('restricts a hand side to both card orderings and leaves a range side null', () => {
    renderReady();
    fireEvent.click(solveBtn());
    const { opts } = worker().posted[0];
    expect(opts.oopRestrict).toEqual(new Set(['AhKh', 'KhAh']));
    expect(opts.ipRestrict).toBeNull();
  });
});

describe('solving stage', () => {
  it('shows combo counts, tree size, and 0% before any progress', () => {
    renderReady();
    fireEvent.click(solveBtn());
    expect(document.querySelector('.sv-solving-sub').textContent).toBe('1 × 3 combos · 4-size tree · pot 20 bb');
    expect(pctText()).toBe('0%');
  });

  it('progress message updates pct, iterations, and exploitability', () => {
    renderReady();
    fireEvent.click(solveBtn());
    msg({ jobId: worker().posted[0].jobId, type: 'progress', iter: 128, total: 256, exploit: 1.5, pct: 0.5 });
    expect(pctText()).toBe('50%');
    const stats = document.querySelectorAll('.sv-solving-stat-val');
    expect(stats[0].textContent).toBe('128');
    expect(stats[1].textContent).toContain('1.50');
    expect(stats[2].textContent).toBe('256');
  });
});

describe('done / error messages', () => {
  it('done switches to results', () => {
    renderReady();
    fireEvent.click(solveBtn());
    msg({ jobId: 1, type: 'done', result: fixtureResult() });
    expect(screen.getByText('Decision node')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Re-solve' })).toBeInTheDocument();
  });

  it('done with an empty result shows the banner and returns to setup', () => {
    renderReady();
    fireEvent.click(solveBtn());
    msg({ jobId: 1, type: 'done', result: { empty: true } });
    expect(document.querySelector('.sv-error-banner').textContent).toBe('No live combos to solve — check the board and ranges.');
    expect(screen.getByText('Spot configuration')).toBeInTheDocument();
  });

  it('error shows the message, returns to setup, and a new solve clears it', () => {
    renderReady();
    fireEvent.click(solveBtn());
    msg({ jobId: 1, type: 'error', message: 'boom' });
    expect(document.querySelector('.sv-error-banner').textContent).toBe('boom');
    expect(screen.getByText('Spot configuration')).toBeInTheDocument();
    fireEvent.click(solveBtn());
    expect(document.querySelector('.sv-error-banner')).toBeNull();
  });
});

describe('a worker that cannot load', () => {
  const failed = (n) => act(() => FakeWorker.instances[n].onerror(new Event('error')));
  const banner = () => document.querySelector('.sv-error-banner');

  it('returns to setup with an error, and the next solve uses a new worker', () => {
    renderReady();
    fireEvent.click(solveBtn());
    failed(0);
    expect(screen.getByText('Spot configuration')).toBeInTheDocument();
    expect(banner()).toHaveTextContent('could not load');
    fireEvent.click(solveBtn());
    expect(FakeWorker.instances).toHaveLength(2);
    expect(FakeWorker.instances[1].posted).toHaveLength(1);
    expect(banner()).toBeNull();
    expect(screen.getByText(/Running CFR iterations/)).toBeInTheDocument();
    failed(1);
    expect(banner()).toHaveTextContent('could not load');
    expect(FakeWorker.instances).toHaveLength(2); // no loop on a missing file
  });

  it('keeps the spot when the worker fails before the first solve', () => {
    renderReady();
    failed(0);
    expect(banner()).toHaveTextContent('could not load');
    fireEvent.click(solveBtn());
    expect(FakeWorker.instances[1].posted[0]).toMatchObject({ board: BOARD, oopKeys: ['AKs'], ipKeys: ['AA'] });
  });
});

describe('jobId staleness guard', () => {
  it('ignores late messages from a superseded job', () => {
    renderReady();
    fireEvent.click(solveBtn());
    msg({ jobId: 1, type: 'done', result: fixtureResult() });
    fireEvent.click(screen.getByRole('button', { name: 'Re-solve' }));
    expect(worker().posted[1].jobId).toBe(2);
    msg({ jobId: 1, type: 'done', result: fixtureResult() });
    expect(screen.queryByText('Decision node')).toBeNull();
    expect(screen.getByText(/Running CFR iterations/)).toBeInTheDocument();
    msg({ jobId: 1, type: 'progress', iter: 200, total: 256, exploit: 1, pct: 0.9 });
    expect(pctText()).toBe('0%');
    msg({ jobId: 2, type: 'progress', iter: 64, total: 256, exploit: 2, pct: 0.25 });
    expect(pctText()).toBe('25%');
  });

  it('re-solve resets progress and result before posting', () => {
    renderReady();
    fireEvent.click(solveBtn());
    msg({ jobId: 1, type: 'progress', iter: 128, total: 256, exploit: 1.5, pct: 0.5 });
    msg({ jobId: 1, type: 'done', result: fixtureResult() });
    fireEvent.click(screen.getByRole('button', { name: 'Re-solve' }));
    expect(screen.queryByText('Decision node')).toBeNull();
    expect(pctText()).toBe('0%');
    expect(document.querySelectorAll('.sv-solving-stat-val')[0].textContent).toBe('0');
  });
});

describe('Header userMenu + theme toggle', () => {
  it('renders the userMenu in .sv-header-right next to the theme toggle', () => {
    render(<SolverView onExit={() => {}} theme="dark" onToggleTheme={() => {}} userMenu={<div data-testid="menu" />} />);
    const right = document.querySelector('.sv-header-right');
    expect(within(right).getByTestId('menu')).toBeInTheDocument();
    expect(within(right).getByRole('button', { name: 'Toggle theme' })).toBeInTheDocument();
  });

  it('omitting userMenu still renders the header with just the theme toggle', () => {
    render(<SolverView onExit={() => {}} theme="dark" onToggleTheme={() => {}} />);
    const right = document.querySelector('.sv-header-right');
    expect(right).not.toBeNull();
    expect(screen.queryByTestId('menu')).toBeNull();
    expect(within(right).getByRole('button', { name: 'Toggle theme' })).toBeInTheDocument();
  });

  it('theme toggle shows the sun icon (a circle) in dark mode', () => {
    render(<SolverView onExit={() => {}} theme="dark" onToggleTheme={() => {}} />);
    const btn = screen.getByRole('button', { name: 'Toggle theme' });
    expect(btn.querySelector('svg')).not.toBeNull();
    expect(btn.querySelector('svg circle')).not.toBeNull();
  });

  it('theme toggle shows the moon icon (no circle) in light mode and fires the callback', () => {
    const onToggleTheme = vi.fn();
    render(<SolverView onExit={() => {}} theme="light" onToggleTheme={onToggleTheme} />);
    const btn = screen.getByRole('button', { name: 'Toggle theme' });
    expect(btn.querySelector('svg')).not.toBeNull();
    expect(btn.querySelector('svg circle')).toBeNull();
    expect(btn.querySelector('svg path')).not.toBeNull();
    fireEvent.click(btn);
    expect(onToggleTheme).toHaveBeenCalledTimes(1);
  });
});

describe('solving sub-line + error banner structure', () => {
  it('the solving sub-line is three spans: combos, tree size, pot', () => {
    renderReady();
    fireEvent.click(solveBtn());
    const spans = document.querySelectorAll('.sv-solving-sub span');
    expect(spans).toHaveLength(3);
    expect(spans[0].textContent).toBe('1 × 3 combos');
    expect(spans[1].textContent).toBe('4-size tree');
    expect(spans[2].textContent).toBe('pot 20 bb');
  });

  it('the error banner renders an svg icon alongside the message text', () => {
    renderReady();
    fireEvent.click(solveBtn());
    msg({ jobId: 1, type: 'error', message: 'boom' });
    const banner = document.querySelector('.sv-error-banner');
    expect(banner.querySelector('svg')).not.toBeNull();
    expect(banner.textContent).toBe('boom');
  });
});

it('restores a sample spot with edits and can cancel a solve from the shared layout', () => {
  const draftRef = { current: null };
  const Nav = () => <div>App navigation</div>;
  const props = { header: <Nav/>, draftRef };
  const { unmount } = render(<SolverView {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Try sample spot' }));
  expect(solveBtn()).toBeEnabled();
  fireEvent.change(screen.getByLabelText('Pot size'), { target: { value: '70' } });
  unmount();
  draftRef.current = JSON.parse(JSON.stringify(draftRef.current));
  render(<SolverView {...props} />);
  expect(screen.getByText('App navigation')).toBeInTheDocument();
  expect(screen.getByLabelText('Pot size')).toHaveValue(70);
  expect(solveBtn()).toBeEnabled();
  fireEvent.click(solveBtn());
  const running = FakeWorker.instances.at(-1);
  expect(running.posted[0].board).toHaveLength(5);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel solve' }));
  expect(running.terminated).toBe(true);
  expect(solveBtn()).toBeEnabled();
  act(() => { running.onmessage({ data: { type: 'done', jobId: 1, result: fixtureResult() } }); });
  expect(solveBtn()).toBeEnabled();
});

it('Back in the site header returns to the spot before it leaves the solver', () => {
  const onExit = vi.fn();
  render(<SolverView onExit={onExit} header={<SiteHeader view="solver" navigate={() => {}} onBack={onExit}/>}/>);
  const back = () => fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  fireEvent.click(screen.getByRole('button', { name: 'Try sample spot' }));
  fireEvent.click(solveBtn());
  back(); // cancels the solve
  expect(worker().terminated).toBe(true);
  fireEvent.click(solveBtn());
  act(() => { FakeWorker.instances.at(-1).onmessage({ data: { type: 'done', jobId: 3, result: fixtureResult() } }); });
  expect(screen.getByRole('button', { name: 'Edit spot' })).toBeInTheDocument();
  back();
  expect(onExit).not.toHaveBeenCalled();
  expect(solveBtn()).toBeEnabled();
  back();
  expect(onExit).toHaveBeenCalledTimes(1);
});

it('prevents dealing a board card already assigned to a player', () => {
  render(<SolverView />);
  setOopHandAhKh();
  fireEvent.click(document.querySelector('.sv-board-row .board-strip-btn'));
  expect(screen.getByRole('button', { name: 'A of hearts' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'A of clubs' })).toBeEnabled();
});

it('disables solving a zero pot or an empty set of bet sizes', () => {
  render(<SolverView />);
  fireEvent.click(screen.getByRole('button', { name: 'Try sample spot' }));
  const pot = screen.getByLabelText('Pot size');
  fireEvent.change(pot, { target: { value: '0' } });
  expect(solveBtn()).toBeDisabled();
  fireEvent.change(pot, { target: { value: '25' } });
  expect(solveBtn()).toBeEnabled();
  for (const remove of screen.getAllByRole('button', { name: /^Remove/ })) fireEvent.click(remove);
  expect(solveBtn()).toBeDisabled();
  expect(screen.getByText('Choose at least one bet size.')).toBeInTheDocument();
});
