import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useSessionImport } from './useSessionImport.js';
import { exampleReplay } from './playgroundExample.js';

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
