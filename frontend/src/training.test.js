import { describe, expect, it, vi, afterEach } from 'vitest';
import { validOperation } from '../../backend/src/lib/training.ts';
import { defaults, modes, finishPayload, allowed, combinedBank, estimatedRates,
  recordAnswer, reasonFor, accuracy, answerLabel } from './training.js';
import { exercise, makeSet, loadExercise, personalSet, grade } from './trainingDrills.js';
import { screenSession } from './reviewSession.js';
import { exampleReplay } from './playgroundExample.js';

const when = Date.parse('2026-12-17T12:00:00Z');
const day = 86400000;
function sample(mode, fields, index = 0) {
  const entry = makeSet(mode, defaults(mode), index + 1, 'set-1')[index];
  const drill = exercise(entry);
  const answer = { value: drill.solution.value, size: drill.solution.size };
  return { entry, drill, ms: 1500, grade: grade(drill, answer), answer, ...fields };
}
const submit = (mode, records, bank = [], at = when) => finishPayload({ mode, id: 'set-1', records }, bank, at);

afterEach(() => vi.unstubAllGlobals());

describe('training reports', () => {
  it('uses first attempts, groups by seat and street and separates strategies and solver EV from math', () => {
    const rows = [sample('equity'), sample('odds', { grade: { correct: false } }),
      sample('river', { loss: 1.2567 }), sample('exploit', { loss: .499 })];
    const { body } = submit('mistakes', rows);
    expect(validOperation(body)).toBe(true);
    expect(body.summary).toMatchObject({ count: 4, correct: 1, graded: 2, ms: 6000, solved: 2, evLoss: 1.7557 });
    expect(accuracy(body.summary)).toBe('50%');
    expect(body.summary.weakest).toContain('Pot odds');
    for (const groups of [body.summary.byStreet, body.summary.byPosition]) {
      for (const field of ['count', 'ms', 'correct', 'graded', 'solved']) {
        expect(groups.reduce((sum, g) => sum + g[field], 0)).toBe(body.summary[field]);
      }
      expect(groups.reduce((sum, g) => sum + g.review, 0)).toBe(2);
    }
    expect(body.changes.map(c => c.item.reason)).toEqual(['incorrect', 'ev']);
    expect(reasonFor({ ...rows[3], loss: .5 })).toBe('ev');
    expect(accuracy(submit('river', [rows[2]]).body.summary)).toBe('—');
  });

  it.each(Object.keys(modes))('saves a reproducible reference for %s, with no answers or deals', async mode => {
    const record = sample(mode, { bookmark: true });
    const { body } = submit(mode, [record]);
    expect(validOperation(body)).toBe(true);
    const item = body.changes[0].item;
    expect(item.ref).toEqual(record.entry.ref);
    expect(item.reason).toBe('bookmark');
    expect(JSON.stringify(body)).not.toMatch(/"solution"|"seats":\[|"board"|"answer"|"history"/);
    expect(await loadExercise(item)).toEqual(record.drill);
    expect(allowed(item, false)).toBe(!modes[mode].pro);
    expect(allowed(item, true)).toBe(true);
    expect(allowed({ ...item, ref: { ...item.ref, config: { ...item.ref.config, stack: 55 } } }, false)).toBe(false);
  });

  it('schedules increasing intervals for a clean review, resetting on timeouts and uncertainty', () => {
    const clean = sample('odds');
    const revisit = (r, prev, time) => submit('mistakes', [r], prev ? [prev] : [], time).body.changes[0]?.item;
    expect(revisit(clean, null, when)).toBeUndefined();
    const spot = revisit({ ...clean, unsure: true }, null, when);
    expect(spot).toMatchObject({ stage: 0, reason: 'unsure', due: new Date(when).toISOString() });
    const next = revisit(clean, spot, when);
    const later = revisit(clean, next, when + day);
    expect(Date.parse(next.due)).toBe(when + day);
    expect(Date.parse(later.due)).toBe(when + 4 * day);
    expect(combinedBank([spot], [later])).toEqual([later]);
    expect(revisit({ ...clean, timeout: true }, later, when + 5 * day).stage).toBe(0);
  });

  it('reveals deferred feedback only after the last response', () => {
    const run = { records: [], entries: [{}, {}], deferred: true };
    const first = recordAnswer(run, 'one');
    expect(first).toMatchObject({ phase: 'question', index: 1 });
    expect(recordAnswer(first, 'two')).toMatchObject({ phase: 'feedback', index: 0, records: ['one', 'two'] });
    expect(recordAnswer({ ...run, deferred: false }, 'one')).toMatchObject({ phase: 'feedback', index: 0 });
  });

  it('weights observed actions by their own opportunities and keeps valid residual call rates', () => {
    expect(estimatedRates({ faced: 20, fold: 10, raise: 4, betOpp: 0, bet: 0 })).toEqual({ fold: 48, raise: 15, bet: 50 });
    expect(answerLabel({}, { value: 'raise', size: 2 / 3 })).toBe('Raise to 0.667 bb');
  });
});

describe('personal hands', () => {
  const replay = { ...exampleReplay, hero: 0 };
  const rows = Array.from({ length: 6 }, (_, i) => ({ id: 'id-' + i, name: 'private-name', replay }));
  const { ranked } = screenSession(rows);
  it('keeps the free preview at the top three and excludes unknown cards and absent players', () => {
    expect(personalSet(ranked, false)).toHaveLength(3);
    expect(personalSet(ranked, true)).toHaveLength(6);
    expect(personalSet([{ ...ranked[0], seat: {} }, ...ranked.slice(1)], false)).toHaveLength(2);
    expect(personalSet(screenSession([{ replay: { ...replay, heroAbsent: true } }]).ranked, true)).toHaveLength(0);
  });

  it('stores only existing hand references and reconstructs the decision for a later review', async () => {
    const temporary = { session: { id: 'unsaved-session' }, stored: new Map([[ranked[0].id, { id: 'existing' }]]) };
    const entries = personalSet(ranked, false, temporary);
    const records = entries.map(entry => ({ entry, drill: exercise(entry), grade: { correct: null }, ms: 1000, unsure: true }));
    const { body, local } = submit('personal', records);
    expect(validOperation(body)).toBe(true);
    expect(body.changes).toHaveLength(1);
    expect(local).toHaveLength(2);
    expect(JSON.stringify(body)).not.toMatch(/unsaved-session|private-name|replay|cards|original/);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ search: { replay } }) })));
    expect(await loadExercise(body.changes[0].item)).toEqual(records[0].drill);
    expect(fetch).toHaveBeenCalledWith('/api/searches/existing', expect.any(Object));
    expect(await loadExercise(local[0])).toEqual(records[1].drill);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
