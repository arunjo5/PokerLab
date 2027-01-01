import { describe, it, expect } from 'vitest';
import { ReplayEngine as E } from './replayerEngine.js';
import { calculate } from './pokerEngine.js';

const C = (str) => { const o = []; for (let i = 0; i < str.length; i += 2) o.push({ v: str[i], s: str[i + 1] }); return o; };
function mkSetup(n, opts = {}) {
  const labels = E.positionsForCount(n);
  const seats = [];
  for (let i = 0; i < n; i++) seats.push({ name: '', stack: opts.stack || 200, pos: labels[i], cards: null });
  if (opts.cards) Object.keys(opts.cards).forEach(k => { seats[k].cards = C(opts.cards[k]); });
  return { sb: opts.sb || 1, bb: opts.bb || 2, ante: opts.ante || 0, seats };
}
const near = (actual, expected, tol) => expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tol);

describe('positions & blinds', () => {
  it('position labels', () => {
    expect(E.positionsForCount(2)).toEqual(['BTN', 'BB']);
    expect(E.positionsForCount(3)).toEqual(['BTN', 'SB', 'BB']);
    expect(E.positionsForCount(6)).toEqual(['BTN', 'SB', 'BB', 'UTG', 'HJ', 'CO']);
    expect(E.positionsForCount(9)).toEqual(['BTN', 'SB', 'BB', 'UTG', 'UTG1', 'MP', 'LJ', 'HJ', 'CO']);
    expect(E.positionsForCount(5)[0]).toBe('BTN');
  });
  it('blind seats', () => {
    expect(E.blindSeats(2)).toEqual({ sb: 0, bb: 1 });
    expect(E.blindSeats(6)).toEqual({ sb: 1, bb: 2 });
  });
});

describe('initial state / blinds posted', () => {
  it('6-max posts blinds correctly', () => {
    const st = E.initState(mkSetup(6));
    expect(st.pot).toBe(3);
    expect(st.stacks[1]).toBe(199);
    expect(st.stacks[2]).toBe(198);
    expect(st.toCall).toBe(2);
    expect(st.streetContrib[1]).toBe(1);
    expect(st.streetContrib[2]).toBe(2);
    expect(st.nextSeat).toBe(3); // UTG first preflop
    expect(st.folded.every(f => !f)).toBe(true);
  });
  it('3-handed preflop first = BTN', () => {
    expect(E.initState(mkSetup(3)).nextSeat).toBe(0);
  });
  it('heads-up: BTN posts SB, acts first', () => {
    const st = E.initState(mkSetup(2));
    expect(st.streetContrib[0]).toBe(1);
    expect(st.streetContrib[1]).toBe(2);
    expect(st.nextSeat).toBe(0);
  });
  it('antes add to pot', () => {
    const st = E.initState(mkSetup(6, { ante: 1 }));
    expect(st.pot).toBe(9); // 6×1 ante + 3 blinds
    expect(st.stacks[3]).toBe(199);
  });
});

describe('straddles over an earlier post', () => {
  const blinds = [{ type: 3, seat: 0, amount: 1 }, { type: 2, seat: 1, amount: 2 }];
  const withPosts = (...posts) => ({ ...mkSetup(2, { stack: 20 }), posts: [...blinds, ...posts] });

  it('counts what the seat already posted toward its total', () => {
    const setup = withPosts({ type: 'straddle', seat: 1, amount: 4 }, { type: 'straddle', seat: 0, amount: 8 }, { type: 'straddle', seat: 1, amount: 20 });
    expect(E.validPosts(setup)).toBe(true);
    expect(E.initState(setup)).toMatchObject({ pot: 28, committed: [8, 20], stacks: [12, 0], toCall: 20, nextSeat: 0 });
  });

  it('still refuses a straddle beyond the stack, one that adds nothing and a second blind', () => {
    expect(E.validPosts(withPosts({ type: 'straddle', seat: 1, amount: 21 }))).toBe(false);
    expect(E.validPosts(withPosts({ type: 'straddle', seat: 0, amount: 8 }, { type: 'straddle', seat: 0, amount: 8 }))).toBe(false);
    expect(E.validPosts(withPosts({ type: 4, seat: 0, amount: 2 }))).toBe(false);
  });
});

