import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSessionImport } from './useSessionImport.js';
import { exampleReplay } from './playgroundExample.js';
import { screenSession } from './reviewSession.js';
import { IMPORT_VERSION } from './saveSession.js';
import { inCurrency, screenFile } from './sessionScreen.js';

const scan = {
  fileName: 'cash.json',
  rows: [1, 2].map(number => ({ number, id: 'local-' + number, handId: 'site-' + number, replay: exampleReplay })),
};
const limit = { used: 25, cap: 25, plan: 'free', atCap: true };

afterEach(() => vi.unstubAllGlobals());

it('updates space before the plan refresh and allows a deleted hand to be saved again', async () => {
  const post = vi.fn(async () => ({ ok: true, json: async () => ({
    saved: 1, duplicates: 0, dropped: 0, limit,
    stored: [{ id: 'db-1', handId: 'site-1', duplicate: false }],
  }) }));
  vi.stubGlobal('fetch', post);
  const { result, rerender } = renderHook(plan => useSessionImport(plan, vi.fn()),
    { initialProps: { saved: 24, saveCap: 25 } });
  act(() => { result.current.start(scan); });
  expect(result.current.temporary.remaining).toBe(1);
  const first = scan.rows.slice(0, 1);
  await act(() => result.current.temporary.save(first));
  expect(result.current.temporary.remaining).toBe(0);
  expect(result.current.temporary.stored.get('local-1').id).toBe('db-1');
  await act(() => result.current.temporary.save(first));
  expect(post).toHaveBeenCalledTimes(1);
  act(() => result.current.temporary.forget(id => id === 'db-1'));
  rerender({ saved: 24, saveCap: 25 });
  expect(result.current.temporary.remaining).toBe(1);
  expect(result.current.temporary.stored.size).toBe(0);
  await act(() => result.current.temporary.save(first));
  expect(post).toHaveBeenCalledTimes(2);
});

it('retains the full review when another tab fills the library and rejects edits from a replaced file', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 409, json: async () => ({ limit, code: 'history_full' }) })));
  const plan = { saved: 23, saveCap: 25 };
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start(scan); });
  const previous = result.current.temporary;
  await act(() => previous.save(scan.rows));
  expect(result.current.temporary.remaining).toBe(0);
  expect(result.current.temporary.failure.failed).toHaveLength(2);
  expect(result.current.temporary.scan).toBe(scan);
  act(() => { result.current.start({ ...scan, fileName: 'replacement.json' }); });
  act(() => previous.setFlags(() => new Map([['local-1', { 0: true }]])));
  expect(result.current.temporary.flags.size).toBe(0);
  expect(result.current.temporary.failure).toBeUndefined();
});

function fullSession(ledger) {
  const report = screenSession(scan.rows.map(row => ({ ...row, name: 'Hand #' + row.number })));
  return { ...scan, report, ledger, gameKey: 'game-id' };
}
const ok = data => ({ ok: true, json: async () => data });
const saved = { id: 'canonical', label: 'Wednesday', complete: true };
const plan = { plan: 'pro', saved: 0, saveCap: 10000 };

it('retries a failed replay write without recomputing or duplicating the report or ledger', async () => {
  vi.stubGlobal('Worker', undefined);
  const post = vi.fn()
    .mockResolvedValueOnce(ok(saved))
    .mockResolvedValueOnce(ok({ plan: 'pro', records: [] }))
    .mockResolvedValueOnce(ok({ saved: true }))
    .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({ error: 'Offline' }) })
    .mockResolvedValueOnce(ok({ saved: 1, duplicates: 0, dropped: 0, limit,
      stored: [{ id: 'db-1', handId: 'site-1', duplicate: false }] }));
  vi.stubGlobal('fetch', post);
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start(fullSession({ key: 'ledger' })); });
  const options = { label: 'Wed', selection: scan.rows.slice(0, 1) };
  await act(() => result.current.temporary.persist(options));
  const { receipt, saveIssue, measurements } = result.current.temporary;
  expect(receipt).toMatchObject({ session: { id: 'canonical' }, ledger: true });
  expect(measurements.size).toBe(2);
  expect(saveIssue.stage).toBe('Replays');
  expect(JSON.parse(post.mock.calls[2][1].body).record.sessionId).toBe('canonical');
  await act(() => result.current.temporary.persist(saveIssue.options));
  expect(post).toHaveBeenCalledTimes(5);
  expect(post.mock.calls[4][0]).toBe('/api/searches/import');
  expect(result.current.temporary.receipt.complete).toBe(true);
  expect(result.current.temporary.stored.size).toBe(1);
  act(() => result.current.temporary.rename('Wednesday night'));
  expect(result.current.temporary.receipt.session.label).toBe('Wednesday night');
  expect(result.current.temporary.stored.size).toBe(1);
});

it('saves every sitting as its own session and goes on after the last stored one', async () => {
  vi.stubGlobal('Worker', undefined);
  let fail = true;
  const post = vi.fn(async (url, { body }) => {
    const { op, session, items } = JSON.parse(body);
    if (op === 'save' && session.id === 'two' && fail) { fail = false; return { ok: false, status: 503, json: async () => ({ error: 'Offline' }) }; }
    return ok(op === 'save' ? { id: session.id, label: session.label, hands: session.id === 'one' ? 80 : 30, complete: true } :
      { saved: 1, duplicates: 0, dropped: 0, limit, stored: items.map(({ handId }) => ({ id: 'db-' + handId, handId, duplicate: false })) });
  });
  vi.stubGlobal('fetch', post);
  const file = fullSession(), [first, second] = file.report.hands;
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  // a hand that counts for money only goes with its own evening
  const extras = [{ handId: 'AF1', name: 'All-In or Fold hand #AF1', playedAt: '2026-11-03T20:10:00.000Z', stats: { net: 400 }, insight: null }];
  act(() => { result.current.start({ ...file, extras, sittings: [
    { id: 'one', at: '2026-11-01T20:00:00.000Z', hands: [first], extras: [] }, { id: 'two', at: '2026-11-03T20:00:00.000Z', hands: [second], extras }] }); });
  await act(() => result.current.temporary.persist({ label: 'November', selection: scan.rows.slice(1) }));
  expect(result.current.temporary.saveIssue).toMatchObject({ stage: 'Session report', message: 'Offline' });
  expect(result.current.temporary.receipt.sessions).toHaveLength(1);
  await act(() => result.current.temporary.persist(result.current.temporary.saveIssue.options));
  const saves = post.mock.calls.map(([, { body }]) => JSON.parse(body)).filter(b => b.op === 'save');
  expect(saves.map(b => [b.session.id, b.session.label, b.session.playedAt, b.items.map(i => i.handId)])).toEqual([
    ['one', 'November · Nov 1, 2026 UTC', '2026-11-01T20:00:00.000Z', ['site-1']],
    ['two', 'November · Nov 3, 2026 UTC', '2026-11-03T20:00:00.000Z', ['site-2', 'AF1']],
    ['two', 'November · Nov 3, 2026 UTC', '2026-11-03T20:00:00.000Z', ['site-2', 'AF1']]]);
  const { receipt, measurements, stored } = result.current.temporary;
  expect(receipt).toMatchObject({ complete: true, hands: 110, session: { id: 'one' }, sessions: [{ id: 'one' }, { id: 'two' }] });
  expect(receipt.sessions.some(s => 'hands' in s)).toBe(false);
  expect([...measurements.keys()]).toEqual(['site-1', 'site-2', 'AF1']);
  expect(stored.size).toBe(1);
});

