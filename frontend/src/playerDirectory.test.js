import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { exampleReplay } from './playgroundExample.js';
import {
  assignments, directoryRequest, groupPlayers, loadObservations, markHands, prepareDirectory, privateKey,
  resetImportedOpponents, suggestion,
} from './playerDirectory.js';

const signal = new AbortController().signal;
const answer = (body, status = 200) => vi.stubGlobal('fetch', vi.fn(async () =>
  ({ ok: status < 400, status, json: async () => body })));
const seat = (id, name = id, fields) => ({ id, name, stack: 100, ...fields });
const deal = (number, ...players) => ({ id: 'h' + number, number, gameType: 'th', players });

beforeEach(() => { vi.stubGlobal('crypto', webcrypto); answer({ profiles: [] }); });
afterEach(() => vi.unstubAllGlobals());

it('lists only players who were dealt into a hold’em hand, with their latest 20 names', async () => {
  const names = Array.from({ length: 25 }, (_, i) => deal(i, seat('ann', 'Ann ' + i), seat('bob')));
  const rawHands = [...names, deal(30, seat('ann', 'Ann 24'), seat('bob'), seat('away', 'Away', { stack: 0 })),
    { ...deal(31, seat('ann'), seat('omaha')), gameType: 'omaha' }];
  const { people, sameHand } = await prepareDirectory({ rawHands }, null, 'me', signal);
  expect([...people.keys()]).toEqual(['ann', 'bob']);
  expect(people.get('ann').aliases).toEqual(names.slice(5).map((_, i) => 'Ann ' + (i + 5)));
  expect(sameHand).toHaveLength(1);
  expect(new Set(sameHand[0])).toEqual(new Set([people.get('ann').ref, people.get('bob').ref]));
});

it('knows that two players sat together although they shared nothing but an Omaha hand', async () => {
  const omaha = { ...deal(1, seat('ann'), seat('cid')), gameType: 'omaha' };
  const log = { rawHands: [omaha, deal(2, seat('ann'), seat('bob')), deal(3, seat('bob'), seat('cid'))] };
  const { people, sameHand } = await prepareDirectory(log, null, 'me', signal);
  expect([...people.keys()]).toEqual(['ann', 'bob', 'cid']);
  expect(sameHand).toHaveLength(3);
  expect(people.get('ann').conflicts.has(people.get('cid').ref)).toBe(true);
});

it('goes on without the saved profiles and says so, but stops when the import is cancelled', async () => {
  const log = { rawHands: [deal(1, seat('ann'), seat('bob'))] };
  for (const [body, status] of [[{ error: 'Down' }, 503], [{}, 200]]) {
    answer(body, status);
    const directory = await prepareDirectory(log, null, 'me', signal);
    expect(directory).toMatchObject({ unavailable: true, profiles: [] });
    expect(directory.people.size).toBe(2);
    await expect(directoryRequest(null, signal)).rejects.toThrow(body.error || 'Could not load player profiles.');
  }
  const stop = new AbortController();
  answer({ profiles: [] });
  const cancelled = prepareDirectory(log, null, 'me', stop.signal);
  stop.abort();
  await expect(cancelled).rejects.toThrow();
});

it('adds up the hands of one person with two IDs and never suggests a match by a guest name', async () => {
  const log = { rawHands: [deal(1, seat('a', 'guest1'), seat('b')), deal(2, seat('c'), seat('b'))] };
  answer({ profiles: [{ id: 'p', name: 'Guest 1', refs: [{ ref: 'f'.repeat(64), aliases: ['guest1'] }] }] });
  const directory = await prepareDirectory(log, null, 'me', signal);
  expect(directory.people.get('a').maybe).toBeNull();
  expect(suggestion({ aliases: ['Bo'], conflicts: new Set() }, [{ name: 'Bo', refs: [] }])).toBeNull();
  const members = assignments(directory, { [directory.people.get('c').ref]: { peer: 'a' } });
  const rows = groupPlayers([{ id: 'a', count: 3 }, { id: 'b', count: 9 }, { id: 'c', count: 4 }], members);
  expect(rows.map(({ ids, count }) => ({ ids, count }))).toEqual([{ ids: ['a', 'c'], count: 7 }, { ids: ['b'], count: 9 }]);
});

it('gives a deal the same key in every import and different deals different keys', async () => {
  const row = (fields, replay) => ({ number: 1, ...fields, replay: { ...structuredClone(exampleReplay), playedAt: '2026-04-15T08:00:00.000Z', ...replay } });
  const keys = async rows => { await markHands(rows, 'me', signal); return rows.map(r => r.replay.observationKey); };
  // A hand without an ID of its own is told apart by everything in it.
  const plain = [row(), row(), row({ number: 2 }), row({}, { playedAt: null }), row({}, { board: [] }), row({}, { actions: [] })];
  const [first, again, ...others] = await keys(plain);
  expect(again).toBe(first);
  expect(new Set([first, ...others]).size).toBe(5);
  expect(plain[0].handId).toBe('pn:' + first);
  // With an ID nothing else matters, for example a new number in another export.
  const [own, renumbered, foreign] = await keys([row({ handId: 'x' }), row({ handId: 'x', number: 7 }), row({ handId: 'y' })]);
  expect(renumbered).toBe(own);
  expect(foreign).not.toBe(own);
  expect(own).toBe(await privateKey('me', 'hand', 'x'));
});

it('hides a reset opponent in addition to earlier ones, and all of them after a full reset', () => {
  const refs = ['a', 'b', 'c'].map(c => c.repeat(64));
  const replay = { refs, hiddenOpponents: [2], setup: { seats: [{}, {}, {}] } };
  const people = refs.map((ref, i) => ({ ref, isSelf: i === 0 }));
  const current = { scan: { rows: [{ replay }], people, sameHand: [refs] } };
  const one = resetImportedOpponents(current, new Set([refs[1]])).scan;
  expect(one.rows[0].replay.hiddenOpponents).toEqual([2, 1]);
  expect(one.people.map(p => p.ref)).toEqual([refs[0], refs[2]]);
  const all = resetImportedOpponents(current, null).scan;
  expect(new Set(all.rows[0].replay.hiddenOpponents)).toEqual(new Set([0, 1, 2]));
  expect(all.people.map(p => p.ref)).toEqual([refs[0]]);
  expect(all.sameHand).toEqual([[refs[0]]]);
});

it('counts a shared table hand for the session that asked for it', async () => {
  answer({ hands: [{ handKey: 'k', sessionId: 'first' }], nextCursor: null });
  expect(await loadObservations(signal, 'second')).toEqual([{ handKey: 'k', sessionId: 'second' }]);
  expect(await loadObservations(signal)).toEqual([{ handKey: 'k', sessionId: 'first' }]);
});
