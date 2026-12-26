import { describe, expect, it } from 'vitest';
import { dealtCount, handFormat } from './handFormat.js';
import { ReplayEngine } from './replayerEngine.js';
import { analyzeHand, aggregate, cumulativeNet } from './sessionStats.js';
import { studyRanges } from './trainingSolve.js';
import { makeDrill } from './trainingCatalog.js';

const active = { stack: 100 };
const out = { stack: 100, dealtIn: false };
const setupFor = seats => ({ sb: 1, bb: 2, seats });
const action = (seat, type, amount) => ({ seat, type, amount, street: 0 });

describe('Dealt seats', () => {
  it('uses the starting roster through the river and selects a distinct range for each format', () => {
    const formats = [2, 3, 6, 7, 9].map(n => {
      const replay = {
        setup: setupFor([...Array(n).fill(active), out]), actions: [action(0, 'fold')], board: [],
      };
      expect(dealtCount(replay)).toBe(n);
      return handFormat(replay);
    });
    expect(formats).toEqual(['heads-up', 'short-handed', 'short-handed', 'full-ring', 'full-ring']);
    const [hu, short, full] = [...new Set(formats)].map(studyRanges);
    for (const band of ['wide', 'narrow']) {
      expect(hu[band].length).toBeGreaterThan(short[band].length);
      expect(short[band].length).toBeGreaterThan(full[band].length);
      expect(new Set(hu[band]).size).toBe(hu[band].length);
    }
  });

  it('preserves action indices across empty seats, with the button on the last active seat', () => {
    const setup = { ...setupFor([out, active, { stack: 0 }, active, { ...active, sitOut: true }]), ante: 1 };
    expect(ReplayEngine.dealtOrder(setup)).toEqual([3, 1]);
    const state = ReplayEngine.initState(setup);
    expect(state).toMatchObject({ nextSeat: 3, committed: [0, 3, 0, 2, 0], pot: 5 });
    const replay = { setup, hero: 3, actions: [action(3, 'fold')], board: [], won: { 1: 4 } };
    expect(analyzeHand(replay)).toMatchObject({ format: 'heads-up', pos: 'BTN', players: 2, net: -2 });
    expect(analyzeHand(replay, 0)).toBeNull();
    expect(handFormat({ setup: setupFor([out, active]) })).toBeNull();
  });

  it('only counts a 3-bet opportunity when a player could respond to a raise', () => {
    const play = (seats, actions) => analyzeHand({ setup: setupFor(seats), hero: 1, actions, board: [] });
    const allIn = { stack: 30 };
    const raises = [action(0, 'raise', 30), action(1, 'raise', 65)];
    expect(play([allIn, active, active], raises)).toMatchObject({ tb: true, tbOpp: true });
    const call = [raises[0], action(1, 'call')];
    expect(play([allIn, active, out], call)).toMatchObject({ tb: false, tbOpp: false });
    expect(play([active, allIn, active], call)).toMatchObject({ tb: false, tbOpp: false });
  });

  it('keeps later uploads of old hands in playing order and labels legacy dates unknown', () => {
    const stats = analyzeHand({ setup: setupFor([active, active]), hero: 0, actions: [action(0, 'fold')] });
    const rows = [
      { stats, id: 'unknown', createdAt: '2026-01-01', session: { id: 'a', at: '2026-01-01' } },
      { stats, id: 'recent', createdAt: '2026-04-01', playedAt: '2026-03-11', session: { id: 'b' } },
      { stats, id: 'earlier', createdAt: '2026-12-30', playedAt: '2026-03-10', session: { id: 'b' } },
    ];
    expect(cumulativeNet(rows).map(it => it.id)).toEqual(['earlier', 'recent', 'unknown']);
    expect(aggregate(rows).sessions.map(it => it.at)).toEqual(['2026-03-10', null]);
  });
});

describe('Heads-up training', () => {
  it('offers legal actions and sizes against limps, shoves and non-all-in 3-bets', () => {
    for (const stack of [5, 12, 13, 25, 100, 500]) {
      for (const decision of ['vsLimp', 'vs3bet']) {
        for (let seed = 0; seed < 10; seed++) {
          const d = makeDrill('preflop', { seats: 2, decision, stack, difficulty: 'advanced' }, seed);
          const options = d.options.map(o => o.value);
          expect(options).toContain(d.solution.value);
          expect(d.seats.map(s => s.stack + s.bet)).toEqual([stack, stack]);
          expect(d.pot).toBeCloseTo(d.seats[0].bet + d.seats[1].bet);
          if (decision === 'vs3bet' && stack <= 12) {
            expect(options).toEqual(['fold', 'call']);
            expect(d.sizing).toBeUndefined();
          } else {
            expect(d.sizing.action).toBe('raise');
            expect(d.sizing.min).toBeLessThanOrEqual(d.sizing.suggested);
            expect(d.sizing.suggested).toBeLessThanOrEqual(d.sizing.max);
          }
        }
      }
    }
  });
});