describe('legal options', () => {
  it('UTG facing the big blind', () => {
    const setup = mkSetup(6);
    const o = E.legalOptions(E.initState(setup), setup);
    expect(o.seat).toBe(3);
    expect(o.callAmt).toBe(2);
    expect(o.canCheck).toBe(false);
    expect(o.canCall).toBe(true);
    expect(o.canBet).toBe(false);
    expect(o.canRaise).toBe(true);
    expect(o.minRaiseTo).toBe(4);
  });
  it('a raise over a straddle adds at least the big blind', () => {
    const setup = mkSetup(5);
    setup.posts = [{ type: 3, seat: 1, amount: 1 }, { type: 2, seat: 2, amount: 2 }, { type: 'straddle', seat: 3, amount: 4 }];
    expect(E.legalOptions(E.initState(setup), setup)).toMatchObject({ seat: 4, toCall: 4, minRaiseTo: 6 });
    // an all-in straddle for less than double doesn't lower the minimum
    setup.posts[2].amount = setup.seats[3].stack = 3;
    expect(E.legalOptions(E.initState(setup), setup)).toMatchObject({ toCall: 3, minRaiseTo: 5 });
  });
  it('postflop first actor can check/bet, not raise', () => {
    const setup = mkSetup(3);
    const st = E.initState(setup);
    E.applyAction(st, { seat: 0, type: 'call' });
    E.applyAction(st, { seat: 1, type: 'call' });
    E.applyAction(st, { seat: 2, type: 'check' });
    expect(E.streetComplete(st)).toBe(true);
    E.advanceStreet(st, C('Ah7c2d'));
    const o = E.legalOptions(st, setup);
    expect(o.seat).toBe(1);
    expect(o.canCheck).toBe(true);
    expect(o.canBet).toBe(true);
    expect(o.canRaise).toBe(false);
    expect(o.toCall).toBe(0);
  });
});

describe('action mechanics', () => {
  it('a raise updates pot/toCall/lastRaiseSize and reopens action', () => {
    const setup = mkSetup(6);
    const st = E.initState(setup);
    E.applyAction(st, { seat: 3, type: 'raise', amount: 6 });
    expect(st.stacks[3]).toBe(194);
    expect(st.toCall).toBe(6);
    expect(st.lastRaiseSize).toBe(4);
    expect(st.pot).toBe(9);
    expect(st.aggressor).toBe(3);
    expect(st.nextSeat).toBe(4);
    E.applyAction(st, { seat: 4, type: 'call' });
    expect(st.streetContrib[4]).toBe(6);
    expect(st.nextSeat).toBe(5);
  });
  it('3-bet reopens action for the original raiser', () => {
    const setup = mkSetup(6);
    const st = E.initState(setup);
    E.applyAction(st, { seat: 3, type: 'raise', amount: 6 });
    E.applyAction(st, { seat: 4, type: 'raise', amount: 18 });
    expect(st.toCall).toBe(18);
    expect(st.lastRaiseSize).toBe(12);
    expect(E.needsAction(st, 3)).toBe(true);
  });
});

describe('hand termination', () => {
  it('folds out to one player', () => {
    const setup = mkSetup(6);
    const st = E.initState(setup);
    [3, 4, 5, 0, 1].forEach(seat => E.applyAction(st, { seat, type: 'fold' }));
    expect(st.handOver).toBe(true);
    expect(E.activeCount(st)).toBe(1);
    expect(st.folded.findIndex(f => !f)).toBe(2);
  });
  it('BB option closes preflop', () => {
    const setup = mkSetup(6);
    const st = E.initState(setup);
    [3, 4, 5, 0].forEach(seat => E.applyAction(st, { seat, type: 'fold' }));
    E.applyAction(st, { seat: 1, type: 'call' });
    expect(st.nextSeat).toBe(2);
    E.applyAction(st, { seat: 2, type: 'check' });
    expect(E.streetComplete(st)).toBe(true);
  });
  it('heads-up street order flips postflop', () => {
    const setup = mkSetup(2);
    const st = E.initState(setup);
    expect(st.nextSeat).toBe(0);
    E.applyAction(st, { seat: 0, type: 'call' });
    E.applyAction(st, { seat: 1, type: 'check' });
    expect(E.streetComplete(st)).toBe(true);
    E.advanceStreet(st, C('Ah7c2d'));
    expect(st.nextSeat).toBe(1);
  });
});

describe('buildReplay — full hand frames', () => {
  it('produces correct frame sequence + pot/stack math', () => {
    const setup = mkSetup(6, { cards: { 0: 'AsKs', 2: 'QhQd' } });
    setup.seats[0].name = 'Hero'; setup.seats[2].name = 'Villain';
    const board = C('Ah7c2dKh3s');
    const actions = [
      { seat: 3, type: 'fold', street: 0 }, { seat: 4, type: 'fold', street: 0 }, { seat: 5, type: 'fold', street: 0 },
      { seat: 0, type: 'raise', amount: 6, street: 0 }, { seat: 1, type: 'fold', street: 0 }, { seat: 2, type: 'call', street: 0 },
      { seat: 2, type: 'check', street: 1 }, { seat: 0, type: 'bet', amount: 8, street: 1 }, { seat: 2, type: 'call', street: 1 },
      { seat: 2, type: 'check', street: 2 }, { seat: 0, type: 'bet', amount: 20, street: 2 }, { seat: 2, type: 'call', street: 2 },
      { seat: 2, type: 'check', street: 3 }, { seat: 0, type: 'bet', amount: 50, street: 3 }, { seat: 2, type: 'call', street: 3 },
    ];
    const f = E.buildReplay(setup, actions, board);
    expect(f.length).toBe(19);
    expect(f[0].kind).toBe('init');
    expect(f[0].pot).toBe(3);
    expect(f[7].kind).toBe('deal');
    expect(f[7].boardDealt).toBe(3);
    expect(f[11].boardDealt).toBe(4);
    expect(f[15].boardDealt).toBe(5);
    expect(f[f.length - 1].pot).toBe(169);
    expect(f[4].label.indexOf('Hero raises to 6')).toBe(0);
    expect(f[6].label.indexOf('Villain calls 4')).toBe(0);
    expect(f[f.length - 1].stacks[0]).toBe(116);
    expect(f[f.length - 1].stacks[2]).toBe(116);
    expect(f[6].boardDealt).toBe(0);
  });
});

