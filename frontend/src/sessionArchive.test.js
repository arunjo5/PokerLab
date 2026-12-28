import { afterEach, describe, expect, it, vi } from 'vitest';
import { analyzeCoaching } from './coachingInsights.js';
import { aggregate, analyzeHand } from './sessionStats.js';
import { screenSession, sessionHands } from './reviewSession.js';
import { gradeSummary, gradingInputs, runChecks } from './sessionGrading.js';
import { buildReportItems, storedGrades } from './reportData.js';
import { mergeHistory, reportHistory, saveReport } from './sessionArchive.js';
import { sampleSessions } from './playgroundData.js';
import { fetchBatch } from './api.js';
import { invalidateStatsHands, loadStatsHands } from './statsHands.js';

const session = { id: 'session', label: 'Wednesday', complete: true, expected: 237,
  importedAt: '2026-10-01T00:00:00.000Z', playedAt: '2026-04-15T08:00:00.000Z' };
const ok = data => ({ ok: true, json: async () => data });
const seat = (name, pos) => ({ name, pos, stack: 10000 });
function fixture(i) {
  const win = i < 119;
  const hero = { ...seat('Alex', 'BTN'), cards: win || i < 141 ? [{ v: 'A', s: 'h' }, { v: 'A', s: 'd' }] :
    [{ v: '7', s: 'c' }, { v: '2', s: 'd' }] };
  const replay = {
    hero: 0, setup: { seats: [hero, seat('Chris', 'BB')], bb: 100, sb: 50, cents: true },
    actions: win ? [{ type: 'raise', street: 0, seat: 0, amount: 250 }, { type: 'fold', street: 0, seat: 1 }] :
      [{ type: 'fold', street: 0, seat: 0 }], board: [], won: win ? { 0: 200 } : { 1: 100 },
    playedAt: session.playedAt, session,
  };
  return { id: 'row-' + i, handId: 'deal-' + i, name: 'Hand #' + (i + 1), replay };
}
const rows = Array.from({ length: 237 }, (_, i) => fixture(i));
const screened = screenSession(rows);
const items = buildReportItems(screened.hands).map(item => ({ ...item, session }));
const live = analyzeCoaching(rows, { pro: true });

