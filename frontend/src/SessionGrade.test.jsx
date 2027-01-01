import { chooseOption } from './testDropdown.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { SessionGrade } from './SessionGrade.jsx';
import { screenSession } from './reviewSession.js';
import { exampleReplay } from './playgroundExample.js';
import { AUTO_CHECKS, gradeSummary, gradingInputs, planGrades, runChecks } from './sessionGrading.js';
import { screenFile } from './sessionScreen.js';
import { expandNotation, POS_6MAX } from './openingRanges.js';
import { expandRangeKey, makeDeck } from './pokerEngine.js';
import { cardsToKey } from './solverEngine.js';

const handsOf = (...games) => screenSession(games.map((replay, i) => ({
  replay, name: 'Hand #' + (i + 1), id: 'h' + i,
}))).hands;
const fixture = (...games) => gradingInputs(handsOf(...games));
const cards = s => s.match(/../g).map(([v, suit]) => ({ v, s: suit }));
const decide = (street, seat, type, amount) => ({ street, seat, type, amount });
function open(pos, key, type, size) {
  const seats = ['BTN', 'SB', 'BB', 'UTG', 'HJ', 'CO'].map(p => ({
    pos: p, stack: 200, cards: p === pos ? cards(key) : null,
  }));
  const hero = seats.findIndex(s => s.pos === pos);
  const order = [3, 4, 5, 0, 1, 2];
  const before = order.slice(0, order.indexOf(hero)).map(n =>
    n === 0 && size ? decide(0, n, 'raise', size) : decide(0, n, 'fold'));
  return {
    board: [], setup: { sb: 1, bb: 2, seats }, hero,
    actions: [...before, decide(0, hero, type, type === 'raise' ? 6 : undefined)],
  };
}

function allIn(street, type = 'call') {
  return {
    ...exampleReplay, hero: 0,
    actions: [...exampleReplay.actions.filter(a => a.street < street),
      decide(street, 1, 'bet', street === 1 ? 174 : 170), decide(street, 0, type)],
  };
}

function run(hands, start = 0, count = 8) {
  const events = [];
  runChecks(hands, start, count, event => events.push(event));
  return events;
}

