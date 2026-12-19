import { describe, expect, it } from 'vitest';
import { cardToId, expandRangeKey } from './pokerEngine.js';
import { ReplayEngine } from './replayerEngine.js';
import { CATALOG, gradeDrill, makeDrill } from './trainingCatalog.js';
import { exactEquity, exactRangeEquity, qualifyingKeys, riverShare } from './trainingMath.js';
import { defaults, modes, ratesFor } from './training.js';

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