afterEach(() => {
  invalidateStatsHands();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('replay-independent session analytics', () => {
  it.each([237, 22, 5, 0])('retains every opportunity and every result with %i replays', n => {
    const saved = n === 22 ? screened.ranked : rows.slice(0, n);
    expect(saved).toHaveLength(n);
    const combined = mergeHistory(saved, JSON.parse(JSON.stringify(items)));
    expect(combined).toHaveLength(237);
    expect(combined.filter(row => !row.archived)).toHaveLength(n);
    const stats = aggregate(combined);
    expect(stats).toMatchObject({ hands: 237, net: 6000, counts: { vpip: 119, pfr: 119 } });
    expect(stats.bb100).toBeCloseTo(6000 / 237);
    expect(stats.vpip).toBeCloseTo(50.21, 2);
    expect(stats.sessions).toHaveLength(1);
    const analysis = analyzeCoaching(combined, { pro: true });
    expect(analysis.total).toEqual(live.total);
    expect(analysis.aggression).toEqual(live.aggression);
    expect(analysis.coverage).toEqual(live.coverage);
    expect(analysis.findings.map(({ id, hits, sample }) => [id, hits, sample]))
      .toEqual([['button-folds', 118, 237]]);
    expect(gradeSummary(storedGrades(combined))).toEqual(gradeSummary(storedGrades(items)));
    expect(gradeSummary(storedGrades(combined)).graded).toBe(237);
  });

  it('preserves street scores, EV estimates and leak totals without keeping a playable action log', () => {
    const records = sampleSessions.flatMap(s => s.hands.slice(0, 5)).map(({ replay, id, number }) =>
      ({ id, handId: id, name: 'Hand #' + number, replay }));
    const { hands } = screenSession(records);
    const saved = buildReportItems(hands).map(row => ({ ...row, session }));
    const ref = { failed: 0, checked: 0 };
    runChecks(gradingInputs(hands), 0, Infinity, data => {
      if (data.type === 'plan') Object.assign(ref, data);
      if (data.type === 'check') {
        ref.checked++;
        if (data.entry) ref.entries.push(data.entry);
        else ref.failed++;
      }
    });
    const summary = gradeSummary(storedGrades(saved));
    const reference = gradeSummary(ref);
    expect(reference.solved).toBeGreaterThan(0);
    // Saved entries are grouped by hand, live checks by pot. Compare
    // floating-point sums independently of addition order.
    expect(summary.loss).toBeCloseTo(reference.loss, 10);
    expect({ ...summary, loss: reference.loss }).toEqual(reference);
    expect(JSON.stringify(saved)).not.toMatch(/"(replay|board|actions|setup|seats|opp|cards)":/);
    expect(analyzeCoaching(saved, { pro: true }).total).toEqual(analyzeCoaching(records, { pro: true }).total);
  });

  it('keeps independent older imports, removes overlaps, and excludes interrupted saves', () => {
    const legacy = { ...fixture(0), id: 'old', handId: 'separate', stats: analyzeHand(rows[0].replay) };
    const incomplete = { ...items[1], session: { ...session, complete: false } };
    const result = mergeHistory([...rows.slice(0, 2), legacy], [items[0], items[0], incomplete, { ...incomplete, handId: 'new' }]);
    expect(result.map(r => r.id)).toEqual(['row-0', 'row-1', 'old']);
    expect(result[1]).toBe(rows[1]);
  });

  it('loads identical samples through Overview and Review, including when only a winner was saved', async () => {
    vi.stubGlobal('fetch', vi.fn(async url => {
      if (url.startsWith('/api/stats/')) return ok({ sessionHistory: true, previewLimit: null,
        hands: [{ ...rows[0], stats: analyzeHand(rows[0].replay) }] });
      return ok(url.includes('cursor=next') ? { items: items.slice(100) } : { items: items.slice(0,100), nextCursor: 'next' });
    }));
    const overview = await loadStatsHands('qa');
    const review = await sessionHands(session.id);
    expect(review.rows).toHaveLength(1);
    expect(aggregate(overview).net).toBe(6000);
    expect(aggregate(review.analytics)).toEqual(aggregate(overview));
  });

  it('does not publish a partial report if pagination stalls', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok({ items: [], nextCursor: 'same' })));
    await expect(reportHistory(session.id)).rejects.toThrow(/complete/);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('rejects a truncated last page or a changed session instead of charting a partial sample', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok({ items: items.slice(0, 10) })));
    await expect(reportHistory(session.id)).rejects.toThrow(/complete/);
    vi.stubGlobal('fetch', vi.fn(async () => ok({ items: [...items, items[0]] })));
    await expect(reportHistory(session.id)).rejects.toThrow(/changed/);
  });

  it('continues with the canonical ID and finalizes only the final page', async () => {
    const batch = screenSession(Array.from({ length: 501 }, (_, i) => fixture(i))).hands;
    vi.stubGlobal('fetch', vi.fn(async () => ok({ id: 'original', label: 'Original', complete: true })));
    const saved = await saveReport(session, batch, new AbortController().signal, () => {});
    expect(saved.id).toBe('original');
    const pages = fetch.mock.calls.map(([, opts]) => JSON.parse(opts.body));
    expect(pages[0]).toMatchObject({ final: false, expected: 501, offset: 0 });
    expect(pages[1]).toMatchObject({ final: true, session: { id: 'original' }, offset: 500 });
    expect(pages[1].items).toHaveLength(1);
    expect(pages[0].uploadId).toBeTruthy();
    expect(pages[1].uploadId).toBe(pages[0].uploadId);
  });
});

describe('interruptible import throttling', () => {
  const throttled = { status: 429, headers: { get: () => '2' } };
  it('honors Retry-After without changing the request', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(throttled).mockResolvedValueOnce(ok({})));
    const onWait = vi.fn();
    const request = fetchBatch('/api/sessions', { retryLimit: 1, body: 'batch', onWait });
    await vi.advanceTimersByTimeAsync(1999);
    expect(onWait).toHaveBeenCalledWith(2);
    expect(fetch.mock.calls[0][1]).not.toHaveProperty('onWait');
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect((await request).ok).toBe(true);
    expect(fetch.mock.calls[0]).toEqual(fetch.mock.calls[1]);
  });
  it('stops a queued retry on sign out', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(throttled));
    const ac = new AbortController();
    const request = fetchBatch('/api/sessions', { retryLimit: 1, signal: ac.signal });
    await vi.advanceTimersByTimeAsync(5);
    ac.abort();
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    await vi.runAllTimersAsync();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
