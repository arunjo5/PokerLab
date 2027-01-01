import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { aggregate, aggregateOpponents, analyzeHand } from '../src/sessionStats.js';
import { defaults, finishPayload } from '../src/training.js';
import { screenSession } from '../src/reviewSession.js';
import { buildReportItems } from '../src/reportData.js';
import { observationFor, opponentProfiles } from '../src/opponentProfiles.js';
import { exampleReplay } from '../src/playgroundExample.js';
import { localAccount } from './localAccount.js';

const host = '127.0.0.1:5174';
// Incomplete statistics are dropped, as by the API.
const complete = analyzeHand(exampleReplay);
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

// The API requires these fields, also for a replay.
const saveReplay = (replay, fields) => request('/searches', 'POST',
  { players: [], board: [], odds: {}, isReplay: true, replay, ...fields });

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
    const hands = Array.from({ length: 9999 }, (_, i) => ({ id: 'id' + i, handId: 'saved' + i }));
    writeFileSync(file, JSON.stringify({ hands }));
    api = localAccount(file);
    const rejected = await save([hand('one'), hand('two')]);
    expect(rejected.status).toBe(409);
    expect(rejected.data).toMatchObject({
      code: 'history_full', limit: { plan: 'pro', cap: 10000, used: 9999, atCap: false },
    });
    const results = await Promise.all([save([hand('one')]), save([hand('two')])]);
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    const duplicate = await save([hand('saved0')]);
    expect(duplicate.data).toMatchObject({
      stored: [{ handId: 'saved0', id: 'id0', duplicate: true }], limit: { used: 10000, atCap: true },
    });
    expect(JSON.parse(readFileSync(file, 'utf8')).hands.slice(1)).toEqual(hands);
  });
});

describe('Local Pro training', () => {
  const start = { op: 'start', id: 'practice-1', mode: 'odds', count: 5, custom: true };
  const post = body => request('/training', 'POST', body);
  const read = async (query = '') => (await request('/training' + query)).data;
  function completion(run, ref) {
    const entry = { key: run.mode + ':question:0', ref: ref || { seed: 'question', index: 0, config: defaults(run.mode) } };
    const drill = { mode: run.mode, hero: 0, street: 'flop', seats: [{ pos: 'BTN' }] };
    const records = [{ entry, drill, ms: 1200, grade: { correct: false }, loss: 1.5 }];
    return finishPayload({ ...run, records }, []).body;
  }

  it('accepts client-generated summaries and retries without double counting or recreating removed items', async () => {
    const finish = completion(start);
    const empty = { plan: 'pro', remaining: null, resetIn: expect.any(Number), history: [], months: [], bank: [], saved: 0, nextCursor: null };
    expect(await read()).toEqual(empty);
    expect((await post(finish)).status).toBe(404);
    expect((await post(start)).data).toEqual({ plan: 'pro', remaining: null });
    expect((await post(start)).status).toBe(200);
    expect((await post({ ...start, count: 4 })).status).toBe(409);
    expect(await read()).toEqual(empty);
    expect((await post({ ...finish, summary: { ...finish.summary, cards: ['As'] } })).status).toBe(400);
    expect((await post(finish)).status).toBe(200);
    api = localAccount(file);
    expect(await read()).toEqual({ ...empty, history: [finish.summary], bank: [finish.changes[0].item], saved: 1 });
    await post({ op: 'remove', key: finish.changes[0].key });
    await post(finish);
    expect(await read()).toEqual({ ...empty, history: [finish.summary] });
  });

  it('saves mixed daily sets with their original exercise types and progress metrics', async () => {
    const run = { ...start, mode: 'daily', count: 2 };
    const records = ['odds', 'texture'].map((mode, i) => ({
      entry: { key: mode + ':abc:0', ref: { seed: 'abc', index: 0, config: defaults(mode) } },
      drill: { mode, hero: 0, street: 'turn', seats: [{ pos: 'BB' }] },
      ms: 1000, grade: { correct: !!i },
    }));
    const finish = finishPayload({ ...run, records }, []).body;
    expect((await post(run)).status).toBe(200);
    expect((await post({ ...finish, summary: { ...finish.summary, byMode: [] } })).status).toBe(400);
    expect((await post(finish)).status).toBe(200);
    expect(await read()).toMatchObject({
      history: [{ mode: 'daily', byMode: [{ label: 'odds' }, { label: 'texture' }], byDecision: [{ correct: 0 }, { correct: 1 }] }],
      bank: [{ mode: 'odds' }],
    });
  });

  it('keeps the mistakes of hands that are deleted during or after a set, but never the hand itself', async () => {
    const run = { ...start, mode: 'personal' };
    const [hand] = (await request('/stats/review')).data.hands;
    await post(run);
    const ref = { handId: hand.id, hero: 0, frame: 2 };
    expect((await post(completion(run, { ...ref, replay: hand.replay }))).status).toBe(400);
    expect((await post(completion(run, ref))).status).toBe(200);
    expect((await read()).bank[0].ref).toEqual(ref);
    expect((await read()).bank[0]).not.toHaveProperty('archived');
    await request('/searches/' + hand.id, 'DELETE');
    expect((await read()).bank).toMatchObject([{ ref, archived: true }]);
    expect((await read()).history).toHaveLength(1);
    const next = { ...run, id: 'practice-2' }, gone = { ...ref, handId: 'missing' };
    await post(next);
    expect((await post(completion(next, gone))).status).toBe(200);
    expect((await read()).bank).toMatchObject([{ ref: gone, archived: true }]);
  });

  it('pages both lists in their own order and rejects invalid cursors and oversized updates', async () => {
    const sessions = Array.from({ length: 51 }, (_, n) => ({
      id: 'run-' + n, finishedAt: new Date(n).toISOString(), summary: { id: 'run-' + n },
    }));
    const bank = Array.from({ length: 501 }, (_, n) => ({ key: 'item:' + n, due: new Date(501 - n).toISOString() }));
    writeFileSync(file, JSON.stringify({ training: { sessions, bank } }));
    api = localAccount(file);
    const first = await read();
    const second = await read('?cursor=' + first.nextCursor);
    expect(first.history.concat(second.history)).toEqual(sessions.reverse().map(row => row.summary));
    expect(first.bank.concat(second.bank)).toEqual(bank.reverse());
    expect(second.nextCursor).toBeNull();
    expect((await request('/training?cursor=bad')).status).toBe(400);
    expect((await post({ value: 'x'.repeat(256 * 1024) })).status).toBe(413);
  });
});

