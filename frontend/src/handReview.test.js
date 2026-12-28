import { describe, expect, it } from 'vitest';
import { screenHand } from './handReview.js';
import { ReplayEngine } from './replayerEngine.js';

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

  it('includes a forced showdown when the shorter blind is all-in and the remaining player has no action', () => {
    const table = { ...setup(100, 1), sb: 5, bb: 10, posts: [
      { type: 3, seat: 0, amount: 5 }, { type: 2, seat: 1, amount: 1 },
    ] };
    const r = { setup: table, actions: [], board: cards('As Qh 8h 7c 3c'), won: { 0: 2 } };
    expect(screenHand(r, 0)).toEqual({ net: 1, pot: 2, vpip: false, decisions: [] });
    expect(screenHand(r, 1)).toEqual({ net: -1, pot: 2, vpip: false, decisions: [] });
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
