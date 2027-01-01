import { afterEach, describe, expect, it, vi } from 'vitest';
import { exampleReplay } from './playgroundExample.js';
import { IMPORT_VERSION, saveSession } from './saveSession.js';
import { analyzeHand } from './sessionStats.js';

const session = { id: 's123', label: 'Friday', at: '2026-12-12T00:00:00Z' };
const rows = n => Array.from({ length: n }, (_, i) => ({
  id: 'local-' + i, handId: 'source-' + i, number: i + 1, replay: exampleReplay,
}));
const reply = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });
function receipt(items, used = items.length) {
  return {
    saved: items.length, duplicates: 0, dropped: 0,
    stored: items.map(({ handId }) => ({ handId, id: 'db-' + handId, duplicate: false })),
    limit: { plan: 'pro', used, cap: 5000, atCap: used >= 5000 },
  };
}
function mockImport() {
  let used = 0;
  const upload = vi.fn(async (_, request) => {
    const { items } = JSON.parse(request.body);
    used += items.length;
    return reply(receipt(items, used));
  });
  vi.stubGlobal('fetch', upload);
  return upload;
}

afterEach(() => vi.unstubAllGlobals());

describe('saveSession', () => {
  it('saves 2,000 selected hands in 20 ordered authenticated requests', async () => {
    const upload = mockImport(), onProgress = vi.fn();
    const selected = rows(2000);
    const { stored, failed, limit, error } = await saveSession(selected, session, { onProgress });
    expect(upload).toHaveBeenCalledTimes(20);
    for (const [index, [url, req]] of upload.mock.calls.entries()) {
      expect(url).toBe('/api/searches/import');
      expect(req).toMatchObject({ method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' } });
      const body = JSON.parse(req.body);
      expect(body.preserveExisting).toBe(true);
      expect(body.items.map(item => item.handId)).toEqual(selected.slice(index * 100, index * 100 + 100).map(h => h.handId));
      expect(onProgress).toHaveBeenNthCalledWith(index + 1, (index + 1) * 100, 2000);
    }
    expect(stored.size).toBe(2000);
    expect(stored.get('local-1999')).toEqual({ handId: 'source-1999', id: 'db-source-1999', duplicate: false });
    expect(failed).toEqual([]);
    expect(limit.used).toBe(2000);
    expect(error).toBeNull();
  });

  it('saves a replay under the name its report uses', async () => {
    const upload = mockImport();
    const [named, unnamed] = rows(2);
    await saveSession([{ ...named, name: 'Hand #251000000054' }, unnamed], session);
    expect(JSON.parse(upload.mock.calls[0][1].body).items.map(item => item.name)).toEqual(['Hand #251000000054', 'Hand #2']);
  });

  it('sends only the selection with replay stats, session and flags intact', async () => {
    const upload = mockImport();
    await saveSession([], session);
    expect(upload).not.toHaveBeenCalled();
    const row = rows(7)[6];
    row.replay = { ...exampleReplay, reviewFlags: { 1: true } };
    await saveSession([row], session);
    const { items } = JSON.parse(upload.mock.calls[0][1].body);
    expect(items).toEqual([{
      name: 'Hand #7', handId: row.handId, board: exampleReplay.board,
      players: exampleReplay.setup.seats.map(s => ({ kind: 'hand', hand: s.cards })),
      isReplay: true, favorite: false, odds: {},
      replay: { ...row.replay, stats: analyzeHand(row.replay), session, importVersion: IMPORT_VERSION },
    }]);
    expect(row.replay.session).toBeUndefined();
  });

  it('limits the entire encoded body by UTF-8 bytes', async () => {
    const upload = mockImport();
    const selected = rows(15).map(row => ({ ...row, replay: { ...exampleReplay, note: '♦'.repeat(25000) } }));
    const result = await saveSession(selected, session);
    expect(result.stored.size).toBe(15);
    expect(upload).toHaveBeenCalledTimes(2);
    for (const [, { body }] of upload.mock.calls) expect(Buffer.byteLength(body)).toBeLessThanOrEqual(800 * 1024);
  });

  it('never transmits a single hand larger than the body limit', async () => {
    const upload = mockImport(), selected = rows(1);
    selected[0].replay = { ...exampleReplay, note: '♦'.repeat(300000) };
    const { error, failed } = await saveSession(selected, session);
    expect(upload).not.toHaveBeenCalled();
    expect(error).toContain('too large');
    expect(failed).toEqual(selected);
  });

  it('matches out-of-order receipts by handId and coalesces repeated source hands', async () => {
    const upload = mockImport();
    const selected = rows(3);
    selected[2].handId = selected[0].handId;
    upload.mockImplementationOnce(async (_, req) => {
      const data = receipt(JSON.parse(req.body).items);
      data.stored.reverse()[0].duplicate = true;
      return reply({ ...data, saved: 1, duplicates: 1 });
    });
    const { stored, failed } = await saveSession(selected, session);
    expect(failed).toEqual([]);
    expect(stored.get('local-0')).toMatchObject({ id: 'db-source-0', duplicate: false });
    expect(stored.get('local-1')).toMatchObject({ id: 'db-source-1', duplicate: true });
    expect(stored.get('local-2')).toMatchObject({ id: 'db-source-0', duplicate: true });
  });

  it('reuses synthetic IDs on retry after losing a response', async () => {
    const upload = mockImport();
    const selected = rows(2).map(row => ({ ...row, handId: null }));
    upload.mockRejectedValueOnce(new TypeError('Network error'));
    const first = await saveSession(selected, session);
    expect(first.failed).toEqual(selected);
    const second = await saveSession(first.failed, session);
    expect(second.stored.size).toBe(2);
    expect(upload.mock.calls[1][1].body).toBe(upload.mock.calls[0][1].body);
    expect(second.stored.get('local-0').handId).not.toEqual(second.stored.get('local-1').handId);
  });

  it('retains confirmed saves and leaves rejected and unsent rows available after rate limiting', async () => {
    const upload = mockImport(), selected = rows(220);
    upload.mockImplementationOnce(upload.getMockImplementation())
      .mockResolvedValueOnce(reply({}, 429, { 'Retry-After': '12' }));
    const { stored, failed, limit, error } = await saveSession(selected, session);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(stored.size).toBe(100);
    expect(failed).toEqual(selected.slice(100));
    expect(limit.used).toBe(100);
    expect(error).toContain('12 seconds');
  });

  it('reports current storage on a conflict and never falls back to a pruning import', async () => {
    const current = { plan: 'free', cap: 25, used: 24, atCap: false };
    const upload = mockImport().mockResolvedValueOnce(reply({ code: 'history_full', limit: current }, 409));
    const selected = rows(3);
    const { stored, failed, limit, error } = await saveSession(selected, session);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(stored.size).toBe(0);
    expect(failed).toEqual(selected);
    expect(limit).toEqual(current);
    expect(error).toMatch(/make space/);
  });

  it('shows why a hand saved from another seat was refused instead of asking for space', async () => {
    const refused = 'This hand was saved for a different player.';
    const upload = mockImport(), selected = rows(1);
    upload.mockResolvedValueOnce(reply({ code: 'session_conflict', error: refused }, 409));
    expect(await saveSession(selected, session)).toMatchObject({ error: refused, failed: selected });
    const changed = 'Your account changed. Refresh the page and try again.';
    upload.mockResolvedValueOnce(reply({ error: changed }, 409));
    expect((await saveSession(selected, session)).error).toBe(changed);
    upload.mockResolvedValueOnce(reply({ code: 'history_full', error: 'Full' }, 409));
    expect((await saveSession(selected, session)).error).toBe('Select fewer hands or make space in your history.');
  });

  it('stops after sign-out and ignores a late response', async () => {
    const controller = new AbortController(), selected = rows(130);
    const upload = mockImport().mockImplementationOnce(async (_, req) => {
      controller.abort();
      return reply(receipt(JSON.parse(req.body).items));
    });
    const { stored, failed, error } = await saveSession(selected, session, { signal: controller.signal });
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0][1].signal).toBe(controller.signal);
    expect(stored.size).toBe(0);
    expect(failed).toEqual(selected);
    expect(error).toMatch(/stopped/);
  });

  it('never sends a later batch after cancellation between saves', async () => {
    const controller = new AbortController(), selected = rows(130);
    const upload = mockImport();
    const { stored, failed, error } = await saveSession(selected, session, {
      signal: controller.signal, onProgress: () => controller.abort(),
    });
    expect(upload).toHaveBeenCalledTimes(1);
    expect(stored.size).toBe(100);
    expect(failed).toEqual(selected.slice(100));
    expect(error).toMatch(/stopped/);
  });

  it.each([
    { saved: 2, duplicates: 0, dropped: 0 },
    { ...receipt(rows(2)), dropped: 1 },
    { ...receipt(rows(2)), duplicates: 1 },
    { ...receipt(rows(2)), stored: receipt(rows(1)).stored },
    receipt([rows(1)[0], rows(1)[0]]),
    receipt([rows(1)[0], { handId: 'unexpected' }]),
  ])('rejects unverified confirmations %#', async data => {
    mockImport().mockResolvedValueOnce(reply(data));
    const selected = rows(2);
    const { stored, failed, error } = await saveSession(selected, session);
    expect(stored.size).toBe(0);
    expect(failed).toEqual(selected);
    expect(error).toMatch(/confirm/);
  });
});
