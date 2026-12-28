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
});
