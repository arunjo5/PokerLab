import { describe, expect, it } from 'vitest';
import { preflopAdvice } from './preflopGuide.js';
import { rangeKey } from './solverEngine.js';

const keys = Array.from({ length: 169 }, (_, i) => rangeKey(Math.floor(i / 13), i % 13));
const combos = list => list.reduce((n, key) => n + (key.length === 2 ? 6 : key[2] === 's' ? 4 : 12), 0);
const facing = (pos, from, open, stack = 100, seats = 6) => ({ decision: 'facing', seats, pos, from, open, stack });
const hands = (spot, ...actions) => keys.filter(key => actions.includes(preflopAdvice({ key, ...spot }).action));
const played = spot => hands(spot, 'call', 'raise');
const sizes = [2, 2.5, 3, 4];

describe('preflop guide', () => {
  it('reraises more with a short stack and never folds a hand it plays when deep', () => {
    for (const [pos, from, seats] of [['BB', 'BTN'], ['BB', 'SB'], ['BB', 'UTG'], ['BTN', 'CO'], ['BTN', 'HJ'], ['SB', 'BTN'], ['SB', 'UTG'],
      ['BB', 'UTG', 9], ['UTG1', 'UTG', 9]]) {
      for (const open of sizes) {
        const deep = facing(pos, from, open, 100, seats), short = facing(pos, from, open, 25, seats);
        expect(played(short)).toEqual(expect.arrayContaining(played(deep)));
        expect(hands(short, 'raise')).toEqual(expect.arrayContaining(hands(deep, 'raise')));
      }
    }
    expect(hands(facing('BTN', 'HJ', 3, 25), 'raise')).toEqual(expect.arrayContaining(['JJ', 'TT', '88', 'AQs', 'AQo', 'AJs', 'KQs']));
    expect(hands(facing('BB', 'BTN', 2.5, 15), 'raise')).toEqual(expect.arrayContaining(['99', '55', 'AJo', 'A9s', 'KJo']));
  });

  it('stays tight against the first seats of a full table, which open few hands', () => {
    for (const stack of [25, 100]) {
      for (const from of ['UTG', 'UTG1', 'MP']) {
        const spot = facing('BTN', from, 3, stack, 9);
        expect(hands(spot, 'raise').sort()).toEqual(['AA', 'AKo', 'AKs', 'KK', 'QQ']);
        expect(hands(spot, 'call').sort()).toEqual(['AJs', 'AQo', 'AQs', 'JJ', 'KQs', 'TT']);
      }
      expect(sizes.map(open => Math.round(combos(played(facing('BB', 'UTG', open, stack, 9))) / 13.26))).toEqual([25, 25, 18, 11]);
    }
  });

  it('defends the big blind wider against the small blind, who acts first after the flop', () => {
    for (const open of sizes) expect(played(facing('BB', 'SB', open))).toEqual(expect.arrayContaining(played(facing('BB', 'BTN', open))));
    const share = open => Math.round(combos(played(facing('BB', 'SB', open))) / 13.26);
    expect(sizes.map(share)).toEqual([77, 77, 50, 50]);
  });

  it('keeps calling outside the blinds when an early raise gets bigger', () => {
    for (const open of [2.5, 3, 4]) {
      expect(hands(facing('BTN', 'UTG', open), 'call')).toEqual(expect.arrayContaining(['99', '77', 'AJo', 'KQo', 'ATs', 'KJs', 'JTs']));
    }
  });

  it('judges a raise by the players behind the raiser, whatever his seat is called', () => {
    for (const [seats, from, like] of [[4, 'UTG', 'CO'], [5, 'UTG', 'HJ'], [9, 'LJ', 'UTG']]) {
      for (const pos of ['BTN', 'SB', 'BB']) {
        for (const open of sizes) {
          for (const key of keys) {
            expect(preflopAdvice({ key, ...facing(pos, from, open, 100, seats) })).toEqual(preflopAdvice({ key, ...facing(pos, like, open) }));
          }
        }
      }
    }
  });

  it('folds about half of every opening range to a normal reraise', () => {
    for (const [seats, pos, left] of [[9, 'UTG', 8], [6, 'UTG', 5], [6, 'HJ', 4], [6, 'CO', 3], [6, 'BTN', 2], [6, 'SB', 1]]) {
      const seat = { seats, pos, left, stack: 100 };
      const opened = hands({ ...seat, decision: 'leading' }, 'raise');
      const kept = played({ ...seat, decision: 'vs3bet', from: pos, open: 2.5, threeBet: 8 }).filter(key => opened.includes(key));
      const folds = 1 - combos(kept) / combos(opened);
      expect(folds).toBeGreaterThan(.4);
      expect(folds).toBeLessThan(.6);
    }
  });

  it('raises a third of all hands over a heads-up limp', () => {
    for (const stack of [15, 25, 100]) {
      expect(combos(hands({ decision: 'vsLimp', seats: 2, pos: 'BB', stack }, 'raise')) / 13.26).toBeCloseTo(33.3, 1);
    }
  });
});
