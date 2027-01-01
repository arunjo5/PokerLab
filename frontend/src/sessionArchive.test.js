import { afterEach, describe, expect, it, vi } from 'vitest';
import { analyzeCoaching } from './coachingInsights.js';
import { groupImports } from './coachingData.js';
import { aggregate, analyzeHand } from './sessionStats.js';
import { screenSession, sessionHands } from './reviewSession.js';
import { gradeSummary, gradingInputs, runChecks } from './sessionGrading.js';
import { buildReportItems, storedGrades } from './reportData.js';
import { checkExisting, mergeHistory, reportHistory, saveReport } from './sessionArchive.js';
import { sampleSessions } from './playgroundData.js';
import { fetchBatch } from './api.js';
import { IMPORT_VERSION } from './saveSession.js';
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
  }, 60_000);

  it('keeps independent older imports, removes overlaps, and excludes interrupted saves', () => {
    const legacy = { ...fixture(0), id: 'old', handId: 'separate', stats: analyzeHand(rows[0].replay) };
    const incomplete = { ...items[1], session: { ...session, complete: false } };
    const result = mergeHistory([...rows.slice(0, 2), legacy], [items[0], items[0], incomplete, { ...incomplete, handId: 'new' }]);
    expect(result.map(r => r.id)).toEqual(['row-0', 'row-1', 'old']);
    expect(result[1]).toBe(rows[1]);
  });

  it('finds the currency of a saved session in any part of a long log', async () => {
    const hands = Array.from({ length: 1001 }, (_, i) => ({ handId: 'deal-' + i }));
    const game = { id: 'game', label: 'Friday', legacy: false };
    vi.stubGlobal('fetch', vi.fn(async (url, { body }) => {
      const { handIds } = JSON.parse(body);
      return ok({ existing: [], sessions: [{ ...game, handIds, ...(handIds.length === 1 && { currency: '€' }) }] });
    }));
    const { sessions, currency } = await checkExisting(hands, undefined, undefined, 'game');
    expect(currency).toBe('€');
    expect(sessions).toMatchObject([game]);
    expect(sessions[0].deals.size).toBe(1001);
    expect(fetch.mock.calls.map(([, { body }]) => JSON.parse(body).id)).toEqual(['game', 'game']);
  });

  it('files a replay saved in dollars under chips once its game is imported again as chips', () => {
    const chips = items.slice(0, 3).map(item => ({ ...item, stats: { ...item.stats, cents: false } }));
    const groups = groupImports(mergeHistory([rows[0], rows[1], rows[5]], chips));
    expect([...groups].map(([unit, list]) => [unit, list.length])).toEqual([['chips', 3], ['$', 1]]);
  });

  it('groups an older replay without a currency by the report of the same hand', () => {
    const euros = items.slice(0, 3).map(item => ({ ...item, stats: { ...item.stats, currency: '€' } }));
    const groups = groupImports(mergeHistory([rows[0], rows[5]], euros));
    expect([...groups].map(([unit, list]) => [unit, list.map(r => r.handId)])).toEqual([['€', ['deal-0', 'deal-1', 'deal-2']], ['$', ['deal-5']]]);
  });

  it('starts coaching examples with the latest hands, although reports arrive by hand ID', () => {
    const page = items.slice(119, 140).map((item, i) => ({ ...item, handId: 'deal-' + String.fromCharCode(97 + (i * 8) % 21),
      name: 'Hand #' + (i + 1), playedAt: i < 20 ? new Date(Date.UTC(2026, 3, i + 1)).toISOString() : null }));
    page.sort((a, b) => a.handId.localeCompare(b.handId));
    const group = groupImports(mergeHistory([], page)).get('$');
    expect(group.map(r => r.name)).toEqual([...Array.from({ length: 20 }, (_, i) => 'Hand #' + (20 - i)), 'Hand #21']);
    const [finding] = analyzeCoaching(group, { pro: true }).findings;
    expect(finding.hands.map(h => h.label)).toEqual([20, 19, 18, 17, 16, 15].map(n => 'Hand #' + n));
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

  it('leaves replays without a report row out of one session only', async () => {
    const extra = { ...rows[1], id: 'extra', handId: 'not-dealt', replay: { ...rows[1].replay, hero: null, heroAbsent: true } };
    vi.stubGlobal('fetch', vi.fn(async url => ok(url.startsWith('/api/stats/') ?
      { sessionHistory: true, previewLimit: null, hands: [rows[0], extra] } : { items })));
    const one = await sessionHands(session.id);
    expect(one.rows).toHaveLength(2);
    expect(one.analytics).toHaveLength(237);
    expect(one.analytics.every(r => r.stats)).toBe(true);
    expect((await sessionHands(null)).analytics).toHaveLength(238);
  });

  it('picks hands with a replay as examples and fills up with the others', () => {
    const folds = items.slice(119, 149), saved = rows.slice(129, 149);
    const examples = replays => analyzeCoaching(mergeHistory(replays, folds), { pro: true }).findings[0].hands
      .map(h => (h.archived ? 'none ' : 'replay ') + h.label);
    expect(examples(saved)).toEqual([130, 131, 132, 133, 134, 135].map(n => 'replay Hand #' + n));
    expect(examples(saved.slice(0, 2))).toEqual(['replay Hand #130', 'replay Hand #131', 'none Hand #120', 'none Hand #121', 'none Hand #122', 'none Hand #123']);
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

  it('uploads bomb pots with the session and keeps them out of the stats, leaks and grades', async () => {
    const { net: _net, ...rest } = items[0].stats;
    const bomb = { handId: 'bomb', name: 'Bomb pot #238', playedAt: session.playedAt, insight: null,
      stats: { ...rest, pos: null, vpip: false, pfr: false, agg: 0, net: -9000 } };
    vi.stubGlobal('fetch', vi.fn(async () => ok({ id: session.id, label: session.label, complete: true })));
    await saveReport(session, screened.hands, new AbortController().signal, () => {}, null, 'upload', null, [bomb]);
    const { expected, items: sent } = JSON.parse(fetch.mock.calls[0][1].body);
    expect([expected, sent.length]).toEqual([238, 238]);
    expect(sent.at(-1)).toEqual(bomb);
    // An earlier release stored the same bomb pot as an ordinary replay.
    const old = { ...fixture(0), id: 'old', handId: 'bomb' };
    const combined = mergeHistory([...rows.slice(0, 5), old], [...items, { ...bomb, session }]);
    expect(combined).toHaveLength(238);
    expect(combined.at(-1)).toMatchObject({ handId: 'bomb', archived: true });
    expect(combined.at(-1).replay).toBeUndefined();
    expect(aggregate(combined)).toMatchObject({ hands: 237, played: 238, net: 6000 - 9000, counts: { vpip: 119 } });
    const analysis = analyzeCoaching(combined, { pro: true });
    expect(analysis.total).toEqual(live.total);
    expect(analysis.coverage).toEqual(live.coverage);
    expect(gradeSummary(storedGrades(combined))).toEqual(gradeSummary(storedGrades(items)));
  });

  it('continues with the canonical ID and finalizes only the final page', async () => {
    const batch = screenSession(Array.from({ length: 501 }, (_, i) => fixture(i))).hands;
    vi.stubGlobal('fetch', vi.fn(async () => ok({ id: 'original', label: 'Original', complete: true })));
    const saved = await saveReport(session, batch, new AbortController().signal, () => {});
    expect(saved.id).toBe('original');
    const pages = fetch.mock.calls.map(([, opts]) => JSON.parse(opts.body));
    expect(pages[0]).toMatchObject({ final: false, expected: 501, offset: 0, session: { importVersion: IMPORT_VERSION } });
    expect(pages[1]).toMatchObject({ final: true, session: { id: 'original' }, offset: 500 });
    expect(pages[1].items).toHaveLength(1);
    expect(pages[0].uploadId).toBeTruthy();
    expect(pages[1].uploadId).toBe(pages[0].uploadId);
  });

  it('saves the report from the page when the worker file cannot load', async () => {
    const terminate = vi.fn();
    vi.stubGlobal('Worker', class extends EventTarget {
      postMessage() { this.onerror(new Event('error')); }
      terminate() { terminate(); }
    });
    vi.stubGlobal('fetch', vi.fn(async () => ok({ id: 'original', label: 'Original', complete: true })));
    const saved = await saveReport(session, screened.hands.slice(0, 2), new AbortController().signal, () => {});
    expect(saved.id).toBe('original');
    const { items: sent, session: about } = JSON.parse(fetch.mock.calls[0][1].body);
    expect(sent.map(item => [item.handId, item.stats.net])).toEqual([['deal-0', 100], ['deal-1', 100]]);
    expect(about).toEqual({ ...session, importVersion: IMPORT_VERSION });
    expect(terminate).toHaveBeenCalledTimes(1);
    // An old tab must not overwrite what a newer one has stored.
    fetch.mockClear();
    await expect(saveReport({ ...session, replaces: true }, screened.hands.slice(0, 2), new AbortController().signal, () => {}))
      .rejects.toThrow('reload the page and import the file again');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends a long report from the worker completely, in order and in requests of a limited size', async () => {
    const report = Array.from({ length: 1100 }, (_, i) => ({ handId: 'deal-' + i, insight: 'x'.repeat(i < 100 ? 20000 : 10) }));
    const terminate = vi.fn(), progress = vi.fn(), onPrepared = vi.fn();
    vi.stubGlobal('Worker', class extends EventTarget {
      postMessage() {
        this.onmessage({ data: { done: 1, total: 2 } });
        this.onmessage({ data: { items: report } });
      }
      terminate() { terminate(); }
    });
    vi.stubGlobal('fetch', vi.fn(async () => ok({ id: 'original', complete: true })));
    await saveReport(session, [], new AbortController().signal, progress, onPrepared);
    const bodies = fetch.mock.calls.map(([, options]) => options.body), pages = bodies.map(body => JSON.parse(body));
    expect(pages.flatMap(page => page.items)).toEqual(report);
    expect(Math.max(...bodies.map(body => body.length))).toBeLessThan(820 * 1024);
    expect(Math.max(...pages.map(page => page.items.length))).toBe(500);
    expect(pages.map(page => page.offset)).toEqual(pages.map((_, i) => pages.slice(0, i).reduce((n, page) => n + page.items.length, 0)));
    expect(pages.map(page => page.final)).toEqual(pages.map((_, i) => i === pages.length - 1));
    expect(progress).toHaveBeenCalledWith('Checking decisions', 1, 2);
    expect(onPrepared.mock.calls[0][0].size).toBe(1100);
    expect(terminate).toHaveBeenCalledOnce();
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
