import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ReplayerView, buildReplaySummary, readReplayFromUrl, buildReplayShareUrl } from './Replayer.jsx';
import { encodeReplay, decodeReplay } from './replayShare.js';
import { ReplayEngine } from './replayerEngine.js';
import * as PokerEngine from './pokerEngine.js';

vi.mock('./pokerEngine.js', async (importOriginal) => ({
  ...(await importOriginal()),
  calculate: vi.fn(),
}));
const calcMock = PokerEngine.calculate;

const card = (s) => ({ v: s[0], s: s[1] });
const C = (str) => { const o = []; for (let i = 0; i < str.length; i += 2) o.push({ v: str[i], s: str[i + 1] }); return o; };

function mkSetup(n, opts = {}) {
  const labels = ReplayEngine.positionsForCount(n);
  const seats = [];
  for (let i = 0; i < n; i++) seats.push({ name: '', stack: opts.stack || 200, pos: labels[i], cards: null });
  if (opts.cards) Object.keys(opts.cards).forEach(k => { seats[k].cards = C(opts.cards[k]); });
  return { sb: opts.sb || 1, bb: opts.bb || 2, ante: opts.ante || 0, seats };
}
const mkHand = (setup, actions, board, extra = {}) =>
  ({ setup, actions, board, board2: null, won: null, runResults: null, ...extra });

const SHOWDOWN_ACTIONS = [
  { seat: 0, type: 'call', street: 0 }, { seat: 1, type: 'check', street: 0 },
  { seat: 1, type: 'check', street: 1 }, { seat: 0, type: 'check', street: 1 },
  { seat: 1, type: 'check', street: 2 }, { seat: 0, type: 'check', street: 2 },
  { seat: 1, type: 'check', street: 3 }, { seat: 0, type: 'check', street: 3 },
];
// heads-up check-down to the river: 12 frames, boardDealt 5 on the last
const showdownHand = (extra = {}, setupExtra = {}) =>
  mkHand(Object.assign(mkSetup(2, { cards: { 0: 'AhAd', 1: 'KsKc' } }), setupExtra), SHOWDOWN_ACTIONS, C('2c7h9dThJs'), extra);

const ritHand = () => mkHand(
  mkSetup(2, { stack: 50, cards: { 0: 'AhAd', 1: 'KsKc' } }),
  [{ seat: 0, type: 'raise', amount: 50, street: 0 }, { seat: 1, type: 'call', street: 0 }],
  C('2c7h9dThJs'),
  { board2: C('3c4d5h6s8c'), runResults: [{ run: 1, won: { 0: 100 } }, { run: 2, won: { 1: 100 } }] }
);

const HAND = {
  setup: {
    sb: 50,
    bb: 100,
    ante: 0,
    cents: false,
    seats: [
      { name: 'player_test01', stack: 10000, pos: 'BTN', cards: null },
      { name: 'player_test02', stack: 8000, pos: 'SB', cards: [card('Ah'), card('Kh')] },
      { name: 'player_test03', stack: 12000, pos: 'BB', cards: [card('Qd'), card('Qs')] },
    ],
  },
  actions: [
    { seat: 0, type: 'fold', street: 0 },
    { seat: 1, type: 'call', street: 0 },
    { seat: 2, type: 'check', street: 0 },
  ],
  board: [card('2c'), card('7d'), card('Jh')],
  board2: null,
  won: null,
  runResults: null,
};

const noop = () => {};
const show = (hand, props = {}) =>
  render(<ReplayerView initialHand={hand} onExit={noop} onSaveToHistory={noop} {...props} />);

const stepText = () => document.querySelector('.replay-step-count').textContent.replace(/\s+/g, ' ').trim();
const forward = () => fireEvent.click(screen.getByLabelText('Forward'));
const last = () => fireEvent.click(screen.getByLabelText('Last'));
const seatOf = (name) => screen.getByText(name).closest('.replay-seat');
const flushEquity = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });
const eqBySeat = (m) => calcMock.mockImplementation((players) => {
  const perPlayer = {};
  players.forEach((p, i) => { if (p) perPlayer[i] = { equity: m[i] ?? 0, win: m[i] ?? 0, tie: 0 }; });
  return { perPlayer, sims: 1 };
});

beforeEach(() => {
  global.fetch = vi.fn(() => Promise.resolve({ ok: false, json: async () => ({}) }));
  calcMock.mockReset();
  calcMock.mockImplementation((players) => {
    const perPlayer = {};
    const idxs = players.map((p, i) => (p ? i : null)).filter(i => i != null);
    idxs.forEach(i => { perPlayer[i] = { equity: 100 / idxs.length, win: 100 / idxs.length, tie: 0 }; });
    return { perPlayer, sims: 1 };
  });
});

const renderReplayer = () =>
  render(<ReplayerView initialHand={HAND} onExit={() => {}} onSaveToHistory={() => {}} />);

