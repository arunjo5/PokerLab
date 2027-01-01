// Replayer engine — pure poker betting logic + playback frame derivation.
// No React, no DOM.
import { dealtIn } from './handFormat.js';

// Seat order ALWAYS starts at the button (index 0), going clockwise:
// BTN, SB, BB, then early→late. Labels chosen per table size.
const POS_BY_COUNT = {
  2: ['BTN', 'BB'],                 // heads-up: BTN posts the small blind
  3: ['BTN', 'SB', 'BB'],
  4: ['BTN', 'SB', 'BB', 'UTG'],
  5: ['BTN', 'SB', 'BB', 'UTG', 'CO'],
  6: ['BTN', 'SB', 'BB', 'UTG', 'HJ', 'CO'],
  7: ['BTN', 'SB', 'BB', 'UTG', 'MP', 'HJ', 'CO'],
  8: ['BTN', 'SB', 'BB', 'UTG', 'UTG1', 'MP', 'HJ', 'CO'],
  9: ['BTN', 'SB', 'BB', 'UTG', 'UTG1', 'MP', 'LJ', 'HJ', 'CO'],
  10: ['BTN', 'SB', 'BB', 'UTG', 'UTG1', 'UTG2', 'MP', 'LJ', 'HJ', 'CO'],
};

const STREET_NAMES = ['Preflop', 'Flop', 'Turn', 'River'];
const STREET_BOARD = [0, 3, 4, 5]; // cards visible entering each street index

function positionsForCount(n) {
  return (POS_BY_COUNT[n] || POS_BY_COUNT[9].slice(0, n)).slice();
}
function blindSeats(n) {
  return n === 2 ? { sb: 0, bb: 1 } : { sb: 1, bb: 2 };
}

// Keep action and payout indices stable when the export includes spectators.
// If the button is vacant, position the button at the prior active seat.
function dealtOrder(setup) {
  const order = setup.seats.flatMap((seat, i) => dealtIn(seat) ? [i] : []);
  if (order.length && order[0] !== 0) order.unshift(order.pop());
  return order;
}

// Only nonstandard imports need a posting list. These codes match PokerNow.
// A dead post is money in the pot, but gives no credit toward a call.
export const POST = { BB: 2, SB: 3, LIVE: 4, DEAD: 5, STRADDLE: 'straddle' };

function validPosts(setup) {
  const { posts, seats } = setup;
  if (posts === undefined) return true;
  if (!Array.isArray(posts) || !Array.isArray(seats) || posts.length > 4 * seats.length ||
      !Number.isSafeInteger(setup.bb) || setup.bb <= 0) return false;
  const live = new Map(), dead = new Map();
  const remaining = seats.map((seat, i) => seat?.stack -
    (setup.antes?.length ? setup.antes[i] || 0 : setup.ante || 0));
  let bb = 0, sb = 0, price = setup.bb;
  for (const post of posts) {
    if (!post || !Object.values(POST).includes(post.type)) return false;
    const { type, seat, amount } = post;
    if (!Number.isInteger(seat) || !dealtIn(seats[seat]) || !Number.isSafeInteger(amount) || amount <= 0) return false;
    const seen = type === POST.DEAD ? dead : live;
    // A straddle names the seat's total, including a blind or straddle it already posted.
    const prior = type === POST.STRADDLE ? seen.get(seat) || 0 : 0;
    if (seen.has(seat) && !prior) return false;
    if (!(remaining[seat] >= amount - prior)) return false;
    remaining[seat] -= amount - prior;
    seen.set(seat, amount);
    if (type === POST.BB) bb++;
    if (type === POST.SB) sb++;
    if (type === POST.STRADDLE) {
      if (amount <= price) return false;
      price = amount;
    } else if (type !== POST.DEAD && amount > setup.bb) return false;
  }
  return bb === 1 && sb <= 1;
}

