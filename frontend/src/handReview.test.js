import { describe, expect, it } from 'vitest';
import { screenHand } from './handReview.js';
import { ReplayEngine } from './replayerEngine.js';
import { personalDrill } from './trainingPersonal.js';

const cards = str => str.split(' ').map(([v, s]) => ({ v, s }));
const act = (seat, type, amount, street = 0) => ({ seat, type, amount, street });
const setup = (...stacks) => ({
  sb: 1, bb: 2,
  seats: stacks.map((stack, i) => ({ name: 'Player ' + (i + 1), stack, cards: null })),
});
const pre = [act(0, 'raise', 6), act(1, 'call')];
const checks = street => [act(1, 'check', 0, street), act(0, 'check', 0, street)];
const river = (last, hole = 'Ac Kd', board = 'Ah 8d 7c 2s Kc') => {
  const table = setup(200, 200);
  table.seats[0].cards = cards(hole);
  return { setup: table, actions: [...pre, ...checks(1), ...checks(2), ...last], board: cards(board) };
};

describe('screenHand', () => {
  it('returns all decisions, including routine ones, at the matching pre-action replay frames', () => {
    const r = river([act(1, 'bet', 18, 3), act(0, 'call', 18, 3)]);
    const { decisions, net, pot, vpip } = screenHand({ ...r, won: { 0: 48 } }, 0);
    expect({ net, pot, vpip }).toEqual({ net: 24, pot: 48, vpip: true });
    expect(decisions.map(d => d.type)).toEqual(['raise', 'check', 'check', 'call']);
    expect(decisions.map(d => d.board.length)).toEqual([0, 3, 4, 5]);
    expect(decisions[0]).toMatchObject({ paid: 5, call: 1, pot: 3, score: 0 });
    expect(decisions[1].price).toBeNull();
    expect(decisions[3]).toMatchObject({ category: 'call', street: 3, pot: 30, paid: 18, call: 18, price: 37.5 });
    expect(decisions[3].score).toBeGreaterThan(0);
    const frames = ReplayEngine.buildReplay(r.setup, r.actions, r.board);
    for (const d of decisions) {
      expect(frames[d.frame]).toMatchObject({ pot: d.pot, street: d.street, nextSeat: 0 });
      expect(frames[d.frame + 1]).toMatchObject({ kind: 'action', actingSeat: 0, actionType: d.type });
    }
  });

  it('does not use later cards, opponent reveals or the payout to rank the decision', () => {
    const r = river([act(1, 'bet', 18, 3), act(0, 'call', 18, 3)]);
    const original = screenHand(r, 0);
    expect(original.net).toBeNull();
    r.setup.seats[1].cards = cards('Kh Ks');
    const lost = screenHand({ ...r, won: { 1: 48 } }, 0);
    expect(lost.net).toBe(-24);
    expect(lost.decisions).toEqual(original.decisions);
    const changed = screenHand({ ...r, board: cards('Ah 8d 7c 2s 3d') }, 0);
    expect(changed.decisions.slice(0, 3)).toEqual(original.decisions.slice(0, 3));
  });

  it('accounts for prior investments, short calls and side pots, retaining dead money', () => {
    const r = {
      setup: { ...setup(100, 31, 100), ante: 1 },
      actions: [act(0, 'raise', 70), act(1, 'call'), act(2, 'call')],
      won: { 1: 93, 2: 80 },
    };
    const { decisions: [d], net, pot } = screenHand(r, 1);
    // Seat 1 posted the ante and SB. Only 30 of the 70 raised is contestable.
    expect(d).toMatchObject({ call: 29, paid: 29, pot: 76, eligiblePot: 36, category: 'call' });
    expect(d.price).toBeCloseTo(100 * 29 / 65);
    expect(net).toBe(62);
    expect(pot).toBe(173);
  });

  it('reviews decimal amounts like whole ones', () => {
    const table = { ...setup(10, 100), sb: 0.05, bb: 0.1 };
    table.seats[0].cards = cards('Ah Kd');
    const actions = [act(0, 'raise', 0.2), act(1, 'raise', 0.6), act(0, 'raise', 10), act(1, 'call')];
    const replay = { setup: table, actions };
    const { decisions } = screenHand(replay, 0);
    expect(decisions.map(d => d.call)).toEqual([0.05, 0.4]);
    expect(decisions[1].eligiblePot).toBe(decisions[1].pot);
    expect(personalDrill({ replay, hero: 0, decisions }, 2)).toMatchObject({ call: 4, original: { value: 'raise', size: 100 } });
  });

  it('counts a large fold without treating the returned wager as a loss or final pot', () => {
    const r = river([act(1, 'bet', 50, 3), act(0, 'fold', 0, 3)]);
    const result = screenHand({ ...r, won: { 1: 12 } }, 0);
    expect(result).toMatchObject({ pot: 12, net: -6 });
    expect(result.decisions.at(-1)).toMatchObject({ category: 'fold', paid: 0, call: 50, pot: 62 });
    const bettor = screenHand(r, 1).decisions.at(-1);
    expect(bettor).toMatchObject({ category: 'bet', reason: 'River overbet', paid: 50 });
    r.setup.seats[0].stack = 12;
    expect(screenHand(r, 1).decisions.at(-1).score).toBe(0);
  });

  it('flags half-pot river bets that PokerNow rounded down to the cent, but no smaller ones', () => {
    // Blinds of 0.05 and 0.10. The pot on the river is 1.25.
    const checked = street => [act(2, 'check', 0, street), act(0, 'check', 0, street)];
    const facing = bet => screenHand({ setup: { ...setup(1000, 1000, 1000), sb: 5, bb: 10 }, board: cards('Ah 8d 7c 2s Kc'),
      actions: [act(0, 'raise', 60), act(1, 'fold'), act(2, 'call'), ...checked(1), ...checked(2),
        act(2, 'bet', bet, 3), act(0, 'call', bet, 3)] }, 0).decisions.at(-1);
    expect([63, 62, 61].map(bet => facing(bet).reason)).toEqual(['Large river call', 'Large river call', 'River call']);
  });

  it('keeps routine preflop folds and blind defenses out of the flagged queue', () => {
    const r = { setup: setup(100, 100), actions: [act(0, 'fold')] };
    const ordinary = screenHand(r, 0);
    expect(ordinary.vpip).toBe(false);
    expect(ordinary.decisions[0].score).toBe(0);
    const defense = screenHand({ ...r, actions: pre }, 1);
    expect(defense.decisions[0].score).toBe(0);
    r.setup.seats[0].cards = cards('Qs Qd');
    expect(screenHand(r, 0).decisions[0].reason).toBe('Premium hand folded');
    r.actions = [act(0, 'raise', 6), act(1, 'raise', 40), act(0, 'fold')];
    expect(screenHand(r, 1).decisions[0]).toMatchObject({ category: 'raise', paid: 38 });
    r.setup.seats[0].cards = null;
    expect(screenHand(r, 0).decisions.at(-1).category).toBe('fold');
  });

  it('flags a possible value bet only when a strong hand checks back and improves the board', () => {
    const r = river(checks(3));
    expect(screenHand(r, 0).decisions.at(-1)).toMatchObject({ category: 'value', reason: 'Possible missed value' });
    r.setup.seats[1].cards = cards('As Ad');
    expect(screenHand(r, 1).decisions.at(-1).score).toBe(0);
    for (const board of ['Ts Js Qs Ks As', 'Ah Ad As 5s 5c', 'Qh Qd Qs Qc 9d', '2s 3d 4h 5d 6s']) {
      const shared = river(checks(3), '8c 9c', board);
      expect(screenHand(shared, 0).decisions.at(-1).score).toBe(0);
    }
  });

  it.each([
    ['Ah Kd', 'As 8d 7c 2s 4c', null], // one pair
    ['Ah Kd', 'As Kc 7c 2d 4s', 'two pair'],
    ['Ah Kd', 'As Kc 7c 7d 2s', null], // the board has a pair of its own
    ['8c 8s', 'Kh 8d 7c 2s 4c', 'three of a kind'],
    ['Kh Qd', 'Ks Kd 7c 2s 4h', 'three of a kind'],
    ['Ah Qd', 'Kh Kd Ks 7c 2s', null],
    ['9c 8d', 'Ts Jh Qd 2s 3c', 'a straight'],
    ['7c Kd', '2s 3d 4h 5d 6s', 'a straight'],
    ['Kc Kd', 'As 2s 3d 4h 5d', null],
    ['As 3d', 'Ks Js 8s 5s 4s', 'a flush'],
    ['3s Ad', 'Ks Js 8s 5s 4s', null],
    ['Ad 9s', 'Ks Js 8s 5s 4c', 'a flush'],
    ['9s 9d', 'Ah Ad As 5s 7c', 'a full house'],
    ['9s Kd', 'Ah Ad As 9d 9c', null],
    ['Kc 3d', 'Kh Kd Ks 7c 2s', 'quads'],
  ])('checking back %s on %s passes up value with %s', (hole, board, made) => {
    const d = screenHand(river(checks(3), hole, board), 0).decisions.at(-1);
    expect(d.detail).toBe(made ? `You checked back with ${made}. Which weaker hands could have called a small river bet?` : '');
  });

  // Three players at 100/200, the hero on the button. Returns what the review says about the last decision.
  const spot = (streets, { hole = 'Kh Qd', stacks = [60000, 60000, 60000] } = {}) => {
    const table = { sb: 100, bb: 200, seats: stacks.map((stack, i) => ({ name: 'P' + i, stack, cards: i ? null : cards(hole) })) };
    const actions = streets.flatMap((list, street) => list.map(([seat, type, amount]) => act(seat, type, amount, street)));
    const d = screenHand({ setup: table, actions, board: cards('2c 7d 9h Ts 3s').slice(0, [0, 3, 4, 5][streets.length - 1]) }, 0).decisions.at(-1);
    return d.category === 'routine' ? null : d.reason;
  };
  const limped = [[0, 'call'], [1, 'call'], [2, 'check']];
  const raised = total => [[0, 'raise', total], [1, 'fold'], [2, 'call']];

  it('flags preflop decisions from 8 big blinds', () => {
    const facing = (total, type) => spot([[[0, 'raise', 500], [1, 'raise', total], [2, 'fold'], [0, type]]]);
    expect([2095, 2100].map(total => facing(total, 'fold'))).toEqual([null, 'Large preflop fold']);
    expect([2095, 2100].map(total => facing(total, 'call'))).toEqual([null, 'Large preflop call']);
    expect([1595, 1600].map(total => spot([[[0, 'raise', total]]]))).toEqual([null, 'Large preflop raise']);
  });

  it('flags a call after the flop by its size and its price', () => {
    // 4 big blinds or more, and as much as the pot before the river or half of it on the river
    const call = (bet, before = limped) => spot([before, [[1, 'bet', bet], [2, 'fold'], [0, 'call']]]);
    expect([795, 800].map(bet => call(bet))).toEqual([null, 'Large flop call']);
    // from 10 big blinds at any price
    const big = bet => spot([raised(1800), [[2, 'bet', bet], [0, 'call']]]);
    expect([1995, 2000].map(big)).toEqual([null, 'Large flop call']);
    const later = (street, bet) => spot([[[0, 'raise', 800], [1, 'fold'], [2, 'call']], ...Array(street - 1).fill([[2, 'check'], [0, 'check']]), [[2, 'bet', bet], [0, 'fold']]]);
    expect([1690, 1700].map(bet => later(2, bet))).toEqual([null, 'Large turn fold']);
    expect([840, 850].map(bet => later(3, bet))).toEqual([null, 'Large river fold']);
  });

  it('names an all-in call from 2 big blinds', () => {
    const allIn = (left, type) => spot([limped, [[1, 'bet', 5000], [2, 'fold'], [0, type]]], { stacks: [200 + left, 60000, 60000] });
    expect([395, 400].map(left => allIn(left, 'call'))).toEqual([null, 'All-in call']);
    expect(allIn(400, 'fold')).toBe('Large flop fold');
  });

  it('flags bets and raises by what an opponent can still pay', () => {
    const checked = [[1, 'check'], [2, 'check']];
    expect([600, 605].map(bet => spot([limped, [...checked, [0, 'bet', bet]]]))).toEqual([null, 'Flop overbet']);
    expect(spot([limped, [...checked, [0, 'bet', 10000]]], { stacks: [60000, 800, 800] })).toBeNull();
    const raise = total => spot([raised(800), [[2, 'bet', 200], [0, 'raise', total]]]); // less than the pot
    expect([795, 800].map(raise)).toEqual([null, 'Large flop raise']);
    const small = total => spot([[[0, 'call'], [1, 'fold'], [2, 'check']], [[2, 'bet', 200], [0, 'raise', total]]]);
    expect([695, 700].map(small)).toEqual([null, 'Large flop raise']); // as much as the pot
  });

  it('flags every decision in a pot of 40 big blinds or for 15', () => {
    const bet = (open, size) => spot([raised(open), [[2, 'check'], [0, 'bet', size]]]);
    expect([3940, 3950].map(open => bet(open, 200))).toEqual([null, 'Large pot on the flop']);
    expect([2995, 3000].map(size => bet(2000, size))).toEqual([null, 'Large pot on the flop']);
  });

  it.each([['Jh Jd', true], ['Th Td', false], ['Ah Kd', true], ['Ah Qd', false], ['Kh Qd', false]])('folding %s first in: premium %s', (hole, premium) => {
    expect(spot([[[0, 'fold']]], { hole })).toBe(premium ? 'Premium hand folded' : null);
  });

  it('includes walks and forced all-ins in totals without inventing decisions', () => {
    const r = { setup: setup(100, 100), actions: [act(0, 'fold')], won: { 1: 2 } };
    expect(screenHand(r, 1)).toEqual({ net: 1, pot: 2, vpip: false, decisions: [] });
    const forced = { setup: setup(1, 1), actions: [], won: { 1: 2 } };
    expect(screenHand(forced, 0)).toMatchObject({ net: -1, vpip: false, decisions: [] });
  });

  it('counts a fully returned lone big blind as a settled zero for all seats only with a confirmed award', () => {
    const table = { ...setup(100, 100, 100), posts: [{ type: 2, seat: 1, amount: 2 }] };
    const r = { setup: table, actions: [act(2, 'fold'), act(0, 'fold')], won: { 1: 0 } };
    expect(screenHand(r, 1)).toEqual({ net: 0, pot: 0, vpip: false, decisions: [] });
    for (const seat of [0, 2]) expect(screenHand(r, seat)).toMatchObject({ net: 0, pot: 0, vpip: false });
    for (const won of [undefined, {}, { 2: 0 }, { 1: 0, 2: 2 }]) {
      expect(screenHand({ ...r, won }, 1)).toBeNull();
      expect(screenHand({ ...r, won }, 0).net).toBeNull();
    }
    expect(screenHand({ setup: setup(100, 100), actions: [act(0, 'fold')], won: { 1: 0 } }, 0).net).toBeNull();
  });

  it('includes a big blind that is returned in full but wins a dead small blind', () => {
    const table = { ...setup(100, 100, 100), posts: [{ type: 2, seat: 1, amount: 2 }, { type: 5, seat: 2, amount: 1 }] };
    const r = { setup: table, actions: [act(2, 'fold'), act(0, 'fold')], won: { 1: 1 } };
    expect(screenHand(r, 1)).toEqual({ net: 1, pot: 1, vpip: false, decisions: [] });
    expect([screenHand(r, 0).net, screenHand(r, 2).net]).toEqual([0, -1]);
    expect(screenHand({ ...r, won: undefined }, 1)).toBeNull();
  });

  it('includes a forced showdown when the shorter blind is all-in and the remaining player has no action', () => {
    const table = { ...setup(100, 1), sb: 5, bb: 10, posts: [
      { type: 3, seat: 0, amount: 5 }, { type: 2, seat: 1, amount: 1 },
    ] };
    const r = { setup: table, actions: [], board: cards('As Qh 8h 7c 3c'), won: { 0: 2 } };
    expect(screenHand(r, 0)).toEqual({ net: 1, pot: 2, vpip: false, decisions: [] });
    expect(screenHand(r, 1)).toEqual({ net: -1, pot: 2, vpip: false, decisions: [] });
  });

  it('keeps a hand in which PokerNow recorded a free call of an all-in blind', () => {
    const board = cards('As Qh 8h 7c 3c');
    for (const short of [5, 3]) {
      const posts = seat => [{ type: 3, seat, amount: 5 }, { type: 2, seat: seat + 1, amount: short }];
      const r = { setup: { ...setup(100, short), sb: 5, bb: 10, posts: posts(0) }, actions: [act(0, 'call', 10)], board, won: { 0: 2 * short } };
      expect(screenHand(r, 0)).toEqual({ net: short, pot: 2 * short, vpip: false, decisions: [] });
      expect(screenHand(r, 1)).toEqual({ net: -short, pot: 2 * short, vpip: false, decisions: [] });
      const ring = { ...r, setup: { ...setup(100, 100, short), sb: 5, bb: 10, posts: posts(1) },
        actions: [act(0, 'fold'), act(1, 'call', 10)], won: { 1: 2 * short } };
      expect([0, 1, 2].map(i => screenHand(ring, i)?.net)).toEqual([0, short, -short]);
    }
    // Between two players with chips a call of nothing is still corrupt.
    expect(screenHand({ setup: setup(100, 100), actions: [act(0, 'call'), act(1, 'call')] }, 0)).toBeNull();
  });

  it('charges only the actual difference when calling an all-in blind heads up', () => {
    const table = { ...setup(1000, 75), sb: 50, bb: 100, posts: [
      { type: 3, seat: 0, amount: 50 }, { type: 2, seat: 1, amount: 75 },
    ] };
    const r = { setup: table, actions: [act(0, 'call')], board: cards('As Qh 8h 7c 3c'), won: { 1: 150 } };
    const result = screenHand(r, 0);
    expect(result).toMatchObject({ net: -75, pot: 150, vpip: true, decisions: [{ call: 25, paid: 25 }] });
    expect(result.decisions[0].price).toBeCloseTo(100 * 25 / 150);
  });

  it('includes a returning player’s dead blind in the pot but credits only the live post against the call', () => {
    const table = { ...setup(100, 100, 100, 100), posts: [
      { type: 3, seat: 1, amount: 1 }, { type: 2, seat: 2, amount: 2 },
      { type: 5, seat: 3, amount: 1 }, { type: 4, seat: 3, amount: 2 },
    ] };
    const actions = [act(3, 'check'), act(0, 'raise', 8), act(1, 'fold'), act(2, 'fold'), act(3, 'call'),
      act(3, 'check', 0, 1), act(0, 'bet', 8, 1), act(3, 'fold', 0, 1)];
    const r = { setup: table, actions, board: cards('5s 8d 2c'), won: { 0: 20 } };
    const guest = screenHand(r, 3);
    expect(guest).toMatchObject({ net: -9, pot: 20, vpip: true });
    expect(guest.decisions[0]).toMatchObject({ call: 0, paid: 0, pot: 6 });
    expect(guest.decisions[1]).toMatchObject({ call: 6, paid: 6, eligiblePot: 14 });
    expect(guest.decisions[1].price).toBeCloseTo(100 * 6 / 20);
    expect(screenHand(r, 0).net).toBe(12);
  });

  it('does not treat a forced straddle as voluntary investment when ranking a preflop fold', () => {
    const table = { ...setup(100, 100, 100, 100), posts: [
      { type: 3, seat: 1, amount: 1 }, { type: 2, seat: 2, amount: 2 },
      { type: 'straddle', seat: 3, amount: 4 },
    ] };
    const r = { setup: table, actions: [act(0, 'raise', 20), act(1, 'fold'), act(2, 'fold'), act(3, 'fold')], won: { 0: 11 } };
    expect(screenHand(r, 3)).toMatchObject({ net: -4, vpip: false, decisions: [{ call: 16, score: 0 }] });
  });

  it('flags a large pot even when facing a small bet and ranks equivalent stakes equally', () => {
    function review(unit) {
      const table = { ...setup(200 * unit, 200 * unit), sb: unit, bb: 2 * unit };
      const actions = [
        act(0, 'raise', 40 * unit), act(1, 'call'),
        act(1, 'bet', 3 * unit, 1), act(0, 'fold', 0, 1),
      ];
      return screenHand({ setup: table, actions, board: cards('2d 3d 4c') }, 0).decisions.at(-1);
    }
    const chips = review(1), cents = review(100);
    expect(chips.category).toBe('pot');
    expect(chips.score).toBeGreaterThan(0);
    expect(chips.score).toBe(cents.score);
  });

  it('excludes absent or sitting-out players even with an opponent’s revealed cards', () => {
    const r = river(checks(3));
    for (const hero of [null, undefined, -1, 2, '1']) expect(screenHand(r, hero)).toBeNull();
    r.setup.seats[1].sittingOut = true;
    expect(screenHand(r, 1)).toBeNull();
    expect(screenHand({ setup: setup(100, 100, 100), actions: [] }, 0)).toBeNull();
  });

  it('rejects corrupt data before unbounded street transitions or invalid chip arithmetic', () => {
    const r = river(checks(3));
    for (const bad of [
      null, {}, { ...r, setup: setup(100, NaN) }, { ...r, board: [] },
      { ...r, setup: { ...r.setup, posts: null } },
      { ...r, setup: { ...r.setup, posts: [{ type: 2, seat: 9, amount: 2 }] } },
      { ...r, board: cards('Ac 3s Jd Qc 9d') }, { ...r, board: cards('1d 3s Jd Qc 9d') },
      ...[[act(0, 'fold', 0, 1e9)], [act(99, 'check')], [act(0, 'raise', -1)],
        [act(0, 'raise', Infinity)], [act(0, 'fold'), act(0, 'check')],
        [act(0, 'check')], [act(0, 'sitout')], [null],
      ].map(actions => ({ ...r, actions })),
    ]) expect(screenHand(bad, 0)).toBeNull();
  });
});