describe('Session benchmarks', () => {
  it('scores an actual heads-up PokerNow import with spectators alongside a larger game', async () => {
    const rawHands = Array.from({ length: 6 }, (_, i) => ({
      number: i + 1, gameType: 'th', dealerSeat: 0, smallBlind: 1, bigBlind: 2,
      players: [
        { seat: 0, stack: 100, id: 'a', hand: i === 5 ? null : ['As', 'Ah'] },
        { seat: 1, stack: 100, id: 'c', sittingOut: true },
        { seat: 2, stack: 100, id: 'b' },
      ],
      events: [{ payload: { type: 11, seat: 0 } }, { payload: { type: 10, seat: 2, value: 2 } }],
    }));
    const { report } = await screenFile({ rawHands }, 'a');
    const { entries, totals, unknown } = planGrades(gradingInputs([
      ...report.hands, ...handsOf(open('BTN', 'AsAh', 'raise')),
    ]));
    expect(totals).toEqual([7, 0, 0, 0]);
    expect(unknown).toBe(1);
    expect(gradeSummary({ entries, totals }).formats).toMatchObject([
      { format: 'heads-up', graded: 5, score: 0 },
      { format: 'short-handed', graded: 1, score: null },
    ]);
    vi.stubGlobal('Worker', undefined);
    render(<SessionGrade hands={report.hands} pro={false}/>);
    expect(await screen.findByText('5 of 6 decisions graded')).toBeInTheDocument();
    expect(screen.queryByText(/Review decisions/)).toBeNull();
    expect(screen.queryByText(/Est. river EV loss/)).toBeNull();
  });

  it('distinguishes HU limps, isolation raises, calls, 3-bets and 4-bets at the actual depth and price', () => {
    const headsUp = (hero, key, actions, stack = 200) => ({
      hero, board: [], actions, setup: { sb: 1, bb: 2,
        seats: ['BTN', 'BB'].map((pos, i) => ({ pos, stack, cards: i === hero ? cards(key) : null })) },
    });
    const limp = decide(0, 0, 'call'), raise = decide(0, 0, 'raise', 5), reraise = decide(0, 1, 'raise', 16);
    const { entries } = planGrades(fixture(
      headsUp(0, 'Kc9s', [limp], 40), headsUp(0, 'Kc9s', [limp]),
      headsUp(1, 'KcKh', [limp, decide(0, 1, 'raise', 7)]),
      headsUp(1, 'KcKh', [raise, reraise]), headsUp(1, 'KcKh', [raise, decide(0, 1, 'call')]),
      headsUp(0, 'AsAd', [raise, reraise, decide(0, 0, 'raise', 40)]),
      headsUp(0, 'AcAd', [decide(0, 0, 'raise', 22)]),
      headsUp(0, 'Kc9s', [limp], 12),
    ));
    expect(entries.map(({ target, points }) => [target, points])).toEqual([
      ['Limp', 100], ['Open raise', 50], ['Raise over limp', 100], ['3-bet', 100],
      ['3-bet', 50], ['Open raise', 100], ['4-bet', 100], ['Open raise', 50],
    ]);
    expect(entries[0].explanation).toContain('20 bb effective');
    expect(entries[4].played).toBe('Call');
    expect(entries[7].explanation).toContain('size falls outside');
  });

  it('counts limping and raising the same heads-up, except deep limps with hands the guide raises', () => {
    const button = (key, type, amount, stack = 200) => ({ hero: 0, board: [], actions: [decide(0, 0, type, amount)], setup: { sb: 1, bb: 2,
      seats: ['BTN', 'BB'].map((pos, i) => ({ pos, stack, cards: i ? null : cards(key) })) } });
    const { entries } = planGrades(fixture(
      button('Ac7d', 'raise', 5), button('Qc7d', 'raise', 5), button('Ac7d', 'call'), button('Ac7d', 'raise', 12), button('7c2d', 'raise', 5),
      button('Ac7d', 'raise', 4, 40), button('Kc8c', 'call', undefined, 58), button('Kc8c', 'call', undefined, 60),
    ));
    expect(entries.map(({ target, points }) => [target, points])).toEqual([
      ['Limp', 100], ['Limp', 100], ['Limp', 100], ['Limp', 50], ['Fold', 50],
      ['Limp', 100], ['Open raise', 100], ['Open raise', 50],
    ]);
    expect(entries[0].explanation).toContain('Limping and raising are worth about the same');
    expect(entries[2].explanation).toContain('Your action matches the guide');
    expect(entries[3].explanation).toContain('size falls outside');
  });

  it('accepts reraising all in with a short stack, but not over a small raise when deep', () => {
    const table = (hero, key, stacks, actions) => ({ hero, board: [], actions, setup: { sb: 1, bb: 2,
      seats: stacks.map((bb, i) => ({ pos: (stacks.length === 2 ? ['BTN', 'BB'] : ['BTN', 'SB', 'BB'])[i], stack: 2 * bb, cards: i === hero ? cards(key) : null })) } });
    const raise = decide(0, 0, 'raise', 5);
    // 3-bets by the big blind over a raise to 2.5 bb. The last one puts a short button all in.
    const threeBets = [[15, 15], [30, 30], [31, 31], [100, 100], [18, 100]].map(stacks =>
      table(1, 'AhQh', stacks, [raise, decide(0, 1, 'raise', 2 * stacks[1])]));
    // 4-bets by the button after a reraise to 9 bb.
    const fourBets = [40, 63, 100].map(bb => table(0, 'AhKd', [bb, bb],
      [raise, decide(0, 1, 'raise', 18), decide(0, 0, 'raise', 2 * bb)]));
    // All in for less than a full raise, 13 bb over 8 bb.
    const short = table(0, 'AhKd', [13, 13], [decide(0, 0, 'raise', 4), decide(0, 1, 'raise', 16), decide(0, 0, 'raise', 26)]);
    // The short stack is in the big blind. The raiser has 100 bb.
    const small = table(1, 'AsAd', [100, 100, 25], [raise, decide(0, 1, 'raise', 60)]);
    const last = game => planGrades(fixture(game)).entries.at(-1).points;
    expect(threeBets.map(last)).toEqual([100, 100, 50, 50, 100]);
    expect(fourBets.map(last)).toEqual([100, 100, 50]);
    expect([short, small].map(last)).toEqual([100, 50]);
  });

  it('uses the position, price and strength band for first-in decisions and single opens', () => {
    const hands = fixture(
      open('UTG', 'AsAd', 'fold'), open('UTG', '2c7d', 'raise'), open('UTG', 'AdTs', 'fold'),
      open('BTN', 'AdTs', 'fold'), open('BB', 'AsKd', 'call', 5), open('BB', '2c7d', 'call', 5),
    );
    const { entries } = planGrades(hands);
    expect(entries.map(e => e.points)).toEqual([0, 0, 50, 0, 50, 0]);
    expect(entries[4].explanation).toMatch(/BB facing a 2.5 bb open from BTN/);
    expect(entries[0].target).toBe('Open raise');
    expect(entries[4]).toMatchObject({ played: 'Call', target: '3-bet' });
  });

  it('judges a raise by the seats behind it, position after the flop and stack depth', () => {
    // Seats in order of play. The last player listed in the line decides.
    const table = (order, stack, key, ...line) => {
      const pos = [...order.slice(-3), ...order.slice(0, -3)], hero = pos.indexOf(line.at(-1)[0]);
      return { hero, board: [], actions: line.map(([p, type, bb]) => decide(0, pos.indexOf(p), type, bb && 2 * bb)),
        setup: { sb: 1, bb: 2, seats: pos.map((p, i) => ({ pos: p, stack: 2 * stack, cards: i === hero ? cards(key) : null })) } };
    };
    const four = ['UTG', 'BTN', 'SB', 'BB'], six = ['UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB'];
    const nine = ['UTG', 'UTG1', 'MP', 'LJ', 'HJ', 'CO', 'BTN', 'SB', 'BB'];
    const folds = seats => seats.map(p => [p, 'fold']);
    const steal = [...folds(six.slice(0, 4)), ['SB', 'raise', 3]], early = [['UTG', 'fold'], ['HJ', 'raise', 3], ['CO', 'fold']];
    // Only the big blind, who has not acted yet, is short.
    const shortBlind = table(six, 200, '9h9d', ...early, ['BTN', 'call']);
    shortBlind.setup.seats[2].stack = 50;
    const { entries } = planGrades(fixture(
      table(four, 100, '9h9d', ['UTG', 'raise', 3], ['BTN', 'call']),
      table(six, 100, '9h9d', ...folds(['UTG', 'HJ']), ['CO', 'raise', 3], ['BTN', 'call']),
      table(six, 200, '9h9d', ...early, ['BTN', 'call']),
      table(six, 100, 'Ah7d', ...steal, ['BB', 'call']), table(six, 100, 'Ah7d', ...steal, ['BB', 'fold']),
      table(six, 25, 'JhJd', ...early, ['BTN', 'raise', 9]), table(six, 25, 'JhJd', ...early, ['BTN', 'fold']),
      table(nine, 100, 'KhQd', ['UTG', 'raise', 2.5], ['UTG1', 'raise', 8], ...folds(nine.slice(2)), ['UTG', 'fold']),
      shortBlind,
    ));
    expect(entries.map(({ target, points }) => [target, points])).toEqual([
      ['Call', 100], ['Call', 100], ['Call', 100], ['Call', 100], ['Call', 50], ['3-bet', 100], ['3-bet', 0],
      ['Open raise', 100], ['Fold', 100], ['Call', 100],
    ]);
    expect(entries.at(-1).explanation).toContain('200 bb effective');
  });

  it('gives full marks for completing the small blind with hands the guide raises', () => {
    const { entries } = planGrades(fixture(
      open('SB', 'Kh5h', 'call'), open('SB', 'AsAd', 'call'), open('SB', 'Jh6h', 'call'), open('SB', 'Tc4d', 'call'),
      open('BTN', 'AsAd', 'call'),
    ));
    expect(entries.map(({ target, points }) => [target, points])).toEqual([
      ['Open raise', 100], ['Open raise', 100], ['Fold', 50], ['Fold', 0], ['Open raise', 50],
    ]);
    expect(entries[0].explanation).toContain('Completing and raising are worth about the same');
  });

  it('gives full marks to a player who opens as the range picker’s presets do', () => {
    const deck = makeDeck();
    const keys = [...new Set(deck.flatMap((a, i) => deck.slice(i + 1).map(b => cardsToKey(a, b))))];
    expect(keys).toHaveLength(169);
    POS_6MAX.forEach(([, notation], i) => {
      const preset = expandNotation(notation), pos = ['UTG', 'HJ', 'CO', 'BTN', 'SB'][i];
      const { entries } = planGrades(fixture(...keys.map(key =>
        open(pos, expandRangeKey(key)[0].map(c => c.v + c.s).join(''), preset.includes(key) ? 'raise' : 'fold'))));
      expect(entries).toHaveLength(169);
      expect(entries.filter(e => e.points !== 100)).toEqual([]);
    });
    const [close] = planGrades(fixture(open('BTN', 'Kc7d', 'raise'))).entries;
    expect(close).toMatchObject({ target: 'Fold', points: 100, explanation: expect.stringContaining('Opening charts differ') });
  });

  it('excludes missing cards, short stacks, antes, limps and oversized opens from the preflop score', () => {
    const missed = open('SB', 'KcKh', 'fold');
    missed.setup.seats[1].cards = null;
    const short = open('BTN', 'AsAd', 'fold');
    short.setup.seats[2].stack = 10;
    const ante = open('BB', 'AdTs', 'fold', 5);
    ante.setup.ante = 1;
    const limped = open('SB', 'AsAd', 'fold');
    limped.actions[3] = decide(0, 0, 'call');
    const { totals, entries, unknown } = planGrades(fixture(missed, short, ante, limped, open('BB', 'AsAd', 'fold', 14)));
    expect(totals).toEqual([5, 0, 0, 0]);
    expect(entries).toEqual([]);
    expect(unknown).toBe(1);
  });

  it('counts a cash drop in later prices and leaves it out of the preflop guide', () => {
    const drop = hand => ({ ...hand, setup: { ...hand.setup, dead: 100 } });
    expect(planGrades(fixture(drop(open('UTG', 'AsAd', 'fold')))).entries).toEqual([]);
    const [plain, extra] = [allIn(1), drop(allIn(1))].map(hand => planGrades(fixture(hand)).tasks[0].pot);
    expect(extra - plain).toBe(50);
  });

  it('defends the big blind against 2.1 or 2.2 bb as against 2 bb', () => {
    const call = (key, size, stack) => {
      const game = open('BB', key, 'call', 2 * size);
      for (const seat of game.setup.seats) seat.stack = 2 * stack;
      return game;
    };
    for (const [key, stack] of [['Kh7d', 100], ['Ah7d', 25]]) {
      const { entries } = planGrades(fixture(...[2, 2.1, 2.2].map(size => call(key, size, stack))));
      expect(entries.map(({ target, points }) => [target, points])).toEqual(Array(3).fill(['Call', 100]));
      expect(entries[1].explanation).toContain('facing a 2.1 bb open from BTN');
    }
    expect(planGrades(fixture(call('Kh7d', 2.5, 100))).entries[0]).toMatchObject({ target: 'Fold', points: 50 });
  });

  it('does not send opponent cards, winnings or future cards to a decision check', () => {
    const flop = allIn(1);
    const changed = structuredClone(flop);
    changed.won = { 0: 360 };
    changed.board = cards('Qs7h2cQhQc');
    changed.setup.seats[1].cards = cards('AsAh');
    expect(fixture(flop)).toEqual(fixture(changed));
    const [row] = fixture(changed);
    expect(row.decisions.at(-1).board).toHaveLength(3);
    expect(row.replay.setup.seats[1]).not.toHaveProperty('cards');
    expect(row.replay).not.toHaveProperty('won');
  });

  it('accepts moving in first heads-up with a short stack and a middling hand', () => {
    const jam = (key, stack) => ({ hero: 0, board: [], actions: [decide(0, 0, 'raise', 2 * stack)], setup: { sb: 1, bb: 2,
      seats: ['BTN', 'BB'].map((pos, i) => ({ pos, stack: 2 * stack, cards: i ? null : cards(key) })) } });
    const { entries } = planGrades(fixture(jam('2h2c', 12), jam('5h5c', 15), jam('2h2c', 16), jam('AhAc', 12), jam('Kh7c', 12)));
    expect(entries.map(e => e.points)).toEqual([100, 100, 50, 50, 50]);
    expect(entries[0].explanation).toContain('Your action matches the guide');
    expect(entries[2].explanation).toContain('size falls outside');
  });

  it('preserves extra posts for later prices and excludes them from standard opening ranges', () => {
    const game = open('BTN', 'AsAd', 'raise');
    const posts = [
      { type: 3, seat: 1, amount: 1 }, { type: 2, seat: 2, amount: 2 },
      { type: 4, seat: 4, amount: 2 }, { type: 5, seat: 4, amount: 1 },
    ];
    game.setup.posts = posts;
    // HJ checks the live post. Flop pot is 6 + 6 + 1 + 2 live + 1 dead.
    game.actions[1] = decide(0, 4, 'check');
    game.actions.push(decide(0, 1, 'fold'), decide(0, 2, 'call'), decide(0, 4, 'fold'),
      decide(1, 2, 'bet', 4), decide(1, 0, 'call'));
    game.board = cards('QdTc2h');
    const [row] = fixture(game);
    expect(row.replay.setup.posts).toEqual(posts);
    const { entries, totals } = planGrades([row]);
    expect(totals).toEqual([1, 1, 0, 0]);
    expect(entries).toMatchObject([{ street: 1, explanation: expect.stringContaining('needs 16.7% equity') }]);
    const opener = open('UTG', 'AsAd', 'raise');
    opener.setup.posts = posts;
    expect(planGrades(fixture(opener)).entries).toEqual([]);
  });

  it('grades all-in prices using both example ranges, but leaves future betting unscored', () => {
    const checks = run(fixture(allIn(1), allIn(2, 'fold'))).filter(e => e.entry);
    expect(checks.map(e => e.entry).sort((a, b) => a.street - b.street)).toMatchObject([
      { points: 100, target: 'Call', street: 1 }, { points: 0, target: 'Call', street: 2 },
    ]);
    expect(checks[0].entry.loss).toBeUndefined();
    const notes = planGrades(fixture(exampleReplay)).entries.filter(e => e.street === 1 || e.street === 2);
    expect(notes.map(e => e.points)).toEqual([null, null]);
    expect(notes[0].explanation).toContain('needs 20% equity');
  });

  it('leaves the decision ungraded when the range can change the right call', () => {
    const close = structuredClone(allIn(2));
    close.setup.seats[0].cards = cards('6s6c');
    const [, result] = run(fixture(close));
    expect(result.entry).toMatchObject({ street: 2, points: null, target: null });
    expect(result.entry.explanation).toContain('ranges disagree');
  });

  // The button folds to a shove on the flop, or to a bet into a river pot of 27.
  const fold = (key, street, amount) => {
    const game = open('BTN', key, 'raise');
    game.board = cards('KsTd4c7h2s').slice(0, street + 2);
    game.actions = [...game.actions.slice(0, -1), decide(0, 0, 'raise', 5), decide(0, 1, 'fold'), decide(0, 2, 'call'),
      decide(1, 2, 'check'), decide(1, 0, 'bet', 8),
      ...(street === 1 ? [decide(1, 2, 'raise', amount)] :
        [decide(1, 2, 'call'), decide(2, 2, 'check'), decide(2, 0, 'check'), decide(3, 2, 'bet', amount)]),
      decide(street, 0, 'fold')];
    return run(fixture(game)).find(e => e.type === 'check').entry;
  };

  it('leaves a big bet ungraded when only its bluffs would make a call right', () => {
    // A shove for 97.5 bb. Middle pair has 54% against the example hands, but 26% against the stronger half.
    expect(fold('Th9h', 1, 195)).toMatchObject({ points: null, target: null });
    expect(fold('KhQh', 1, 195)).toMatchObject({ points: 0, target: 'Call' });
    // River bets of the pot, three quarters (rounded down) and half the pot.
    const river = fold('8h8d', 3, 27);
    expect(river).toMatchObject({ street: 3, points: null });
    expect(river.loss).toBeUndefined();
    expect(fold('AhKh', 3, 27)).toMatchObject({ points: 0 });
    expect(fold('Ah9h', 3, 27)).toMatchObject({ points: 100 });
    expect(fold('8h8d', 3, 20)).toMatchObject({ points: null });
    expect(fold('8h8d', 3, 14)).toMatchObject({ points: 0, target: 'Call' });
  }, 20_000);

  it('asks for a stronger hand before it calls a fold to a bet above the pot a mistake', () => {
    // Top pair with a queen beats the stronger half of the example hands, but not the stronger third.
    expect(fold('KhQh', 3, 27)).toMatchObject({ points: 0 });
    const over = fold('KhQh', 3, 40);
    expect(over).toMatchObject({ street: 3, points: null });
    expect(over.loss).toBeUndefined();
    expect(fold('AhKh', 3, 40)).toMatchObject({ points: 0 });
  }, 20_000);

  it('compares at most one river action per hand, even after checking and facing a bet', () => {
    const game = {
      ...exampleReplay,
      actions: [...exampleReplay.actions.slice(0, -2),
        decide(3, 1, 'check'), decide(3, 0, 'bet', 20), decide(3, 1, 'fold')],
    };
    const { tasks, totals } = planGrades(fixture(game));
    expect(totals[3]).toBe(2);
    expect(tasks.map(task => task.spot.frame)).toEqual([11]);
  });

  it('queues a river shove for more than the opponent has left', () => {
    const game = structuredClone(exampleReplay);
    game.setup.seats[0].stack = 80;
    game.actions.at(-2).amount = 160;
    expect(planGrades(fixture(game)).tasks.map(task => task.spot.street)).toEqual([3]);
  });

  it('compares the recorded river action with legal alternatives and resumes without double counting', () => {
    const inputs = fixture(exampleReplay, { ...exampleReplay, hero: 0 });
    const [plan, a, done] = run(inputs, 0, 1);
    expect(plan.queued).toBe(2);
    expect(done.type).toBe('done');
    const [b] = run(inputs, 1, 1);
    expect(a.entry.index).not.toBe(b.entry.index);
    for (const { entry } of [a, b]) {
      const { values } = entry;
      const played = values.find(v => v.played);
      expect(entry.loss).toBeCloseTo(Math.max(...values.map(v => v.ev)) - played.ev, 6);
      expect(entry.street).toBe(3);
    }
    const summary = gradeSummary({ ...plan, checked: 2, entries: [...plan.entries, a.entry, b.entry] });
    expect(summary).toMatchObject({ score: null, graded: 4, solved: 2, complete: true });
    expect(summary.loss).toBeCloseTo(a.entry.loss + b.entry.loss);
  }, 20_000);

  it('counts only scored decisions, reports partial coverage, and withholds small street scores', () => {
    const entries = [100, 100, 50, 0, 100, null].map((points, i) => ({ points, street: i < 3 ? 0 : 1 }));
    const result = gradeSummary({ totals: [4, 3, 2, 1], entries, checked: 0, queued: 3 });
    expect(result).toMatchObject({ score: 70, confidence: 'Low', total: 10, coverage: 50, graded: 5, complete: false });
    expect(result.streets.map(s => s.score)).toEqual([83, null, null, null]);
  });
});