describe('ReplayerView', () => {
  it('renders the hand with seat names and nav controls', () => {
    renderReplayer();
    expect(screen.getByText('player_test02')).toBeInTheDocument();
    expect(screen.getByText('player_test03')).toBeInTheDocument();
    expect(screen.getByText('Blinds posted')).toBeInTheDocument();
    expect(screen.getByLabelText('Forward')).toBeInTheDocument();
  });

  it('advances the frame when Forward is clicked', () => {
    renderReplayer();
    expect(screen.getByText('Blinds posted')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Forward'));
    expect(screen.queryByText('Blinds posted')).not.toBeInTheDocument();
  });
});

describe('winners / resultWon selection', () => {
  it('recorded payout shows only on the last frame, formatted in cents', () => {
    show(showdownHand({ won: { 1: 13000 } }, { cents: true }));
    while (!screen.getByLabelText('Forward').disabled) {
      expect(document.querySelector('.replay-seat-win')).toBeNull();
      expect(document.querySelector('.replay-seat.winner')).toBeNull();
      forward();
    }
    expect(screen.getByText('+$130.00')).toBeInTheDocument();
    expect(seatOf('Player 2')).toHaveClass('winner');
    expect(seatOf('Player 1')).not.toHaveClass('winner');
  });

  it('recorded payout beats equity for the winner highlight', async () => {
    eqBySeat({ 0: 90, 1: 10 });
    show(showdownHand({ won: { 1: 200 } }));
    last();
    await flushEquity();
    expect(seatOf('Player 2')).toHaveClass('winner');
    expect(seatOf('Player 1')).not.toHaveClass('winner');
  });

  it('without a payout the best-equity seat wins at showdown', async () => {
    eqBySeat({ 0: 100, 1: 0 });
    show(showdownHand());
    last();
    await flushEquity();
    expect(seatOf('Player 1')).toHaveClass('winner');
    expect(seatOf('Player 2')).not.toHaveClass('winner');
  });

  it('tied hands highlight every tied seat', async () => {
    eqBySeat({ 0: 50, 1: 50 });
    show(showdownHand({}, mkSetup(2, { cards: { 0: 'AhKd', 1: 'AsKc' } })));
    last();
    await flushEquity();
    expect(seatOf('Player 1')).toHaveClass('winner');
    expect(seatOf('Player 2')).toHaveClass('winner');
  });

  it('highlights nobody while a hand at showdown is unknown', async () => {
    show(showdownHand({}, mkSetup(2, { cards: { 0: 'AhAd' } })));
    last();
    await flushEquity();
    expect(document.querySelector('.replay-seat.winner')).toBeNull();
  });

  it('highlights the winner of each side pot', async () => {
    eqBySeat({ 0: 100 });
    const setup = mkSetup(3, { cards: { 0: 'AsAh', 1: 'KsKh', 2: 'QsQh' } });
    setup.seats[0].stack = 50;
    show(mkHand(setup, [
      { seat: 0, type: 'raise', amount: 50, street: 0 }, { seat: 1, type: 'raise', amount: 200, street: 0 },
      { seat: 2, type: 'call', street: 0 },
    ], C('2c7d9h3s4d')));
    last();
    await flushEquity();
    expect([1, 2, 3].map(n => seatOf('Player ' + n).classList.contains('winner'))).toEqual([true, true, false]);
  });

  it('does not take a rounding error at decimal stakes for a side pot', async () => {
    eqBySeat({ 0: 100 });
    show(mkHand(mkSetup(2, { sb: 0.05, bb: 0.1, stack: 10, cards: { 0: 'AhAd', 1: 'KsKc' } }), [
      { seat: 0, type: 'raise', amount: 0.2, street: 0 }, { seat: 1, type: 'call', street: 0 },
      { seat: 1, type: 'bet', amount: 0.35, street: 1 }, { seat: 0, type: 'raise', amount: 1.1, street: 1 },
      { seat: 1, type: 'call', street: 1 }, ...SHOWDOWN_ACTIONS.slice(4),
    ], C('2c7h9dThJs')));
    last();
    await flushEquity();
    expect(seatOf('Player 1')).toHaveClass('winner');
    expect(seatOf('Player 2')).not.toHaveClass('winner');
  });

  it('a fold-out crowns the last seat standing before the river', () => {
    show(mkHand(mkSetup(3, { cards: { 2: 'QdQs' } }), [
      { seat: 0, type: 'fold', street: 0 }, { seat: 1, type: 'fold', street: 0 },
    ], []));
    expect(document.querySelector('.replay-seat.winner')).toBeNull();
    forward();
    expect(document.querySelector('.replay-seat.winner')).toBeNull();
    last();
    expect(seatOf('Player 3')).toHaveClass('winner');
    expect(seatOf('Player 1')).not.toHaveClass('winner');
    expect(seatOf('Player 2')).not.toHaveClass('winner');
  });

  it('a run-twice hand saved without a split shows both boards and the total', () => {
    show({ ...ritHand(), runResults: null, won: { 0: 40, 1: 60 } });
    last();
    expect(document.querySelectorAll('.replay-board')).toHaveLength(2);
    expect(screen.getByText('+40')).toBeInTheDocument();
    expect(screen.getByText('+60')).toBeInTheDocument();
    expect(seatOf('Player 2')).toHaveClass('winner');
  });

  it('plays a third board and its payout', () => {
    show({ ...ritHand(), board3: C('Qc7s5dJcKd'), runResults: [0, 0, 1].map((seat, i) => ({ run: i + 1, won: { [seat]: 30 + i } })) });
    expect(stepText()).toBe('1 / 16');
    last();
    expect(document.querySelectorAll('.replay-board')).toHaveLength(3);
    expect(screen.getByText('Run 3 result')).toBeInTheDocument();
    expect(seatOf('Player 2')).toHaveClass('winner');
    expect(screen.getByText('+32')).toBeInTheDocument();
  });

  it('a two-board hand that ends in a fold shows the payout on one board', () => {
    const actions = [...SHOWDOWN_ACTIONS.slice(0, -1), { seat: 0, type: 'bet', amount: 4, street: 3 }, { seat: 1, type: 'fold', street: 3 }];
    show({ ...showdownHand({ board2: C('3c4d5h6s8c'), won: { 0: 4 } }), actions });
    last();
    expect(document.querySelectorAll('.replay-board')).toHaveLength(1);
    expect(screen.getByText('+4')).toBeInTheDocument();
  });

  it('won keys survive the share round-trip as strings and still highlight', () => {
    const out = decodeReplay(encodeReplay(showdownHand({ won: { 1: 13000 } }, { cents: true })));
    show(out);
    last();
    expect(screen.getByText('+$130.00')).toBeInTheDocument();
    expect(seatOf('Player 2')).toHaveClass('winner');
  });
});

describe('run it twice playback', () => {
  it('clears the bets before the boards are dealt, as on any new street', () => {
    show(ritHand());
    forward(); forward();
    expect(document.querySelectorAll('.replay-bet')).toHaveLength(2);
    while (!screen.getByLabelText('Forward').disabled) {
      forward();
      expect(document.querySelector('.replay-bet')).toBeNull();
      expect(document.querySelector('.replay-pot-val')).toHaveTextContent('100');
    }
  });
});

describe('favorite toggle flow', () => {
  it('first favorite of an unsaved hand saves to history once', async () => {
    const onSaveToHistory = vi.fn().mockResolvedValue('id123');
    const onSetFavorite = vi.fn();
    show(HAND, { onSaveToHistory, onSetFavorite });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Favorite' })); });
    expect(onSaveToHistory).toHaveBeenCalledTimes(1);
    const [saved, summary] = onSaveToHistory.mock.calls[0];
    expect(saved.actions).toEqual(HAND.actions);
    expect(summary.isReplay).toBe(true);
    expect(summary.actionCount).toBe(HAND.actions.length);
    expect(onSetFavorite).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '✓ Favorited' })).toBeInTheDocument();
    expect(screen.getByText('Added to favorites')).toBeInTheDocument();
  });

  it('unfavorite reuses the id returned by the save', async () => {
    const onSaveToHistory = vi.fn().mockResolvedValue('id123');
    const onSetFavorite = vi.fn();
    show(HAND, { onSaveToHistory, onSetFavorite });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Favorite' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '✓ Favorited' })); });
    expect(onSetFavorite).toHaveBeenCalledWith('id123', false);
    expect(onSaveToHistory).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Removed from favorites')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Favorite' })).toBeInTheDocument();
  });

  it('a hand opened with a savedId favorites via onSetFavorite only', async () => {
    const onSaveToHistory = vi.fn();
    const onSetFavorite = vi.fn();
    show({ ...HAND, savedId: 'abc', favorited: false }, { onSaveToHistory, onSetFavorite });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Favorite' })); });
    expect(onSetFavorite).toHaveBeenCalledWith('abc', true);
    expect(onSaveToHistory).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '✓ Favorited' })).toBeInTheDocument();
  });

  it('seeds the favorited state from the prop', () => {
    show({ ...HAND, savedId: 'abc', favorited: true });
    expect(screen.getByRole('button', { name: '✓ Favorited' })).toBeInTheDocument();
  });

  it('keeps a failed save unfavorited and offers a retry', async () => {
    const onSaveToHistory = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce('abc');
    show(HAND, { onSaveToHistory });
    const favorite = screen.getByRole('button', { name: 'Favorite' });
    await act(async () => { fireEvent.click(favorite); });
    expect(favorite).toHaveTextContent('Favorite');
    expect(screen.getByRole('status')).toHaveTextContent(/Could not update/);
    expect(screen.queryByText('Added to favorites')).toBeNull();
    await act(async () => { fireEvent.click(favorite); });
    expect(favorite).toHaveTextContent('✓ Favorited');
    expect(onSaveToHistory).toHaveBeenCalledTimes(2);
  });

  it('leaves the original state intact when a favorite update fails', async () => {
    const onSetFavorite = vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('offline'));
    show({ ...HAND, savedId: 'existing', favorited: true }, { onSetFavorite });
    const remove = screen.getByRole('button', { name: '✓ Favorited' });
    for (let i = 0; i < 2; i++) {
      await act(async () => { fireEvent.click(remove); });
      expect(remove).toHaveTextContent('✓ Favorited');
      expect(screen.getByRole('status')).toHaveTextContent(/Could not update/);
    }
  });

  it('a second click before the save resolves does not double-save', async () => {
    let resolveSave;
    const onSaveToHistory = vi.fn(() => new Promise(r => { resolveSave = r; }));
    show(HAND, { onSaveToHistory });
    fireEvent.click(screen.getByRole('button', { name: 'Favorite' }));
    fireEvent.click(screen.getByRole('button', { name: 'Favorite' }));
    await act(async () => { resolveSave('id123'); });
    expect(onSaveToHistory).toHaveBeenCalledTimes(1);
  });

  it('a hand rebuilt after New hand saves fresh instead of reusing the stale id', async () => {
    const onSaveToHistory = vi.fn().mockResolvedValue('new-id');
    const onSetFavorite = vi.fn();
    show({ ...HAND, savedId: 'abc', favorited: true }, { onSaveToHistory, onSetFavorite });
    fireEvent.click(screen.getByText('New hand'));
    enterActionPhase(2, PAIRS2);
    fireEvent.click(screen.getByText('Fold'));
    fireEvent.click(screen.getByText('Watch replay →'));
    expect(screen.getByText('Blinds posted')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Favorite' })); });
    expect(onSaveToHistory).toHaveBeenCalledTimes(1);
    expect(onSetFavorite).not.toHaveBeenCalled();
  });

  it('re-syncs savedId/favorited when initialHand changes', () => {
    const { rerender } = render(<ReplayerView initialHand={HAND} onExit={noop} onSaveToHistory={noop} />);
    expect(screen.getByRole('button', { name: 'Favorite' })).toBeInTheDocument();
    rerender(<ReplayerView initialHand={{ ...HAND, savedId: 'zz', favorited: true }} onExit={noop} onSaveToHistory={noop} />);
    expect(screen.getByRole('button', { name: '✓ Favorited' })).toBeInTheDocument();
  });
});