it('keeps the name that an older import has on the replays of one sitting', async () => {
  vi.stubGlobal('Worker', undefined);
  let hands = 159;
  vi.stubGlobal('fetch', vi.fn(async (url, { body }) => {
    // both evenings are in a month that was saved as one session
    return ok({ id: 'month', label: JSON.parse(body).session.label, hands: ++hands, complete: true });
  }));
  const file = fullSession(), [first, second] = file.report.hands;
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start({ ...file, sittings: [
    { id: 'one', at: '2026-11-01T20:00:00.000Z', hands: [first], extras: [] }, { id: 'two', at: '2026-11-03T20:00:00.000Z', hands: [second], extras: [] }] }); });
  const known = new Map([[second.id, { id: 'db-2', handId: second.handId, label: 'Best night' }]]);
  await act(() => result.current.temporary.persist({ label: 'November', renamed: true, selection: [], known }));
  const sent = fetch.mock.calls.map(([, { body }]) => JSON.parse(body));
  expect(sent.map(b => [b.op, b.session.label])).toEqual([['save', 'November · Nov 1, 2026 UTC'], ['save', 'Best night']]);
  expect(result.current.temporary.receipt).toMatchObject({ complete: true, hands: 161 });
});

it('links the player of a saved report to the user, but links nobody for table statistics alone', async () => {
  vi.stubGlobal('Worker', undefined);
  const post = vi.fn(async url => ok(url === '/api/players' ? { profiles: [] } : saved));
  vi.stubGlobal('fetch', post);
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  const people = ['ann', 'bo'].map(group => ({ ref: group, group, isSelf: false }));
  act(() => { result.current.start({ ...fullSession(), people, seat: 'ann', table: scan.rows }); });
  await act(() => result.current.temporary.savePlayers());
  await act(() => result.current.temporary.persist({ label: 'Wed', selection: [] }));
  const sent = post.mock.calls.filter(([url]) => url === '/api/players').map(([, options]) => JSON.parse(options.body).players);
  expect(sent.map(players => players.map(p => p.isSelf))).toEqual([[false, false], [true, false]]);
});

it('updates the ledger saved for one ID after a second ID is linked and removes the other copy', async () => {
  vi.stubGlobal('Worker', undefined);
  const spare = { key: 'both', updatedAt: 'v1' }, existing = { key: 'laptop', sessionId: 'canonical', updatedAt: 'v2' };
  const post = vi.fn().mockResolvedValueOnce(ok(saved))
    .mockResolvedValueOnce(ok({ plan: 'pro', records: [spare] }))
    .mockResolvedValueOnce(ok({ plan: 'pro', records: [existing] }))
    .mockResolvedValueOnce(ok({ saved: true }))
    .mockResolvedValueOnce(ok({ deleted: true }));
  vi.stubGlobal('fetch', post);
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start(fullSession({ key: 'both', aliases: ['laptop'], net: 7000 })); });
  await act(() => result.current.temporary.persist({ label: 'Wed', selection: [], prior: existing, spare: [spare] }));
  expect(post.mock.calls.slice(1, 3).map(c => c[0])).toEqual(['/api/bankroll?key=both', '/api/bankroll?key=laptop']);
  const [write, remove] = post.mock.calls.slice(3).map(c => [c[1].method, JSON.parse(c[1].body)]);
  expect(write).toMatchObject(['POST', { version: 'v2', record: { key: 'laptop', net: 7000 } }]);
  expect(remove).toEqual(['DELETE', { key: 'both', version: 'v1' }]);
  expect(result.current.temporary.receipt.ledger).toBe(true);
});

it.each([
  ['was added since', []],
  ['changed since', [{ key: 'both', label: 'Phone', net: 100, updatedAt: 'v1' }]],
])('keeps an entry of the same game that another tab saved after the confirmation: it %s', async (_name, spare) => {
  vi.stubGlobal('Worker', undefined);
  const prior = { key: 'laptop', label: 'Wednesday', net: 100, sessionId: 'canonical', updatedAt: 'v2' };
  const entries = { laptop: prior, both: { key: 'both', label: 'Phone', net: 900, updatedAt: 'v9' } };
  const post = vi.fn(async url => ok(url === '/api/sessions' ? saved : { plan: 'pro', records: [entries[url.split('=')[1]]] }));
  vi.stubGlobal('fetch', post);
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start(fullSession({ key: 'both', aliases: ['laptop'], net: 7000 })); });
  await act(() => result.current.temporary.persist({ label: 'Wed', selection: [], prior, spare }));
  expect(post.mock.calls.map(([, options]) => options?.method ?? 'GET')).toEqual(['POST', 'GET', 'GET']);
  expect(result.current.temporary.saveIssue.message).toMatch(/Ledger changed/);
  expect(result.current.temporary.receipt.ledger).toBeUndefined();
});

it.each([['€', '€'], ['$', '$'], ['chips', undefined], [undefined, undefined]])('sends the unit %s of a ledger as the currency %s of the game', async (unit, currency) => {
  vi.stubGlobal('Worker', undefined);
  const post = vi.fn(async url => ok(url.startsWith('/api/bankroll') ? { plan: 'pro', records: [], saved: true } :
    url === '/api/searches/import' ? { saved: 1, duplicates: 0, dropped: 0, limit, stored: [{ id: 'db-1', handId: 'site-1', duplicate: false }] } : saved));
  vi.stubGlobal('fetch', post);
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start(fullSession(unit && { key: 'ledger', unit })); });
  await act(() => result.current.temporary.persist({ label: 'Wed', selection: scan.rows.slice(0, 1) }));
  const sent = path => JSON.parse(post.mock.calls.find(([url]) => url === path)[1].body);
  expect(sent('/api/sessions').session.currency).toBe(currency);
  // It belongs to the request, not to the session that is kept with each replay.
  expect(sent('/api/searches/import').items[0].replay.session).not.toHaveProperty('currency');
  expect(result.current.temporary.receipt.session).not.toHaveProperty('currency');
});

it('keeps the size of the stored report out of the saved replays', async () => {
  vi.stubGlobal('Worker', undefined);
  const post = vi.fn()
    .mockResolvedValueOnce(ok({ ...saved, hands: 12 }))
    .mockResolvedValueOnce(ok({ saved: 1, duplicates: 0, dropped: 0, limit,
      stored: [{ id: 'db-1', handId: 'site-1', duplicate: false }] }));
  vi.stubGlobal('fetch', post);
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start(fullSession()); });
  await act(() => result.current.temporary.persist({ label: 'Wed', selection: scan.rows.slice(0, 1) }));
  expect(result.current.temporary.receipt).toMatchObject({ hands: 12, complete: true });
  expect(JSON.parse(post.mock.calls[1][1].body).items[0].replay.session).not.toHaveProperty('hands');
});

it('cannot re-create a ledger deleted between a save preview and confirmation', async () => {
  vi.stubGlobal('Worker', undefined);
  const post = vi.fn().mockResolvedValueOnce(ok(saved)).mockResolvedValueOnce(ok({ plan: 'pro', records: [] }));
  vi.stubGlobal('fetch', post);
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start(fullSession({ key: 'ledger' })); });
  await act(() => result.current.temporary.persist({ label: 'Wed', selection: [], prior: { updatedAt: 'old' } }));
  expect(result.current.temporary.saveIssue.message).toMatch(/Ledger changed/);
  expect(result.current.temporary.receipt.ledger).toBeUndefined();
  expect(post).toHaveBeenCalledTimes(2);
});

