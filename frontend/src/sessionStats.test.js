import { describe, it, expect } from 'vitest';
import { parsePokerNowLog, convertHandsFor } from './pokernowImport.js';
import { analyzeHand, aggregate, cumulativeNet, inferHeroSeat, inferHeroName, heroSeatByName, sessionLabel, sessionName, threeBetOpportunity } from './sessionStats.js';

// alice opens, bob calls; bob bets the flop, alice folds
const LOG = {
  playerId: 'p_alice',
  hands: [{
    number: '1', gameType: 'th', dealerSeat: 0, smallBlind: 50, bigBlind: 100,
    players: [
      { seat: 0, id: 'p_alice', name: 'alice', stack: 10000, hand: ['As', 'Kd'] },
      { seat: 1, id: 'p_bob', name: 'bob', stack: 10000 },
    ],
    events: [
      { payload: { type: 3, seat: 0, value: 50 } },
      { payload: { type: 2, seat: 1, value: 100 } },
      { payload: { type: 8, seat: 0, value: 300 } },
      { payload: { type: 7, seat: 1, value: 300 } },
      { payload: { type: 9, cards: ['Jh', 'Td', '2s'], turn: 1 } },
      { payload: { type: 8, seat: 1, value: 400 } },
      { payload: { type: 11, seat: 0 } },
      { payload: { type: 16, seat: 1, value: 400 } },
      { payload: { type: 10, seat: 1, value: 600 } },
    ],
  }],
};

const heroHand = (log, id) => convertHandsFor(parsePokerNowLog(JSON.stringify(log)).rawHands, id)[0];

describe('analyzeHand', () => {
  it('scores the hero: raised preflop, saw the flop, folded, lost the raise', () => {
    const h = heroHand(LOG, 'p_alice');
    expect(h.replay.hero).toBe(0);
    const s = analyzeHand(h.replay);
    expect(s).toMatchObject({ hero: 0, pos: 'BTN', vpip: true, pfr: true, tbOpp: false, tb: false, flop: true, sd: false, wsd: false, agg: 1, calls: 0, bb: 100, cents: true, players: 2 });
    expect(s.net).toBe(-300);
    expect(s.pot).toBe(600);
  });

  it('scores the caller who won without showdown', () => {
    const h = heroHand(LOG, 'p_bob');
    const s = analyzeHand(h.replay);
    expect(s).toMatchObject({ hero: 1, pos: 'BB', vpip: true, pfr: false, agg: 1, calls: 1, sd: false });
    expect(s.net).toBe(300);
  });

  it('counts a 3-bet chance only when facing exactly one raise', () => {
    const log = JSON.parse(JSON.stringify(LOG));
    log.hands[0].events = [
      { payload: { type: 3, seat: 0, value: 50 } },
      { payload: { type: 2, seat: 1, value: 100 } },
      { payload: { type: 8, seat: 0, value: 300 } },
      { payload: { type: 8, seat: 1, value: 900 } },
      { payload: { type: 11, seat: 0 } },
      { payload: { type: 16, seat: 1, value: 600 } },
      { payload: { type: 10, seat: 1, value: 600 } },
    ];
    const bob = analyzeHand(heroHand(log, 'p_bob').replay);
    expect(bob.tbOpp).toBe(true);
    expect(bob.tb).toBe(true);
    expect(bob.pfr).toBe(true);
    const alice = analyzeHand(heroHand(log, 'p_alice').replay);
    expect(alice.tbOpp).toBe(false); // she opened; facing the 3-bet is a 4-bet spot
    expect(alice.net).toBe(-300);
  });

  it('returns null without a hero and infers a lone card holder', () => {
    const h = heroHand(LOG, 'p_alice');
    const anon = { ...h.replay, hero: null };
    expect(inferHeroSeat(anon)).toBe(0);
    expect(analyzeHand(anon).hero).toBe(0);
    const noCards = { ...anon, setup: { ...anon.setup, seats: anon.setup.seats.map(s => ({ ...s, cards: null })) } };
    expect(analyzeHand(noCards)).toBeNull();
  });

  it('takes the most frequent card holder as the owner, but nobody from a log without him', () => {
    const shown = (name, more) => ({ setup: { seats: [{ name, stack: 100, cards: [{}, {}] }] }, ...more });
    expect(inferHeroName(['ann', 'me', 'me'].map(name => shown(name)))).toBe('me');
    expect(inferHeroName([shown('ann', { heroAbsent: true }), shown('ann', { roster: [0], hero: null }), shown('me')])).toBe('me');
  });

  it('infers the hero name across hands and finds that seat', () => {
    const a = heroHand(LOG, 'p_alice').replay;
    expect(inferHeroName([a, a])).toBe('alice');
    expect(heroSeatByName(a, 'alice')).toBe(0);
    expect(heroSeatByName(a, 'bob')).toBeNull();
  });
});