describe('keyboard navigation + transport bounds', () => {
  it('arrows move, Home/End jump, go() clamps at both ends', () => {
    show(HAND);
    expect(stepText()).toBe('1 / 5');
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(stepText()).toBe('1 / 5');
    expect(screen.getByText('Blinds posted')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(stepText()).toBe('2 / 5');
    expect(screen.queryByText('Blinds posted')).toBeNull();
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.getByText('Blinds posted')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'End' });
    expect(stepText()).toBe('5 / 5');
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(stepText()).toBe('5 / 5');
    fireEvent.keyDown(window, { key: 'Home' });
    expect(stepText()).toBe('1 / 5');
  });

  it('ignores arrows while an input has focus', () => {
    show(HAND, { historyDrawer: <input aria-label="drawer-search" /> });
    screen.getByLabelText('drawer-search').focus();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(stepText()).toBe('1 / 5');
    expect(screen.getByText('Blinds posted')).toBeInTheDocument();
    screen.getByLabelText('drawer-search').blur();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(stepText()).toBe('2 / 5');
  });

  it('disables transport buttons at the bounds; Last lands on the final label', () => {
    show(HAND);
    expect(screen.getByLabelText('First')).toBeDisabled();
    expect(screen.getByLabelText('Back')).toBeDisabled();
    expect(screen.getByLabelText('Forward')).not.toBeDisabled();
    last();
    expect(stepText()).toBe('5 / 5');
    expect(screen.getByText('Flop dealt')).toBeInTheDocument();
    expect(screen.getByLabelText('Forward')).toBeDisabled();
    expect(screen.getByLabelText('Last')).toBeDisabled();
    expect(screen.getByLabelText('First')).not.toBeDisabled();
  });

  it('a new initialHand resets playback to frame 1', () => {
    const { rerender } = render(<ReplayerView initialHand={HAND} onExit={noop} onSaveToHistory={noop} />);
    last();
    expect(stepText()).toBe('5 / 5');
    rerender(<ReplayerView initialHand={{ ...HAND }} onExit={noop} onSaveToHistory={noop} />);
    expect(stepText()).toBe('1 / 5');
    expect(screen.getByText('Blinds posted')).toBeInTheDocument();
  });
});

describe('keys meant for the browser or a dialog', () => {
  it('leaves browser shortcuts alone', () => {
    show(showdownHand());
    forward();
    for (const modifier of ['altKey', 'ctrlKey', 'metaKey']) {
      // fireEvent returns false once preventDefault was called
      expect(fireEvent.keyDown(window, { key: 'ArrowLeft', [modifier]: true })).toBe(true);
      expect(stepText()).toBe('2 / 12');
    }
  });

  it.each(['history drawer', 'native dialog'])('does not step the hand behind an open %s', (kind) => {
    show(showdownHand(), { historyDrawer: kind === 'native dialog' ? <dialog open /> : <aside role="dialog" /> });
    expect(fireEvent.keyDown(window, { key: 'End' })).toBe(true);
    expect(stepText()).toBe('1 / 12');
  });
});