it.each([
  ['stores nothing for the seat of another player', 409, 'seat_conflict', 'Session report', ['/api/players']],
  ['still saves the report when only player profiles are down', 503, undefined, 'Player statistics',
    ['/api/players', '/api/sessions', '/api/players', '/api/bankroll?key=ledger', '/api/bankroll', '/api/searches/import']],
])('%s', async (_, status, code, stage, urls) => {
  vi.stubGlobal('Worker', undefined);
  const replays = { saved: 1, duplicates: 0, dropped: 0, limit, stored: [{ id: 'db-1', handId: 'site-1', duplicate: false }] };
  const post = vi.fn(async url => url === '/api/players' ? { ok: false, status, json: async () => ({ error: 'Refused', code }) } :
    ok(url === '/api/sessions' ? saved : url === '/api/searches/import' ? replays : { plan: 'pro', records: [], saved: true }));
  vi.stubGlobal('fetch', post);
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start({ ...fullSession({ key: 'ledger' }), people: [{}], table: scan.rows, profiles: [{ isSelf: true }] }); });
  await act(() => result.current.temporary.persist({ label: 'Wed', selection: scan.rows.slice(0, 1) }));
  expect(post.mock.calls.map(([url]) => url)).toEqual(urls);
  expect(result.current.temporary.saveIssue).toMatchObject({ stage, message: 'Refused' });
});

it('saves the ledger and replays when tracking players fails, then retries only player statistics', async () => {
  vi.stubGlobal('Worker', undefined);
  const post = vi.fn()
    .mockResolvedValueOnce(ok(saved))
    .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({ error: 'Offline' }) })
    .mockResolvedValueOnce(ok({ plan: 'pro', records: [] }))
    .mockResolvedValueOnce(ok({ saved: true }))
    .mockResolvedValueOnce(ok({ saved: 1, duplicates: 0, dropped: 0, limit,
      stored: [{ id: 'db-1', handId: 'site-1', duplicate: false }] }))
    .mockResolvedValueOnce(ok({ profiles: [] }));
  vi.stubGlobal('fetch', post);
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start({ ...fullSession({ key: 'ledger' }), people: [{}], table: scan.rows }); });
  await act(() => result.current.temporary.persist({ label: 'Wed', selection: scan.rows.slice(0, 1) }));
  const { receipt, saveIssue, stored } = result.current.temporary;
  expect(saveIssue.stage).toBe('Player statistics');
  expect(receipt.ledger).toBe(true);
  expect(stored.size).toBe(1);
  await act(() => result.current.temporary.persist(saveIssue.options));
  expect(post).toHaveBeenCalledTimes(6);
  expect(post.mock.calls[5][0]).toBe('/api/players');
  expect(result.current.temporary.receipt.complete).toBe(true);
});

it('saves a session in which only the money counts', async () => {
  vi.stubGlobal('Worker', undefined);
  const post = vi.fn(async () => ok(saved));
  vi.stubGlobal('fetch', post);
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  const extras = [{ handId: 'AF1', name: 'All-In or Fold hand #1', playedAt: '2026-03-14T20:01:00.000Z', stats: { net: 400 }, insight: null }];
  act(() => { result.current.start({ fileName: 'gg.txt', rows: [], report: { hands: [], ranked: [], absent: 0, skipped: 0 }, extras }); });
  expect(result.current.temporary.session.playedAt).toBe(extras[0].playedAt);
  await act(() => result.current.temporary.persist({ label: 'All-In or Fold', selection: [] }));
  expect(JSON.parse(post.mock.calls[0][1].body)).toMatchObject({ op: 'save', expected: 1, items: extras });
  expect(result.current.temporary.receipt.complete).toBe(true);
});

it('checks and links the seat of a game that has no table hands', async () => {
  vi.stubGlobal('Worker', undefined);
  const game = { fileName: 'bombs.json', rows: [], table: [], report: { hands: [], ranked: [], absent: 0, skipped: 0 },
    extras: [{ handId: 'bomb-1', name: 'Bomb pot #1', playedAt: null, stats: { net: -200 }, insight: null }],
    people: [{ ref: 'a', group: 'ann', isSelf: false }], seat: 'ann' };
  const answers = { '/api/sessions': ok(saved), '/api/players': ok({ profiles: [] }) };
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  async function save(scan) {
    vi.stubGlobal('fetch', vi.fn(async url => answers[url]));
    act(() => { result.current.start(scan); });
    await act(() => result.current.temporary.persist({ label: 'Bombs', selection: [] }));
    return fetch.mock.calls.map(([url]) => url);
  }
  expect(await save(game)).toEqual(['/api/sessions', '/api/players']);
  expect(JSON.parse(fetch.mock.calls[1][1].body).players).toEqual([{ ref: 'a', group: 'ann', isSelf: true }]);
  expect(result.current.temporary.receipt.complete).toBe(true);
  answers['/api/players'] = { ok: false, status: 409, json: async () => ({ error: 'Choose your own seat.', code: 'seat_conflict' }) };
  expect(await save({ ...game, profiles: [{ isSelf: true }] })).toEqual(['/api/players']);
  expect(result.current.temporary.saveIssue).toMatchObject({ stage: 'Session report', message: 'Choose your own seat.' });
});

it('tells the server when a saved opponent was confirmed as the user, also on a retry', async () => {
  vi.stubGlobal('Worker', undefined);
  const post = vi.fn(async url => url === '/api/players' ? { ok: false, status: 503, json: async () => ({ error: 'Offline' }) } : ok(saved));
  vi.stubGlobal('fetch', post);
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start({ ...fullSession(), people: [{ ref: 'b', group: 'b' }], table: scan.rows }); });
  await act(() => result.current.temporary.persist({ label: 'Wed', selection: [], linkSelf: true }));
  await act(() => result.current.temporary.persist(result.current.temporary.saveIssue.options));
  const sent = post.mock.calls.filter(([url]) => url === '/api/players').map(([, options]) => JSON.parse(options.body));
  expect(sent).toEqual([1, 2].map(() => ({ op: 'identify', players: [{ ref: 'b', group: 'b' }], linkSelf: true })));
});

it('goes by the plan in the bankroll response, not by the one in this tab', async () => {
  vi.stubGlobal('Worker', undefined);
  const opponents = [{ name: 'Bob', net: -300 }];
  const post = vi.fn()
    .mockResolvedValueOnce(ok(saved))
    .mockResolvedValueOnce(ok({ plan: 'pro', records: [] }))
    .mockResolvedValueOnce(ok({ saved: true }));
  vi.stubGlobal('fetch', post);
  const { result } = renderHook(() => useSessionImport({ ...plan, plan: 'free' }, vi.fn()));
  act(() => { result.current.start(fullSession({ key: 'ledger', net: 300, opponents })); });
  await act(() => result.current.temporary.persist({ label: 'Wed', selection: [] }));
  expect(JSON.parse(post.mock.calls[2][1].body).record.opponents).toEqual(opponents);
});

const results = [{ name: 'Bob', net: -10000 }, { name: 'Cat', net: 9700 }];
async function saveAgain({ api = 'pro', client = api, opponents }) {
  vi.stubGlobal('Worker', undefined);
  const entry = { key: 'ledger', net: 300, opponents: results };
  const prior = { ...entry, opponents, label: saved.label, sessionId: saved.id, updatedAt: 'v1' };
  const sent = [];
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    if (url === '/api/sessions') return ok(saved);
    if (options?.method === 'POST') sent.push(JSON.parse(options.body));
    return ok(options?.method === 'POST' ? { saved: true } : { plan: api, records: [prior] });
  }));
  const { result } = renderHook(() => useSessionImport({ ...plan, plan: client }, vi.fn()));
  act(() => { result.current.start(fullSession(entry)); });
  await act(() => result.current.temporary.persist({ label: 'Wed', selection: [], prior }));
  expect(result.current.temporary.receipt).toMatchObject({ ledger: true, complete: true });
  return sent;
}