describe('all-in runout', () => {
  it('runs the board out when players are all-in', () => {
    const setup = mkSetup(2, { stack: 50, cards: { 0: 'AhAd', 1: 'KsKc' } });
    const board = C('2c7h9dThJs');
    const actions = [
      { seat: 0, type: 'raise', amount: 50, street: 0 },
      { seat: 1, type: 'call', street: 0 },
    ];
    const f = E.buildReplay(setup, actions, board);
    const last = f[f.length - 1];
    expect(last.pot).toBe(100);
    expect(last.boardDealt).toBe(5);
    expect([last.allin[0], last.allin[1]]).toEqual([true, true]);
    expect(f.filter(x => x.kind === 'deal').length).toBe(3);
  });
  it('caps an overbet raise to the stack (short all-in)', () => {
    const setup = mkSetup(3, { stack: 200 });
    setup.seats[0].stack = 5;
    const st = E.initState(setup);
    E.applyAction(st, { seat: 0, type: 'raise', amount: 999 });
    expect(st.stacks[0]).toBe(0);
    expect(st.allin[0]).toBe(true);
  });
});

describe('liveState (builder helper)', () => {
  it('reflects actions taken so far', () => {
    const setup = mkSetup(6);
    const st = E.liveState(setup, [
      { seat: 3, type: 'fold', street: 0 }, { seat: 4, type: 'raise', amount: 6, street: 0 },
    ], []);
    expect(st.nextSeat).toBe(5);
    expect(st.pot).toBe(9);
  });

  it('ignores trailing actions after handOver', () => {
    const setup = mkSetup(3);
    const st = E.liveState(setup, [
      { seat: 0, type: 'fold', street: 0 },
      { seat: 1, type: 'fold', street: 0 },
      { seat: 2, type: 'bet', amount: 50, street: 0 },
    ], []);
    expect(st.handOver).toBe(true);
    expect(st.pot).toBe(2); // BB's uncalled blind portion returned
    expect(st.stacks[2]).toBe(199);
  });
});