describe('frame equity gating, caching, display', () => {
  it('bails out when an active seat has unknown cards', async () => {
    show(HAND);
    await flushEquity();
    expect(calcMock).not.toHaveBeenCalled();
    expect(document.querySelectorAll('.replay-seat-eq')).toHaveLength(0);
  });

  it('shows bars for the known seats once the unknown one folds', async () => {
    eqBySeat({ 1: 60, 2: 40 });
    show(HAND);
    forward();
    await flushEquity();
    expect(calcMock).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll('.replay-seat-eq')).toHaveLength(2);
    expect(screen.getByText('60%')).toBeInTheDocument();
    expect(screen.getByText('40%')).toBeInTheDocument();
  });

  it('takes the known cards of folded seats out of the deck', async () => {
    const setup = mkSetup(3, { cards: { 0: '7s7d', 1: '7h7c', 2: 'KsQd' } });
    show(mkHand(setup, HAND.actions, C('Kc9h2c')));
    await flushEquity();
    expect(calcMock.mock.lastCall[2].dead).toEqual([]);
    forward();
    await flushEquity();
    expect(calcMock.mock.lastCall[0][0]).toBeNull();
    expect(calcMock.mock.lastCall[2].dead).toEqual(C('7s7d'));
  });

  it('renders without bars when a card is in two hands and no deal is possible', async () => {
    calcMock.mockImplementation(() => ({ perPlayer: { 1: { equity: 0 }, 2: { equity: 0 } }, sims: 0 }));
    show(HAND);
    forward();
    await flushEquity();
    expect(calcMock).toHaveBeenCalled();
    expect(document.querySelectorAll('.replay-seat-eq')).toHaveLength(0);
  });

  it('a lone live seat shows 100% without calling calculate', async () => {
    show(mkHand(mkSetup(3, { cards: { 2: 'QdQs' } }), [
      { seat: 0, type: 'fold', street: 0 }, { seat: 1, type: 'fold', street: 0 },
    ], []));
    last();
    await flushEquity();
    expect(calcMock).not.toHaveBeenCalled();
    expect(screen.getByText('100%')).toBeInTheDocument();
  });

  it('caches equity per street/folded-set key', async () => {
    show(showdownHand());
    await flushEquity();
    expect(calcMock).toHaveBeenCalledTimes(1);
    forward(); await flushEquity();
    forward(); await flushEquity();
    expect(calcMock).toHaveBeenCalledTimes(1);
    forward(); await flushEquity();
    expect(calcMock).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByLabelText('Back'));
    await flushEquity();
    expect(calcMock).toHaveBeenCalledTimes(2);
  });

  it('hides equity on result frames and on run-it-twice frames', async () => {
    const view = show(showdownHand({ won: { 1: 400 } }));
    last();
    await flushEquity();
    expect(calcMock).toHaveBeenCalled();
    expect(document.querySelector('.replay-seat-win')).not.toBeNull();
    expect(document.querySelectorAll('.replay-seat-eq')).toHaveLength(0);
    view.unmount();
    calcMock.mockClear();
    show(ritHand());
    forward(); forward(); forward();
    await flushEquity();
    expect(calcMock).toHaveBeenCalled();
    expect(document.querySelector('.replay-seat-win')).toBeNull();
    expect(document.querySelectorAll('.replay-seat-eq')).toHaveLength(0);
  });

  it('renders without bars when calculate throws', async () => {
    calcMock.mockImplementation(() => { throw new Error('boom'); });
    show(showdownHand());
    await flushEquity();
    expect(document.querySelectorAll('.replay-seat-eq')).toHaveLength(0);
    expect(stepText()).toBe('1 / 12');
  });
});

const PAIRS2 = [['A of spades', 'K of spades'], ['Q of hearts', 'J of hearts']];
const PAIRS4 = [...PAIRS2, ['10 of diamonds', '9 of diamonds'], ['8 of clubs', '7 of clubs']];

function pickCards(ids) {
  ids.forEach(id => fireEvent.click(screen.getByLabelText(id)));
  fireEvent.click(screen.getByText('Confirm'));
}
function enterActionPhase(count, pairs) {
  if (count !== 6) fireEvent.click(screen.getByRole('button', { name: String(count) }));
  pairs.forEach(pair => {
    fireEvent.click(screen.getAllByText('+ cards')[0]);
    pickCards(pair);
  });
  fireEvent.click(screen.getByText('Enter action →'));
}