it.each([
  ['adds other players after an upgrade', 'pro', [], 1],
  ['replaces results from before the others left', 'pro', [{ net: 4700, name: 'Bob' }, { net: -5000, name: 'Cat' }], 1],
  ['updates a player who was renamed since', 'pro', [{ net: -10000, name: 'Robert' }, { net: 9700, name: 'Cat' }], 1],
  ['ignores the order of keys and rows', 'pro', [{ net: 9700, name: 'Cat' }, { net: -10000, name: 'Bob' }], 0],
  ['has nothing to add on Free', 'free', [], 0],
])('%s when a ledger is saved again', async (_name, api, opponents, writes) => {
  const sent = await saveAgain({ api, opponents });
  expect(sent).toHaveLength(writes);
  if (writes) expect(sent[0]).toMatchObject({ version: 'v1', record: { opponents: results } });
});

it('never sends an empty list for saved players when this tab takes a Pro account for Free', async () => {
  const sent = await saveAgain({ client: 'free', opponents: [{ net: 4700, name: 'Bob' }] });
  expect(sent.filter(body => !body.record.opponents.length)).toEqual([]);
});

it('does not write a ledger again because the database rounded its minutes', async () => {
  vi.stubGlobal('Worker', undefined);
  const entry = { key: 'ledger', net: 300, minutes: 208.24041666666668 };
  const prior = { ...entry, minutes: 208.2404166666667, label: saved.label, sessionId: saved.id, updatedAt: 'v1' };
  const post = vi.fn().mockResolvedValueOnce(ok(saved)).mockResolvedValueOnce(ok({ plan: 'pro', records: [prior] }));
  vi.stubGlobal('fetch', post);
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start(fullSession(entry)); });
  await act(() => result.current.temporary.persist({ label: 'Wed', selection: [], prior }));
  expect(post).toHaveBeenCalledTimes(2);
  expect(result.current.temporary.receipt).toMatchObject({ ledger: true, complete: true });
});

it.each([
  ['accepts a ledger that its own report save moved', {}, 1],
  ['stops when the result changed as well', { net: 500 }, 0],
  ['stops when the ledger went to another session', { sessionId: 'elsewhere' }, 0],
])('%s', async (_name, change, writes) => {
  vi.stubGlobal('Worker', undefined);
  const prior = { key: 'ledger', label: 'PokerNow', net: 300, sessionId: 'old', updatedAt: 'v1' };
  const moved = { ...prior, sessionId: saved.id, updatedAt: 'v2', ...change };
  const post = vi.fn(async (url, options) => ok(url === '/api/sessions' ? saved :
    options?.method === 'POST' ? { saved: true } : { plan: 'pro', records: [moved] }));
  vi.stubGlobal('fetch', post);
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start(fullSession({ key: 'ledger', label: 'PokerNow', net: 300 })); });
  await act(() => result.current.temporary.persist({ label: 'Wed', selection: [], prior }));
  const sent = post.mock.calls.filter(([url, options]) => url === '/api/bankroll' && options.method === 'POST');
  expect(sent).toHaveLength(writes);
  if (writes) expect(JSON.parse(sent[0][1].body)).toMatchObject({ version: 'v2', record: { label: 'Wednesday', sessionId: 'canonical' } });
  else expect(result.current.temporary.saveIssue.message).toMatch(/Ledger changed/);
});

it('keeps the name of a bankroll entry when the saved session has another one', async () => {
  vi.stubGlobal('Worker', undefined);
  const prior = { key: 'ledger', label: 'Euro night', sessionId: 'canonical', net: 5, updatedAt: 'then' };
  const post = vi.fn()
    .mockResolvedValueOnce(ok(saved))
    .mockResolvedValueOnce(ok({ plan: 'pro', records: [prior] }))
    .mockResolvedValueOnce(ok({ saved: true }));
  vi.stubGlobal('fetch', post);
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start(fullSession({ key: 'ledger', label: 'PokerNow', net: 7 })); });
  await act(() => result.current.temporary.persist({ label: 'Euro night', selection: [], prior }));
  expect(JSON.parse(post.mock.calls[2][1].body).record).toMatchObject({ label: 'Euro night', net: 7 });
  expect(result.current.temporary.receipt.session.label).toBe('Wednesday');
});

it.each([
  ['keeps its own name when the dialog offered the name of the saved session', false, 'Euro night'],
  ['gets a name that was typed for the session', true, 'Wednesday'],
])('a bankroll entry %s', async (_name, renamed, label) => {
  vi.stubGlobal('Worker', undefined);
  const prior = { key: 'ledger', label: 'Euro night', sessionId: 'canonical', net: 5, updatedAt: 'then' };
  const post = vi.fn()
    .mockResolvedValueOnce(ok(saved))
    .mockResolvedValueOnce(ok({ plan: 'pro', records: [prior] }))
    .mockResolvedValueOnce(ok({ saved: true }));
  vi.stubGlobal('fetch', post);
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start(fullSession({ key: 'ledger', label: 'PokerNow', net: 7 })); });
  await act(() => result.current.temporary.persist({ label: 'Wednesday', renamed, selection: [], prior }));
  expect(JSON.parse(post.mock.calls[2][1].body).record).toMatchObject({ label, net: 7 });
  expect(result.current.temporary.receipt.complete).toBe(true);
});

it('retries a failed ledger after its own rename has changed the linked entry', async () => {
  vi.stubGlobal('Worker', undefined);
  const prior = { key: 'ledger', label: 'Wednesday', sessionId: 'canonical', net: 5, updatedAt: 'v1' };
  let entry = prior, down = true;
  const writes = [];
  vi.stubGlobal('fetch', vi.fn(async (url, { method, body } = {}) => {
    const sent = body && JSON.parse(body);
    // A rename in the library also renames the linked ledger.
    if (sent?.op === 'rename') entry = { ...entry, label: sent.label, updatedAt: 'v2' };
    if (url !== '/api/bankroll' || method !== 'POST') return ok(url.startsWith('/api/bankroll') ? { plan: 'pro', records: [entry] } : saved);
    if (down) { down = false; return { ok: false, status: 503, json: async () => ({ error: 'Offline' }) }; }
    writes.push(sent);
    return ok({ saved: true });
  }));
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start(fullSession({ key: 'ledger', label: 'PokerNow', net: 7 })); });
  await act(() => result.current.temporary.persist({ label: 'Deep run', renamed: true, selection: [], prior }));
  expect(result.current.temporary.saveIssue).toMatchObject({ stage: 'Bankroll', message: 'Offline' });
  expect(result.current.temporary.missing).toBe('Bankroll');
  await act(() => result.current.temporary.persist(result.current.temporary.saveIssue.options));
  expect(writes).toMatchObject([{ version: 'v2', record: { label: 'Deep run', net: 7 } }]);
  expect(result.current.temporary.receipt.complete).toBe(true);
});

