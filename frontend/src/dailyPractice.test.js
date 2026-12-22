import { describe, expect, it } from 'vitest';
import { freeDaily, freeExercise, validOperation } from '../../backend/src/lib/training.ts';
import { dailyEntries, dailyPlan } from './dailyPractice.js';
import { defaults, finishPayload } from './training.js';
import { exercise, makeSet } from './trainingDrills.js';

const now = Date.parse('2026-12-17T12:00Z');
const make = options => dailyPlan({ now, remaining: 10, bank: [], history: [], ...options });
const due = (mode, index = 0) => ({
  ...makeSet(mode, defaults(mode), index + 1, 'prior')[index],
  title: 'Due', stage: 0, reason: 'incorrect', due: new Date(now).toISOString(),
});
const blind = { title: 'Blind defense', mode: 'preflop', config: { seats: 2, position: 'BB', decision: 'facing' } };
const river = { title: 'River calls', mode: 'river', config: { decision: 'facing' } };
const sizing = { title: 'Bet sizes', mode: 'sizing', config: { street: 'turn' } };

function report(entries) {
  const records = entries.map(entry => ({ entry, drill: exercise(entry), ms: 700, grade: { correct: false } }));
  return finishPayload({ id: 'set', mode: 'daily', records }, [], now).body;
}

describe('Personalized daily sets', () => {
  it('combines the target, weekly skill and due exercises in one reproducible set', () => {
    const bank = [due('equity'), due('equity'), due('river'), { ...due('odds'), due: '2027-01-01' }];
    const plan = make({ focus: blind, goal: { mode: 'texture' }, pro: true, bank });
    const entries = dailyEntries(plan, true, 'today');
    expect(entries).toEqual(dailyEntries(plan, true, 'today'));
    expect(plan.blocks.map(b => b.count)).toEqual([5, 3, 2]);
    expect(entries.slice(0, 5).every(e => e.ref.config.seats === 2 && exercise(e).call > 0)).toBe(true);
    expect(entries[5].mode).toBe('texture');
    expect(entries.slice(-2)).toEqual([bank[0], bank[2]]);
    expect(new Set(entries.map(e => e.key)).size).toBe(10);
    expect(validOperation(report(entries))).toBe(true);
  });

  it('uses weighted recent first attempts and excludes strategy comparisons and locked skills', () => {
    const history = [
      { mode: 'daily', byMode: [{ label: 'equity', graded: 10, correct: 9 }, { label: 'odds', graded: 3, correct: 1 }] },
      { mode: 'equity', graded: 1, correct: 0 }, { mode: 'preflop', graded: 0, correct: 0 },
      { mode: 'ranges', graded: 3, correct: 0 },
    ];
    expect(make({ history, pro: false, goal: { mode: 'ranges' } }).blocks[0].mode).toBe('odds');
    expect(make({ history, pro: true }).blocks[0].mode).toBe('ranges');
    expect(make({ history, pro: true, goal: { mode: 'equity' } }).blocks[0].mode).toBe('equity');
  });

  it.each([blind, river, sizing, { ...river, config: { decision: 'leading' } }])(
    'keeps a Free recommendation within the allowance and replayable in the bank for $title', focus => {
      const plan = make({ focus, remaining: 7, bank: [due('ranges'), due('river'), due('odds')] });
      const entries = dailyEntries(plan, false, 'today');
      expect(entries).toHaveLength(7);
      expect(entries.filter(item => item.mode === 'river').length).toBeLessThanOrEqual(1);
      expect(entries.every(freeExercise)).toBe(true);
      const first = exercise(entries[0]);
      if (focus.mode === 'river') expect(first.call > 0).toBe(focus.config.decision === 'facing');
      if (focus === blind) expect(first.seats[first.hero].pos).toBe('BB');
      if (focus === sizing) expect(first.mode).toBe('odds');
      const body = report(entries);
      expect(freeDaily(body.summary)).toBe(true);
      expect(validOperation(body)).toBe(true);
    });

  it('never spends beyond the last available exercise and keeps a requested focus', () => {
    expect(make({ remaining: 0 }).count).toBe(0);
    const plan = make({ remaining: 1, focus: river, bank: [due('preflop')] });
    expect(dailyEntries(plan, false, 'today').map(entry => entry.mode)).toEqual(['river']);
    expect(dailyEntries(make({ remaining: 1, bank: [due('river')] }), false, 'today')).toEqual([due('river')]);
  });
});
