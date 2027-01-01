import { afterEach, describe, expect, it, vi } from 'vitest';
import { reviewPlayers, screenSession } from './reviewSession.js';
import { inCurrency, screenFile, screenRows } from './sessionScreen.js';

function hand(number, first = 'a', second = 'b', ante = 0) {
  return {
    id: 'site-' + number, number, gameType: 'th',
    dealerSeat: 0, smallBlind: 1, bigBlind: 2, ante,
    players: [
      { id: first, seat: 0, name: 'Sam', hand: ['As', 'Ah'], stack: 100 },
      { id: second, seat: 1, name: 'Sam', stack: 100 },
    ],
    events: [
      { payload: { type: 11, seat: 0 } },
      { payload: { type: 10, seat: 1, value: 2 + 2 * ante } },
    ],
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('local session screening', () => {
  it('ranks the entire 2,000-hand file together, with no account or network dependency', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const rawHands = Array.from({ length: 2000 }, (_, i) => hand(i + 1));
    rawHands[0] = hand(1, 'a', 'b', 5);
    rawHands[1999] = hand(2000, 'a', 'b', 20);
    const onProgress = vi.fn();
    const { rows, report, total, skipped } = await screenFile({ rawHands }, 'a', { onProgress });
    expect(total).toBe(2000);
    expect(skipped).toBe(0);
    expect(rows).toHaveLength(2000);
    expect(report.hands).toHaveLength(2000);
    expect(report.ranked).toHaveLength(2000);
    expect(report.ranked.slice(0, 2).map(h => h.number)).toEqual([2000, 1]);
    expect(report.ranked[0]).toMatchObject({ id: 'local-1999', handId: 'site-2000', name: 'Hand #2000' });
    expect(onProgress.mock.calls.length).toBeGreaterThan(1);
    expect(onProgress).toHaveBeenLastCalledWith(2000, 2000);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('distinguishes missing players, sit-outs, unreadable hands and unscreenable replays', async () => {
    const sittingOut = hand(3, 'b', 'c');
    sittingOut.players.push({ id: 'a', name: 'Sam', seat: 2, stack: 100, sittingOut: true });
    const singlePlayer = hand(12);
    singlePlayer.players[0].sittingOut = true;
    const invalid = hand(4);
    invalid.events[1].payload.value = 70;
    const badCards = hand(5);
    badCards.players[0].hand = ['As', 'As'];
    const rawHands = [
      hand(1), hand(2, 'b', 'c'), sittingOut, invalid, badCards,
      { ...hand(6), events: [null] }, { ...hand(7), gameType: 'plo' }, null,
      { ...hand(8), players: [] }, { ...hand(1), id: null, cents: false }, { ...hand(9), currency: '€' }, singlePlayer,
    ];
    const { rows, report, total, skipped, other } = await screenFile({ rawHands, exportHeroId: 'b' }, 'a');
    expect([total, skipped, other, report.absent, report.skipped]).toEqual([11, 4, 1, 2, 1]);
    expect(rows[1].replay.setup.seats[2]).toMatchObject({ sittingOut: true });
    expect(rows).toHaveLength(5);
    expect(report.hands.map(h => h.unit)).toEqual(['$', 'chips', '€']);
    expect(report.hands.map(h => h.id)).toEqual(['local-0', 'local-9', 'local-10']);
    expect(rows[3]).toMatchObject({ number: 1, handId: null });
  });

  it('keeps JSON bomb pots, Omaha ones too, out of the hands and adds up only their chips', async () => {
    // 'a' posts first and later calls all-in for less than the bet
    const bomb = over => ({
      ...hand(2), bombPot: true, ...over,
      players: [['a', 30], ['b', 200], ['c', 200]].map(([id, stack], seat) => ({ id, seat, name: id, stack })),
      events: [
        { type: 1, seat: 0, value: 10 }, { type: 7, seat: 1, value: 10 }, { type: 7, seat: 2, value: 10 },
        { type: 9, turn: 1, run: 1, cards: ['2c', '7d', '9h'] },
        { type: 8, seat: 1, value: 50 }, { type: 7, seat: 2, value: 50 }, { type: 7, seat: 0, value: 20 },
        { type: 9, turn: 2, run: 1, cards: ['3s'] }, { type: 9, turn: 3, run: 1, cards: ['4d'] },
        { type: 10, seat: 0, value: 90 }, { type: 10, seat: 1, value: 60 },
      ].map(payload => ({ payload })),
    });
    for (const gameType of ['th', 'omaha']) {
      const rawHands = [hand(1), bomb({ gameType }), hand(3)];
      const { rows, report, extras, total, skipped } = await screenFile({ rawHands }, 'a');
      expect([rows.length, report.hands.length, total, skipped]).toEqual([2, 2, 3, 0]);
      expect(extras).toMatchObject([{ handId: 'site-2', insight: null, stats: { hero: 0, net: 60, pot: 150, vpip: false } }]);
      expect((await screenFile({ rawHands, exportHeroId: 'c' }, '__all__')).extras[0].stats.net).toBe(-60);
      // Table history drops these deals, whoever was seated.
      for (const player of ['a', 'c', '__all__']) expect((await screenFile({ rawHands }, player)).sides).toEqual(['site-2']);
      const away = await screenFile({ rawHands, exportHeroId: 'z' }, '__all__');
      expect([away.extras.length, away.skipped, away.report.absent]).toEqual([0, 0, 3]);
      expect(await screenFile({ rawHands, exportHeroId: null }, '__all__')).toMatchObject({ extras: [], other: 1, skipped: 0 });
    }
  });

  it('puts a currency on a screened log exactly as if its hands had named it', async () => {
    const bomb = { ...hand(3), bombPot: true, events: [{ type: 1, seat: 0, value: 20 }, { type: 7, seat: 1, value: 20 },
      { type: 10, seat: 0, value: 40 }].map(payload => ({ payload })) };
    const chips = { ...hand(4), cents: false };
    const members = new Map(['a', 'b'].map(id => [id, { name: id, ref: id, group: id }]));
    const read = (rawHands, currency) => screenFile({ rawHands: rawHands.map(h => ({ ...h, currency })) }, 'a', { identity: { members } });
    const log = await read([hand(1), hand(2, 'b', 'a', 5), bomb]);
    const euros = inCurrency(log, '€');
    expect(euros).toEqual(await read([hand(1), hand(2, 'b', 'a', 5), bomb], '€'));
    expect(log.report.hands[0].unit).toBe('$');
    expect(inCurrency(euros, '€')).toEqual(euros);
    // Whole chips stay chips. A ledger or a text history has its own unit.
    const mixed = inCurrency(await read([hand(1), chips]), '€');
    expect(mixed.report.hands.map(h => [h.unit, h.summary.stakes])).toEqual([['€', '€0.01/€0.02'], ['chips', '1/2']]);
    for (const scan of [await read([chips]), { ...log, ledger: { unit: '$' } }, { ...log, textHistory: true }]) {
      expect(inCurrency(scan, '€')).toBe(scan);
    }
    expect(inCurrency(log)).toBe(log);
  });

  it('adds up a JSON hand dealt on two boards without replaying it as run twice', async () => {
    const double = { ...hand(2), doubleBoard: true, bombPot: false, events: [
      { type: 3, seat: 0, value: 1 }, { type: 2, seat: 1, value: 2 }, { type: 7, seat: 0, value: 2 }, { type: 0, seat: 1 },
      { type: 9, turn: 1, run: 1, cards: ['2c', '7d', '9h'] }, { type: 9, turn: 1, run: 2, cards: ['Ks', 'Qs', 'Js'] },
      { type: 8, seat: 1, value: 10 }, { type: 7, seat: 0, value: 10 }, { type: 10, seat: 0, value: 12 }, { type: 10, seat: 1, value: 12 },
    ].map(payload => ({ payload })) };
    const { rows, extras, skipped } = await screenFile({ rawHands: [hand(1), double] }, 'a');
    expect([rows.length, extras.length, skipped]).toEqual([1, 1, 0]);
    expect(extras[0]).toMatchObject({ handId: 'site-2', insight: null, stats: { net: 0, pot: 24, vpip: false } });
  });

  it('accepts a bomb pot whose payouts are short by exactly the stated rake', async () => {
    const raked = rake => ({ ...hand(2), bombPot: true, events: [
      { type: 1, seat: 0, value: 20 }, { type: 7, seat: 1, value: 20 }, { type: 9, turn: 1, run: 1, cards: ['2c', '7d', '9h'] },
      { type: 0, seat: 1 }, { type: 0, seat: 0 }, { type: 10, seat: 0, value: 38 }, { type: 19, value: rake },
    ].map(payload => ({ payload })) });
    const results = [];
    for (const rake of [2, 1]) {
      const { extras, other } = await screenFile({ rawHands: [hand(1), raked(rake)] }, 'a');
      results.push([extras.map(row => row.stats.net), other]);
    }
    expect(results).toEqual([[[18], 0], [[], 1]]);
  });

  it('counts an unreadable hand as left out only for the players who were dealt in', async () => {
    const broken = hand(3, 'b', 'c');
    broken.events[1].payload.value = 70;
    const rawHands = [hand(1), hand(2, 'b', 'c'), broken];
    const members = new Map(['a', 'b', 'c'].map(id => [id, { name: id, ref: id, group: id }]));
    const counts = async (player, exportHeroId) => {
      const { report, skipped, total } = await screenFile({ rawHands, exportHeroId }, player, { identity: { members } });
      return [report.hands.length, skipped, report.absent, total];
    };
    expect(await counts('a')).toEqual([1, 0, 2, 3]);
    expect(await counts('__all__', 'a')).toEqual([1, 0, 2, 3]);
    expect(await counts('b')).toEqual([2, 1, 0, 3]);
  });

  it('keeps other players’ hands in All hands without attributing them to the exporter', async () => {
    const rawHands = [hand(1), hand(2, 'b', 'c')];
    const { rows, report } = await screenFile({ rawHands, exportHeroId: 'a' }, '__all__');
    expect(rows).toHaveLength(2);
    expect(rows[1].replay.heroAbsent).toBe(true);
    expect(report.absent).toBe(1);
    expect(report.ranked.map(h => h.number)).toEqual([1]);
    expect(report).toEqual(screenSession(rows));
  });

  it('waits for player selection on anonymous logs and keeps duplicate names distinct across batches', async () => {
    const rawHands = Array.from({ length: 100 }, (_, i) => hand(i + 1));
    rawHands.push(hand(101, 'c', 'b'), hand(102, 'b', 'a'));
    const { rows, report } = await screenFile({ rawHands, exportHeroId: null }, '__all__');
    expect(report).toBeNull();
    expect(rows[101].replay.roster).toEqual([1, 0]);
    expect(reviewPlayers(rows).choices).toHaveLength(3);
    const result = await screenRows(rows, 'id:0');
    expect(result.absent).toBe(1);
    expect(result.hands.at(-1)).toMatchObject({ hero: 1, number: 102 });
    expect(result.ranked).toHaveLength(100);
    expect(result).toEqual(screenSession(rows, 'id:0'));
  });

  it('cancels the fallback before a scan or between batches', async () => {
    const controller = new AbortController();
    const onProgress = vi.fn(() => controller.abort());
    const options = { signal: controller.signal, onProgress };
    const rawHands = Array.from({ length: 500 }, (_, i) => hand(i + 1));
    await expect(screenFile({ rawHands }, 'a', options)).rejects.toMatchObject({ name: 'AbortError' });
    await expect(screenRows([], 'id:0', options)).rejects.toMatchObject({ name: 'AbortError' });
    expect(onProgress).toHaveBeenCalledTimes(1);
  });

  it('falls back when module workers cannot load and ignores malformed rows', async () => {
    const terminate = vi.fn();
    vi.stubGlobal('Worker', class extends EventTarget {
      postMessage() { this.onerror(new Event('error')); }
      terminate() { terminate(); }
    });
    const { rows } = await screenFile({ rawHands: [hand(1)] }, 'a');
    const report = await screenRows([null, ...rows], null);
    expect(report.skipped).toBe(1);
    expect(report.ranked).toHaveLength(1);
    expect(terminate).toHaveBeenCalledTimes(2);
  });

  it('terminates a running browser worker when the active file changes', async () => {
    const terminate = vi.fn();
    const onProgress = vi.fn();
    vi.stubGlobal('Worker', class extends EventTarget {
      postMessage() { this.onmessage({ data: { type: 'progress', done: 100, total: 200 } }); }
      terminate() { terminate(); }
    });
    const controller = new AbortController();
    const pending = screenFile({ rawHands: [] }, 'a', { signal: controller.signal, onProgress });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(onProgress).toHaveBeenCalledWith(100, 200);
    expect(terminate).toHaveBeenCalledTimes(1);
  });
});