it('links player IDs once and not again when a failed upload is retried', async () => {
  vi.stubGlobal('Worker', undefined);
  const [a, b] = ['a', 'b'].map(c => c.repeat(64));
  const failed = { ok: false, status: 503, json: async () => ({ error: 'Offline' }) };
  const post = vi.fn()
    .mockResolvedValueOnce(ok(saved))
    .mockResolvedValueOnce(ok({ profiles: [] }))
    .mockResolvedValueOnce(failed)
    .mockResolvedValueOnce(ok({ profiles: [] }))
    .mockResolvedValueOnce(ok({ added: 1, duplicates: 0 }));
  vi.stubGlobal('fetch', post);
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  const table = [{ id: 'local-1', number: 1, replay: { ...exampleReplay, refs: [a, b], observationKey: a } }];
  act(() => { result.current.start({ ...fullSession(), table, people: [a, b].map(ref => ({ ref, group: a, aliases: ['Ann'] })) }); });
  await act(() => result.current.temporary.persist({ label: 'Wed', selection: [] }));
  await act(() => result.current.temporary.persist(result.current.temporary.saveIssue.options));
  expect(post.mock.calls.slice(1).map(([url, options]) => [options.method || 'GET', url])).toEqual([
    ['POST', '/api/players'], ['POST', '/api/observations?reported=1'], ['GET', '/api/players'], ['POST', '/api/observations?reported=1'],
  ]);
  expect(result.current.temporary.receipt.complete).toBe(true);
});

it('links player IDs once when the report fails after the seat was checked', async () => {
  vi.stubGlobal('Worker', undefined);
  const [a, b] = ['a', 'b'].map(c => c.repeat(64));
  let down = true;
  const post = vi.fn(async url => {
    if (url === '/api/sessions' && down) { down = false; return { ok: false, status: 503, json: async () => ({ error: 'Offline' }) }; }
    return ok(url === '/api/sessions' ? saved : url === '/api/players' ? { profiles: [] } : { added: 1, duplicates: 0 });
  });
  vi.stubGlobal('fetch', post);
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  const table = [{ id: 'local-1', number: 1, replay: { ...exampleReplay, refs: [a, b], observationKey: a } }];
  act(() => { result.current.start({ ...fullSession(), table, profiles: [{ isSelf: true }],
    people: [a, b].map(ref => ({ ref, group: a, aliases: ['Ann'] })) }); });
  await act(() => result.current.temporary.persist({ label: 'Wed', selection: [] }));
  await act(() => result.current.temporary.persist(result.current.temporary.saveIssue.options));
  expect(post.mock.calls.map(([url, options]) => [options.method || 'GET', url])).toEqual([
    ['POST', '/api/players'], ['POST', '/api/sessions'], ['GET', '/api/players'], ['POST', '/api/sessions'], ['POST', '/api/observations?reported=1'],
  ]);
  expect(result.current.temporary.receipt.complete).toBe(true);
});

it('marks uploads that follow a saved report and explains when the session was deleted meanwhile', async () => {
  vi.stubGlobal('Worker', undefined);
  const gone = { ok: false, status: 409, json: async () => ({ code: 'session_conflict', error: 'This session was deleted.' }) };
  const observed = { ...exampleReplay, observationKey: 'a'.repeat(64), refs: exampleReplay.setup.seats.map((_, i) => String(i).repeat(64)) };
  const post = vi.fn()
    .mockResolvedValueOnce(ok(saved))
    .mockResolvedValueOnce(ok({ profiles: [] }))
    .mockResolvedValueOnce(gone)
    .mockResolvedValueOnce(gone);
  vi.stubGlobal('fetch', post);
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start({ ...fullSession(), people: [{}], table: [{ ...scan.rows[0], replay: observed }] }); });
  await act(() => result.current.temporary.persist({ label: 'Wed', selection: scan.rows }));
  expect(post.mock.calls.map(([url]) => url)).toEqual(
    ['/api/sessions', '/api/players', '/api/observations?reported=1', '/api/searches/import']);
  expect(JSON.parse(post.mock.calls[3][1].body).reported).toBe(true);
  expect(result.current.temporary.saveIssue.message).toBe('This session was deleted.');
});

it('sends new flags for hands already in the library, and only those, until they are saved', async () => {
  vi.stubGlobal('Worker', undefined);
  const flags = [];
  let online = false;
  vi.stubGlobal('fetch', vi.fn(async (url, { method, body }) => {
    if (method !== 'PATCH') return ok(saved);
    flags.push([url, JSON.parse(body)]);
    return online ? ok(JSON.parse(body)) : { ok: false, status: 500, json: async () => ({}) };
  }));
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start(fullSession()); });
  act(() => result.current.temporary.setFlags(() => new Map([
    ['local-1', { 0: true, 1: false }], ['local-2', { 0: true }],
  ]), { id: 'local-1', hero: 0 }, true));
  const known = new Map([
    ['local-1', { id: 'db-1', handId: 'site-1' }],
    ['local-2', { id: 'db-2', handId: 'site-2', reviewFlags: { 0: true } }],
  ]);
  await act(() => result.current.temporary.persist({ label: 'Wed', selection: [], known }));
  const flag = ['/api/stats/review', { id: 'db-1', hero: 0, flagged: true }];
  expect(flags).toEqual([flag]);
  const { saveIssue, receipt } = result.current.temporary;
  expect(saveIssue.stage).toBe('Flags');
  expect(receipt.complete).toBeUndefined();
  online = true;
  await act(() => result.current.temporary.persist(saveIssue.options));
  expect(flags).toEqual([flag, flag]);
  expect(result.current.temporary.receipt.complete).toBe(true);
});

it('sends the flag of a selected hand that was already saved, and offers it again if that fails', async () => {
  const flags = [];
  let online = false;
  vi.stubGlobal('fetch', vi.fn(async (url, { method, body }) => {
    if (method === 'PATCH') {
      flags.push(JSON.parse(body));
      return online ? ok(JSON.parse(body)) : { ok: false, status: 500, json: async () => ({}) };
    }
    return ok({ saved: 1, duplicates: 1, dropped: 0, limit, stored: [
      { id: 'db-1', handId: 'site-1', duplicate: true }, { id: 'db-2', handId: 'site-2', duplicate: false },
    ].slice(0, JSON.parse(body).items.length), ...(JSON.parse(body).items.length === 1 && { saved: 0 }) });
  }));
  const onSaved = vi.fn();
  const { result } = renderHook(() => useSessionImport(plan, onSaved));
  act(() => { result.current.start(scan); });
  act(() => result.current.temporary.setFlags(() => new Map([
    ['local-1', { 1: true }], ['local-2', { 1: true }],
  ]), { id: 'local-1', hero: 1 }, true));
  await act(() => result.current.temporary.save(scan.rows));
  expect(flags).toEqual([{ id: 'db-1', hero: 1, flagged: true }]);
  const { failure, stored } = result.current.temporary;
  expect([...stored.keys()]).toEqual(['local-2']);
  expect(failure.failed).toEqual([expect.objectContaining({ id: 'local-1' })]);
  online = true;
  await act(() => result.current.temporary.save(failure.failed));
  expect(flags).toHaveLength(2);
  expect(result.current.temporary.failure).toBeNull();
  expect(result.current.temporary.stored.size).toBe(2);
});

