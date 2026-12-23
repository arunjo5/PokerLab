import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { SessionGrade } from './SessionGrade.jsx';
import { screenSession } from './reviewSession.js';
import { exampleReplay } from './playgroundExample.js';
import { AUTO_CHECKS, gradeSummary, gradingInputs, planGrades, runChecks } from './sessionGrading.js';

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
  it('uses the position, price and strength band for first-in decisions and single opens', () => {
    const hands = fixture(
      open('UTG', 'AsAd', 'fold'), open('UTG', '2c7d', 'raise'), open('UTG', 'AdTs', 'fold'),
      open('BTN', 'AdTs', 'fold'), open('BB', 'AsKd', 'call', 5), open('BB', '2c7d', 'call', 5),
    );
    const { entries } = planGrades(hands);
    expect(entries.map(e => e.points)).toEqual([0, 0, 50, 0, 100, 0]);
    expect(entries[4].explanation).toMatch(/BB facing a 2.5 bb open from BTN/);
    expect(entries[0].target).toBe('Continue');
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
    close.setup.seats[0].cards = cards('7s6s');
    const [, result] = run(fixture(close));
    expect(result.entry).toMatchObject({ street: 2, points: null, target: null });
    expect(result.entry.explanation).toContain('ranges disagree');
  });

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
  });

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
    expect(screen.getByText(/Narrower · AA KK QQ/)).toBeVisible();
    fireEvent.click(screen.getByText(/Review decisions/));
    const decision = screen.getAllByRole('article')[0];
    fireEvent.click(within(decision).getByRole('button', { name: 'Review decision' }));
    expect(onDecision).toHaveBeenCalledWith(hands[0], hands[0].decisions[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Next explanations' }));
    fireEvent.change(screen.getByLabelText('Filter score explanations'), { target: { value: 'notes' } });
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