describe('one hand from every seat', () => {
  const POSITIONS = { 3: ['BTN', 'SB', 'BB'], 5: ['BTN', 'SB', 'BB', 'UTG', 'CO'] };
  const BOARD = ['2c', '7d', '9h', 'Ts', '3s'].map(([v, s]) => ({ v, s }));
  // each street is a list of [seat, action, street total]
  const play = (stacks, streets, won, more) => ({
    setup: { sb: 50, bb: 100, cents: true, ...more, seats: stacks.map((stack, i) => ({ stack, pos: POSITIONS[stacks.length][i] })) },
    actions: streets.flatMap((list, street) => list.map(([seat, type, amount]) => ({ seat, type, amount, street }))),
    board: BOARD.slice(0, [0, 3, 4, 5][streets.length - 1]), won,
  });
  const read = replay => replay.setup.seats.map((_, seat) => {
    const { net, vpip, pfr, tbOpp, tb, flop, sd, wsd, agg, calls } = analyzeHand(replay, seat);
    return [net, Object.entries({ vpip, pfr, tbOpp, tb, flop, sd, wsd }).filter(e => e[1]).map(e => e[0]).join(' '), agg, calls];
  });

  it('counts what each player did, saw and won', () => {
    const hand = play(Array(5).fill(10000), [
      [[3, 'raise', 300], [4, 'fold'], [0, 'raise', 900], [1, 'fold'], [2, 'call'], [3, 'call']],
      [[2, 'check'], [3, 'check'], [0, 'bet', 1000], [2, 'call'], [3, 'fold']],
      [[2, 'bet', 1500], [0, 'raise', 4000], [2, 'call']],
      [[2, 'check'], [0, 'bet', 2000], [2, 'call']],
    ], { 2: 16750 });
    expect(read(hand)).toEqual([
      [-7900, 'vpip pfr tbOpp tb flop sd', 4, 0],
      [-50, '', 0, 0],
      [8850, 'vpip flop sd wsd', 1, 4],
      [-900, 'vpip pfr flop', 1, 1],
      [0, 'tbOpp', 0, 0],
    ]);
  });

  it('needs an opponent on the river for a showdown', () => {
    const hand = play(Array(3).fill(10000), [
      [[0, 'call'], [1, 'call'], [2, 'check']], [[1, 'check'], [2, 'check'], [0, 'check']],
      [[1, 'check'], [2, 'check'], [0, 'check']], [[1, 'check'], [2, 'check'], [0, 'bet', 200], [1, 'fold'], [2, 'fold']],
    ], { 0: 300 }, { currency: '€' });
    expect(read(hand)).toEqual([[200, 'vpip flop', 1, 1], [-100, 'vpip flop', 0, 1], [-100, 'flop', 0, 0]]);
    const row = { id: 'a', stats: analyzeHand(hand, 0) };
    expect([row.stats.currency, aggregate([row]).unit]).toEqual(['€', '€']);
  });

  it('gives no 3-bet chance to a player who may only call', () => {
    // the small blind's last 50 are too little to open the betting again
    const hand = play([10000, 150, 10000], [[[0, 'call'], [1, 'raise', 150], [2, 'call'], [0, 'call']]], {});
    expect(read(hand).map(row => row[1])).toEqual(['vpip', 'vpip pfr', 'vpip tbOpp']);
    const state = { toCall: 300, stacks: [250, 250], streetContrib: [100, 100], folded: [false, false] };
    expect(threeBetOpportunity(state, 0)).toBe(true);
    for (const more of [{ raiseLocked: 0 }, { acted: [true, false] }, { stacks: [200, 250] }, { stacks: [250, 200] }, { folded: [false, true] }]) {
      expect(threeBetOpportunity({ ...state, ...more }, 0)).toBe(false);
    }
  });
});

