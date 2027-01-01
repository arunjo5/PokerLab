import { describe, expect, it } from 'vitest';
import { cardToId, expandRangeKey } from './pokerEngine.js';
import { ReplayEngine } from './replayerEngine.js';
import { CATALOG, gradeDrill, makeDrill } from './trainingCatalog.js';
import { exactEquity, exactRangeEquity, qualifyingKeys, riverShare } from './trainingMath.js';
import { defaults, modes, ratesFor } from './training.js';
import { cardsToKey } from './solverEngine.js';

const cards = text => text.match(/../g).map(([v, s]) => ({ v, s }));
const series = (mode, n, config = {}, seed = 'session-193') =>
  Array.from({ length: n }, (_, i) => makeDrill(mode, config, seed, i));
const visible = d => [...d.board, ...d.seats.flatMap(s => s.cards || [])].map(cardToId);
const authored = mode => CATALOG.filter(r => r.mode === mode);

describe('practice catalog', () => {
  it('counts distinct authored situations only, before permutations or generated exercises', () => {
    expect(CATALOG.length).toBeGreaterThanOrEqual(100);
    expect(new Set(CATALOG.map(r => r.id)).size).toBe(CATALOG.length);
    expect(new Set(CATALOG.map(r => r.note)).size).toBe(CATALOG.length);
    expect(new Set(CATALOG.map(r => r.key || r.hand + r.board)).size).toBe(CATALOG.length);
    for (const mode of Object.keys(modes)) {
      const rows = authored(mode);
      expect(rows.length).toBeGreaterThanOrEqual(10);
      expect(rows.every(r => r.note.length > 50)).toBe(true);
    }
  });

  it.each(Object.keys(modes))('replays %s by reference, covers the deck and varies later passes', mode => {
    const n = authored(mode).length, drills = series(mode, n);
    expect(new Set(drills.map(d => d.id))).toEqual(new Set(authored(mode).map(r => r.id)));
    expect(makeDrill(mode, defaults(mode), 'session-193', 3)).toEqual(drills[3]);
    expect(series(mode, 3, {}, 'another')).not.toEqual(drills.slice(0, 3));
    expect(makeDrill(mode, {}, 'session-193', n)).not.toEqual(drills[0]);
    for (const d of drills) {
      const ids = visible(d);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.every(id => Number.isInteger(id) && id >= 0 && id < 52)).toBe(true);
      expect(d.board.length).toBe({ preflop: 0, flop: 3, turn: 4, river: 5 }[d.street]);
      expect(d.seats[d.hero].cards).toHaveLength(2);
      expect(d.seats[d.villain].cards !== undefined).toBe(mode === 'equity');
      const correct = gradeDrill(d, { value: d.solution.value, size: d.solution.size });
      expect(correct.correct).toBe(correct.category === 'strategy' ? null : true);
      if (correct.category !== 'strategy') expect(gradeDrill(d, { value: -1 }).correct).toBe(false);
      expect(correct.detail).not.toMatch(/NaN|undefined|Infinity/);
      expect(correct.target).toBeTruthy();
      if (d.sizing) {
        expect(d.sizing.suggested).toBeGreaterThanOrEqual(d.sizing.min);
        expect(d.sizing.suggested).toBeLessThanOrEqual(d.sizing.max);
      }
      if (d.kind !== 'percent') {
        expect(d.options.length).toBeGreaterThanOrEqual(2);
        const values = d.options.map(o => o.value);
        expect(new Set(values).size).toBe(values.length);
        expect(values).toEqual(expect.arrayContaining([d.solution.value].flat()));
      }
    }
  });

  it('uses all 169 starting classes beyond the basic preflop deck', () => {
    for (const difficulty of ['intermediate', 'advanced']) {
      const hands = series('preflop', 169, { difficulty });
      expect(new Set(hands.map(d => d.id)).size).toBe(169);
    }
  });

  it('rotates through long sets with tight filters without identical questions', () => {
    for (const [mode, filter] of [
      ['preflop', { position: 'BTN', seats: 2 }], ['odds', { street: 'flop' }],
      ['exploit', { decision: 'facing' }], ['texture', { street: 'turn' }],
    ]) {
      const set = series(mode, 100, { ...filter, stack: 5 });
      const question = d => JSON.stringify([d.board, d.seats, d.pot, d.options, d.prompt]);
      expect(new Set(set.map(question)).size).toBe(100);
    }
  });

  it('widens opens as fewer players remain, and marks preflop advice as a baseline', () => {
    const opening = position => series('preflop', 24, { seats: 6, position, decision: 'leading' });
    const raises = position => opening(position).filter(d => d.solution.value === 'raise').length;
    expect(raises('UTG')).toBeLessThan(raises('BTN'));
    const aces = opening('UTG').find(d => d.seats[d.hero].cards.every(c => c.v === 'A'));
    expect(gradeDrill(aces, { value: 'fold' })).toMatchObject({ correct: null, target: 'Raise to 2.5 bb' });
  });

  it('explains where limping and raising are about equal for the heads-up button', () => {
    for (const [stack, equal] of [[100, [false, true, false]], [20, [true, true, false]]]) {
      const drills = series('preflop', 169, { difficulty: 'intermediate', seats: 2, position: 'BTN', decision: 'leading', stack });
      const solution = key => drills.find(d => cardsToKey(...d.seats[d.hero].cards) === key).solution;
      expect(['A9s', 'A7o', '72o'].map(key => solution(key).value)).toEqual(['raise', 'call', 'fold']);
      expect(['A9s', 'A7o', '72o'].map(key => solution(key).detail.includes('worth about the same'))).toEqual(equal);
    }
  });

  it('says that completing is about as good where the small blind raises first in', () => {
    const detail = (position, stack) => series('preflop', 169, { difficulty: 'intermediate', seats: 6, position, decision: 'leading', stack })
      .filter(d => d.solution.value === 'raise').map(d => d.solution.detail.includes('Completing and raising are worth about the same'));
    expect(new Set(detail('SB', 100))).toEqual(new Set([true]));
    expect(new Set(detail('SB', 10))).toEqual(new Set([false]));
    expect(new Set(detail('BTN', 100))).toEqual(new Set([false]));
  });

  it('says so where the range picker opens other hands than the guide', () => {
    const drills = series('preflop', 169, { difficulty: 'intermediate', seats: 6, position: 'BTN', decision: 'leading', stack: 100 });
    const answer = key => drills.find(d => cardsToKey(...d.seats[d.hero].cards) === key).solution;
    expect(answer('K7o')).toMatchObject({ value: 'fold', detail: expect.stringContaining('raising is reasonable too') });
    expect(answer('Q8o')).toMatchObject({ value: 'raise', detail: expect.stringContaining('folding is reasonable too') });
    expect(drills.filter(d => d.solution.detail.includes('Opening charts differ'))).toHaveLength(13);
  });

  it('accepts moving in as well as a normal reraise with a short stack', () => {
    const reraise = (stack, bet, config) => series('preflop', 169, { difficulty: 'intermediate', position: 'BB', decision: 'facing', stack, ...config })
      .find(d => d.solution.value === 'raise' && d.seats[d.villain].bet === bet);
    const verdicts = (drill, ...sizes) => sizes.map(size => gradeDrill(drill, { value: 'raise', size }).verdict);
    const fine = 'Matches the baseline', wrong = 'Revisit the size';
    for (const stack of [19, 25, 36]) {
      const drill = reraise(stack, 3);
      expect(drill.solution.target).toBe('Raise to 12 bb or all in');
      expect(verdicts(drill, 7, 12, 15, stack)).toEqual([wrong, fine, wrong, fine]);
    }
    expect(reraise(18, 3).solution.target).toBe('Raise to 18 bb');
    expect(verdicts(reraise(37, 3), 12, 37)).toEqual([fine, wrong]);
    const fourBet = reraise(22, 8, { seats: 2, position: 'BTN', decision: 'vs3bet' });
    expect(fourBet.solution.target).toBe('Raise to 18.4 bb or all in');
    expect(verdicts(fourBet, 18.4, 22)).toEqual([fine, fine]);
  });

  it('posts blinds, honors each position and never offers a raise against a shove', () => {
    for (const seats of [2, 6, 9]) {
      for (const position of ReplayEngine.positionsForCount(seats)) {
        const d = makeDrill('preflop', { seats, position, stack: 5, decision: 'facing' });
        expect(d.seats[d.hero].pos).toBe(position);
        expect(d.seats).toHaveLength(seats);
        expect(d.pot).toBeCloseTo(d.seats.reduce((sum, s) => sum + s.bet, 0));
        expect(d.seats.every(s => s.stack + s.bet === 5)).toBe(true);
        if (position === 'UTG' || seats === 2 && position === 'BTN') {
          expect(d.pot).toBe(1.5);
          expect(d.sizing).toMatchObject({ action: 'raise', min: 2, max: 5 });
        } else {
          expect(d.seats[d.villain].stack).toBe(0);
          expect(d.options.map(o => o.value)).toEqual(['fold', 'call']);
          expect(d.sizing).toBeUndefined();
        }
      }
    }
  });

  it('moves in against one player with the same hands at every table size', () => {
    const shoves = (seats, position, stack) => {
      const drills = series('preflop', 169, { difficulty: 'intermediate', decision: 'leading', seats, position, stack });
      return drills.filter(d => d.solution.value === 'raise').map(d => d.id).sort();
    };
    for (const stack of [5, 10]) {
      const headsUp = shoves(2, 'BTN', stack);
      expect(shoves(6, 'SB', stack)).toEqual(headsUp);
      expect(shoves(9, 'SB', stack)).toEqual(headsUp);
    }
  });

  it('answers an all-in by comparing equity with the price', () => {
    const answer = (key, opener, config) => {
      const { id } = CATALOG.find(row => row.key === key);
      for (let seed = 0; seed < 40; seed++) {
        for (let i = 0; i < 24; i++) {
          const d = makeDrill('preflop', { decision: 'facing', position: 'BB', ...config }, seed, i);
          if (d.id !== id) continue;
          if (d.seats[d.villain].pos === opener) return d.solution.value;
          break;
        }
      }
    };
    // 43.9% needed. Against the trainer's own shoving ranges these have 56, 52, 49 and 38%.
    const six = { seats: 6, stack: 10 };
    expect(answer('A9o', 'BTN', six)).toBe('call');
    expect(answer('AJo', 'UTG', six)).toBe('call');
    expect(answer('77', 'UTG', six)).toBe('call');
    expect(answer('98s', 'CO', six)).toBe('fold');
    // With a player still behind.
    expect(answer('A9o', 'BTN', { ...six, position: 'SB' })).toBe('call');
    expect(answer('98s', 'CO', { ...six, position: 'BTN' })).toBe('fold');
    // Heads-up the price is 45%.
    expect(answer('A3o', 'BTN', { seats: 2, stack: 10 })).toBe('call');
    expect(answer('65s', 'BTN', { seats: 2, stack: 10 })).toBe('fold');
    // 30% is enough after opening to 2 of 5 bb.
    const jam = { seats: 2, stack: 5, position: 'BTN', decision: 'vs3bet' };
    expect(answer('44', 'BB', jam)).toBe('call');
    expect(answer('72o', 'BB', jam)).toBe('fold');
    // The printed numbers have to lead to the same answer.
    for (const d of series('preflop', 100, { ...six, position: 'BB', decision: 'facing' })) {
      const [, equity, price] = d.solution.detail.match(/about ([\d.]+)% equity.* need ([\d.]+)%/);
      expect(d.solution.value).toBe(+equity >= +price ? 'call' : 'fold');
    }
  }, 30000);

  it('tells the heads-up button that a call of the 3-bet ends the preflop betting', () => {
    const { solution } = makeDrill('preflop', { seats: 2, decision: 'vs3bet', stack: 100 });
    expect(solution.detail).toContain('A call ends the preflop betting');
    expect(solution.detail).not.toContain('the risk of a 4-bet');
  });

  it('filters streets and generates fresh legal equity deals after the authored cycle', () => {
    for (const mode of ['odds', 'equity', 'texture', 'ranges']) {
      for (const street of ['flop', 'turn', ...(mode === 'equity' ? [] : ['river'])]) {
        const batch = series(mode, 12, { street, difficulty: 'advanced' });
        expect(batch.every(d => d.street === street)).toBe(true);
        if (mode === 'equity') expect(new Set(batch.map(d => visible(d).join())).size).toBe(batch.length);
      }
    }
  });
});

