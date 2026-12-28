import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useSessionImport } from './useSessionImport.js';
import { exampleReplay } from './playgroundExample.js';
import { screenSession } from './reviewSession.js';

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
