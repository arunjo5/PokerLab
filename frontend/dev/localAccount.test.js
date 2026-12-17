import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { aggregate, aggregateOpponents } from '../src/sessionStats.js';
import { localAccount } from './localAccount.js';

const host = '127.0.0.1:5174';
let directory, file, api;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'pokerlab-test-'));
  file = join(directory, 'account.json');
  api = localAccount(file);
});
afterEach(() => rmSync(directory, { force: true, recursive: true }));

// Connect strips /api before passing the request to the development middleware.
async function request(url, method = 'GET', body = {}, headers = {}) {
  const form = body instanceof URLSearchParams;
  const req = Readable.from([Buffer.from(form ? body.toString() : JSON.stringify(body))]);
  const response = {};
  req.method = method;
  req.url = url;
  req.socket = { remoteAddress: '127.0.0.1', localPort: 5174 };
  req.headers = { host, origin: 'http://' + host,
    'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json', ...headers };
  await api(req, {
    writeHead(status, headers) { Object.assign(response, { status, headers }); },
    end(data) { if (data) response.data = JSON.parse(data); },
  });
  return response;
}

describe('saving selected hands to Local Pro', () => {
  const save = items => request('/searches/import', 'POST', { items, preserveExisting: true });
  const hand = handId => ({ handId, players: [], board: [], odds: {} });

  it('returns stable IDs for new and existing hands, including after a restart', async () => {
    const items = Array.from({ length: 100 }, (_, i) => hand('selected-' + i));
    const used = (await request('/billing/status')).data.saved;
    const result = await save(items);
    expect(result.data).toMatchObject({ saved: 100, duplicates: 0, dropped: 0, limit: { used: used + 100 } });
    expect(result.data.stored.map(h => h.handId)).toEqual(items.map(h => h.handId));
    const first = result.data.stored[0];
    expect(first).toEqual({ handId: 'selected-0', id: expect.any(String), duplicate: false });
    api = localAccount(file);
    const next = await save([hand('another'), items[0]]);
    expect(next.data).toMatchObject({
      saved: 1, duplicates: 1, dropped: 0, limit: { used: used + 101 },
      stored: [{ handId: 'another', duplicate: false }, { ...first, duplicate: true }],
    });
    expect((await request('/searches/' + first.id)).data.search.handId).toBe('selected-0');
  });

  it('requires valid unique IDs and raises the batch size only for explicit session saves', async () => {
    const used = (await request('/billing/status')).data.saved;
    for (const handId of [undefined, null, '', ' ', 'x\0', 'x'.repeat(101), 42, 'duplicate']) {
      expect((await save([hand('duplicate'), hand(handId)])).status).toBe(400);
    }
    const items = Array.from({ length: 101 }, (_, i) => hand('selected-' + i));
    expect((await save(items)).status).toBe(400);
    expect((await request('/searches/import', 'POST', { items: items.slice(0, 26) })).status).toBe(400);
    expect((await request('/searches/import', 'POST', { items: [items[0]], preserveExisting: 'true' })).status).toBe(400);
    expect((await request('/billing/status')).data.saved).toBe(used);
  });

  it('rejects an oversized selection atomically and keeps every existing hand when two saves race', async () => {
    const hands = Array.from({ length: 4999 }, (_, i) => ({ id: 'id' + i, handId: 'saved' + i }));
    writeFileSync(file, JSON.stringify({ hands }));
    api = localAccount(file);
    const rejected = await save([hand('one'), hand('two')]);
    expect(rejected.status).toBe(409);
    expect(rejected.data).toMatchObject({
      code: 'history_full', limit: { plan: 'pro', cap: 5000, used: 4999, atCap: false },
    });
    const results = await Promise.all([save([hand('one')]), save([hand('two')])]);
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    const duplicate = await save([hand('saved0')]);
    expect(duplicate.data).toMatchObject({
      stored: [{ handId: 'saved0', id: 'id0', duplicate: true }], limit: { used: 5000, atCap: true },
    });
    expect(JSON.parse(readFileSync(file, 'utf8')).hands.slice(1)).toEqual(hands);
  });
});