describe('short all-in calls & raises', () => {
  it('short call caps at stack and marks all-in', () => {
    const setup = mkSetup(3);
    setup.seats[0].stack = 5;
    const st = E.initState(setup);
    E.applyAction(st, { seat: 1, type: 'raise', amount: 20 });
    const potBefore = st.pot;
    E.applyAction(st, { seat: 0, type: 'call' });
    expect(st.stacks[0]).toBe(0);
    expect(st.allin[0]).toBe(true);
    expect(st.streetContrib[0]).toBe(5);
    expect(st.pot).toBe(potBefore + 5);
    expect(st.toCall).toBe(20);
  });

  it('short all-in caller is skipped for the rest of the hand', () => {
    const setup = mkSetup(3);
    setup.seats[0].stack = 5;
    const st = E.initState(setup);
    E.applyAction(st, { seat: 1, type: 'raise', amount: 20 });
    E.applyAction(st, { seat: 0, type: 'call' });
    expect(E.needsAction(st, 0)).toBe(false);
    expect(st.nextSeat).toBe(2);
    E.applyAction(st, { seat: 2, type: 'call' });
    expect(st.nextSeat).toBe(null); // street closed without revisiting seat 0
    E.advanceStreet(st, C('Ah7c2d'));
    expect(E.needsAction(st, 0)).toBe(false);
    expect(st.nextSeat).toBe(1);
  });

  it('keeps the last full raise after a short all-in and only offers a call or fold to prior actors', () => {
    const setup = mkSetup(6);
    setup.seats[5].stack = 8;
    const st = E.initState(setup);
    E.applyAction(st, { seat: 3, type: 'raise', amount: 6 });
    E.applyAction(st, { seat: 4, type: 'call' });
    E.applyAction(st, { seat: 5, type: 'raise', amount: 8 }); // increment 2 < lastRaiseSize 4
    expect(st.allin[5]).toBe(true);
    expect(st.toCall).toBe(8);
    expect(st.lastRaiseSize).toBe(4);
    expect(E.legalOptions(st, setup)).toMatchObject({ seat: 0, canRaise: true, minRaiseTo: 12 });
    for (const seat of [0, 1, 2]) E.applyAction(st, { seat, type: 'fold' });
    expect(E.legalOptions(st, setup)).toMatchObject({ seat: 3, canCall: true, callAmt: 2, canRaise: false });
    E.applyAction(st, { seat: 3, type: 'call' });
    expect(E.legalOptions(st, setup)).toMatchObject({ seat: 4, canCall: true, callAmt: 2, canRaise: false });
  });

  it('reopens raising once multiple short all-ins add up to a full increment', () => {
    const setup = mkSetup(6);
    setup.seats[5].stack = 8;
    setup.seats[0].stack = 10;
    const st = E.initState(setup);
    E.applyAction(st, { seat: 3, type: 'raise', amount: 6 });
    E.applyAction(st, { seat: 4, type: 'call' });
    E.applyAction(st, { seat: 5, type: 'raise', amount: 8 });
    E.applyAction(st, { seat: 0, type: 'raise', amount: 10 });
    for (const seat of [1, 2]) E.applyAction(st, { seat, type: 'fold' });
    expect(E.legalOptions(st, setup)).toMatchObject({ seat: 3, canRaise: true, minRaiseTo: 14 });
  });

  it('all-in "raise" capped below toCall leaves toCall and lastRaiseSize unchanged', () => {
    const setup = mkSetup(3);
    setup.seats[0].stack = 5;
    const st = E.initState(setup);
    E.applyAction(st, { seat: 1, type: 'raise', amount: 20 });
    const potBefore = st.pot;
    E.applyAction(st, { seat: 0, type: 'raise', amount: 999 }); // capped target 5 < toCall 20
    expect(st.lastRaiseSize).toBe(18);
    expect(st.toCall).toBe(20);
    expect(st.allin[0]).toBe(true);
    expect(st.streetContrib[0]).toBe(5);
    expect(st.pot).toBe(potBefore + 5);
  });

  it('raise to exactly toCall keeps lastRaiseSize but reassigns aggressor (current behavior)', () => {
    const setup = mkSetup(6);
    const st = E.initState(setup);
    E.applyAction(st, { seat: 3, type: 'raise', amount: 6 });
    E.applyAction(st, { seat: 4, type: 'raise', amount: 6 }); // increment 0
    expect(st.lastRaiseSize).toBe(4);
    expect(st.toCall).toBe(6);
    expect(st.aggressor).toBe(4);
  });

  it('buildReplay committed[] matches each seat contribution around a short all-in', () => {
    const setup = mkSetup(3);
    setup.seats[0].stack = 5;
    const actions = [
      { seat: 0, type: 'raise', amount: 5, street: 0 },
      { seat: 1, type: 'raise', amount: 20, street: 0 },
      { seat: 2, type: 'call', street: 0 },
      { seat: 1, type: 'bet', amount: 30, street: 1 },
      { seat: 2, type: 'call', street: 1 },
    ];
    const f = E.buildReplay(setup, actions, C('Ah7c2d'));
    const last = f[f.length - 1];
    expect(last.committed).toEqual([5, 50, 50]);
    expect(last.pot).toBe(105);
    expect(last.stacks).toEqual([0, 150, 150]);
  });
});

describe('minimum raises after the flop', () => {
  it('a full bet reopens the action at stakes below 1', () => {
    const setup = mkSetup(2, { sb: 0.25, bb: 0.5, stack: 50 });
    const st = E.initState(setup);
    E.applyAction(st, { seat: 0, type: 'call' });
    E.applyAction(st, { seat: 1, type: 'check' });
    E.advanceStreet(st);
    E.applyAction(st, { seat: 1, type: 'check' });
    E.applyAction(st, { seat: 0, type: 'bet', amount: 0.5 });
    expect(E.legalOptions(st, setup)).toMatchObject({ seat: 1, canRaise: true, minRaiseTo: 1 });
  });

  it('an all-in below the big blind neither lowers the minimum nor reopens the action', () => {
    const setup = mkSetup(3, { sb: 50, bb: 100, stack: 1000 });
    setup.seats[2].stack = 130;
    const st = E.initState(setup);
    E.applyAction(st, { seat: 0, type: 'call' });
    E.applyAction(st, { seat: 1, type: 'call' });
    E.applyAction(st, { seat: 2, type: 'check' });
    E.advanceStreet(st);
    E.applyAction(st, { seat: 1, type: 'check' });
    E.applyAction(st, { seat: 2, type: 'bet', amount: 30 });
    expect(E.legalOptions(st, setup)).toMatchObject({ seat: 0, canRaise: true, minRaiseTo: 130 });
    E.applyAction(st, { seat: 0, type: 'call' });
    expect(E.legalOptions(st, setup)).toMatchObject({ seat: 1, callAmt: 30, canRaise: false });
  });
});