function positionsForSetup(setup) {
  const order = dealtOrder(setup);
  const labels = setup.seats.map(() => 'Out');
  const positions = positionsForCount(order.length);
  if (!setup.posts) {
    order.forEach((seat, i) => { labels[seat] = positions[i] || 'Out'; });
    return labels;
  }
  const bb = setup.posts.find(p => p.type === POST.BB).seat;
  const sb = setup.posts.find(p => p.type === POST.SB)?.seat;
  labels[order[0]] = 'BTN';
  labels[bb] = 'BB';
  if (sb != null && order.length > 2) labels[sb] = 'SB';
  // A vacant SB leaves an extra early-position player. Retain the usual
  // cut-off and button labels instead of moving everyone one seat over.
  const others = order.filter(i => labels[i] === 'Out');
  const field = POS_BY_COUNT[others.length + 3]?.slice(3) || ['UTG', 'UTG1', 'UTG2', 'UTG+3', 'MP', 'LJ', 'HJ', 'CO'];
  others.forEach((seat, i) => { labels[seat] = field[i]; });
  return labels;
}

// Typed stakes can have decimals. Rounding every sum keeps equal amounts equal.
export const round = n => Math.round(n * 1e4) / 1e4;

function pay(st, seat, amount, dead = false) {
  const paid = Math.min(amount, st.stacks[seat]);
  st.stacks[seat] = round(st.stacks[seat] - paid);
  if (!dead) st.streetContrib[seat] = round(st.streetContrib[seat] + paid);
  st.committed[seat] = round(st.committed[seat] + paid);
  st.pot = round(st.pot + paid);
  if (st.stacks[seat] === 0) st.allin[seat] = true;
}

function initState(setup) {
  const N = setup.seats.length;
  const order = dealtOrder(setup);
  const st = {
    N,
    button: order[0] ?? 0,
    stacks: setup.seats.map(s => Number(s.stack) || 0),
    committed: Array(N).fill(0),
    streetContrib: Array(N).fill(0),
    folded: setup.seats.map(seat => !dealtIn(seat)),
    allin: Array(N).fill(false),
    acted: Array(N).fill(false),
    street: 0,
    boardDealt: 0,
    toCall: 0,
    minBet: Number(setup.bb) || 1,
    lastRaiseSize: Number(setup.bb) || 1,
    pot: Number(setup.dead) || 0, // money from no seat
    aggressor: null,
    handOver: false,
  };
  // setup.antes (per seat) covers a big-blind ante; setup.ante is the whole table
  const antes = Array.isArray(setup.antes) && setup.antes.length ? setup.antes : null;
  const ante = Number(setup.ante) || 0;
  if (antes || ante > 0) {
    for (let i = 0; i < N; i++) {
      if (st.folded[i]) continue;
      const want = antes ? Number(antes[i]) || 0 : ante;
      if (want > 0) pay(st, i, want, true);
    }
  }
  if (order.length < 2) {
    st.handOver = true;
    st.nextSeat = null;
    return st;
  }
  st.toCall = Number(setup.bb) || 0;
  if (setup.posts !== undefined) {
    if (!validPosts(setup)) throw new Error('Invalid blind posts');
    st.aggressor = setup.posts.find(p => p.type === POST.BB).seat;
    for (const { seat, amount, type } of setup.posts) {
      const prior = type === POST.STRADDLE ? st.streetContrib[seat] : 0;
      pay(st, seat, amount - prior, type === POST.DEAD);
      if (type === POST.STRADDLE) {
        st.aggressor = seat;
        st.lastRaiseSize = Math.max(st.lastRaiseSize, amount - st.toCall);
        st.toCall = amount;
      }
    }
  } else {
    const blinds = blindSeats(order.length);
    st.aggressor = order[blinds.bb];
    pay(st, order[blinds.sb], Number(setup.sb) || 0);
    pay(st, st.aggressor, st.toCall);
  }
  continueBetting(st, st.aggressor);
  return st;
}

// Does this seat still owe an action this street?
function needsAction(st, seat) {
  if (st.folded[seat] || st.allin[seat]) return false;
  if (st.streetContrib[seat] < st.toCall) return true; // owes chips, so must answer
  if (st.acted[seat]) return false;
  return liveActorCount(st) > 1; // last player with chips has nobody to act against
}

function findNext(st, fromSeat) {
  for (let i = 1; i <= st.N; i++) {
    const cand = (fromSeat + i) % st.N;
    if (needsAction(st, cand)) return cand;
  }
  return null;
}

function continueBetting(st, fromSeat) {
  // A short BB sets the normal price while several players can act. The
  // last player with chips only has to match the actual live wager.
  if (liveActorCount(st) <= 1) st.toCall = Math.min(st.toCall, Math.max(...st.streetContrib));
  st.nextSeat = findNext(st, fromSeat);
  if (st.nextSeat == null) settleUncalled(st);
}