afterEach(() => vi.unstubAllGlobals());
describe('Report controls', () => {
  it('shows a preflop score even without a worker, displays assumptions and links to the correct decision', () => {
    vi.stubGlobal('Worker', undefined);
    const hands = handsOf(...Array(5).fill(open('UTG', 'AsAd', 'fold')), exampleReplay);
    const onDecision = vi.fn();
    render(<SessionGrade {...{ hands, onDecision }}/>);
    expect(screen.getByText('Session score · Partial')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('background analysis');
    expect(screen.getByText('Retry analysis')).toBeEnabled();
    fireEvent.click(screen.getByText('Scoring method'));
    expect(screen.getAllByText(/Narrower · AA KK QQ/)).toHaveLength(2);
    fireEvent.click(screen.getByText(/Review decisions/));
    const decision = screen.getAllByRole('article')[0];
    fireEvent.click(within(decision).getByRole('button', { name: 'Review decision' }));
    expect(onDecision).toHaveBeenCalledWith(hands[0], hands[0].decisions[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Next explanations' }));
    chooseOption(screen.getByLabelText('Filter score explanations'), 'notes');
    expect(screen.getAllByText('Ungraded')).toHaveLength(2);
  });

  it('bounds automatic work, pauses, resumes and ignores results for an old hand selection', () => {
    const workers = [];
    vi.stubGlobal('Worker', class extends EventTarget {
      constructor() { super(); workers.push(this); }
      postMessage(request) { this.request = request; }
      terminate() { this.stopped = true; }
      send(data) { act(() => this.onmessage({ data })); }
    });
    const hands = handsOf(...Array(10).fill(exampleReplay));
    const { rerender, unmount } = render(<SessionGrade hands={hands}/>);
    const [a] = workers;
    expect(a.request.count).toBe(AUTO_CHECKS);
    expect(a.request.rows[0].replay.setup.seats[0].cards).toBeUndefined();
    a.send({ type: 'plan', totals: [0, 0, 0, 10], entries: [], unknown: 0, queued: 10 });
    a.send({ type: 'check', entry: { index: 0, frame: 11, street: 3, points: 100, loss: 0 } });
    fireEvent.click(screen.getByText('Pause'));
    expect(a.stopped).toBe(true);
    fireEvent.click(screen.getByText('Analyze remaining 9'));
    const b = workers[1];
    expect(b.request).toMatchObject({ start: 1, count: 9 });
    rerender(<SessionGrade hands={handsOf(open('BB', 'AsAd', 'call', 6))}/>);
    b.send({ type: 'plan', totals: [8, 0, 0, 4], entries: [], unknown: 0, queued: 4 });
    expect(b.stopped).toBe(true);
    expect(screen.queryByText('Est. river EV loss')).toBeNull();
    unmount();
    expect(workers[2].stopped).toBe(true);
  });

  it('reuses finished checks only for the original session array', () => {
    const workers = [];
    vi.stubGlobal('Worker', class extends EventTarget {
      constructor() { super(); workers.push(this); }
      postMessage({ rows, count, start }) {
        runChecks(rows, start, count, data => this.onmessage({ data }));
      }
      terminate() {}
    });
    const hands = handsOf(...Array(5).fill(open('UTG', 'AsAd', 'fold')));
    const page = render(<SessionGrade hands={hands}/>);
    expect(screen.getByText('5 of 5 decisions graded')).toBeVisible();
    page.unmount();
    const revisit = render(<SessionGrade hands={hands}/>);
    expect(workers).toHaveLength(1);
    revisit.rerender(<SessionGrade hands={hands.slice(0, 3)}/>);
    expect(workers).toHaveLength(2);
    expect(screen.getByText('Requires 5 graded decisions')).toBeVisible();
  });
});