it.each([true, false])('renames a game saved before only if the user typed a name (typed: %s)', async renamed => {
  vi.stubGlobal('Worker', undefined);
  const writes = [];
  vi.stubGlobal('fetch', vi.fn(async (url, { method, body }) => {
    if (method === 'POST') writes.push([url, JSON.parse(body)]);
    return ok(url.startsWith('/api/bankroll') ? { plan: 'pro', records: [], saved: true } : { ...saved, success: true });
  }));
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start(fullSession({ key: 'ledger' })); });
  await act(() => result.current.temporary.persist({ label: 'Deep run', renamed, selection: [] }));
  const { receipt } = result.current.temporary;
  expect(receipt.complete).toBe(true);
  expect(receipt.session.label).toBe(renamed ? 'Deep run' : 'Wednesday');
  // The rename also touches the linked ledger, so it has to follow the ledger write.
  expect(writes.map(([url, body]) => body.op || url)).toEqual(['save', '/api/bankroll', ...(renamed ? ['rename'] : [])]);
  if (renamed) expect(writes.at(-1)[1]).toEqual({ op: 'rename', id: 'canonical', label: 'Deep run' });
});

it('retries only the name when the rename fails', async () => {
  vi.stubGlobal('Worker', undefined);
  const post = vi.fn().mockResolvedValueOnce(ok(saved))
    .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({ error: 'Offline' }) })
    .mockResolvedValueOnce(ok({ success: true }));
  vi.stubGlobal('fetch', post);
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start(fullSession()); });
  await act(() => result.current.temporary.persist({ label: 'Deep run', renamed: true, selection: [] }));
  const { saveIssue, receipt } = result.current.temporary;
  expect(saveIssue.stage).toBe('Session name');
  expect(receipt.session.label).toBe('Wednesday');
  // A reopened dialog shows the stored name and can't change it.
  await act(() => result.current.temporary.persist({ label: 'Wednesday', renamed: false, selection: [] }));
  expect(JSON.parse(post.mock.calls[2][1].body)).toEqual({ op: 'rename', id: 'canonical', label: 'Deep run' });
  expect(result.current.temporary.receipt).toMatchObject({ complete: true, session: { label: 'Deep run' } });
});

it('links the ledger under a name changed in the library while the import is running', async () => {
  vi.stubGlobal('Worker', undefined);
  let finish;
  const tracking = new Promise(resolve => { finish = resolve; });
  const ledgers = [], renames = [];
  vi.stubGlobal('fetch', vi.fn(async (url, { method, body }) => {
    if (url === '/api/players') {
      await tracking;
      return ok({ profiles: [] });
    }
    if (url === '/api/bankroll' && method === 'POST') ledgers.push(JSON.parse(body).record);
    if (body && JSON.parse(body).op === 'rename') renames.push(body);
    return ok(url.startsWith('/api/bankroll') ? { plan: 'pro', records: [], saved: true } : saved);
  }));
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start({ ...fullSession({ key: 'ledger' }), people: [{}], table: scan.rows }); });
  let save;
  act(() => { save = result.current.temporary.persist({ label: 'Wed', renamed: true, selection: [] }); });
  await waitFor(() => expect(result.current.temporary.receipt?.session.label).toBe('Wednesday'));
  act(() => result.current.temporary.rename('Atlantic City'));
  await act(async () => { finish(); await save; });
  expect(ledgers).toMatchObject([{ label: 'Atlantic City', sessionId: 'canonical' }]);
  expect(renames).toEqual([]);
  expect(result.current.temporary.receipt).toMatchObject({ complete: true, session: { label: 'Atlantic City' } });
});

it('lets a name given in the library win over the one typed in the save dialog', async () => {
  vi.stubGlobal('Worker', undefined);
  const renames = [];
  let fail = true;
  vi.stubGlobal('fetch', vi.fn(async (url, { body }) => {
    if (JSON.parse(body).op !== 'rename') return ok(saved);
    renames.push(JSON.parse(body).label);
    return fail ? { ok: false, status: 503, json: async () => ({ error: 'Offline' }) } : ok({ success: true });
  }));
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start(fullSession()); });
  await act(() => result.current.temporary.persist({ label: 'Deep run', renamed: true, selection: [] }));
  expect(result.current.temporary.saveIssue.stage).toBe('Session name');
  act(() => result.current.temporary.rename('Atlantic City'));
  fail = false;
  await act(() => result.current.temporary.persist(result.current.temporary.saveIssue.options));
  expect(renames).toEqual(['Deep run']);
  expect(result.current.temporary.receipt).toMatchObject({ complete: true, session: { label: 'Atlantic City' } });
});

it('sends saved replays of an older importer again, unless the library is over its limit', async () => {
  vi.stubGlobal('Worker', undefined);
  const sent = [];
  let online = false;
  vi.stubGlobal('fetch', vi.fn(async (url, { body }) => {
    if (url === '/api/sessions') return ok(JSON.parse(body).op === 'check' ? { existing: [], stored: [...known.values()] } : saved);
    if (!online) return { ok: false, status: 500, json: async () => ({}) };
    const { items } = JSON.parse(body);
    sent.push(...items);
    return ok({ saved: 0, duplicates: items.length, dropped: 0, limit,
      stored: items.map(({ handId }) => ({ id: 'db-' + handId, handId, duplicate: true })) });
  }));
  const known = new Map([['local-1', { id: 'db-1', handId: 'site-1', importVersion: 0, reviewFlags: { 0: true } }],
    ['local-2', { id: 'db-2', handId: 'site-2', importVersion: IMPORT_VERSION }]]);
  const options = { label: 'Wed', selection: [], known };
  const { result, rerender } = renderHook(plan => useSessionImport(plan, vi.fn()), { initialProps: plan });
  act(() => { result.current.start(fullSession()); });
  await act(() => result.current.temporary.persist(options));
  online = true;
  // By now this tab knows the stored flag. The retry sends the hand again, but not its flag.
  await act(() => result.current.temporary.persist(result.current.temporary.saveIssue.options));
  expect(sent.map(item => [item.handId, item.replay.importVersion])).toEqual([['site-1', IMPORT_VERSION]]);
  expect(fetch.mock.calls.filter(([, { method }]) => method === 'PATCH')).toEqual([]);
  expect(result.current.temporary.receipt.complete).toBe(true);
  rerender({ plan: 'free', saved: 501, saveCap: 500 });
  act(() => { result.current.start(fullSession()); });
  await act(() => result.current.temporary.persist(options));
  expect(sent).toHaveLength(1);
});