// whatever the top street contribution had over the next one was never called:
// everyone else folded or was all-in for less, so it goes back
function settleUncalled(st) {
  let top = -1, high = 0, second = 0;
  for (let i = 0; i < st.N; i++) {
    const c = st.streetContrib[i];
    if (c > high) { second = high; high = c; top = i; }
    else if (c > second) second = c;
  }
  const refund = high - second;
  if (top < 0 || refund <= 0 || st.folded[top]) return;
  pay(st, top, -refund);
  if (st.stacks[top] > 0) st.allin[top] = false;
}

function activeCount(st) {
  let c = 0;
  for (let i = 0; i < st.N; i++) if (!st.folded[i]) c++;
  return c;
}

// Players who can still act voluntarily (not folded / not all-in)
function liveActorCount(st) {
  let c = 0;
  for (let i = 0; i < st.N; i++) if (!st.folded[i] && !st.allin[i]) c++;
  return c;
}

function legalOptions(st, setup) {
  const seat = st.nextSeat;
  if (seat == null) return null;
  const stack = st.stacks[seat];
  const owe = round(st.toCall - st.streetContrib[seat]);
  const callAmt = Math.min(Math.max(owe, 0), stack);
  const canCheck = owe <= 0;
  const canCall = owe > 0 && stack > 0;
  const facingBet = st.toCall > 0;
  const minRaiseTo = round(st.toCall + st.lastRaiseSize);
  const maxTo = round(st.streetContrib[seat] + stack); // all-in total
  return {
    seat,
    stack,
    canFold: facingBet,                 // folding when you can check is allowed but discouraged; hide it
    canCheck,
    canCall,
    callAmt,
    canBet: !facingBet && stack > 0,
    canRaise: facingBet && !st.acted[seat] && stack > owe && liveActorCount(st) > 1,
    minBet: Math.min(Number(setup.bb) || 1, stack),
    minRaiseTo: Math.min(minRaiseTo, maxTo),
    maxTo,
    toCall: st.toCall,
    streetContrib: st.streetContrib[seat],
    pot: st.pot,
  };
}

// Apply one action mutating st. action = { seat, type, amount }
// type ∈ fold | check | call | bet | raise (amount = raise/bet TARGET total this street)
function applyAction(st, action) {
  const seat = action.seat;
  const type = action.type;
  if (type === 'fold') {
    st.folded[seat] = true;
    st.acted[seat] = true;
  } else if (type === 'check') {
    st.acted[seat] = true;
  } else if (type === 'call') {
    pay(st, seat, Math.max(st.toCall - st.streetContrib[seat], 0));
    st.acted[seat] = true;
  } else if (type === 'bet' || type === 'raise') {
    pay(st, seat, action.amount - st.streetContrib[seat]);
    const target = st.streetContrib[seat]; // the stack caps the amount
    const raiseIncrement = round(target - st.toCall);
    if (raiseIncrement >= st.lastRaiseSize) st.lastRaiseSize = raiseIncrement;
    st.toCall = Math.max(st.toCall, target);
    st.aggressor = seat;
    // A short all-in still requires a response. Only reopen raising for
    // players facing a full increment since they acted, including a series
    // of small all-ins that add up to a full raise.
    for (let i = 0; i < st.N; i++) {
      if (i !== seat && !st.folded[i] && !st.allin[i] &&
          round(st.toCall - st.streetContrib[i]) >= st.lastRaiseSize) st.acted[i] = false;
    }
    st.acted[seat] = true;
  }

  if (activeCount(st) <= 1) {
    settleUncalled(st);
    st.handOver = true;
    st.nextSeat = null;
    return;
  }
  continueBetting(st, seat);
}

function streetComplete(st) {
  if (st.handOver) return true;
  return st.nextSeat == null;
}

function advanceStreet(st, _board) {
  st.street += 1;
  st.boardDealt = STREET_BOARD[st.street] != null ? STREET_BOARD[st.street] : st.boardDealt;
  for (let i = 0; i < st.N; i++) { st.streetContrib[i] = 0; st.acted[i] = false; }
  st.toCall = 0;
  st.lastRaiseSize = st.minBet;
  st.aggressor = null;
  st.nextSeat = findNext(st, st.button); // postflop: first live seat clockwise from button
}