describe('decimal stakes', () => {
  const start = (stacks) => {
    const setup = mkSetup(stacks.length, { sb: 0.05, bb: 0.1 });
    stacks.forEach((stack, i) => { setup.seats[i].stack = stack; });
    return [E.initState(setup), setup];
  };

  it('closes the street once a raise is called', () => {
    const [st] = start([10, 10]);
    E.applyAction(st, { seat: 0, type: 'raise', amount: 0.45 });
    E.applyAction(st, { seat: 1, type: 'call' });
    expect(st).toMatchObject({ nextSeat: null, pot: 0.9, streetContrib: [0.45, 0.45], stacks: [9.55, 9.55] });
  });

  it('gives an exact minimum raise, and that raise reopens the action', () => {
    const [st, setup] = start([10, 10, 10]);
    E.applyAction(st, { seat: 0, type: 'raise', amount: 0.2 });
    expect(E.legalOptions(st, setup)).toMatchObject({ seat: 1, callAmt: 0.15, minRaiseTo: 0.3 });
    E.applyAction(st, { seat: 1, type: 'raise', amount: 0.3 });
    E.applyAction(st, { seat: 2, type: 'fold' });
    expect(E.legalOptions(st, setup)).toMatchObject({ seat: 0, canRaise: true, minRaiseTo: 0.4 });
  });

  it('leaves nothing behind after an all-in', () => {
    const [st, setup] = start([2.1, 20]);
    E.applyAction(st, { seat: 0, type: 'raise', amount: 0.21 });
    E.applyAction(st, { seat: 1, type: 'raise', amount: 0.8 });
    const { maxTo } = E.legalOptions(st, setup);
    expect(maxTo).toBe(2.1);
    E.applyAction(st, { seat: 0, type: 'raise', amount: maxTo });
    expect(st).toMatchObject({ stacks: [0, 19.2], allin: [true, false], pot: 2.9 });
  });
});

describe('uncalled bets at fold-out', () => {
  it('returns the uncalled raise when everyone folds preflop', () => {
    const setup = mkSetup(6);
    const actions = [
      { seat: 3, type: 'raise', amount: 6, street: 0 },
      { seat: 4, type: 'fold', street: 0 }, { seat: 5, type: 'fold', street: 0 },
      { seat: 0, type: 'fold', street: 0 }, { seat: 1, type: 'fold', street: 0 },
      { seat: 2, type: 'fold', street: 0 },
    ];
    const last = E.buildReplay(setup, actions, []).at(-1);
    expect(last.pot).toBe(5);
    expect(last.stacks[3]).toBe(198);
  });

  it('fold to a flop bet ends the hand immediately', () => {
    const setup = mkSetup(2);
    const actions = [
      { seat: 0, type: 'call', street: 0 }, { seat: 1, type: 'check', street: 0 },
      { seat: 1, type: 'bet', amount: 50, street: 1 }, { seat: 0, type: 'fold', street: 1 },
    ];
    const f = E.buildReplay(setup, actions, C('Ah7c2d'));
    const last = f[f.length - 1];
    expect(last.handOver).toBe(true);
    expect(last.nextSeat).toBe(null);
    expect(f.filter(x => x.kind === 'deal').length).toBe(1);
  });

  it('returns an uncalled flop bet to the bettor', () => {
    const setup = mkSetup(2);
    const actions = [
      { seat: 0, type: 'call', street: 0 }, { seat: 1, type: 'check', street: 0 },
      { seat: 1, type: 'bet', amount: 50, street: 1 }, { seat: 0, type: 'fold', street: 1 },
    ];
    const last = E.buildReplay(setup, actions, C('Ah7c2d')).at(-1);
    expect(last.pot).toBe(4);
    expect(last.stacks[1]).toBe(198);
  });
});

describe('run-it-twice buildReplay', () => {
  it('runTwice skips the auto-runout: no deal frames, boardDealt stays 0', () => {
    const setup = mkSetup(2, { stack: 50, cards: { 0: 'AhAd', 1: 'KsKc' } });
    const actions = [
      { seat: 0, type: 'raise', amount: 50, street: 0 },
      { seat: 1, type: 'call', street: 0 },
    ];
    const f = E.buildReplay(setup, actions, C('2c7h9dThJs'), true);
    expect(f.length).toBe(3);
    expect(f.filter(x => x.kind === 'deal').length).toBe(0);
    expect(f[f.length - 1].boardDealt).toBe(0);
  });
});

