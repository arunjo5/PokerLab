import { describe, expect, it } from 'vitest';
import { exampleReplay } from './playgroundExample.js';
import { screenSession } from './reviewSession.js';
import { gradeSummary, gradingInputs, planGrades } from './sessionGrading.js';

const POSITIONS = ['BTN', 'SB', 'BB', 'UTG', 'HJ', 'CO'];
const cards = hole => hole.split(' ').map(([v, s]) => ({ v, s }));
const graded = replay => planGrades(gradingInputs(screenSession([{ replay, name: 'Hand #1', id: 'h' }]).hands));

// Six players, sizes in big blinds. Everybody else folds, and the last raise is graded.
function points(raises, { stacks = {}, hole = 'As Ah', ...more } = {}) {
  const hero = POSITIONS.indexOf(raises.at(-1)[0]), left = [...raises], actions = [];
  for (let seat = 3; left.length; seat = (seat + 1) % 6) {
    if (POSITIONS[seat] === left[0][0]) actions.push({ street: 0, seat, type: 'raise', amount: 200 * left.shift()[1] });
    else if (!actions.some(a => a.seat === seat)) actions.push({ street: 0, seat, type: 'fold' });
  }
  const seats = POSITIONS.map((pos, i) => ({ pos, stack: 200 * (stacks[pos] ?? 100), cards: i === hero ? cards(hole) : null }));
  const { entries } = graded({ hero, board: [], actions, setup: { sb: 100, bb: 200, seats, ...more } });
  return entries.find(e => e.frame === actions.length - 1)?.points ?? null;
}

describe('preflop grades', () => {
  it('takes half the points off a right raise of an unusual size', () => {
    expect([2, 4, 4.5].map(size => points([['UTG', size]]))).toEqual([100, 100, 50]);
    expect([4, 12.5, 13].map(size => points([['UTG', 2.5], ['CO', size]]))).toEqual([100, 100, 50]);
    expect([13.5, 32, 33].map(size => points([['UTG', 2.5], ['CO', 8], ['UTG', size]]))).toEqual([100, 100, 50]);
  });

  it('takes half the points off a hand just outside the range', () => {
    expect(['Ac Td', 'Kc Td', 'Ac 9d'].map(hole => points([['UTG', 3]], { hole }))).toEqual([100, 50, 0]);
  });

  it('grades only answers to opens and reraises of a usual size', () => {
    expect([2, 4, 4.5].map(open => points([['UTG', open], ['CO', 10]]))).toEqual([100, 100, null]);
    expect([4, 12.5, 13].map(size => points([['UTG', 2.5], ['CO', size], ['UTG', 30]]))).toEqual([expect.any(Number), expect.any(Number), null]);
    expect(points([['UTG', 2.5], ['HJ', 8], ['CO', 20]])).toBeNull();
    expect(points([['UTG', 3]], { antes: [0, 0, 200, 0, 0, 0] })).toBeNull();
  });

  it('leaves out short stacks, but not those that have folded', () => {
    expect(points([['UTG', 3]], { stacks: { UTG: 20 } })).toBe(100);
    for (const pos of ['UTG', 'BB']) expect(points([['UTG', 3]], { stacks: { [pos]: 19 } })).toBeNull();
    expect(points([['CO', 3]], { stacks: { UTG: 10 } })).toBe(100);
    expect(points([['UTG', 2.5], ['CO', 8]], { stacks: { UTG: 19 } })).toBeNull();
  });
});

it('checks the biggest pots first, because only the first few run by themselves', () => {
  const allIn = (street, amount) => ({ ...exampleReplay, hero: 0, actions: [...exampleReplay.actions.filter(a => a.street < street),
    { street, seat: 1, type: 'bet', amount }, { street, seat: 0, type: 'call' }] });
  const { hands } = screenSession([allIn(1, 174), allIn(2, 170)].map((replay, i) => ({ replay, name: 'Hand #' + i, id: 'h' + i })));
  expect(planGrades(gradingInputs(hands)).tasks.map(t => [t.spot.street, t.pot])).toEqual([[2, 95], [1, 93]]);
});

describe('gradeSummary', () => {
  const entries = (n, more) => Array(n).fill({ street: 0, points: 100, format: 'short-handed', ...more });

  it('averages the points and adds up the river losses', () => {
    const summary = gradeSummary({
      totals: [40, 0, 0, 40], queued: 10, checked: 10,
      entries: [...entries(20, { points: 50 }), ...entries(20, { street: 3, loss: .25 }), ...entries(3, { points: null })],
    });
    expect(summary).toMatchObject({ score: 75, total: 80, graded: 40, coverage: 50, solved: 20, loss: 5, complete: true });
    expect(summary.formats).toMatchObject([{ format: 'short-handed', graded: 40, points: 3000, score: 75 }]);
    expect(summary.streets.map(s => s.score)).toEqual([50, null, null, 100]);
  });

  it.each([
    [19, 19, 'Low'], [20, 81, 'Low'], [20, 80, 'Moderate'], [49, 49, 'Moderate'], [50, 101, 'Moderate'], [50, 100, 'Higher'],
  ])('calls the confidence of %i graded decisions of %i %s', (graded, total, confidence) => {
    expect(gradeSummary({ totals: [total, 0, 0, 0], entries: entries(graded) }).confidence).toBe(confidence);
  });

  it('is not complete while checks are missing or have failed', () => {
    const complete = more => gradeSummary({ totals: [1, 0, 0, 0], entries: [], queued: 2, checked: 2, ...more }).complete;
    expect([complete(), complete({ checked: 1 }), complete({ failed: true })]).toEqual([true, false, false]);
  });
});