function snapshot(st, meta) {
  return Object.assign({
    stacks: st.stacks.slice(),
    committed: st.committed.slice(),
    streetContrib: st.streetContrib.slice(),
    folded: st.folded.slice(),
    allin: st.allin.slice(),
    pot: st.pot,
    street: st.street,
    boardDealt: st.boardDealt,
    toCall: st.toCall,
    nextSeat: st.nextSeat,
    ...(st.nextSeat != null && st.acted[st.nextSeat] && { raiseLocked: st.nextSeat }),
    handOver: st.handOver,
  }, meta);
}

function posLabel(setup, seat) {
  if (setup.posts) return positionsForSetup(setup)[seat];
  if (setup.seats.some(s => !dealtIn(s))) {
    const order = dealtOrder(setup);
    return POS_BY_COUNT[order.length]?.[order.indexOf(seat)] || 'Out';
  }
  return (setup.seats[seat] && setup.seats[seat].pos) || `P${seat + 1}`;
}
function nameOrPos(setup, seat) {
  const s = setup.seats[seat];
  return (s && s.name) ? s.name : posLabel(setup, seat);
}

// Build human-readable action description (computed AFTER apply, using pre-state values passed in).
function describeAction(setup, action, pre) {
  const who = nameOrPos(setup, action.seat);
  // PokerNow hands hold amounts in cents (real money — 2 decimals); chips otherwise.
  const m = (x) => setup.cents ? (x / 100).toFixed(2) : Math.round(x * 100) / 100;
  switch (action.type) {
    case 'fold': return `${who} folds`;
    case 'check': return `${who} checks`;
    case 'call': {
      const owe = pre.toCall - pre.streetContrib;
      const amt = Math.min(Math.max(owe, 0), pre.stack);
      return amt ? `${who} calls ${m(amt)}` : `${who} calls`;
    }
    case 'bet': return `${who} bets ${m(action.amount)}`;
    case 'raise': return `${who} raises to ${m(action.amount)}`;
    default: return who;
  }
}

// Full replay → ordered frames for playback. When runTwice is set the board is
// NOT auto-dealt at the all-in — the replayer runs each board out itself.
function buildReplay(setup, actions, board, runTwice) {
  const st = initState(setup);
  const frames = [];
  frames.push(snapshot(st, {
    kind: 'init',
    label: 'Blinds posted',
    actingSeat: null,
    streetName: 'Preflop',
  }));

  for (const act of actions) {
    // Deal streets up to this action's street.
    while (st.street < (act.street || 0) && !st.handOver) {
      advanceStreet(st, board);
      frames.push(snapshot(st, {
        kind: 'deal',
        label: `${STREET_NAMES[st.street]} dealt`,
        actingSeat: null,
        streetName: STREET_NAMES[st.street],
      }));
    }
    const pre = {
      toCall: st.toCall,
      streetContrib: st.streetContrib[act.seat],
      stack: st.stacks[act.seat],
    };
    const label = describeAction(setup, act, pre);
    applyAction(st, act);
    frames.push(snapshot(st, {
      kind: 'action',
      label,
      actingSeat: act.seat,
      actionType: act.type,
      streetName: STREET_NAMES[st.street],
    }));
  }

  // Deal the rest of the board once the betting is closed.
  if (!runTwice && !st.handOver && st.nextSeat == null && activeCount(st) >= 2) {
    while (st.boardDealt < 5 && board.length >= STREET_BOARD[st.street + 1]) {
      advanceStreet(st, board);
      frames.push(snapshot(st, {
        kind: 'deal',
        label: `${STREET_NAMES[st.street]} dealt`,
        actingSeat: null,
        streetName: STREET_NAMES[st.street],
      }));
    }
  }

  return frames;
}

// Live state for the builder (whose turn, legal options, completion).
function liveState(setup, actions, board) {
  const st = initState(setup);
  for (const act of actions) {
    while (st.street < (act.street || 0) && !st.handOver) advanceStreet(st, board);
    applyAction(st, act);
    if (st.handOver) break;
  }
  return st;
}

export const ReplayEngine = {
  POS_BY_COUNT, STREET_NAMES, STREET_BOARD,
  positionsForCount, positionsForSetup, validPosts, blindSeats, dealtOrder,
  initState, applyAction, advanceStreet, streetComplete,
  legalOptions, liveState, buildReplay,
  activeCount, liveActorCount, needsAction, findNext,
  posLabel, nameOrPos,
};