describe('init/runout edge branches', () => {
  it('ante felts a short stack at init', () => {
    const setup = mkSetup(6, { ante: 1 });
    setup.seats[1].stack = 1; // SB seat
    const st = E.initState(setup);
    expect(st.allin[1]).toBe(true);
    expect(st.streetContrib[1]).toBe(0); // no blind posted
    expect(st.committed[1]).toBe(1);
    expect(st.pot).toBe(8); // 6 antes + bb 2, no sb
    expect(E.needsAction(st, 1)).toBe(false);
    expect(st.nextSeat).toBe(3);
  });

  it('short BB posts a partial blind but toCall stays the full bb', () => {
    const setup = mkSetup(6);
    setup.seats[2].stack = 1;
    const st = E.initState(setup);
    expect(st.streetContrib[2]).toBe(1);
    expect(st.allin[2]).toBe(true);
    expect(st.toCall).toBe(2);
    E.applyAction(st, { seat: 3, type: 'call' });
    expect(st.streetContrib[3]).toBe(2);
  });

  it('partial 3-card board: all-in runout stops after the flop', () => {
    const setup = mkSetup(2, { stack: 50, cards: { 0: 'AhAd', 1: 'KsKc' } });
    const actions = [
      { seat: 0, type: 'raise', amount: 50, street: 0 },
      { seat: 1, type: 'call', street: 0 },
    ];
    const f = E.buildReplay(setup, actions, C('2c7h9d'));
    expect(f.filter(x => x.kind === 'deal').length).toBe(1);
    expect(f[f.length - 1].boardDealt).toBe(3);
  });

  it('river all-in adds no extra frames', () => {
    const setup = mkSetup(2);
    const actions = [
      { seat: 0, type: 'call', street: 0 }, { seat: 1, type: 'check', street: 0 },
      { seat: 1, type: 'check', street: 1 }, { seat: 0, type: 'check', street: 1 },
      { seat: 1, type: 'check', street: 2 }, { seat: 0, type: 'check', street: 2 },
      { seat: 1, type: 'bet', amount: 198, street: 3 }, { seat: 0, type: 'call', street: 3 },
    ];
    const f = E.buildReplay(setup, actions, C('2c7h9dThJs'));
    expect(f.length).toBe(12); // init + 3 deals + 8 actions
    expect(f[f.length - 1].kind).toBe('action');
    expect(f.filter(x => x.kind === 'deal').length).toBe(3);
  });

  it('skipped streets emit one deal frame each with correct names', () => {
    const setup = mkSetup(2);
    const actions = [
      { seat: 0, type: 'call', street: 0 }, { seat: 1, type: 'check', street: 0 },
      { seat: 1, type: 'check', street: 2 }, // flop absent from the data
    ];
    const f = E.buildReplay(setup, actions, C('2c7h9dTh'));
    const deals = f.filter(x => x.kind === 'deal');
    expect(deals.length).toBe(2);
    expect(deals.map(d => d.streetName)).toEqual(['Flop', 'Turn']);
    expect(deals.map(d => d.boardDealt)).toEqual([3, 4]);
  });

  it('shows a street that was dealt but has no action', () => {
    const actions = [
      { seat: 0, type: 'call', street: 0 }, { seat: 1, type: 'check', street: 0 },
      { seat: 1, type: 'check', street: 1 }, { seat: 0, type: 'check', street: 1 },
      { seat: 1, type: 'check', street: 2 }, { seat: 0, type: 'check', street: 2 },
    ];
    const last = (count) => E.buildReplay(mkSetup(2), actions.slice(0, count), C('2c7h9dThJs')).at(-1);
    expect(last(6)).toMatchObject({ label: 'River dealt', street: 3, boardDealt: 5 });
    expect(last(5)).toMatchObject({ label: 'BB checks', boardDealt: 4 }); // BTN is still to act on the turn
  });

  it('cents labels divide by 100 with two decimals', () => {
    const setup = mkSetup(2, { sb: 50, bb: 200 });
    setup.cents = true;
    const actions = [
      { seat: 0, type: 'call', street: 0 }, { seat: 1, type: 'check', street: 0 },
      { seat: 1, type: 'bet', amount: 200, street: 1 },
      { seat: 0, type: 'raise', amount: 600, street: 1 },
    ];
    const f = E.buildReplay(setup, actions, C('Ah7c2d'));
    expect(f[1].label).toBe('BTN calls 1.50');
    expect(f[4].label).toBe('BB bets 2.00');
    expect(f[5].label).toBe('BTN raises to 6.00');
  });

  it('shows no amount for a call that costs nothing', () => {
    const setup = mkSetup(2);
    setup.seats[1].stack = 1;
    setup.posts = [{ type: 3, seat: 0, amount: 1 }, { type: 2, seat: 1, amount: 1 }];
    const last = E.buildReplay(setup, [{ seat: 0, type: 'call', amount: 2, street: 0 }], []).at(-1);
    expect(last).toMatchObject({ label: 'BTN calls', pot: 2 });
  });
});

describe('equity sanity (engine used by replayer)', () => {
  it('AA vs KK ≈ 82/18', () => {
    const r = calculate([{ kind: 'hand', hand: C('AsAd') }, { kind: 'hand', hand: C('KsKc') }], [], { sims: 40000 });
    near(r.perPlayer[0].equity, 82, 3);
    near(r.perPlayer[1].equity, 18, 3);
  });
  it('AKs two pair ≈ 90% vs QQ on AK2', () => {
    const r = calculate([{ kind: 'hand', hand: C('AsKs') }, { kind: 'hand', hand: C('QhQd') }], C('AhKd2c'), { sims: 30000 });
    near(r.perPlayer[0].equity, 90, 3);
  });
  it('equity swings once the ace flops', () => {
    const heroVsQQ = (board) =>
      calculate([{ kind: 'hand', hand: C('AsKs') }, { kind: 'hand', hand: C('QhQd') }], board, { sims: 20000 }).perPlayer[0].equity;
    const pre = heroVsQQ([]);
    const flopHit = heroVsQQ(C('Ah7c2d'));
    near(pre, 46, 4);
    expect(flopHit).toBeGreaterThan(pre + 20);
  });
});