describe('study notes', () => {
  function shown(phrase, mode, n, config, keep) {
    const drills = Array.from({ length: 20 }, (_, i) => series(mode, n, config, 'notes-' + i)).flat().filter(keep);
    expect(drills.length).toBeGreaterThan(0);
    return drills.some(d => phrase.test(d.solution.detail));
  }

  it('fit the seat of the shove and the size of the bet at short stacks', () => {
    expect(shown(/late shove/, 'preflop', 24, { stack: 10, decision: 'facing' },
      d => ['UTG', 'HJ'].includes(d.seats[d.villain].pos))).toBe(false);
    expect(shown(/overbet|larger than the pot/, 'odds', 18, { stack: 20 }, d => d.call <= d.pot - d.call)).toBe(false);
    expect(shown(/pot-sized/, 'sizing', 14, { stack: 5 }, d => !d.prompt.includes('100% pot shove'))).toBe(false);
  });

  it('name the four rivers that beat the made straight', () => {
    const { solution } = series('equity', 18).find(d => d.id === 'equity-18');
    expect(solution.detail).toContain('You win 40 of 44');
    expect(solution.detail).toContain('four jacks');
  });
});

describe('answer quality', () => {
  it('counts draws, dominance and ties over every legal runout', () => {
    expect(exactEquity(cards('JcTc'), cards('AsAd'), cards('9d8h2s3d'))).toMatchObject({ total: 44, wins: 8, ties: 0 });
    expect(exactEquity(cards('AhKd'), cards('AcKh'), cards('QdJsTs2c'))).toEqual({ total: 44, wins: 0, ties: 44, equity: 50 });
    expect(exactEquity(cards('AhAd'), cards('AcKh'), cards('QdJsTs'))).toMatchObject({ total: 990 });
    expect(() => exactEquity(cards('AsAh'), cards('AsKs'), cards('9d8h2s'))).toThrow();
  });

  it('weights surviving combinations rather than averaging hand classes', () => {
    const hand = cards('AsAh'), board = cards('Ad2s3c4d');
    const result = exactRangeEquity(hand, ['AA', 'KK', 'AQs', 'AQs'], board);
    expect(result.groups).toEqual([{ key: 'KK', count: 6 }, { key: 'AQs', count: 1 }]);
    const combos = [...expandRangeKey('KK'), cards('AcQc')];
    const equities = combos.map(pair => exactEquity(hand, pair, board).equity);
    expect(result.equity).toBeCloseTo(equities.reduce((a, b) => a + b, 0) / 7);
    expect(result.total).toBe(7 * 44);
    expect(() => exactRangeEquity(hand, ['AA'], board)).toThrow();
  });

  it('alternates exposed matchups and explicit ranges beyond basic equity', () => {
    for (const difficulty of ['intermediate', 'advanced']) {
      for (const street of ['flop', 'turn']) {
        const batch = series('equity', 4, { difficulty, street });
        batch.forEach((d, i) => {
          if (i % 2 === 0) {
            expect(d.seats[d.villain].cards).toHaveLength(2);
            expect(d.range).toBeUndefined();
          } else {
            expect(d.seats[d.villain].cards).toBeUndefined();
            expect(d.range).toHaveLength(difficulty === 'advanced' ? 3 : 2);
            expect(d.history.join(' ')).toContain(d.range.join(', '));
            const exact = exactRangeEquity(d.seats[d.hero].cards, d.range, d.board);
            const combos = exact.groups.reduce((sum, group) => sum + group.count, 0);
            expect(exact.total).toBe(combos * (street === 'flop' ? 990 : 44));
            expect(gradeDrill(d, { value: exact.equity }).correct).toBe(true);
          }
        });
      }
    }
  });

  it('uses the final pot, including the call, and deducts only the stated rake', () => {
    for (const difficulty of ['basic', 'intermediate', 'advanced']) {
      const d = makeDrill('odds', { difficulty });
      const final = d.pot + d.call;
      const rake = difficulty === 'advanced' ? Math.min(2.5, Math.round(final / 2) / 10) : 0;
      const expected = 100 * d.call / (final - rake);
      expect(d.solution.value).toBeCloseTo(expected);
      expect(gradeDrill(d, { value: expected }).correct).toBe(true);
      expect(gradeDrill(d, { value: expected + d.solution.tolerance + 0.1 }).correct).toBe(false);
    }
  });

  it('respects blockers and distinguishes exact multi-selection from a partial answer', () => {
    const keys = qualifyingKeys('flush', cards('AhQc'), cards('KsTs4s8d'), ['AJs', 'KQs', 'T9s', 'QJs', 'AQo']);
    expect(keys).toEqual(['AJs', 'QJs']);
    for (const d of series('ranges', 15, { difficulty: 'advanced' })) {
      const right = d.solution.value;
      expect(right.length).toBeGreaterThanOrEqual(2);
      expect(right.length).toBeLessThan(d.options.length);
      expect(gradeDrill(d, { value: right.slice().reverse() }).correct).toBe(true);
      expect(gradeDrill(d, { value: right.slice(1) }).correct).toBe(false);
    }
  });

  it('solves legal sizing targets at both stack extremes and checks the amount, not just the action', () => {
    for (const stack of [5, 100, 500]) {
      for (const d of series('sizing', 14, { stack, difficulty: 'advanced' })) {
        const { size } = d.solution;
        expect(size).toBeGreaterThanOrEqual(d.sizing.min);
        expect(size).toBeLessThanOrEqual(stack);
        expect(gradeDrill(d, { value: 'bet', size: size + 0.1 }).correct).toBe(false);
        const ratio = /a (\d+)% pot shove/.exec(d.prompt);
        if (ratio) expect(Math.abs((stack - size) - +ratio[1] / 100 * (d.pot + 2 * size))).toBeLessThan(0.2);
      }
    }
  });

  it('accepts both neighbours when the exact size is halfway between two steps', () => {
    let ties = 0;
    for (const d of series('sizing', 100, { stack: 40, difficulty: 'advanced' })) {
      const percent = /a (\d+)% pot shove/.exec(d.prompt)?.[1];
      // The exact size in units of 0.05 bb.
      const target = 2 * (40000 - percent * Math.round(10 * d.pot)) / (100 + 2 * percent);
      if (Math.abs(target % 2) !== 1) continue;
      ties++;
      const below = (target - 1) / 2;
      const results = [-1, 0, 1, 2].map(n => gradeDrill(d, { value: 'bet', size: (below + n) / 10 }).correct);
      expect(results).toEqual([false, true, true, false]);
    }
    expect(ties).toBeGreaterThan(0);
  });

  it('offers twenty different bluff catchers with live ranges and conditional guidance', () => {
    const facing = series('river', 20, { decision: 'facing', difficulty: 'intermediate', stack: 80 });
    expect(new Set(facing.map(d => d.id)).size).toBe(20);
    for (const d of facing) {
      expect(d.call).toBeGreaterThan(0);
      expect(d.range.every(k => expandRangeKey(k).length)).toBe(true);
      const { wins, total, equity } = riverShare(d.seats[d.hero].cards, d.board, d.range);
      expect(wins).toBeGreaterThan(0);
      expect(wins).toBeLessThan(total);
      expect(d.solution.value).toBe(equity >= 100 * d.call / (d.pot + d.call) ? 'call' : 'fold');
      expect(gradeDrill(d, { value: 'call' })).toMatchObject({ correct: null, category: 'strategy' });
    }
  });

  it('accepts a call and a fold when both are worth the same', () => {
    const facing = series('river', 300, { decision: 'facing' });
    const potBet = id => facing.find(d => d.id === id && d.pot === 2 * d.call);
    const verdict = (d, value) => gradeDrill(d, { value, size: d.sizing.suggested });
    const even = potBet('river-4'), short = potBet('river-6');
    for (const value of ['call', 'fold']) {
      expect(verdict(even, value)).toMatchObject({ verdict: 'Close decision', target: 'Call or fold', matched: true });
    }
    expect(verdict(even, 'raise')).toMatchObject({ verdict: 'Consider another line', matched: false });
    expect(verdict(short, 'fold')).toMatchObject({ verdict: 'Matches the baseline', matched: true });
    for (const value of ['call', 'raise']) {
      expect(verdict(short, value)).toMatchObject({ verdict: 'Consider another line', matched: false });
    }
  });

  it('changes example frequencies and strategic feedback without claiming a solver EV', () => {
    const seriesFor = (profile, decision) => series('exploit', 6, { profile, decision, rates: ratesFor(profile) });
    const patient = seriesFor('passive', 'facing'), frequent = seriesFor('maniac', 'facing');
    expect(patient.every((d, i) => d.range.length < frequent[i].range.length)).toBe(true);
    const station = seriesFor('station', 'leading'), nit = seriesFor('nit', 'leading');
    expect(station.some((d, i) => d.solution.value !== nit[i].solution.value)).toBe(true);
    for (const d of station) {
      expect(d.call).toBe(0);
      expect(d.options.map(o => o.value)).toEqual(['check', 'bet']);
      expect(gradeDrill(d, { value: 'check' })).not.toHaveProperty('ev');
    }
  });

  it('recomputes the bluff threshold from the submitted bet', () => {
    const d = series('river', 10, { decision: 'leading' }).find(d => d.bluff);
    const small = gradeDrill(d, { value: 'bet', size: 11 });
    expect(small.detail).toContain('Risking 11 bb');
    expect(small.detail).toContain(Math.round(11000 / (d.pot + 11)) / 10 + '% folds');
    expect(gradeDrill(d, { value: 'bet', size: 1 }).target).toBe('Bet 1 bb');
    expect(gradeDrill(d, { value: 'bet', size: 100 }).target).toBe('Check');
  });
});