describe('Retry save after the user deleted a replay', () => {
  // Answers everything but the steps in `down`. The library still holds `kept`.
  function server(down, kept) {
    const sent = [];
    vi.stubGlobal('Worker', undefined);
    vi.stubGlobal('fetch', vi.fn(async (url, { method = 'GET', body } = {}) => {
      const { op, items } = body ? JSON.parse(body) : {};
      if (method === 'POST') sent.push(op || items?.map(i => i.handId) || url);
      if (method === 'POST' && down.has(op || url)) return { ok: false, status: 503, json: async () => ({ error: 'Offline' }) };
      if (op === 'check') return ok({ existing: [], stored: kept });
      if (items && !op) return ok({ saved: 0, duplicates: items.length, dropped: 0, limit,
        stored: items.map(({ handId }) => ({ id: 'db-' + handId, handId, duplicate: true })) });
      return ok(op ? saved : { plan: 'pro', records: [], saved: true });
    }));
    return sent;
  }
  const row = (n, importVersion = 0) => ({ id: 'db-site-' + n, handId: 'site-' + n, importVersion });
  const known = new Map([['local-1', row(1)], ['local-2', row(2)]]);
  async function saveThenDelete(options, down) {
    const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
    act(() => { result.current.start(fullSession({ key: 'ledger' })); });
    await act(() => result.current.temporary.persist({ label: 'Wed', selection: [], ...options }));
    act(() => result.current.temporary.forget(id => id === 'db-site-1'));
    down.clear();
    return result;
  }
  const retry = result => act(() => result.current.temporary.persist(result.current.temporary.saveIssue.options));

  it.each([
    ['its new reading', '/api/searches/import', row(2), ['save', '/api/bankroll', ['site-1', 'site-2'], 'check', ['site-2']]],
    ['only the ledger', '/api/bankroll', row(2, IMPORT_VERSION), ['save', '/api/bankroll', ['site-1', 'site-2'], '/api/bankroll', 'check']],
  ])('does not bring back a hand of an older importer when %s was not stored', async (_, step, kept, requests) => {
    const down = new Set([step]), sent = server(down, [kept]);
    const result = await saveThenDelete({ known }, down);
    await retry(result);
    expect(sent).toEqual(requests);
    expect([...result.current.temporary.stored.keys()]).toEqual(['local-2']);
    expect(result.current.temporary.receipt.complete).toBe(true);
  });

  it('does not bring back a selected hand that the first attempt had stored', async () => {
    const down = new Set(['/api/bankroll']), sent = server(down);
    const result = await saveThenDelete({ selection: scan.rows }, down);
    await retry(result);
    expect(sent).toEqual(['save', '/api/bankroll', ['site-1', 'site-2'], '/api/bankroll']);
    expect([...result.current.temporary.stored.keys()]).toEqual(['local-2']);
    expect(result.current.temporary.receipt.complete).toBe(true);
  });

  it('sends no replay while the library cannot be checked, but goes on with the ledger', async () => {
    const down = new Set(['/api/bankroll']), sent = server(down, [row(2)]);
    const result = await saveThenDelete({ known }, down);
    down.add('check');
    await retry(result);
    expect(sent.slice(-2)).toEqual(['/api/bankroll', 'check']);
    expect(result.current.temporary.receipt.ledger).toBe(true);
    expect(result.current.temporary.saveIssue).toMatchObject({ stage: 'Replays', message: 'Offline' });
    down.clear();
    await retry(result);
    expect(sent.slice(-2)).toEqual(['check', ['site-2']]);
    expect(result.current.temporary.receipt.complete).toBe(true);
  });
});

// A hand and a bomb pot at a PokerNow table, with the IDs of an account.
async function tableLog(cents = true) {
  const deal = (n, events, fields) => ({ id: 'deal-' + n, number: n, gameType: 'th', dealerSeat: 0, smallBlind: 50, bigBlind: 100, cents, ...fields,
    players: ['a', 'b'].map((id, seat) => ({ id, seat, name: id, stack: 10000 })), events: events.map(payload => ({ payload })) });
  const people = ['a', 'b'].map(id => ({ ref: id.repeat(64), name: id, group: id }));
  const scan = await screenFile({ rawHands: [deal(1, [{ type: 11, seat: 0 }, { type: 10, seat: 1, value: 100 }]),
    deal(2, [{ type: 1, seat: 0, value: 200 }, { type: 7, seat: 1, value: 200 }, { type: 10, seat: 0, value: 400 }], { bombPot: true })] }, 'a',
  { identity: { members: new Map(people.map(p => [p.name, p])) } });
  scan.table[0].replay.observationKey = 'c'.repeat(64);
  return { ...scan, people, fileName: 'log.json', gameKey: 'game-id' };
}

it('saves the report, the table, the replays and the open review in the currency of the saved session', async () => {
  vi.stubGlobal('Worker', undefined);
  const sent = [];
  let online = false;
  vi.stubGlobal('fetch', vi.fn(async (url, { body }) => {
    if (url === '/api/players') return ok({ profiles: [] });
    const { items, hands } = JSON.parse(body);
    if (url === '/api/sessions') sent.push(['report', items.map(i => i.stats.currency)]);
    if (url === '/api/sessions') return ok(saved);
    if (!online) return { ok: false, status: 503, json: async () => ({ error: 'Offline' }) };
    sent.push(hands ? ['table', hands.map(h => h.unit)] : ['replays', items.map(i => [i.replay.setup.currency, i.replay.stats.currency])]);
    return ok(hands ? { added: 1, duplicates: 0 } : { saved: 1, duplicates: 0, dropped: 0, limit, stored: [{ id: 'db-1', handId: 'deal-1', duplicate: false }] });
  }));
  const file = await tableLog();
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  const units = () => {
    const { rows, table, report, extras } = result.current.temporary.scan;
    return [...[...rows, ...table, ...report.hands].map(h => h.replay.setup.currency), report.hands[0].unit, extras[0].stats.currency];
  };
  act(() => { result.current.start(file); });
  expect(new Set(units())).toEqual(new Set([undefined, '$']));
  await act(() => result.current.temporary.persist({ label: 'Wed', selection: inCurrency(file, '€').report.hands, currency: '€' }));
  expect(result.current.temporary.saveIssue.stage).toBe('Player statistics, Replays');
  online = true;
  await act(() => result.current.temporary.persist(result.current.temporary.saveIssue.options));
  expect(sent).toEqual([['report', ['€', '€']], ['table', ['€']], ['replays', [['€', '€']]]]);
  expect(new Set(units())).toEqual(new Set(['€']));
  expect(result.current.temporary.receipt.complete).toBe(true);
});

it.each([[true, null], [false, 'chips']])('names no currency for a table that was only watched (cents: %s)', async (cents, unit) => {
  vi.stubGlobal('fetch', vi.fn(async url => ok(url === '/api/players' ? { profiles: [] } : { added: 1, duplicates: 0 })));
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  const file = await tableLog(cents);
  act(() => { result.current.start({ ...file, observe: true, report: null, extras: [] }); });
  await act(() => result.current.temporary.savePlayers());
  const [, { body }] = fetch.mock.calls.find(([url]) => url === '/api/observations');
  expect(JSON.parse(body).hands.map(h => h.unit)).toEqual([unit]);
});

it('loads the in-page report code as soon as a review opens', async () => {
  const loaded = vi.fn();
  vi.resetModules();
  vi.doMock('./reportData.js', () => { loaded(); return { buildReportItems: () => [] }; });
  const { useSessionImport: hook } = await import('./useSessionImport.js');
  const { result } = renderHook(() => hook(plan, vi.fn()));
  expect(loaded).not.toHaveBeenCalled();
  act(() => { result.current.start(scan); });
  await vi.waitFor(() => expect(loaded).toHaveBeenCalledTimes(1));
  vi.doUnmock('./reportData.js');
});

it('leaves stored hands alone when the report worker cannot load', async () => {
  vi.stubGlobal('Worker', class extends EventTarget {
    postMessage() { this.onerror(new Event('error')); }
    terminate() {}
  });
  const post = vi.fn();
  vi.stubGlobal('fetch', post);
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start(fullSession()); });
  const known = new Map([['local-1', { id: 'db-1', handId: 'site-1' }]]);
  // A report saved as Statistics only has no replays that this tab could know.
  for (const stored of [{ known }, { replaces: true }]) {
    await act(() => result.current.temporary.persist({ label: 'Wed', selection: [], ...stored }));
    expect(post).not.toHaveBeenCalled();
    expect(result.current.temporary.saveIssue.message).toContain('reload the page and import the file again');
  }
});

const limited = { ok: false, status: 429, headers: new Headers({ 'Retry-After': '30' }), json: async () => ({}) };