describe('label helpers', () => {
  it('posLabel falls back to P{n} when a seat has no position', () => {
    const setup = { seats: [{ pos: 'BTN' }, {}] };
    expect(E.posLabel(setup, 0)).toBe('BTN');
    expect(E.posLabel(setup, 1)).toBe('P2');
  });

  it('nameOrPos prefers the name, then the position, then P{n}', () => {
    const setup = { seats: [{ name: 'Ada', pos: 'BTN' }, { name: '', pos: 'SB' }, {}] };
    expect(E.nameOrPos(setup, 0)).toBe('Ada');
    expect(E.nameOrPos(setup, 1)).toBe('SB');
    expect(E.nameOrPos(setup, 2)).toBe('P3');
  });
});

describe('live actor counting', () => {
  it('liveActorCount excludes folded and all-in players while activeCount does not', () => {
    const setup = mkSetup(4, { stack: 100 });
    const st = E.initState(setup);
    E.applyAction(st, { seat: 3, type: 'raise', amount: 100 }); // UTG jams all-in
    E.applyAction(st, { seat: 0, type: 'fold' });               // BTN folds
    expect(E.activeCount(st)).toBe(3);      // seats 1, 2, 3 still in the hand
    expect(E.liveActorCount(st)).toBe(2);   // seat 3 all-in and seat 0 folded are excluded
  });
});

describe('legalOptions call-only boundary', () => {
  it('facing a bet with a stack equal to the amount owed allows a call but not a raise', () => {
    const setup = mkSetup(2);
    setup.seats[1].stack = 10; // posts bb 2, leaving 8 behind
    const st = E.initState(setup);
    E.applyAction(st, { seat: 0, type: 'raise', amount: 10 }); // owe becomes 8 = remaining stack
    const o = E.legalOptions(st, setup);
    expect(o.seat).toBe(1);
    expect(o.canCall).toBe(true);
    expect(o.callAmt).toBe(8);
    expect(o.canRaise).toBe(false);
    expect(o.maxTo).toBe(10);
  });
});

describe('multi-way checked-down showdown', () => {
  it('a limped, checked-down 3-way hand deals every street and reaches showdown', () => {
    const setup = mkSetup(3, { cards: { 0: 'AsKs', 1: 'QhQd', 2: '7c2d' } });
    const actions = [
      { seat: 0, type: 'call', street: 0 }, { seat: 1, type: 'call', street: 0 }, { seat: 2, type: 'check', street: 0 },
      { seat: 1, type: 'check', street: 1 }, { seat: 2, type: 'check', street: 1 }, { seat: 0, type: 'check', street: 1 },
      { seat: 1, type: 'check', street: 2 }, { seat: 2, type: 'check', street: 2 }, { seat: 0, type: 'check', street: 2 },
      { seat: 1, type: 'check', street: 3 }, { seat: 2, type: 'check', street: 3 }, { seat: 0, type: 'check', street: 3 },
    ];
    const f = E.buildReplay(setup, actions, C('2h7d9cThJs'));
    expect(f.filter(x => x.kind === 'deal').map(d => d.boardDealt)).toEqual([3, 4, 5]);
    const last = f.at(-1);
    expect(last.kind).toBe('action');
    expect(last.handOver).toBe(false); // showdown reached, nobody folded out
    expect(last.folded.filter(Boolean)).toHaveLength(0); // all three still in at showdown
    expect(last.boardDealt).toBe(5);
    expect(last.pot).toBe(6); // BTN completes to 2, SB completes, BB checks
  });
});