describe('private development account', () => {
  it('uses real replay, stats, opponent and saved solve data', async () => {
    expect((await request('/auth/session')).data.user.isFixture).toBe(true);
    const plan = (await request('/billing/status')).data;
    expect(plan).toMatchObject({ plan: 'pro', hasCustomer: false, saveCap: 5000 });
    const page = (await request('/stats/hands')).data;
    expect(page.nextCursor).toBeTruthy();
    const rest = (await request('/stats/hands?cursor=' + page.nextCursor)).data;
    const hands = page.hands.concat(rest.hands);
    expect(hands).toHaveLength(plan.saved);
    expect(aggregate(hands).sessions).toHaveLength(3);
    const opponents = aggregateOpponents(hands);
    expect(opponents.length).toBeGreaterThan(1);
    const { solves } = (await request('/solves')).data;
    expect(solves.some(s => !s.config.exploit)).toBe(true);
    const read = solves.find(s => s.config.exploit);
    expect(opponents).toContainEqual(read.config.exploit.source.obs);
    expect(read.summary.villain.gain).toBeGreaterThan(0);
    const starred = (await request('/searches?starred=1')).data.searches;
    expect(starred.every(h => h.favorite)).toBe(true);
    const { search } = (await request('/searches/' + starred[0].id)).data;
    expect(search.replay.actions.length).toBeGreaterThan(0);
  });

  it('has no billing or signup flow and rejects non-local API access', async () => {
    for (const path of ['/billing/portal', '/billing/checkout', '/auth/signup', '/recovery']) {
      expect((await request(path, 'POST')).status).toBe(403);
    }
    expect((await request('/unknown')).status).toBe(404);
    expect((await request('/export', 'GET', {}, { host: 'example.com' })).status).toBe(403);
    expect((await request('/export', 'GET', {}, { origin: 'https://example.com' })).status).toBe(403);
    expect((await request('/searches', 'DELETE', {}, { origin: undefined })).status).toBe(403);
  });

  it('indexes sessions, pages through imported replays and persists review flags by seat', async () => {
    const url = '/stats/review';
    const { sessions, previewLimit } = (await request(url + '?sessions=1')).data;
    expect(previewLimit).toBeNull();
    expect(sessions).toHaveLength(3);
    expect(sessions[0].at > sessions[1].at).toBe(true);
    const first = (await request(url)).data;
    expect(first.hands).toHaveLength(100);
    const last = (await request(url + '?cursor=' + first.nextCursor)).data;
    const rows = first.hands.concat(last.hands);
    expect(new Set(rows.map(h => h.id)).size).toBe(sessions.reduce((sum, s) => sum + s.hands, 0));
    const bySession = url + '?session=' + sessions[0].id;
    const { hands } = (await request(bySession)).data;
    expect(hands).toHaveLength(sessions[0].hands);
    expect(hands.every(h => h.replay.session.id === sessions[0].id)).toBe(true);
    const { id, favorite, replay } = hands[0];
    expect(replay.stats).toBeUndefined();
    expect(replay.actions.length).toBeGreaterThan(0);
    const setFlag = (hero, flagged) => request(url, 'PATCH', { id, hero, flagged });
    expect((await setFlag(9, true)).status).toBe(400);
    expect((await setFlag(0, 'yes')).status).toBe(400);
    expect((await request(url, 'PATCH', { id: 'missing', hero: 0, flagged: true })).status).toBe(404);
    expect((await setFlag(0, true)).data).toEqual({ id, hero: 0, flagged: true });
    await setFlag(1, true);
    await setFlag(0, false);
    api = localAccount(file);
    const updated = (await request(bySession)).data.hands[0];
    expect(updated).toEqual({ ...hands[0], replay: { ...replay, reviewFlags: { 1: true } } });
    const original = (await request('/searches/' + id)).data.search;
    expect(original.favorite).toBe(favorite);
    expect(original.replay.stats).toBeDefined();
  });

  it('reviews legacy imports by date and excludes ordinary library replays', async () => {
    const replay = { setup: { seats: [{ name: 'A' }, { name: 'B' }] }, hero: 0, actions: [] };
    const { search } = (await request('/searches', 'POST', { isReplay: true, replay })).data;
    await request('/searches/import', 'POST', { items: [{ handId: 'legacy', isReplay: true, replay }] });
    const url = '/stats/review';
    const { sessions } = (await request(url + '?sessions=1')).data;
    const legacy = sessions.find(s => s.id.startsWith('day:'));
    expect(legacy.hands).toBe(1);
    const [item] = (await request(url + '?session=' + legacy.id)).data.hands;
    expect(item.replay).toEqual(replay);
    expect(item.id).not.toBe(search.id);
    for (const change of [{ id: item.id, hero: 2 }, { id: search.id, hero: 0 }]) {
      expect((await request(url, 'PATCH', { ...change, flagged: true })).status).toBe(404);
    }
  });

  it('signs out, blocks access and signs back into only this fixture', async () => {
    const form = new URLSearchParams((await request('/auth/csrf')).data);
    expect((await request('/auth/signout', 'POST', form)).status).toBe(200);
    expect((await request('/billing/status')).data.plan).toBe('free');
    expect((await request('/searches')).status).toBe(401);
    expect((await request('/auth/signin/local', 'POST', {})).status).toBe(403);
    const login = await request('/auth/signin/local', 'POST', form);
    expect(login.headers.Location).toBe('/calculator');
    expect((await request('/billing/status')).data.plan).toBe('pro');
  });

  it('deduplicates imports, exports all pages, and persists only successful edits', async () => {
    const first = (await request('/export')).data;
    const last = (await request('/export?cursor=' + first.nextCursor)).data;
    const hands = [...first.hands, ...last.hands];
    expect(hands).toHaveLength((await request('/billing/status')).data.saved);
    const row = { ...hands[0], handId: 'new', favorite: false };
    const batch = await request('/searches/import', 'POST', { items: [row, row] });
    expect(batch.data).toMatchObject({ saved: 1, duplicates: 1, dropped: 0 });
    const { searches } = (await request('/searches?limit=1')).data;
    const path = '/searches/' + searches[0].id;
    await request(path, 'PATCH', { favorite: true });
    api = localAccount(file);
    expect((await request('/billing/status')).data.saved).toBe(hands.length + 1);
    await request('/searches', 'DELETE');
    expect((await request(path)).data.search.favorite).toBe(true);
    await request(path, 'DELETE');
    expect((await request(path)).status).toBe(404);
  });

  it('supports library edits and local short links across restarts', async () => {
    for (const [list, key] of [['ranges', 'range'], ['solves', 'solve']]) {
      const row = (await request('/' + list)).data[list][0];
      const created = (await request('/' + list, 'POST', row)).data[key];
      expect(created.id).not.toBe(row.id);
      const path = '/' + list + '/' + created.id;
      await request(path, 'PATCH', { name: 'Renamed' });
      expect((await request(path)).data[key].name).toBe('Renamed');
      await request(path, 'DELETE');
      expect((await request(path)).status).toBe(404);
    }
    const data = { kind: 'replay', payload: 'sample' };
    const { link } = (await request('/share', 'POST', data)).data;
    expect((await request('/share', 'POST', data)).data.existing).toBe(true);
    api = localAccount(file);
    const path = '/share/' + link.code;
    expect((await request(path)).data).toMatchObject(data);
    await request(path, 'DELETE');
    expect((await request(path)).status).toBe(404);
  });
});