// The first request that matches the step waits, everything else is answered.
function limitOnce(step) {
  let waiting = true;
  vi.stubGlobal('fetch', vi.fn(async (url, { method = 'GET' } = {}) => {
    if (waiting && step === method + ' ' + url.split('?')[0]) { waiting = false; return limited; }
    if (url === '/api/players') return ok({ profiles: [] });
    if (url.startsWith('/api/observations')) return ok({ added: 2, duplicates: 0 });
    if (url.startsWith('/api/bankroll')) return ok(method === 'POST' ? { saved: true } : { plan: 'pro', records: [] });
    return ok(saved);
  }));
}
const table = scan.rows.map(row => ({ ...row, replay: { ...row.replay,
  observationKey: 'a'.repeat(63) + row.number, refs: row.replay.setup.seats.map((_, i) => 'b'.repeat(63) + i) } }));

it.each([
  ['POST /api/sessions', 'Saving statistics'], ['POST /api/players', 'Tracking players'], ['POST /api/observations', 'Tracking players'],
  ['GET /api/bankroll', 'Linking ledger'], ['POST /api/bankroll', 'Linking ledger'],
])('counts down while %s waits for the rate limit', async (step, label) => {
  vi.stubGlobal('Worker', undefined);
  limitOnce(step);
  const { result, unmount } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start({ ...fullSession({ key: 'ledger' }), people: [{}], table }); });
  act(() => { result.current.temporary.persist({ label: 'Wed', selection: [] }); });
  await waitFor(() => expect(result.current.temporary.progress).toMatchObject({ label, resumeAt: expect.any(Number) }));
  unmount();
});

it('counts down while a retried save waits to look up the library', async () => {
  vi.stubGlobal('Worker', undefined);
  vi.stubGlobal('fetch', vi.fn(async (url, { body }) => JSON.parse(body).op === 'check' ? limited : { ok: false, status: 409, json: async () => ({}) }));
  const { result, unmount } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start(fullSession()); });
  await act(() => result.current.temporary.persist({ label: 'Wed', selection: [], known: new Map([['local-1', { id: 'db-1', handId: 'site-1' }]]) }));
  act(() => { result.current.temporary.persist(result.current.temporary.saveIssue.options); });
  await waitFor(() => expect(result.current.temporary.progress).toMatchObject({ label: 'Preparing session', resumeAt: expect.any(Number) }));
  unmount();
});

it('counts down while the second entry of a game waits to be removed', async () => {
  vi.stubGlobal('Worker', undefined);
  const prior = { key: 'laptop', sessionId: 'canonical', updatedAt: 'v2' }, spare = { key: 'both', updatedAt: 'v1' };
  vi.stubGlobal('fetch', vi.fn(async (url, { method = 'GET' }) => method === 'DELETE' ? limited :
    ok(url.startsWith('/api/bankroll') ? { saved: true, plan: 'pro', records: [url.endsWith('laptop') ? prior : spare] } : saved)));
  const { result, unmount } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start(fullSession({ key: 'both', aliases: ['laptop'] })); });
  act(() => { result.current.temporary.persist({ label: 'Wed', selection: [], prior, spare: [spare] }); });
  await waitFor(() => expect(result.current.temporary.progress).toMatchObject({ label: 'Linking ledger', resumeAt: expect.any(Number) }));
  unmount();
});

it.each(['POST /api/players', 'POST /api/observations'])('counts down for an observer while %s waits', async step => {
  limitOnce(step);
  const { result, unmount } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start({ ...scan, observe: true, people: [{}], table }); });
  act(() => { result.current.temporary.savePlayers(); });
  await waitFor(() => expect(result.current.temporary.sync).toMatchObject({ done: 0, resumeAt: expect.any(Number) }));
  unmount();
});

it('sends replays saved without a seat again, unless the library is over its limit', async () => {
  vi.stubGlobal('Worker', undefined);
  const sent = [];
  vi.stubGlobal('fetch', vi.fn(async (url, { body }) => {
    if (url === '/api/sessions') return ok(saved);
    const { items } = JSON.parse(body);
    sent.push(...items);
    return ok({ saved: 0, duplicates: items.length, dropped: 0, limit,
      stored: items.map(({ handId }) => ({ id: 'db-' + handId, handId, duplicate: true })) });
  }));
  const known = new Map([['local-1', { id: 'db-1', handId: 'site-1', hero: null }], ['local-2', { id: 'db-2', handId: 'site-2', hero: 0 }]]);
  const options = { label: 'Wed', selection: [], known };
  const { result, rerender } = renderHook(plan => useSessionImport(plan, vi.fn()), { initialProps: plan });
  act(() => { result.current.start(fullSession()); });
  await act(() => result.current.temporary.persist(options));
  expect(sent.map(item => [item.handId, item.replay.hero])).toEqual([['site-1', exampleReplay.hero]]);
  expect(result.current.temporary.receipt.complete).toBe(true);
  rerender({ plan: 'free', saved: 501, saveCap: 500 });
  act(() => { result.current.start(fullSession()); });
  await act(() => result.current.temporary.persist(options));
  expect(sent).toHaveLength(1);
  expect(result.current.temporary.receipt.complete).toBe(true);
});

it('looks up the library again when a refused save is retried after deleting the old session', async () => {
  vi.stubGlobal('Worker', undefined);
  const row = (n, id) => ({ id, handId: 'site-' + n, reviewFlags: { 0: true } });
  const post = vi.fn()
    .mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: 'Saved for a different player.' }) })
    .mockResolvedValueOnce(ok({ existing: ['site-2'], stored: [row(2, 'db-3')] }))
    .mockResolvedValueOnce(ok(saved));
  vi.stubGlobal('fetch', post);
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start(fullSession()); });
  const known = new Map([['local-1', row(1, 'db-1')], ['local-2', row(2, 'db-2')]]);
  await act(() => result.current.temporary.persist({ label: 'Wed', selection: [], known }));
  expect(result.current.temporary.stored.size).toBe(0);
  await act(() => result.current.temporary.persist(result.current.temporary.saveIssue.options));
  const { receipt, stored, flags } = result.current.temporary;
  expect(post.mock.calls.map(([, { body }]) => JSON.parse(body).op)).toEqual(['save', 'check', 'save']);
  expect(receipt.complete).toBe(true);
  expect([...stored].map(([key, { id }]) => [key, id])).toEqual([['local-2', 'db-3']]);
  expect([...flags.keys()]).toEqual(['local-2']);
});

it.each([
  ['with the first table hands', 251, [250, 1]], ['alone when no hand is left to count', 0, [0]],
])('names the deals that never count %s', async (_, hands, sizes) => {
  const a = 'a'.repeat(64), b = 'b'.repeat(64), sides = ['c'.repeat(64)];
  const table = Array.from({ length: hands }, (_, i) => ({ id: 't' + i, replay: { ...exampleReplay, refs: [a, b], observationKey: i.toString(16).padStart(64, '0') } }));
  const post = vi.fn(async url => ok(url === '/api/players' ? { profiles: [] } : { added: 1, duplicates: 0 }));
  vi.stubGlobal('fetch', post);
  const { result } = renderHook(() => useSessionImport(plan, vi.fn()));
  act(() => { result.current.start({ ...scan, observe: true, people: [{}], table, sides }); });
  await act(() => result.current.temporary.savePlayers());
  const sent = post.mock.calls.filter(([url]) => url === '/api/observations').map(([, options]) => JSON.parse(options.body));
  expect(sent.map(body => body.hands.length)).toEqual(sizes);
  expect(sent.map(body => body.uncounted)).toEqual(sizes.map((_, i) => i ? undefined : sides));
});