describe('recorded blind posts', () => {
  const table = (posts, more) => ({ sb: 50, bb: 100, seats: [1000, 1000, 1000, 1000].map(stack => ({ stack })), posts, ...more });
  const posts = [{ type: 3, seat: 1, amount: 50 }, { type: 2, seat: 2, amount: 100 }];

  it('starts the betting behind the big blind and names the seats by their posts', () => {
    expect(E.initState(table(posts))).toMatchObject({ pot: 150, nextSeat: 3, toCall: 100, streetContrib: [0, 50, 100, 0] });
    expect(E.positionsForSetup(table(posts))).toEqual(['BTN', 'SB', 'BB', 'UTG']);
    expect(E.positionsForSetup(table([posts[1]]))).toEqual(['BTN', 'UTG', 'BB', 'CO']);
    const small = (n, list) => E.positionsForSetup({ ...table(list), seats: Array(n).fill({ stack: 1000 }) });
    expect(small(3, posts)).toEqual(['BTN', 'SB', 'BB']);
    expect(small(2, [{ type: 3, seat: 0, amount: 50 }, { type: 2, seat: 1, amount: 100 }])).toEqual(['BTN', 'BB']);
  });

  const add = (type, seat, amount) => table([...posts, { type, seat, amount }]);
  it.each([
    ['no list', table({})],
    ['no big blind level', table(posts, { bb: 0 })],
    ['half a chip as the level', table(posts, { bb: 100.5 })],
    ['no big blind', table([posts[0]])],
    ['two big blinds', add(2, 3, 100)],
    ['two small blinds', add(3, 3, 50)],
    ['two live posts by one player', add(4, 2, 100)],
    ['two dead posts by one player', table([...posts, { type: 5, seat: 3, amount: 50 }, { type: 5, seat: 3, amount: 50 }])],
    ['a post by an empty seat', add(4, 9, 100)],
    ['a post by a player who sits out', table([...posts, { type: 4, seat: 3, amount: 100 }], { seats: [{ stack: 1000 }, { stack: 1000 }, { stack: 1000 }, { stack: 1000, sittingOut: true }] })],
    ['half a chip', table([{ ...posts[0], amount: 50.5 }, posts[1]])],
    ['a post of nothing', add(5, 3, 0)],
    ['a live post above the big blind', add(4, 3, 150)],
    ['a straddle that does not raise the price', add('straddle', 3, 100)],
    ['a second straddle below the first', table([...posts, { type: 'straddle', seat: 3, amount: 400 }, { type: 'straddle', seat: 0, amount: 300 }])],
    ['a blind that the ante has used up', table(posts, { ante: 950 })],
    ['a blind that a big blind ante has used up', table(posts, { antes: [0, 0, 950, 0] })],
  ])('refuses %s', (_, setup) => {
    expect(() => E.initState(setup)).toThrow('Invalid blind posts');
  });
});

describe('who can still act', () => {
  it('leaves out a player whose last chips went into the ante', () => {
    const setup = { sb: 50, bb: 100, ante: 100, seats: [{ stack: 100 }, { stack: 1000 }, { stack: 1000 }] };
    expect(E.initState(setup)).toMatchObject({ pot: 450, nextSeat: 1, allin: [true, false, false] });
  });

  it('starts every street with the smallest raise again', () => {
    const setup = { sb: 50, bb: 100, seats: [{ stack: 5000 }, { stack: 5000 }] };
    const st = E.liveState(setup, [{ seat: 0, type: 'raise', amount: 900, street: 0 }, { seat: 1, type: 'call', street: 0 },
      { seat: 1, type: 'check', street: 1 }, { seat: 0, type: 'bet', amount: 100, street: 1 }], C('Qs7c2d'));
    expect(E.legalOptions(st, setup)).toMatchObject({ seat: 1, canRaise: true, callAmt: 100, minRaiseTo: 200 });
  });

  it('offers no raise against a player who is all-in', () => {
    const setup = { sb: 50, bb: 100, seats: [{ stack: 500 }, { stack: 5000 }] };
    const st = E.liveState(setup, [{ seat: 0, type: 'raise', amount: 500, street: 0 }], []);
    expect(E.legalOptions(st, setup)).toMatchObject({ seat: 1, canCall: true, callAmt: 400, canRaise: false });
  });
});

// Plays random hands through the options that the builder offers.
it('keeps every chip and closes each round with equal bets, whatever the players do', () => {
  let seed = 1;
  const pick = n => (seed = (seed * 48271) % 2147483647) % n;
  for (let hand = 0; hand < 500; hand++) {
    const setup = { sb: 50, bb: 100, ante: pick(3) * 10, seats: Array.from({ length: 2 + pick(5) }, () => ({ stack: 20 + pick(3000) })) };
    const chips = setup.seats.reduce((sum, s) => sum + s.stack, 0);
    const st = E.initState(setup);
    const check = () => {
      expect(st.stacks.reduce((a, b) => a + b, 0) + st.pot, 'hand ' + hand).toBe(chips);
      expect(st.committed.reduce((a, b) => a + b, 0)).toBe(st.pot);
      expect(Math.min(...st.stacks)).toBeGreaterThanOrEqual(0);
    };
    check();
    while (!st.handOver && st.street < 4) {
      while (st.nextSeat != null) {
        const o = E.legalOptions(st, setup);
        const moves = [o.canCheck ? 'check' : 'fold', ...(o.canCall ? ['call', 'call'] : []), ...(o.canBet ? ['bet'] : []), ...(o.canRaise ? ['raise'] : [])];
        const type = moves[pick(moves.length)], least = type === 'bet' ? o.minBet : o.minRaiseTo;
        E.applyAction(st, { seat: o.seat, type, amount: least + pick(o.maxTo - least + 1) });
        check();
      }
      const price = Math.max(...st.streetContrib);
      if (!st.handOver) st.streetContrib.forEach((n, i) => expect(st.folded[i] || st.allin[i] || n === price, 'hand ' + hand).toBe(true));
      if (!st.handOver) E.advanceStreet(st, []);
    }
  }
});