describe('aggregate', () => {
  const stat = (over) => ({ v: 1, hero: 0, pos: 'BTN', players: 2, bb: 100, cents: true, vpip: true, pfr: false, tbOpp: false, tb: false, flop: true, sd: false, wsd: false, agg: 0, calls: 1, net: 0, pot: 200, ...over });

  it('rolls up totals, positions, sessions, and biggest pots', () => {
    const items = [
      { id: 'a', name: '#1', createdAt: '2026-09-01T10:00:00Z', session: { id: 's1', label: 'friday', at: '2026-09-01T10:00:00Z' }, stats: stat({ net: 500, pfr: true, sd: true, wsd: true }) },
      { id: 'b', name: '#2', createdAt: '2026-09-01T10:05:00Z', session: { id: 's1', label: 'friday', at: '2026-09-01T10:00:00Z' }, stats: stat({ net: -200, pos: 'BB', vpip: false, flop: false }) },
      { id: 'c', name: '#3', createdAt: '2026-09-02T10:00:00Z', session: null, stats: stat({ net: 100, tbOpp: true, tb: true }) },
      { id: 'd', name: 'no stats', createdAt: '2026-09-02T11:00:00Z', session: null, stats: null },
    ];
    const s = aggregate(items);
    expect(s.hands).toBe(3);
    expect(s.net).toBe(400);
    expect(s.bb100).toBeCloseTo((4 / 3) * 100);
    expect(s.vpip).toBeCloseTo((2 / 3) * 100);
    expect(s.pfr).toBeCloseTo((1 / 3) * 100);
    expect(s.threeBet).toBe(100);
    expect(s.wtsd).toBe(50);
    expect(s.wsd).toBe(100);
    expect(s.af).toBe(0);
    expect(s.positions.map(p => p.pos)).toEqual(['BTN', 'BB']);
    expect(s.sessions.map(x => [x.key, x.hands, x.net])).toEqual([['day:2026-09-02', 1, 100], ['s1', 2, 300]]);
    expect(s.biggest.won.map(h => h.id)).toEqual(['a', 'c']);
    expect(s.biggest.lost.map(h => h.id)).toEqual(['b']);
  });

  it('adds the money of bomb pots to every total and nothing to the rates', () => {
    const s1 = { id: 's1', label: 'pglabc123456789', complete: true };
    const items = [
      { id: 'b', name: 'Bomb pot #2', session: s1, insight: null, stats: stat({ net: -500, pos: null, vpip: false, flop: false, calls: 0 }) },
      { id: 'a', name: 'Hand #1', session: s1, insight: [1], stats: stat({ net: 150, pfr: true }) },
    ];
    const s = aggregate(items);
    expect(s).toMatchObject({ hands: 1, extra: 1, played: 2, net: -350, vpip: 100, pfr: 100, bb100: 150 });
    expect(s.positions.map(p => [p.pos, p.hands, p.net])).toEqual([['BTN', 1, 150]]);
    expect(s.sessions).toMatchObject([{ complete: true, hands: 1, played: 2, net: -350, vpip: 100 }]);
    expect(s.biggest.lost).toMatchObject([{ name: 'Bomb pot #2', pos: null, net: -500 }]);
    expect(cumulativeNet(items).at(-1).cum).toBe(-350);
  });

  it('leaves walks out of VPIP and PFR but counts them as hands', () => {
    const blind = over => stat({ pos: 'BB', vpip: false, calls: 0, flop: false, ...over });
    const played = [stat({ pfr: true }), stat({}), stat({})];
    const rates = extra => aggregate([...played, extra].map((stats, i) => ({ id: 'w' + i, stats })));
    const walk = convertHandsFor(parsePokerNowLog(JSON.stringify({ hands: [{ ...LOG.hands[0], events: [
      { payload: { type: 3, seat: 0, value: 50 } }, { payload: { type: 2, seat: 1, value: 100 } },
      { payload: { type: 11, seat: 0 } }, { payload: { type: 16, seat: 1, value: 50 } },
      { payload: { type: 10, seat: 1, value: 100 } },
    ] }] })).rawHands, 'p_bob')[0];
    expect(rates(analyzeHand(walk.replay))).toMatchObject({ hands: 4, vpip: 100, counts: { acted: 3, vpip: 3 } });
    expect(rates(blind({ net: 0 })).vpip).toBe(100); // no small blind was posted
    expect(rates(blind({ net: -100 })).vpip).toBe(75); // folded to a raise
    expect(rates(blind({ net: 300, flop: true })).vpip).toBe(75); // checked and won later
    expect(rates(blind({ net: 300, flop: undefined, pos: undefined })).vpip).toBe(75); // no flop flag
    expect(rates(blind({ net: 0, unsettled: true })).vpip).toBe(75);
  });

  it('names a group without a session by its upload day, like the server, and still shows the playing date', () => {
    const row = { createdAt: '2026-11-20T10:00:00.000Z', session: null, stats: stat() };
    const { sessions } = aggregate([{ ...row, id: 'a', playedAt: '2026-11-02T20:00:00.000Z' }, { ...row, id: 'b', playedAt: null }]);
    expect(sessions).toMatchObject([{ key: 'day:2026-11-20', at: '2026-11-02T20:00:00.000Z', hands: 2 }]);
  });

  it('shows no result for a group with an unknown payout, and keeps it out of bb/100', () => {
    const rows = [stat({ net: 300, sd: true, wsd: true }), stat({ net: -5000, pos: 'BB', sd: true, unsettled: true })]
      .map((stats, i) => ({ id: 'h' + i, stats }));
    const s = aggregate(rows);
    expect(s).toMatchObject({ hands: 2, net: null, bb100: null, wsd: null, vpip: 100, wtsd: 100, counts: { bbHands: 1, sd: 2 } });
    expect(s.positions).toMatchObject([{ pos: 'BTN', net: 300, bb100: 300, wsd: 100 }, { pos: 'BB', net: null, bb100: null }]);
    expect(cumulativeNet(rows).map(p => p.cum)).toEqual([300]);
  });

  it('adds up aggression, ranks the biggest pots and dates a session by its first hand', () => {
    const at = d => `2026-09-0${d}T20:00:00.000Z`;
    // The session that was played first was uploaded last.
    const row = (id, day, session, over) => ({ id, playedAt: at(day), createdAt: at(session === 'early' ? 9 : 8), insight: [1], session: { id: session, label: session }, stats: stat(over) });
    const s = aggregate([
      row('a', 3, 'late', { net: 5, agg: 3, calls: 1 }), row('b', 2, 'late', { net: 50, agg: 2, calls: 2 }),
      row('c', 1, 'early', { net: 20, agg: 3, calls: 1 }), row('d', 1, 'early', { net: -10, agg: 0, calls: 0 }), row('e', 1, 'early', { net: -40, agg: 0, calls: 0 }),
    ]);
    expect(s.af).toBe(2);
    expect([s.biggest.won, s.biggest.lost].map(list => list.map(h => h.net))).toEqual([[50, 20, 5], [-40, -10]]);
    expect(s.sessions).toMatchObject([{ key: 'late', label: 'late', at: at(2), complete: true, net: 55 }, { key: 'early', at: at(1), net: -30 }]);
  });

  it('handles an empty list and infinite aggression', () => {
    expect(aggregate([]).hands).toBe(0);
    expect(aggregate([{ id: 'x', stats: stat({ agg: 2, calls: 0 }) }]).af).toBe(Infinity);
  });

  it('says that the start time in a session name is UTC', () => {
    const at = '2026-10-15T00:30:00.000Z';
    expect(sessionName({ label: 'poker_now_log_pglAbCdEfGhIjKl', at })).toMatch(/^Oct 15, 2026, 12:30\sAM UTC$/);
    expect(sessionName({ label: 'friday-game', at })).toBe('friday game');
    // suggested and stored by an older release
    expect(sessionName({ label: 'Oct 15, 2026, 12:30 AM', complete: true })).toBe('Oct 15, 2026, 12:30 AM UTC');
  });

  it('labels a session from the file name', () => {
    expect(sessionLabel('friday-game.json')).toBe('friday-game');
    expect(sessionLabel('')).toBeNull();
  });
});

describe('cumulativeNet', () => {
  it('draws hands with one date by hand number, one import after the other', () => {
    const hand = (session, createdAt) => ([number, net]) => ({
      id: 'report-' + (number * 7) % 10, name: 'Hand #' + number, playedAt: '2026-11-28T00:00:00.000Z', createdAt,
      session: { id: session }, stats: { cents: true, net },
    });
    const first = [10, 1, 5, 6, 2, 9, 4, 7, 3, 8].map(n => [n, n <= 5 ? -100 : 100]).map(hand('a', '2026-12-01T10:00:00.000Z'));
    const second = [[2, 40], [1, 30]].map(hand('b', '2026-12-02T10:00:00.000Z'));
    const points = cumulativeNet([...second, ...first]);
    expect(points.map(p => p.name)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 1, 2].map(n => 'Hand #' + n));
    expect(points.map(p => p.cum)).toEqual([-100, -200, -300, -400, -500, -400, -300, -200, -100, 0, 30, 70]);
  });
});