describe('HandBuilder flow', () => {
  it('cards are optional: Enter action stays enabled and the note counts cardless seats', () => {
    show(undefined);
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    expect(screen.getByText('Enter action →')).not.toBeDisabled();
    expect(screen.getByText('2 players without cards')).toBeInTheDocument();
    fireEvent.click(screen.getAllByText('+ cards')[0]);
    pickCards(PAIRS2[0]);
    expect(screen.getByText('1 player without cards')).toBeInTheDocument();
    fireEvent.click(screen.getAllByText('+ cards')[0]);
    pickCards(PAIRS2[1]);
    expect(screen.queryByText(/players? without cards/)).toBeNull();
    expect(screen.getByText('Enter action →')).not.toBeDisabled();
  });

  it('asks for valid blinds before the action starts', () => {
    show(undefined);
    const small = screen.getByLabelText('Small blind'), big = screen.getByLabelText('Big blind');
    const start = screen.getByText('Enter action →');
    for (const [sb, bb, ok] of [['1', '', false], ['1', '-2', false], ['-1', '2', false], ['5', '2', false],
      ['1', '2', true], ['0.05', '0.1', true], ['', '2', true], ['0', '0', true]]) {
      fireEvent.change(small, { target: { value: sb } });
      fireEvent.change(big, { target: { value: bb } });
      expect([sb, bb, !start.disabled]).toEqual([sb, bb, ok]);
      expect(!screen.queryByText('Check the blinds')).toBe(ok);
    }
  });

  it('asks for the missing stack before the action starts', () => {
    show(undefined);
    fireEvent.click(screen.getByRole('button', { name: '4' }));
    const start = screen.getByText('Enter action →');
    const stack = screen.getByLabelText('Player 2 stack');
    for (const value of ['', '0', '-5']) {
      fireEvent.change(stack, { target: { value } });
      expect(start).toBeDisabled();
      expect(screen.getByText('1 player without a stack')).toBeInTheDocument();
    }
    fireEvent.change(stack, { target: { value: '0.5' } });
    expect(start).toBeEnabled();
    expect(screen.getByText('4 players without cards')).toBeInTheDocument();
  });

  it('steps amounts with decimals by a cent and whole amounts by one', () => {
    show(undefined);
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    const up = (field, value) => {
      fireEvent.change(field, { target: { value } });
      field.stepUp(); // what the arrow key does
      return field.value;
    };
    const small = screen.getByLabelText('Small blind'), big = screen.getByLabelText('Big blind');
    expect([up(screen.getByLabelText('Player 1 stack'), '9.75'), up(small, '1'), up(small, '0.05'), up(big, '0.1')])
      .toEqual(['9.76', '2', '0.06', '0.11']);
    fireEvent.change(small, { target: { value: '0.05' } });
    fireEvent.change(big, { target: { value: '0.1' } });
    fireEvent.click(screen.getByText('Enter action →'));
    const raise = document.querySelector('.builder-bet-input');
    expect([up(raise, '0.3'), up(raise, '1')]).toEqual(['0.31', '1.01']);
  });

  it('continues at the title when a step removes the pressed button', () => {
    show(undefined);
    const press = button => { button.focus(); fireEvent.click(button); };
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    press(screen.getByText('Enter action →'));
    expect(screen.getByText('Enter action · Preflop')).toHaveFocus();
    fireEvent.click(screen.getByText('Call 1'));
    press(screen.getByText('Check'));
    expect(screen.getByText('Enter action · Preflop')).toHaveFocus();
    press(screen.getByText('Undo'));
    expect(screen.getByText('Undo')).toHaveFocus();
    press(screen.getByText('Undo')); // nothing left to undo
    expect(screen.getByText('Enter action · Preflop')).toHaveFocus();
    fireEvent.change(screen.getByLabelText('Raise to'), { target: { value: '6' } });
    press(screen.getByRole('button', { name: 'Raise to' }));
    expect(screen.getByText('Enter action · Preflop')).toHaveFocus();
  });

  it('a hand built with no cards replays with no equity readout', async () => {
    show(undefined);
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    fireEvent.click(screen.getByText('Enter action →'));
    fireEvent.click(screen.getByText('Fold'));
    fireEvent.click(screen.getByText('Watch replay →'));
    expect(screen.getByText('Blinds posted')).toBeInTheDocument();
    await flushEquity();
    expect(calcMock).not.toHaveBeenCalled();
    expect(document.querySelectorAll('.replay-seat-eq')).toHaveLength(0);
  });

  it('changing player count preserves kept seats and refills new ones', () => {
    show(undefined);
    fireEvent.change(screen.getByPlaceholderText('Player 1'), { target: { value: 'zoe' } });
    fireEvent.change(screen.getAllByLabelText('Stack')[0], { target: { value: '555' } });
    fireEvent.click(screen.getAllByText('+ cards')[1]);
    pickCards(PAIRS2[1]);
    fireEvent.click(screen.getByRole('button', { name: '3' }));
    expect(document.querySelectorAll('.builder-seat-row')).toHaveLength(3);
    expect([...document.querySelectorAll('.builder-seat-pos')].map(e => e.textContent)).toEqual(['BTN', 'SB', 'BB']);
    expect(screen.getByPlaceholderText('Player 1')).toHaveValue('zoe');
    expect(screen.getAllByLabelText('Stack')[0]).toHaveValue(555);
    expect(screen.getAllByText('+ cards')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Add cards for player 1' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '6' }));
    expect(document.querySelectorAll('.builder-seat-row')).toHaveLength(6);
    expect(screen.getByPlaceholderText('Player 1')).toHaveValue('zoe');
    expect(screen.getAllByLabelText('Stack').map(i => i.value)).toEqual(['555', '200', '200', '200', '200', '200']);
    expect(screen.getAllByText('+ cards')).toHaveLength(5);
  });

  it('starts the action on UTG and logs a fold against that seat', () => {
    show(undefined);
    enterActionPhase(4, PAIRS4);
    expect(document.querySelector('.builder-acting').textContent).toContain('Action on UTG');
    fireEvent.click(screen.getByText('Fold'));
    expect(document.querySelector('.builder-log-item').textContent.trim()).toBe('UTG fold');
    expect(document.querySelector('.builder-acting').textContent).toContain('Action on BTN');
  });

  it('computes quick raise sizes from pot + call and offers all-in', () => {
    show(undefined);
    enterActionPhase(4, PAIRS4);
    const quick = [...document.querySelectorAll('.quick-btn')].map(b => b.textContent);
    expect(quick).toEqual(['½ pot5', '¾ pot6', 'Pot7', 'All-in200']);
    fireEvent.click(screen.getByText('½ pot'));
    expect(screen.getByPlaceholderText('raise to ≥ 4')).toHaveValue(5);
  });

  it('keeps the cents in quick sizes and minimum raises at decimal stakes', () => {
    show(undefined);
    fireEvent.change(screen.getByLabelText('Small blind'), { target: { value: '0.05' } });
    fireEvent.change(screen.getByLabelText('Big blind'), { target: { value: '0.1' } });
    enterActionPhase(2, []);
    const sizes = () => [...document.querySelectorAll('.quick-btn')].slice(0, 3).map(b => b.textContent);
    const raiseTo = (field, value) => {
      fireEvent.change(screen.getByPlaceholderText(field), { target: { value } });
      fireEvent.click(screen.getByRole('button', { name: 'Raise to' }));
    };
    expect(sizes()).toEqual(['½ pot0.2', '¾ pot0.25', 'Pot0.3']);
    raiseTo('raise to ≥ 0.2', '0.2');
    raiseTo('raise to ≥ 0.3', '0.3');
    expect(screen.getByPlaceholderText('raise to ≥ 0.4')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Call 0.1'));
    fireEvent.click(screen.getByText('Deal Flop (3 cards)'));
    pickCards(['2 of spades', '3 of spades', '4 of spades']);
    expect(sizes()).toEqual(['½ pot0.3', '¾ pot0.45', 'Pot0.6']);
  });

  it('gates the raise commit below min-raise and caps typed amounts at max', () => {
    show(undefined);
    enterActionPhase(4, PAIRS4);
    const commit = screen.getByRole('button', { name: 'Raise to' });
    expect(commit).toBeDisabled();
    const input = screen.getByPlaceholderText('raise to ≥ 4');
    fireEvent.change(input, { target: { value: '3' } });
    expect(commit).toBeDisabled();
    fireEvent.change(input, { target: { value: '999' } });
    expect(commit).not.toBeDisabled();
    fireEvent.click(commit);
    expect(document.querySelector('.builder-log-item').textContent.trim()).toBe('UTG raise 200');
  });

  it('deals flop/turn/river between streets and hands off to the replayer', () => {
    show(undefined);
    enterActionPhase(2, PAIRS2);
    expect(document.querySelector('.builder-acting').textContent).toContain('Action on BTN');
    fireEvent.click(screen.getByText('Call 1'));
    fireEvent.click(screen.getByText('Check'));
    fireEvent.click(screen.getByText('Deal Flop (3 cards)'));
    expect(screen.getByText('Deal the flop')).toBeInTheDocument();
    pickCards(['2 of spades', '3 of spades', '4 of spades']);
    expect(screen.getByText('Enter action · Flop')).toBeInTheDocument();
    expect(screen.queryByText('- preflop -')).toBeNull();
    expect(document.querySelector('.builder-acting').textContent).toContain('Action on BB');
    fireEvent.click(screen.getByText('Check'));
    fireEvent.click(screen.getByText('Check'));
    fireEvent.click(screen.getByText('Deal Turn (1 card)'));
    expect(screen.getByText('0 / 1 selected')).toBeInTheDocument();
    pickCards(['5 of spades']);
    expect(screen.getByText('Enter action · Turn')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Check'));
    fireEvent.click(screen.getByText('Check'));
    fireEvent.click(screen.getByText('Deal River (1 card)'));
    pickCards(['6 of spades']);
    fireEvent.click(screen.getByText('Check'));
    fireEvent.click(screen.getByText('Check'));
    expect(screen.getByText('Action reached showdown.')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Watch replay →'));
    expect(screen.getByText('Blinds posted')).toBeInTheDocument();
    expect(stepText()).toBe('1 / 12');
  });

  it('shows the fold-out message and replays with numeric blinds', () => {
    show(undefined);
    enterActionPhase(2, PAIRS2);
    fireEvent.click(screen.getByText('Fold'));
    expect(screen.getByText('Everyone folded to the last player standing.')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Watch replay →'));
    expect(screen.getByText('Blinds posted')).toBeInTheDocument();
    expect(document.querySelector('.replay-pot-val').textContent).toBe('3');
    expect(stepText()).toBe('1 / 2');
  });

  it('undo removes the last action', () => {
    show(undefined);
    enterActionPhase(2, PAIRS2);
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled();
    fireEvent.click(screen.getByText('Fold'));
    expect(screen.getByText('Everyone folded to the last player standing.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.queryByText('Everyone folded to the last player standing.')).toBeNull();
    expect(document.querySelector('.builder-acting').textContent).toContain('Action on BTN');
    expect(document.querySelector('.builder-log')).toBeNull();
  });

  it('undo takes back the flop action, then the flop, then the last preflop action', () => {
    show(undefined);
    enterActionPhase(2, PAIRS2);
    fireEvent.click(screen.getByText('Call 1'));
    fireEvent.click(screen.getByText('Check'));
    fireEvent.click(screen.getByText('Deal Flop (3 cards)'));
    pickCards(['2 of spades', '3 of spades', '4 of spades']);
    fireEvent.click(screen.getByText('Check'));
    const undo = () => fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    undo();
    expect(screen.getByText('Enter action · Flop')).toBeInTheDocument();
    expect(screen.getByText('2 actions recorded · pot 4')).toBeInTheDocument();
    undo();
    expect(screen.getByText('Enter action · Preflop')).toBeInTheDocument();
    expect(screen.getByText('2 actions recorded · pot 4')).toBeInTheDocument();
    expect(screen.getByText('- preflop -')).toBeInTheDocument();
    expect(screen.getByText('Deal Flop (3 cards)')).toBeInTheDocument();
    undo();
    expect(screen.getByText('1 action recorded · pot 4')).toBeInTheDocument();
  });

  it('undo takes back one street at a time when both players are all-in from the blinds', () => {
    show(undefined);
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    for (const input of screen.getAllByLabelText('Stack')) fireEvent.change(input, { target: { value: '1' } });
    fireEvent.click(screen.getByText('Enter action →'));
    const undo = screen.getByRole('button', { name: 'Undo' });
    expect(undo).toBeDisabled();
    fireEvent.click(screen.getByText('Deal Flop (3 cards)'));
    pickCards(['2 of spades', '3 of spades', '4 of spades']);
    fireEvent.click(screen.getByText('Deal Turn (1 card)'));
    pickCards(['5 of spades']);
    fireEvent.click(undo);
    expect(screen.getByText('Enter action · Flop')).toBeInTheDocument();
    fireEvent.click(undo);
    expect(screen.getByText('Enter action · Preflop')).toBeInTheDocument();
    expect(undo).toBeDisabled();
  });

  const playToFlop = () => {
    enterActionPhase(2, []);
    fireEvent.click(screen.getByText('Call 1'));
    fireEvent.click(screen.getByText('Check'));
    fireEvent.click(screen.getByText('Deal Flop (3 cards)'));
    pickCards(['2 of spades', '3 of spades', '4 of spades']);
    fireEvent.click(screen.getByText('Check'));
  };

  it('keeps the action when only names and hole cards change in Setup', () => {
    show(undefined);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    playToFlop();
    fireEvent.click(screen.getByText('← Setup'));
    expect(screen.getByRole('button', { name: 'Discard' })).toBeInTheDocument(); // drops the hand
    fireEvent.change(screen.getByLabelText('Player 1 name'), { target: { value: 'zoe' } });
    fireEvent.click(screen.getAllByText('+ cards')[0]);
    expect(screen.getByLabelText('2 of spades')).toBeDisabled();
    pickCards(PAIRS2[0]);
    fireEvent.click(screen.getByText('Enter action →'));
    expect(screen.getByText('Enter action · Flop')).toBeInTheDocument();
    expect(screen.getByText('3 actions recorded · pot 4')).toBeInTheDocument();
    expect(document.querySelector('.builder-acting').textContent).toContain('Action on zoe');
  });

  it('says that new stacks clear the action before restarting it', () => {
    show(undefined);
    playToFlop();
    fireEvent.click(screen.getByText('← Setup'));
    const note = 'New blinds or stacks clear the recorded action';
    expect(screen.queryByText(note)).toBeNull();
    const stack = screen.getByLabelText('Player 1 stack');
    fireEvent.change(stack, { target: { value: '' } }); // a missing stack comes first
    expect(screen.getByText('1 player without a stack')).toBeInTheDocument();
    fireEvent.change(stack, { target: { value: '40' } });
    expect(screen.getByText(note)).toBeInTheDocument();
    fireEvent.click(screen.getByText('Enter action →'));
    expect(screen.getByText('Enter action · Preflop')).toBeInTheDocument();
    expect(screen.getByText('0 actions recorded · pot 3')).toBeInTheDocument();
  });
});

describe('frames memo resilience + display branches', () => {
  it('renders the shell with no frames when buildReplay throws', () => {
    show({ setup: mkSetup(2), actions: null, board: [] });
    expect(screen.getByText('Hand Replayer')).toBeInTheDocument();
    expect(screen.getByText('New hand')).toBeInTheDocument();
    expect(document.querySelector('.replay-table')).toBeNull();
    expect(document.querySelector('.replay-transport')).toBeNull();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(document.querySelector('.replay-transport')).toBeNull();
  });

  it('formats the pot in cents vs whole chips', () => {
    const view = show(mkHand(Object.assign(mkSetup(2, { sb: 150, bb: 200 }), { cents: true }), [], []));
    expect(document.querySelector('.replay-pot-val').textContent).toBe('3.50');
    view.unmount();
    show(mkHand(mkSetup(2, { sb: 1.5, bb: 2 }), [], []));
    expect(document.querySelector('.replay-pot-val').textContent).toBe('3.5');
  });

  it('bet chips show street contributions with the money formatter, nothing at 0', () => {
    show(mkHand(Object.assign(mkSetup(3, { sb: 150, bb: 200 }), { cents: true }), [], []));
    expect([...document.querySelectorAll('.replay-bet')].map(c => c.textContent)).toEqual(['1.50', '2.00']);
    expect(seatOf('Player 1').querySelector('.replay-bet')).toBeNull();
  });

  it('ALL-IN badges only on live all-in seats; unknown seats get two card backs', () => {
    show(mkHand(mkSetup(3, { cards: { 2: 'QdQs' } }), [
      { seat: 0, type: 'raise', amount: 200, street: 0 },
      { seat: 1, type: 'fold', street: 0 },
      { seat: 2, type: 'call', street: 0 },
    ], []));
    last();
    expect(screen.getAllByText('ALL-IN')).toHaveLength(2);
    const foldedSeat = seatOf('Player 2');
    expect(foldedSeat).toHaveClass('folded');
    expect(within(foldedSeat).queryByText('ALL-IN')).toBeNull();
    const backs = seatOf('Player 1').querySelector('.replay-seat-cards');
    expect(backs.children).toHaveLength(2);
    expect(backs.textContent).toBe('');
  });
});

describe('buildReplaySummary', () => {
  it('hero is the lowest-index seat with known cards', () => {
    const s = buildReplaySummary(HAND, [], { 1: { equity: 61 }, 2: { equity: 39 } });
    expect(s.isReplay).toBe(true);
    expect(s.heroName).toBe('player_test02');
    expect(s.heroCards).toEqual(HAND.setup.seats[1].cards);
    expect(s.heroEquity).toBe(61);
    expect(s.playerCount).toBe(3);
  });

  it('handles no known cards and empty equity', () => {
    const s = buildReplaySummary(mkHand(mkSetup(3), [], []), [], {});
    expect(s.heroCards).toBeNull();
    expect(s.heroName).toBeNull();
    expect(s.heroEquity).toBeNull();
    expect(s.topName).toBeNull();
    expect(s.topEquity).toBeNull();
  });

  it('top equity name falls back name → pos → Player N', () => {
    const setup = { sb: 1, bb: 2, seats: [
      { name: '', pos: 'BTN', stack: 200, cards: null },
      { name: '', stack: 200, cards: null },
      { name: 'zed', pos: 'BB', stack: 200, cards: null },
    ] };
    const hand = { setup, actions: [], board: [] };
    expect(buildReplaySummary(hand, [], { 0: { equity: 70 }, 2: { equity: 20 } }).topName).toBe('BTN');
    expect(buildReplaySummary(hand, [], { 1: { equity: 70 }, 0: { equity: 20 } }).topName).toBe('Player 2');
    const s = buildReplaySummary(hand, [], { 2: { equity: 70 }, 0: { equity: 20 } });
    expect(s.topName).toBe('zed');
    expect(s.topEquity).toBe(70);
  });

  it('labels blinds, previews the board, counts actions', () => {
    const hand = mkHand(mkSetup(2, { cards: { 0: 'AhAd', 1: 'KsKc' } }), [{ seat: 0, type: 'call', street: 0 }], C('2c7h9dThJs'));
    const s = buildReplaySummary(hand, [], null);
    expect(s.blindsLabel).toBe('1/2');
    expect(s.boardPreview).toEqual(C('2c7h9dThJs'));
    expect(s.boardPreview).toHaveLength(5);
    expect(s.boardLen).toBe(5);
    expect(s.actionCount).toBe(1);
  });
});

describe('share URL helpers', () => {
  it('readReplayFromUrl decodes #r= and ignores other hashes', () => {
    window.history.replaceState(null, '', '#r=' + encodeReplay(HAND));
    const out = readReplayFromUrl();
    expect(out.setup.bb).toBe(100);
    expect(out.setup.seats).toHaveLength(3);
    window.history.replaceState(null, '', window.location.pathname);
    expect(readReplayFromUrl()).toBeNull();
    window.history.replaceState(null, '', '#other=x');
    expect(readReplayFromUrl()).toBeNull();
    window.history.replaceState(null, '', window.location.pathname);
  });

  it('buildReplayShareUrl embeds a decodable #r= payload', () => {
    const url = buildReplayShareUrl(HAND);
    expect(url.startsWith(window.location.origin + window.location.pathname + '#r=')).toBe(true);
    const out = decodeReplay(url.split('#r=')[1]);
    expect(out.actions).toEqual(HAND.actions);
    expect(out.board).toEqual(HAND.board);
  });
});

describe('ReplayerHeader layout', () => {
  it('playback renders the actions cluster with Share / New hand / Favorite', () => {
    show(HAND);
    const actions = document.querySelector('.replayer-header-actions');
    expect(actions).not.toBeNull();
    expect(within(actions).getByText('Share')).toBeInTheDocument();
    expect(within(actions).getByText('New hand')).toBeInTheDocument();
    expect(within(actions).getByRole('button', { name: 'Favorite' })).toBeInTheDocument();
  });

  it('every action carries an icon until the hand is favorited', async () => {
    show(HAND, { onSaveToHistory: vi.fn().mockResolvedValue('id') });
    const actions = document.querySelector('.replayer-header-actions');
    within(actions).getAllByRole('button').forEach((btn) => expect(btn.querySelector('svg')).not.toBeNull());
    await act(async () => { fireEvent.click(within(actions).getByRole('button', { name: 'Favorite' })); });
    expect(within(actions).getByRole('button', { name: '✓ Favorited' }).querySelector('svg')).toBeNull();
  });

  it('carries the full title and the short one phones show', () => {
    show(HAND);
    const badge = document.querySelector('.sv-mode-badge');
    expect(badge.querySelector('.view-title-long').textContent).toBe('Hand Replayer');
    expect(badge.querySelector('.view-title-short').textContent).toBe('Replayer');
  });

  it('Back keeps its name when phones hide the label', () => {
    show(HAND);
    const back = document.querySelector('.replayer-back');
    expect(back.querySelector('.view-back-label').textContent).toBe('Back');
    expect(back).not.toHaveAttribute('aria-label'); // the label span is the name; the transport owns aria-label="Back"
  });

  it('the builder header omits the actions cluster but keeps the account cluster', () => {
    show(undefined);
    expect(document.querySelector('.replayer-header-actions')).toBeNull();
    expect(document.querySelector('.replayer-header-account')).not.toBeNull();
  });

  it('themeToggle and userMenu render inside the account cluster', () => {
    show(HAND, { themeToggle: <button>toggle-theme</button>, userMenu: <div data-testid="user-menu" /> });
    const account = document.querySelector('.replayer-header-account');
    expect(within(account).getByText('toggle-theme')).toBeInTheDocument();
    expect(within(account).getByTestId('user-menu')).toBeInTheDocument();
  });
});

describe('TransportBar icons', () => {
  it('all four controls render svg icons and no glyph text', () => {
    show(HAND);
    ['First', 'Back', 'Forward', 'Last'].forEach((label) => {
      const btn = screen.getByLabelText(label);
      expect(btn.querySelector('svg')).not.toBeNull();
      expect(btn.textContent).toBe('');
    });
    expect(document.querySelector('.replay-controls').textContent).not.toMatch(/[⏮⏭◀▶]/);
  });
});

describe('run-it-twice board rows', () => {
  it('renders two rows tagged RUN 1 / RUN 2 with run 2 pending until it is dealt', () => {
    show(ritHand());
    forward(); forward(); forward(); // step into the first run-it-twice frame
    const rows = document.querySelectorAll('.replay-boards-twice .replay-board');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText('RUN 1')).toBeInTheDocument();
    expect(within(rows[1]).getByText('RUN 2')).toBeInTheDocument();
    expect(rows[0].className).toContain('small');
    expect(rows[0].className).not.toContain('pending');
    expect(rows[1].className).toContain('pending');
  });

  it('clears the pending dim on the run-2 row once activeRun reaches 2', () => {
    show(ritHand());
    last();
    const rows = document.querySelectorAll('.replay-boards-twice .replay-board');
    expect(rows).toHaveLength(2);
    expect(rows[1].className).not.toContain('pending');
  });
});

describe('dealer button placement', () => {
  it('renders exactly one dealer button, inside seat 0 plate', () => {
    renderReplayer();
    const dealers = document.querySelectorAll('.replay-dealer-btn');
    expect(dealers).toHaveLength(1);
    expect(dealers[0].textContent).toBe('D');
    expect(dealers[0].closest('.replay-seat-plate')).not.toBeNull();
    expect(seatOf('player_test01').querySelector('.replay-dealer-btn')).not.toBeNull(); // player_test01 is seat 0 (BTN)
  });
});

describe('builder acting banner', () => {
  it('omits the position chip when the acting seat has no custom name', () => {
    show(undefined);
    enterActionPhase(4, PAIRS4);
    const acting = document.querySelector('.builder-acting');
    expect(acting.textContent).toContain('Action on UTG');
    expect(acting.querySelector('.builder-acting-pos')).toBeNull();
  });

  it('shows the position chip when the acting seat has a custom name', () => {
    show(undefined);
    fireEvent.click(screen.getByRole('button', { name: '4' }));
    fireEvent.change(screen.getByPlaceholderText('Player 4'), { target: { value: 'neil' } });
    PAIRS4.forEach((pair) => { fireEvent.click(screen.getAllByText('+ cards')[0]); pickCards(pair); });
    fireEvent.click(screen.getByText('Enter action →'));
    const acting = document.querySelector('.builder-acting');
    expect(acting.textContent).toContain('Action on neil');
    const chip = acting.querySelector('.builder-acting-pos');
    expect(chip).not.toBeNull();
    expect(chip.textContent).toBe('UTG');
  });
});

describe('builder cards slot', () => {
  it('wraps the cards button in a slot; the clear badge appears only once cards are set', () => {
    show(undefined);
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    const slots = document.querySelectorAll('.builder-cards-slot');
    expect(slots).toHaveLength(2);
    expect(slots[0].querySelector('.builder-cards-btn')).not.toBeNull();
    expect(screen.queryByLabelText('Clear cards')).toBeNull();
    fireEvent.click(screen.getAllByText('+ cards')[0]);
    pickCards(PAIRS2[0]);
    const clear = within(document.querySelectorAll('.builder-cards-slot')[0]).getByLabelText('Clear cards');
    expect(clear.textContent).toBe('×');
    fireEvent.click(clear);
    expect(screen.getAllByText('+ cards')).toHaveLength(2);
    expect(within(document.querySelectorAll('.builder-cards-slot')[0]).queryByLabelText('Clear cards')).toBeNull();
  });
});

describe('Sample and draft hands', () => {
  it('imports from the builder and retains the setup through a sample and remount', () => {
    const draftRef = { current: null };
    const onImport = vi.fn();
    const props = { draftRef, onImport, header: <div>App navigation</div> };
    const { unmount } = show(null, props);
    fireEvent.click(screen.getByRole('button', { name: 'Import file' }));
    expect(onImport).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByPlaceholderText('Player 1'), { target: { value: 'Pat' } });
    fireEvent.click(screen.getByRole('button', { name: 'Try sample hand' }));
    expect(screen.getByText('App navigation')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Share' })).toBeInTheDocument();
    last();
    const frame = stepText();
    expect(screen.getByText('+80')).toBeInTheDocument();
    unmount();
    draftRef.current = JSON.parse(JSON.stringify(draftRef.current));
    show(null, props);
    expect(stepText()).toEqual(frame);
    fireEvent.click(screen.getByRole('button', { name: 'New hand' }));
    expect(screen.getByPlaceholderText('Player 1')).toHaveValue('Pat');
  });

  it('brings an unfinished hand back after a look at a saved one', () => {
    const props = { draftRef: { current: null }, onExit: noop, onSaveToHistory: noop };
    const { rerender } = render(<ReplayerView {...props} />);
    enterActionPhase(2, []);
    fireEvent.click(screen.getByText('Call 1'));
    rerender(<ReplayerView {...props} initialHand={HAND} />);
    expect(screen.getByText('player_test02')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'New hand' }));
    expect(screen.getByText('1 action recorded · pot 4')).toBeInTheDocument();
    // once finished it must not come back as a draft
    fireEvent.click(screen.getByText('Finish & replay →'));
    expect(props.draftRef.current.builder).toBeUndefined();
  });

  it('asks before New hand drops a finished hand that is not in the library', async () => {
    const onSaveToHistory = vi.fn().mockResolvedValue('new-id');
    show(undefined, { onSaveToHistory });
    const build = () => {
      enterActionPhase(2, []);
      fireEvent.click(screen.getByText('Fold'));
      fireEvent.click(screen.getByText('Watch replay →'));
    };
    const newHand = () => fireEvent.click(screen.getByRole('button', { name: 'New hand' }));
    build();
    newHand();
    const dialog = within(screen.getByRole('dialog', { name: 'Start a new hand?' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(stepText()).toBe('1 / 2');
    newHand();
    fireEvent.click(screen.getByRole('button', { name: 'Discard hand' }));
    expect(screen.getByLabelText('Big blind')).toBeInTheDocument();
    build();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Favorite' })); });
    newHand();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByLabelText('Big blind')).toBeInTheDocument();
  });

  it('does not let a pending favorite change a hand opened from history', async () => {
    let complete;
    const onSaveToHistory = vi.fn(() => new Promise(resolve => { complete = resolve; }));
    const { rerender } = show(HAND, { onSaveToHistory });
    fireEvent.click(screen.getByRole('button', { name: 'Favorite' }));
    rerender(<ReplayerView initialHand={showdownHand()} onExit={noop} onSaveToHistory={onSaveToHistory} />);
    await act(async () => { complete('old-hand'); });
    expect(screen.getByRole('button', { name: 'Favorite' })).toBeEnabled();
    expect(screen.queryByText('Added to favorites')).toBeNull();
  });
});