describe('private development account', () => {
  it('uses real replay, stats, opponent and saved solve data', async () => {
    expect((await request('/auth/session')).data.user.isFixture).toBe(true);
    const plan = (await request('/billing/status')).data;
    expect(plan).toMatchObject({ plan: 'pro', hasCustomer: false, saveCap: 10000 });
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

  it('leaves a hand favorited in the replayer out of the stats', async () => {
    writeFileSync(file, JSON.stringify({ hands: [] }));
    api = localAccount(file);
    for (const name of ['PokerNow #7', 'Replay · 1/2']) await saveReplay({ setup: { seats: [] }, actions: [] }, { name, favorite: true });
    expect((await request('/stats/hands')).data.hands.map(h => h.name)).toEqual(['PokerNow #7']);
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
    expect((await setFlag(10, true)).status).toBe(400);
    expect((await setFlag(0, 'yes')).status).toBe(400);
    expect((await request(url, 'PATCH', { id: 'missing', hero: 0, flagged: true })).status).toBe(404);
    expect((await setFlag(0, true)).data).toEqual({ id, hero: 0, flagged: true });
    await setFlag(1, true);
    await setFlag(0, false);
    api = localAccount(file);
    const updated = (await request(bySession)).data.hands[0];
    expect(updated).toEqual({ ...hands[0], replay: { ...replay, reviewFlags: { 1: true }, flaggedAt: { 1: expect.stringMatching(/^20.*Z$/) } } });
    const original = (await request('/searches/' + id)).data.search;
    expect(original.favorite).toBe(favorite);
    expect(original.replay.stats).toBeDefined();
  });

  it('reviews legacy imports by date and excludes ordinary library replays', async () => {
    const replay = { setup: { seats: [{ name: 'A' }, { name: 'B' }] }, hero: 0, actions: [] };
    const { search } = (await saveReplay(replay)).data;
    await request('/searches/import', 'POST', { items: [{ handId: 'legacy', players: [], board: [], odds: {}, isReplay: true, replay }] });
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
    expect((await request('/billing/status')).data).toMatchObject({ signedIn: false, plan: 'free' });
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

  it('saves a hand again into its row, and a full library gives up neither replays nor favorites', async () => {
    const at = '2026-01-01T00:00:00.000Z';
    const row = (id, fields) => ({ id, createdAt: at, lastAccessedAt: at, ...fields });
    const hands = [row('old'), row('star', { favorite: true }), ...Array.from({ length: 9998 }, (_, i) => row('r' + i, { isReplay: true }))];
    writeFileSync(file, JSON.stringify({ hands }));
    api = localAccount(file);
    const id = 'a'.repeat(32);
    const save = fields => request('/searches', 'POST', { id, players: [], board: [], odds: {}, ...fields });
    for (const fields of [{}, { name: 'Spot', favorite: true }]) expect((await save(fields)).data.search.id).toBe(id);
    expect((await save({})).data.code).toBe('history_full');
    const kept = [id, ...hands.slice(1).map(h => h.id)];
    const ids = () => JSON.parse(readFileSync(file, 'utf8')).hands.map(h => h.id);
    expect(ids()).toEqual(kept);
    // An import from an old tab drops its own hands.
    const items = [{ players: [], board: [], odds: {}, isReplay: true }, { players: [], board: [], odds: {}, favorite: true }];
    expect((await request('/searches/import', 'POST', { items })).data).toMatchObject({ saved: 0, dropped: 2, limit: { used: 10000 } });
    expect(ids()).toEqual(kept);
  });

  it('names the plan when no more ranges fit', async () => {
    writeFileSync(file, JSON.stringify({ hands: [], ranges: Array.from({ length: 200 }, (_, i) => ({ id: 'r' + i, name: 'Range ' + i, keys: ['AA'] })) }));
    api = localAccount(file);
    const { status, data } = await request('/ranges', 'POST', { name: 'One more', keys: ['AA'] });
    expect([status, data]).toEqual([409, { code: 'limit_reached', plan: 'pro', cap: 200, error: 'Saved range limit reached (200 on Pro)' }]);
  });

  it('supports library edits and local short links across restarts', async () => {
    for (const [list, key] of [['ranges', 'range'], ['solves', 'solve']]) {
      const row = (await request('/' + list)).data[list][0];
      expect((await request('/' + list, 'POST', row)).data[key].id).toBe(row.id);
      const created = (await request('/' + list, 'POST', { ...row, name: 'Copy' })).data[key];
      expect(created.id).not.toBe(row.id);
      const path = '/' + list + '/' + created.id;
      const stored = async () => (await request('/' + list)).data[list].find(r => r.id === created.id);
      expect((await request(path, 'PATCH', { name: 'Renamed' })).data).toEqual({ ok: true });
      expect((await stored()).name).toBe('Renamed');
      await request(path, 'DELETE');
      expect(await stored()).toBeUndefined();
      expect((await request(path, 'DELETE')).status).toBe(404);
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

describe('Local Pro data and privacy', () => {
  const headers = { 'x-pokerlab-account': 'local-pro' };
  const reset = (body, options = {}) => request('/account/data', 'POST', body, { ...headers, ...options });
  const resetData = { op: 'resetData', confirmation: 'RESET ALL DATA' };
  const unlink = (profileId, ref) => reset({ op: 'unlinkSelf', profileId, ref });
  const profiles = async () => (await request('/players')).data.profiles;

  it('requires the current account and exact confirmation without changing stored data on failure', async () => {
    await request('/share', 'POST', { kind: 'replay', payload: 'keep' });
    const before = readFileSync(file, 'utf8');
    expect((await reset(resetData, { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await reset(resetData, { origin: 'https://other.example' })).status).toBe(403);
    expect((await request('/account/data', 'POST', resetData)).status).toBe(409);
    expect((await reset(resetData, { 'x-pokerlab-account': 'someone-else' })).status).toBe(409);
    expect((await reset({ ...resetData, confirmation: 'RESET' })).status).toBe(400);
    expect((await reset({ ...resetData, extra: true })).status).toBe(400);
    expect((await reset({ op: 'resetIdentity', profileId: 'me' })).status).toBe(400);
    expect((await reset({ op: 'resetAll', confirmation: 'RESET' })).status).toBe(400);
    expect((await reset({ ...resetData, extra: 'a'.repeat(4096) })).status).toBe(413);
    const form = new URLSearchParams((await request('/auth/csrf')).data);
    await request('/auth/signout', 'POST', form);
    expect((await reset(resetData)).status).toBe(401);
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('unlinks one ID at a time, including the last, without creating an opponent', async () => {
    const [first, next, other] = ['a', 'b', 'c'].map(c => ({ ref: c.repeat(64), aliases: [c], isSelf: c !== 'c' }));
    await request('/players', 'POST', { op: 'identify', players: [first, next, other] });
    const [me, opponent] = await profiles();
    const hands = [first, next].map(({ ref }, i) => ({
      handKey: String(i).repeat(64), sessionId: 's1', playedAt: null, format: 'heads-up',
      seats: [{ ref: other.ref, stats: [1, 2] }, { ref, stats: [1, 3] }],
    }));
    await request('/observations', 'POST', { hands });
    const anonymized = i => ({ ...hands[i], seats: [hands[i].seats[0], { ref: null, stats: [], self: true }] });
    expect((await unlink(opponent.id, other.ref)).status).toBe(404);
    expect((await unlink(me.id, first.ref)).data).toEqual({ ok: true });
    expect((await unlink(me.id, first.ref)).status).toBe(409);
    expect(await profiles()).toEqual([{ ...me, refs: [me.refs[1]] }, opponent]);
    expect((await request('/observations')).data.hands).toEqual([anonymized(0), hands[1]]);
    expect((await unlink(me.id, next.ref)).data).toEqual({ ok: true });
    api = localAccount(file);
    expect(await profiles()).toEqual([opponent]);
    expect((await request('/observations')).data.hands).toEqual([anonymized(0), anonymized(1)]);
  });

  it('forgets personal aliases and seat references but retains results, other seats and the ledger', async () => {
    const ledgers = [{ key: 'ledger', net: 42 }];
    writeFileSync(file, JSON.stringify({ hands: [], ledgers }));
    api = localAccount(file);
    const refs = ['a', 'b'].map(c => c.repeat(64));
    const players = refs.map((ref, i) => ({ ref, aliases: ['Alias' + i], isSelf: i === 0 }));
    await request('/players', 'POST', { op: 'identify', players });
    const [me, opponent] = await profiles();
    const replay = { refs, hero: 0, setup: { seats: [{ name: 'Alias0' }, { name: 'Alias1' }] }, stats: { ...complete, net: 42 } };
    const { search } = (await saveReplay(replay, { favorite: true })).data;
    const seats = refs.map(ref => ({ ref, stats: [1, 2] }));
    const hand = { handKey: 'd'.repeat(64), sessionId: 's1', playedAt: null, format: 'heads-up', seats };
    await request('/observations', 'POST', { hands: [hand] });
    const command = { op: 'resetIdentity', profileId: me.id, confirmation: 'RESET IDENTITY' };
    expect((await reset(command)).data).toEqual({ ok: true });
    api = localAccount(file);
    expect(await profiles()).toEqual([opponent]);
    expect((await request('/observations')).data.hands[0].seats).toEqual([{ ref: null, stats: [], self: true }, seats[1]]);
    expect((await request('/bankroll')).data.records).toEqual(ledgers);
    const row = (await request('/searches/' + search.id)).data.search;
    expect(row).toMatchObject({ favorite: true, replay: { hero: 0, stats: { net: 42 }, refs: [null, refs[1]] } });
    expect(readFileSync(file, 'utf8')).not.toContain('Alias0');
    expect(readFileSync(file, 'utf8')).not.toContain(refs[0]);
  });

  it('persists a blank workspace across restarts while keeping the Pro account usable', async () => {
    const keys = ['hands', 'ranges', 'solves', 'links', 'ledgers', 'profiles', 'observations', 'reports', 'measurements', 'uploads'];
    const db = Object.fromEntries(keys.map(k => [k, [{ id: 'private', favorite: true }]]));
    db.training = { sessions: [{ id: 'private' }], bank: [{ key: 'private' }] };
    writeFileSync(file, JSON.stringify(db));
    api = localAccount(file);
    expect((await reset(resetData)).data).toEqual({ ok: true });
    api = localAccount(file);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ hands: [], ranges: [], solves: [], links: [] });
    expect((await request('/auth/session')).data.user.id).toBe('local-pro');
    expect((await request('/billing/status')).data).toMatchObject({ plan: 'pro', saved: 0 });
    expect((await request('/sessions?list=1')).data.sessions).toEqual([]);
    expect((await request('/training')).data).toMatchObject({ history: [], bank: [] });
    expect((await request('/ranges', 'POST', { name: 'New', keys: ['AA'] })).status).toBe(200);
  });
});

describe('Local Pro bankroll', () => {
  const ledger = {
    key: 'a'.repeat(64), label: 'Saturday cash', sessionId: 'session-0', unit: '$', hero: 'Reed',
    start: '2026-12-19T19:30:00.000Z', end: '2026-12-19T21:00:00.000Z', minutes: 90,
    buyIn: 5000, buyOut: 6200, stack: 0, net: 1200, opponents: [{ name: 'Taylor', net: -1200 }],
  };
  const read = async (query = '') => (await request('/bankroll' + query)).data;
  const save = (record, version = null) => request('/bankroll', 'POST', { record, version });
  const remove = version => request('/bankroll', 'DELETE', { key: ledger.key, version });

  it('persists a snapshot, accepts a cash-out and prevents overwriting it with an earlier export', async () => {
    const active = { ...ledger, stack: 6200, buyOut: 0, end: null, minutes: null };
    expect((await save(active)).data).toEqual({ saved: true });
    api = localAccount(file);
    const initial = await read('?key=' + ledger.key);
    expect(initial).toMatchObject({ plan: 'pro', records: [active], nextCursor: null });
    const [first] = initial.records;
    expect((await save(ledger, first.updatedAt)).status).toBe(200);
    const [complete] = (await read('?session=session-0')).records;
    expect(complete).toMatchObject({ ...ledger, createdAt: first.createdAt });
    expect(Date.parse(complete.updatedAt)).toBeGreaterThan(Date.parse(first.updatedAt));
    expect((await save(active, complete.updatedAt)).status).toBe(409);
    expect((await save({ ...ledger, end: '2026-12-19T20:30:00.000Z', minutes: 60 }, complete.updatedAt)).status).toBe(409);
    api = localAccount(file);
    expect((await read()).records).toEqual([complete]);
  });

  it('rejects duplicate session links and stale edits and deletes without affecting saved hands', async () => {
    const hands = (await request('/billing/status')).data.saved;
    expect((await save(ledger)).status).toBe(200);
    const [first] = (await read()).records;
    // The same save again, for example because its answer was lost.
    expect((await save(ledger)).status).toBe(200);
    expect((await read()).records).toEqual([first]);
    expect((await save({ ...ledger, net: 1100, buyOut: 6100 })).status).toBe(409);
    expect((await save({ ...ledger, key: 'b'.repeat(64) })).status).toBe(409);
    const edit = { ...ledger, label: 'Renamed' };
    expect((await save(edit, first.updatedAt)).status).toBe(200);
    expect((await save(ledger, first.updatedAt)).status).toBe(409);
    expect((await remove(first.updatedAt)).status).toBe(409);
    const [latest] = (await read()).records;
    expect(latest).toMatchObject(edit);
    expect((await remove(latest.updatedAt)).data).toEqual({ deleted: true });
    api = localAccount(file);
    expect(await read()).toEqual({ plan: 'pro', records: [], nextCursor: null });
    expect((await request('/billing/status')).data.saved).toBe(hands);
  });

  it('paginates by ledger key and rejects malformed or combined lookup filters', async () => {
    const ledgers = Array.from({ length: 25 }, (_, i) => ({
      ...ledger, key: i.toString(16).padStart(64, '0'), sessionId: null,
      updatedAt: ledger.end, createdAt: ledger.end,
    }));
    writeFileSync(file, JSON.stringify({ ledgers: [...ledgers].reverse() }));
    api = localAccount(file);
    const first = await read();
    expect(first.nextCursor).toBe(ledgers[23].key);
    const last = await read('?cursor=' + first.nextCursor);
    expect(first.records.concat(last.records)).toEqual(ledgers);
    expect(last.nextCursor).toBeNull();
    for (const query of ['?key=bad', '?cursor=bad', '?session=', '?session=session-0&key=' + ledger.key]) {
      expect((await request('/bankroll' + query)).status).toBe(400);
    }
  });

  it('rejects unbalanced, oversized, private and signed-out ledger requests', async () => {
    for (const invalid of [{ net: 1 }, { minutes: 1000 }, { playerId: 'raw-id' }, { opponents: [{ name: 'Lee', net: 1, id: 'raw' }] }]) {
      expect((await save({ ...ledger, ...invalid })).status).toBe(400);
    }
    expect((await save({ ...ledger, label: 'x'.repeat(128 * 1024) })).status).toBe(413);
    expect((await read()).records).toEqual([]);
    const form = new URLSearchParams((await request('/auth/csrf')).data);
    expect((await request('/auth/signout', 'POST', form)).status).toBe(200);
    expect((await request('/bankroll')).status).toBe(401);
    expect((await save(ledger)).status).toBe(401);
    expect((await remove(ledger.end)).status).toBe(401);
  });
});

describe('Local Pro player directory', () => {
  it('returns the selected seat or an explicit absence in library previews without exposing rosters', async () => {
    const cases = [
      [{ hero: 0 }, { hero: 0 }],
      [{ hero: 1, heroAbsent: false }, { hero: 1, heroAbsent: false }],
      [{ hero: null }, { hero: null }],
      [{ heroAbsent: true }, { hero: null, heroAbsent: true }],
      [{ roster: [1, 0] }, { hero: null }],
      [{}, {}],
    ];
    const hands = cases.map(([replay], i) => ({ id: String(i), isReplay: true, replay: { ...replay, actions: [] },
      createdAt: '2025-12-20T10:00:00.000Z' }));
    writeFileSync(file, JSON.stringify({ hands }));
    api = localAccount(file);
    const { searches } = (await request('/searches')).data;
    for (const { id, replay } of searches) {
      expect(replay).toEqual({ slim: true, actionCount: 0, setup: { seats: [] }, board: [], ...cases[Number(id)][1] });
    }
    expect(searches).toHaveLength(cases.length);
  });

  it('leaves imports without a known owner out of the stats', async () => {
    const stats = { v: 2, hero: 1, net: 400 };
    const replays = [{ hero: null, stats }, { hero: null, stats: { ...stats, v: 3 } }, { hero: 1, stats }, { stats }];
    const hands = replays.map((replay, i) => ({ id: String(i), isReplay: true, replay: { ...replay, actions: [] },
      createdAt: '2025-12-20T10:00:00.000Z' }));
    writeFileSync(file, JSON.stringify({ hands }));
    api = localAccount(file);
    const rows = (await request('/stats/hands')).data.hands.sort((a, b) => a.id - b.id);
    expect(rows.map(row => [row.stats?.net ?? null, 'replay' in row])).toEqual([[null, false], [null, false], [400, true], [400, true]]);
  });

  it('corrects a replay of an older importer and keeps its star and flags', async () => {
    writeFileSync(file, JSON.stringify({ hands: [] }));
    api = localAccount(file);
    const save = replay => request('/searches/import', 'POST', { preserveExisting: true,
      items: [{ handId: 'deal', isReplay: true, players: [], board: [], odds: {}, replay: { hero: 0, board: [], ...replay } }] });
    const seats = stack => [{ name: 'Ann', stack }, { name: 'Bob', stack }];
    const { stored: [{ id }] } = (await save({ setup: { bb: 1, seats: seats(100) }, actions: [{ seat: 1, type: 'raise' }, { seat: 0, type: 'fold' }] })).data;
    await request('/searches/' + id, 'PATCH', { favorite: true });
    await request('/stats/review', 'PATCH', { id, hero: 0, flagged: true });
    const next = { setup: { bb: 100, seats: seats(10000) }, actions: [{ seat: 0, type: 'fold' }], importVersion: 1 };
    await save({ ...next, hero: 1 });
    expect((await request('/searches/' + id)).data.search.replay.setup.bb).toBe(1);
    await save(next);
    expect((await request('/searches/' + id)).data.search).toMatchObject({ favorite: true, replay: { ...next, reviewFlags: { 0: true } } });
  });

  it('gives a replay that was saved without a seat the seat of a later import', async () => {
    writeFileSync(file, JSON.stringify({ hands: [] }));
    api = localAccount(file);
    const cards = [{ v: 'A', s: 's' }, { v: 'K', s: 's' }];
    const save = (hero, cards) => request('/searches/import', 'POST', { preserveExisting: true, items: [{ handId: 'deal', isReplay: true, players: [], board: [], odds: {},
      replay: { hero, stats: hero === null ? null : { ...complete, hero }, board: [], actions: [{ seat: 0, type: 'fold' }], importVersion: 1,
        setup: { bb: 100, seats: [{ name: 'Ann', stack: 100, cards }, { name: 'Bob', stack: 100 }] } } }] });
    const { stored: [{ id }] } = (await save(null, null)).data;
    await save(0, cards);
    expect((await request('/searches/' + id)).data.search.replay).toMatchObject({ hero: 0, heroAbsent: false, stats: { hero: 0 }, setup: { seats: [{ cards }, {}] } });
  });

  it('uses private display names in previews and keeps inactive seats out of merge conflicts', async () => {
    writeFileSync(file, JSON.stringify({ hands: [] }));
    api = localAccount(file);
    const refs = ['a', 'b', 'c'].map(ch => ch.repeat(64));
    const players = refs.map((ref, i) => ({ ref, aliases: ['P' + i] }));
    const post = body => request('/players', 'POST', body);
    const { profiles } = (await post({ op: 'identify', players })).data;
    const seats = [{ name: 'P0' }, { name: 'P1' }, { name: 'P2', sittingOut: true }];
    const replay = { setup: { seats }, actions: [], refs, observationKey: 'd'.repeat(64) };
    const { search } = (await saveReplay(replay)).data;
    const profileId = profiles[0].id;
    const merge = i => post({ op: 'merge', profileId, sourceId: profiles[i].id });
    expect((await merge(1)).status).toBe(409);
    expect((await merge(2)).status).toBe(200);
    await post({ op: 'rename', profileId, name: 'James' });
    api = localAccount(file);
    const preview = (await request('/searches')).data.searches.find(r => r.id === search.id);
    expect(preview.replay.setup.seats[0].name).toBe('James');
    expect(preview.replay.setup.seats[2].sittingOut).toBe(true);
    const stats = (await request('/stats/hands')).data.hands[0];
    expect(stats.observationKey).toBe(replay.observationKey);
    const exported = (await request('/export')).data.hands.find(r => r.id === search.id);
    expect(exported.replay.refs).toBeUndefined();
    expect(exported.replay.observationKey).toBeUndefined();
  });

  it('preserves replays and own results across individual and bulk opponent resets', async () => {
    writeFileSync(file, JSON.stringify({ hands:[] }));
    api = localAccount(file);
    const refs = ['a','b','c'].map(c => c.repeat(64));
    const players = refs.map((ref,i) => ({ ref, aliases:['P' + i],isSelf:i === 0 }));
    const edit = body => request('/players','POST',body);
    const { profiles } = (await edit({op:'identify',players})).data;
    const setup = { seats:players.map(p => ({ name:p.aliases[0] })) };
    const counts = [1,0,0,0,0,0,0], stats = { ...complete, net:15, opp:{ P1:counts, P2:counts } };
    const replay = { setup, refs, actions:[], hero:0, stats };
    const { search } = (await saveReplay(replay)).data;
    const saved = async () => (await request('/searches/' + search.id)).data.search.replay;
    const hand = { handKey:'d'.repeat(64), sessionId:'s1', playedAt:null, format:'short-handed',
      seats:refs.map(ref => ({ ref,stats:[1,2] })) };
    const save = h => request('/observations','POST',{hands:[h]});
    await save(hand);
    await save({...hand,sessionId:'s2'});
    expect((await request('/observations?sessionId=s2')).data.hands).toEqual([hand]);
    const profileId = profiles[1].id;
    expect((await edit({op:'resetStats',profileId})).data.profiles).toEqual(profiles);
    expect((await request('/observations')).data.hands[0].seats).toEqual([hand.seats[0],{ref:null,stats:[]},hand.seats[2]]);
    expect(await saved()).toMatchObject({ hiddenOpponents:[1],stats:{...stats,opp:{P2:counts}} });
    expect((await saved()).stats.opp).not.toHaveProperty('P1');
    expect((await edit({op:'deleteOpponent',profileId})).data.profiles).toEqual([profiles[0],profiles[2]]);
    expect((await edit({op:'resetAll'})).status).toBe(400);
    expect((await edit({op:'resetAll',confirmation:'RESET'})).data.profiles).toEqual([profiles[0]]);
    api = localAccount(file);
    expect((await request('/observations')).data.hands).toEqual([]);
    expect((await saved()).stats).toEqual({...stats,opp:{}});
    expect((await request('/billing/status')).data.saved).toBe(1);
  });

  it('reconciles overlapping table observations without creating personal history', async () => {
    const refs = ['a', 'b'].map(ch => ch.repeat(64));
    const players = refs.map((ref, i) => ({ ref, aliases: ['P' + i] }));
    const used = (await request('/billing/status')).data.saved;
    await request('/players', 'POST', { op: 'identify', players });
    const hand = { handKey: 'c'.repeat(64), sessionId: 's1', playedAt: null,
      format: 'heads-up', seats: refs.map(ref => ({ ref, stats: [1, 2] })) };
    const save = h => request('/observations', 'POST', { hands: [h] });
    expect((await save(hand)).data.added).toBe(1);
    const playedAt = '2024-02-20T15:05:00.000Z';
    expect((await save({ ...hand, playedAt })).data.duplicates).toBe(1);
    expect((await request('/observations?sessionId=s1')).data.hands).toEqual([{ ...hand, playedAt }]);
    const id = 'table-' + hand.handKey;
    for (let i = 0; i < 2; i++) expect((await save({...hand,sessionId:id})).data.duplicates).toBe(1);
    const index = async () => (await request('/sessions?list=1')).data.sessions.filter(s => s.id === id);
    expect(await index()).toEqual([expect.objectContaining({hands:0,observations:1})]);
    expect((await request('/sessions','POST',{op:'delete',id,confirm:'DELETE'})).status).toBe(200);
    expect(await index()).toEqual([]);
    expect((await request('/observations?sessionId=s1')).data.hands).toEqual([{ ...hand, playedAt }]);
    expect((await request('/billing/status')).data.saved).toBe(used);
  });
});

describe('Local Pro saved reports', () => {
  const edit = body => request('/sessions', 'POST', body);
  const index = async () => (await request('/sessions?list=1')).data.sessions;
  const review = async () => (await request('/stats/review?session=session-0')).data.hands;
  const makeBatch = async () => {
    const rows = await review();
    const items = buildReportItems(screenSession(rows).hands, null, false);
    expect(items.length).toBeGreaterThan(2);
    const session = { ...rows[0].replay.session, importedAt: new Date().toISOString() };
    return { op: 'save', session, items, expected: items.length, offset: 0, final: true };
  };

  it('saves real screening and grading inputs independently of replays and reloads after archiving', async () => {
    const batch = await makeBatch();
    const { id } = batch.session;
    expect((await edit({ op: 'archive', id })).status).toBe(409);
    expect(await edit(batch)).toMatchObject({ status: 200, data: { complete: true, hands: batch.expected } });
    expect((await edit({ op: 'rename', id, label: 'Long Friday' })).status).toBe(200);
    const items = batch.items.map(item => ({ ...item, name: 'Hand #' + item.handId }));
    expect((await edit({ ...batch, items })).data.label).toBe('Long Friday');
    expect((await review()).every(h => h.name === 'Hand #' + h.handId)).toBe(true);
    const old = (await review()).find(r => !r.favorite);
    expect((await edit({ op: 'archive', id, keepFavorites: true })).status).toBe(200);
    expect((await review()).every(h => h.favorite)).toBe(true);
    expect((await request('/stats/review?session=' + id + '&cursor=' + old.id)).status).toBe(409);
    expect((await edit({ op: 'archive', id, keepFavorites: false })).status).toBe(200);
    api = localAccount(file);
    expect(await review()).toHaveLength(0);
    expect((await index()).find(r => r.id === id)).toMatchObject({ hands: batch.expected, replays: 0, label: 'Long Friday' });
    const data = (await request('/sessions?session=' + id)).data.items;
    expect(data).toHaveLength(batch.expected);
    expect(data.every(i => !i.replayId)).toBe(true);
    expect((await request('/export?reports=1')).data.items).toEqual(data);
    expect((await edit({ op: 'delete', id })).status).toBe(400);
    expect((await edit({ op: 'delete', id, confirm: 'DELETE' })).status).toBe(200);
    expect((await index()).some(r => r.id === id)).toBe(false);
  });

  it('archives deals played without the user and keeps an own hand its report lacks', async () => {
    const batch = await makeBatch();
    await edit(batch);
    const { replay } = (await review())[0];
    const items = [['missed', null], ['own', 0]].map(([handId, hero]) =>
      ({ handId, players: [], board: [], odds: {}, isReplay: true, replay: { ...replay, hero } }));
    await request('/searches/import', 'POST', { items, preserveExisting: true });
    const result = await edit({ op: 'archive', id: batch.session.id, keepFavorites: false });
    expect(result).toMatchObject({ status: 200, data: { success: true, kept: 1 } });
    expect((await review()).map(h => h.handId)).toEqual(['own']);
  });

  it('joins player statistics saved earlier to the report of the same deals', async () => {
    const batch = await makeBatch();
    batch.items[0].observationKey = 'e'.repeat(64);
    const ref = '1'.repeat(64), other = '2'.repeat(64);
    await request('/players', 'POST', { op: 'identify', players: [ref, other].map(ref => ({ ref, aliases: [ref[0]] })) });
    const seats = [ref, other].map(ref => ({ ref, stats: [1] }));
    await request('/observations', 'POST', { hands: [{ handKey: 'e'.repeat(64), sessionId: 'table', playedAt: null, format: 'heads-up', seats }] });
    expect((await index()).some(s => s.id === 'table')).toBe(true);
    expect((await edit(batch)).status).toBe(200);
    expect((await index()).some(s => s.id === 'table')).toBe(false);
    expect((await index()).find(s => s.id === batch.session.id)).toMatchObject({ hands: batch.expected, observations: 1 });
  });

  it.each(['resetStats','deleteOpponent'])('archiving preserves saved observations and respects %s after partial sync', async op => {
    const refs = ['a','b','c','d'].map(ch => ch.repeat(64));
    const players = refs.map((ref,i) => ({ref,aliases:['P'+i],isSelf:i===1}));
    const date = '2025-10-01T12:00:00.000Z', id = 'session-0';
    const hands = [0,2,3].map(i => {
      const replay = structuredClone(exampleReplay);
      replay.setup.seats[0].name = 'P'+i;
      replay.setup.seats[1].name = 'P1';
      replay.session = {id,label:'Friday',playedAt:date};
      replay.refs = [refs[i],refs[1]];
      replay.observationKey = String(i).repeat(64);
      return {id:'r'+i,handId:'hand-'+i,name:'Hand #'+i,createdAt:date,playedAt:date,isReplay:true,replay};
    });
    writeFileSync(file,JSON.stringify({hands}));
    api = localAccount(file);
    const before = await request('/players','POST',{op:'identify',players});
    const batch = await makeBatch();
    expect((await edit(batch)).status).toBe(200);
    const saved = hands.slice(0,2).map(row => observationFor(row,id));
    expect((await request('/observations','POST',{hands:saved})).data.added).toBe(2);
    const { profiles } = (await request('/players','POST',{op,profileId:before.data.profiles[2].id})).data;
    const names = async () => opponentProfiles(await review(),{
      directory:profiles,archive:(await request('/observations')).data.hands,
    }).map(p => p.name);
    expect(await names()).toEqual(['P0','P3']);
    expect((await edit({op:'archive',id,keepFavorites:false})).status).toBe(200);
    api = localAccount(file);
    expect(await names()).toEqual(['P0']);
    expect(await index()).toMatchObject([{ hands:3,observations:2,replays:0 }]);
  });

  it('keeps the current report intact until all batches succeed and cancels stale uploads on delete', async () => {
    const batch = await makeBatch();
    expect((await edit(batch)).status).toBe(200);
    const [one] = batch.items;
    const baseline = (await request('/sessions')).data;
    const attempt = { ...batch, expected: 2, uploadId: 'extend' };
    const first = { ...attempt, final: false, items: [{ ...one, handId: 'extra' }] };
    expect((await edit(first)).data.complete).toBe(false);
    expect((await request('/sessions')).data).toEqual(baseline);
    api = localAccount(file);
    const final = { ...attempt, offset: 1, items: [one] };
    const wrong = { ...one, stats: { ...one.stats, hero: one.stats.hero ? 0 : 1 } };
    expect((await edit({ ...final, items: [wrong] })).status).toBe(409);
    expect((await request('/sessions')).data).toEqual(baseline);
    const separate = { ...batch, items: [{ ...one, handId: 'separate' }], expected: 1 };
    expect((await edit(separate)).data.hands).toBe(batch.expected + 1);
    expect((await request('/sessions')).data.items.some(h => h.handId === 'extra')).toBe(false);
    const result = await edit(final);
    expect(result.data).toMatchObject({ complete: true, hands: batch.expected + 2 });
    expect((await edit(final)).data).toEqual(result.data);
    const again = { ...first, uploadId: 'again' };
    await edit(again);
    await edit({ op: 'delete', id: batch.session.id, confirm: 'DELETE' });
    expect((await edit({ ...final, uploadId: again.uploadId })).status).toBe(409);
    expect((await request('/sessions')).data.items).toHaveLength(0);
  });

  it('accepts the owner of an old import that only carries a guessed seat', async () => {
    const batch = await makeBatch();
    const hands = (await review()).map(({ replay, ...row }) => ({ ...row, isReplay: true,
      replay: { ...replay, hero: null, stats: { v: 2, hero: replay.hero ? 0 : 1 } } }));
    writeFileSync(file, JSON.stringify({ hands }));
    api = localAccount(file);
    expect(await edit(batch)).toMatchObject({ status: 200, data: { complete: true, hands: batch.expected } });
  });

  it('keeps saved cards and grades when another copy of the log has none or different ones', async () => {
    const batch = await makeBatch();
    const saved = batch.items.find(i => i.insight[1]);
    const copy = cards => ({ ...batch, expected: 1, items: [{ ...saved, insight: [1, cards, 0, [1,0,0,0], [0,0,0,0], [], [], 1, 0, 0] }] });
    const stored = async () => (await request('/sessions?session=session-0')).data.items.find(i => i.handId === saved.handId).insight;
    await edit(batch);
    expect((await edit(copy(null))).status).toBe(200);
    expect(await stored()).toEqual(saved.insight);
    expect((await edit(copy(saved.insight[1] === '32o' ? '42o' : '32o'))).status).toBe(409);
    expect(await stored()).toEqual(saved.insight);
  });

  it('resumes incomplete reports without duplicating results and rejects alternate seats', async () => {
    const batch = await makeBatch();
    const [one, ...rest] = batch.items;
    batch.uploadId = 'multi';
    const initial = { ...batch, items: [one], final: false };
    expect((await edit(initial)).data).toMatchObject({ complete: false, hands: 1 });
    expect((await edit(initial)).data).toMatchObject({ complete: false, hands: 1 });
    api = localAccount(file);
    expect((await request('/sessions')).data.items).toHaveLength(0);
    expect((await index()).find(s => s.id === batch.session.id).legacy).toBe(true);
    expect((await edit({ ...batch, offset: 2, items: rest.slice(1) })).status).toBe(409);
    expect((await edit({ ...batch, offset: 1, items: rest })).data).toMatchObject({ complete: true, hands: batch.expected });
    expect((await edit({ ...batch, uploadId: undefined, expected: 1, items: [{ ...one, stats: { ...one.stats, hero: one.stats.hero ? 0 : 1 } }] })).status).toBe(409);
    expect((await edit({ op: 'check', handIds: [one.handId, 'not-saved'] })).data).toEqual({
      existing: [one.handId], stored: [{ handId: one.handId, id: expect.any(String), hero: one.stats.hero, label: 'Friday night', importVersion: 0 }],
      sessions: [{ id: batch.session.id, label: batch.session.label, legacy: false, handIds: [one.handId] }],
    });
    expect((await request('/sessions')).data.items).toHaveLength(batch.expected);
  });
});
