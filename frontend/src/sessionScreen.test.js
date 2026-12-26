import { afterEach, describe, expect, it, vi } from 'vitest';
import { reviewPlayers, screenSession } from './reviewSession.js';
import { screenFile, screenRows } from './sessionScreen.js';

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
    const { rows, report, total, skipped } = await screenFile({ rawHands, exportHeroId: 'b' }, 'a');
    expect([total, skipped, report.absent, report.skipped]).toEqual([9, 3, 2, 1]);
    expect(rows[1].replay.setup.seats[2]).toMatchObject({ sittingOut: true });
    expect(rows).toHaveLength(5);
    expect(report.hands.map(h => h.unit)).toEqual(['$', 'chips', '€']);
    expect(report.hands.map(h => h.id)).toEqual(['local-0', 'local-9', 'local-10']);
    expect(rows[3]).toMatchObject({ number: 1, handId: null });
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
