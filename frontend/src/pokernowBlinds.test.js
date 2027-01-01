import { describe, expect, it } from 'vitest';
import { convertHand } from './pokernowImport.js';
import { parsePokerNowCsv } from './pokernowCsv.js';
import { ReplayEngine as E } from './replayerEngine.js';
import { runScreen } from './sessionScreenWorker.js';
import { analyzeHand } from './sessionStats.js';

function deal(stacks, entries) {
  return {
    number: '1', id: 'example', dealerSeat: 1, smallBlind: 100, bigBlind: 200,
    players: stacks.map((stack, i) => ({ stack, seat: i + 1, name: 'P' + i, id: 'p' + i })),
    events: entries.map(([type, seat, value]) => ({ payload: { type, seat, value } })),
  };
}

const nets = replay => replay.setup.seats.map((_, i) => analyzeHand(replay, i)?.net);

describe('PokerNow blind accounting', () => {
  it('reconciles a returning small blind completing a missed big blind in both formats', async () => {
    const raw = deal([10000, 9900, 10000], [
      [3, 2, 100], [2, 3, 200], [5, 2, 100], [4, 2, 200],
      [8, 1, 600], [11, 2], [11, 3], [16, 1, 400], [10, 1, 700],
    ]);
    const csv = `entry,order
"-- ending hand #1 --",12
"""P0 @ p0"" collected 7.00 from pot",11
"Uncalled bet of 4.00 returned to ""P0 @ p0""",10
"""P2 @ p2"" folds",9
"""P1 @ p1"" folds",8
"""P0 @ p0"" raises to 6.00",7
"""P1 @ p1"" posts a missed big blind of 2.00",6
"""P1 @ p1"" posts a missing small blind of 1.00",5
"""P2 @ p2"" posts a big blind of 2.00",4
"""P1 @ p1"" posts a small blind of 1.00",3
"Player stacks: #1 ""P0 @ p0"" (100.00) | #2 ""P1 @ p1"" (100.00) | #3 ""P2 @ p2"" (100.00)",2
"-- starting hand #1 (id: example) No Limit Texas Hold'em (dealer: ""P0 @ p0"") --",1`;
    const fromCsv = parsePokerNowCsv(csv).rawHands[0];
    const { report, duplicates, skipped } = await runScreen({
      rawHands: [fromCsv, raw], heroId: 'p1', identity: {},
    });
    expect([skipped, duplicates, report.hands.length]).toEqual([0, 1, 1]);
    const { replay, net } = report.hands[0];
    expect(net).toBe(-300);
    expect(replay).toMatchObject(convertHand(raw, 'p1').replay);
    expect(E.initState(replay.setup)).toMatchObject({
      pot: 500, committed: [0, 300, 200], streetContrib: [0, 200, 200], stacks: [10000, 9700, 9800],
    });
    expect(replay.setup.seats.map((_, i) => analyzeHand(replay, i).net)).toEqual([500, -300, -200]);
  });

  it('retains dead money after the poster raises and credits only the live post', () => {
    const raw = deal([10000, 10000, 10000, 9900], [
      [3, 2, 100], [2, 3, 200], [5, 4, 100], [4, 4, 200],
      [8, 4, 600], [7, 1, 600], [11, 2], [11, 3], [10, 1, 1600],
    ]);
    const { valid, replay } = convertHand(raw, 'p3');
    expect(valid).toBe(true);
    const frames = E.buildReplay(replay.setup, replay.actions, []);
    expect(frames[0]).toMatchObject({ pot: 600, nextSeat: 3 });
    expect(frames[1].stacks[3]).toBe(9300);
    expect(frames.at(-1).pot).toBe(1600);
    expect(analyzeHand(replay)).toMatchObject({ net: -700, vpip: true, pfr: true });
  });

  it('uses the recorded big blind for positions and first action when nobody posted the small', () => {
    const raw = deal(Array(5).fill(10000), [
      [2, 2, 200], [11, 3], [8, 4, 600], [11, 5], [11, 1], [11, 2], [16, 4, 400], [10, 4, 400],
    ]);
    const { valid, replay } = convertHand(raw, 'p1');
    expect(valid).toBe(true);
    expect(replay.setup.seats.map(s => s.pos)).toEqual(['BTN', 'BB', 'UTG', 'HJ', 'CO']);
    expect(E.initState(replay.setup)).toMatchObject({ nextSeat: 2, pot: 200 });
    expect(analyzeHand(replay)).toMatchObject({ net: -200, pos: 'BB', bb: 200 });
  });

  it('requires a full refund or a recorded zero award before counting a zero-pot walk', async () => {
    const entries = [[2, 2, 200], [11, 3], [11, 1]];
    const walk = end => deal([10000, 10000, 10000], [...entries, end]);
    for (const end of [[16, 2, 200], [10, 2, 0]]) {
      const { report } = await runScreen({ rawHands: [walk(end)], heroId: 'p1' });
      expect(report.hands[0]).toMatchObject({ net: 0, decisions: [] });
    }
    expect(convertHand(walk([16, 2, 100]), 'p1').valid).toBe(false);
  });

  it('refunds unmatched blinds before the runout if a short big blind is all in', () => {
    const { replay, valid } = convertHand(deal([2000, 25], [
      [3, 1, 100], [2, 2, 25], [16, 1, 75], [10, 2, 50],
    ]), 'p0');
    expect(valid).toBe(true);
    expect(E.initState(replay.setup)).toMatchObject({ nextSeat: null, pot: 50, committed: [25, 25] });
    expect(analyzeHand(replay).net).toBe(-25);
  });

  it('counts the small blind toward a heads-up straddle', () => {
    const posts = [[3, 1, 100], [2, 2, 200], ['straddle', 1, 400]];
    const { valid, replay } = convertHand(deal([10000, 10000], [
      ...posts, [7, 2, 400], [8, 1, 1200], [11, 2], [16, 1, 800], [10, 1, 800],
    ]), 'p0');
    expect(valid).toBe(true);
    expect(E.initState(replay.setup)).toMatchObject({ pot: 600, toCall: 400, nextSeat: 1, committed: [400, 200] });
    expect(replay.actions.map(a => a.type)).toEqual(['call', 'raise', 'fold']);
    expect(analyzeHand(replay, 0)).toMatchObject({ pos: 'BTN', net: 400, pfr: true, tbOpp: false });
    expect(analyzeHand(replay, 1)).toMatchObject({ pos: 'BB', net: -400, vpip: true, pfr: false });

    const folded = convertHand(deal([10000, 10000], [...posts, [11, 2], [16, 1, 200], [10, 1, 400]]), 'p0');
    expect(folded.valid).toBe(true);
    expect(analyzeHand(folded.replay)).toMatchObject({ net: 200, vpip: false });
  });

  it('reports a hand for both players when the button calls an equal all-in big blind for free', async () => {
    const raw = deal([2000, 100], [[3, 1, 100], [2, 2, 100], [7, 1, 200], [16, 1, 100], [10, 1, 200]]);
    for (const [heroId, net] of [['p0', 100], ['p1', -100]]) {
      const { report } = await runScreen({ rawHands: [raw], heroId });
      expect([report.skipped, report.hands.map(h => h.net)]).toEqual([0, [net]]);
    }
  });

  it('rejects a malformed post even when conventional blinds would balance', () => {
    for (const bad of [[5, 9, 100], [4, 2, -100], [2, 1, 200], [3, 1, 100]]) {
      const raw = deal([1000, 1000, 1000], [
        [3, 2, 100], [2, 3, 200], bad, [11, 1], [11, 2], [16, 3, 100], [10, 3, 200],
      ]);
      expect(convertHand(raw, 'p0').valid).toBe(false);
    }
  });

  it('rejects a return assigned to a different seat despite an unchanged cash total', () => {
    const raw = deal([2000, 2000, 2000], [
      [2, 2, 200], [8, 3, 500], [11, 1], [11, 2], [16, 2, 300], [10, 3, 400],
    ]);
    expect(convertHand(raw, 'p0').valid).toBe(false);
    raw.events[4].payload.seat = 3;
    expect(convertHand(raw, 'p0').valid).toBe(true);
  });

  it('reopens the betting for a caller when a straddle is raised by one big blind', () => {
    const { valid, replay } = convertHand(deal(Array(5).fill(10000), [
      [3, 2, 100], [2, 3, 200], ['straddle', 4, 400], [7, 5, 400], [8, 1, 600], [11, 2], [11, 3], [11, 4],
      [8, 5, 2000], [11, 1], [16, 5, 1400], [10, 5, 1900],
    ]), 'p4');
    expect(valid).toBe(true);
    expect(analyzeHand(replay)).toMatchObject({ net: 1300, tbOpp: true, tb: true });
  });

  // Every pot below equals its payouts. Only a look at each player shows the mistake.
  const open = [[2, 2, 200], [8, 3, 500], [11, 1], [11, 2]];
  const blinds = [[3, 2, 100], [2, 3, 200]];
  it.each([
    ['a payout to a player who folded', [...open, [16, 3, 300], [10, 1, 400]]],
    ['a payout to a seat that was not dealt in', [...open, [16, 3, 300], [10, 9, 400]]],
    ['a return that is too small', [...open, [16, 3, 100], [10, 3, 400]]],
    ['a second return to an empty seat', [...open, [16, 3, 300], [16, 9, 50], [10, 3, 400]]],
    ['a call above the price', [[2, 2, 200], [7, 3, 200], [8, 1, 500], [11, 2], [7, 3, 800], [10, 1, 1200]]],
    ['a live blind below the blind already paid', [...blinds, [4, 3, 100], [8, 1, 600], [11, 2], [11, 3], [16, 1, 400], [10, 1, 500]]],
    ['two small blinds', [...blinds, [3, 1, 100], [11, 1], [11, 2], [16, 3, 100], [10, 3, 300]]],
    ['a live post above the big blind', [[2, 2, 200], [4, 3, 300], [11, 1], [11, 2], [16, 3, 100], [10, 3, 400]]],
  ])('refuses %s', (_, events) => {
    expect(convertHand(deal([2000, 2000, 2000], events), 'p0').valid).toBe(false);
  });

  it('accepts one uncalled bet that the export leaves out, but no missing chip', () => {
    const { valid, replay } = convertHand(deal([2000, 2000, 2000], [...open, [10, 3, 400]]), 'p0');
    expect(valid).toBe(true);
    expect(nets(replay)).toEqual([0, -200, 200]);
    for (const won of [399, 401]) {
      expect(convertHand(deal([2000, 2000, 2000], [...open, [16, 3, 300], [10, 3, won]]), 'p0').valid).toBe(false);
    }
  });

  it('charges an ante only to the players who were dealt in, and at most their last chips', () => {
    const events = [[2, 2, 200], [11, 3], [11, 1], [16, 2, 200], [10, 2, 30]];
    for (const away of [{ sittingOut: true }, { sitOut: true }, { dealtIn: false }]) {
      const raw = { ...deal([2000, 2000, 2000, 2000], events), ante: 10 };
      Object.assign(raw.players[3], away);
      const { valid, replay } = convertHand(raw, 'p1');
      expect(valid).toBe(true);
      expect(nets(replay)).toEqual([-10, 20, -10, undefined]);
    }
    // The fourth player has only 5 left for the ante.
    const short = convertHand({ ...deal([2000, 2000, 2000, 5], [...events.slice(0, 4), [10, 2, 35]]), ante: 10 }, 'p1');
    expect([short.valid, nets(short.replay)]).toEqual([true, [-10, 25, -10, -5]]);
    const bigBlindAnte = { ...deal([2000, 2000, 2000], [...events.slice(0, 4), [10, 2, 40]]), antes: { 2: 40 } };
    expect(convertHand(bigBlindAnte, 'p1').valid).toBe(true);
    expect(nets(convertHand(bigBlindAnte, 'p1').replay)).toEqual([0, 0, 0]);
  });
});
