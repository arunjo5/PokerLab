// Parse a PokerNow JSON export into hands the replayer can play:
//   { heroId, hands: [{ number, summary, replay:{ setup, actions, board } }] }
// Cash stays in hundredths of its currency. Tournament chips stay in whole units.
// pokernowCsv.js feeds the same raw hands from the text log.

import { POST, ReplayEngine } from './replayerEngine.js';
import { cardToId, evaluate7 } from './pokerEngine.js';
import { CURRENCIES, dealtIn, formatForCount } from './handFormat.js';
import { STATS_VERSION } from './sessionStats.js';

// Winners of one board among the showdown contenders, splitting `amount` (cents).
function boardResult(board, contenders, seats, amount) {
  const b = board.map(cardToId);
  let best = -1, winners = [];
  for (const seat of contenders) {
    const [h0, h1] = seats[seat].cards;
    const s = evaluate7(cardToId(h0), cardToId(h1), b[0], b[1], b[2], b[3], b[4]);
    if (s > best) { best = s; winners = [seat]; }
    else if (s === best) winners.push(seat);
  }
  const share = Math.round(amount / winners.length);
  const out = {};
  for (const seat of winners) out[seat] = share;
  return out;
}

const EV = {
  CHECK: 0, CALL: 7, BET_RAISE: 8,
  DEAL: 9, WIN: 10, FOLD: 11, SHOW: 12, END: 15, UNCALLED: 16, BOUNTY: 18, CASH_OUT: 'cashOut',
};
const postTypes = new Set(Object.values(POST));
export const BOMB = 1; // the first forced bet of a bomb pot, the others "call" it

// Keep ordinary replays compact and backward compatible. If the export
// records any posts, only fall back to the implicit blinds when both the
// seats and the amounts agree. A missing SB is a real vacant position.
function applyPosts(setup, hand, seatIndex) {
  if (hand.invalidPosts) return false;
  const posts = [];
  for (const { payload } of hand.events) {
    if (!postTypes.has(payload.type)) continue;
    const seat = seatIndex.get(payload.seat);
    if (seat == null || !Number.isSafeInteger(payload.value) || payload.value <= 0) return false;
    // A returning player can also occupy a blind. The extra live event
    // specifies their new total, including the blind already paid.
    const prior = payload.type === POST.LIVE && posts.find(p =>
      p.seat === seat && (p.type === POST.SB || p.type === POST.BB));
    if (prior) {
      if (payload.value < prior.amount) return false;
      prior.amount = payload.value;
    } else {
      posts.push({ type: payload.type, seat, amount: payload.value });
    }
    // In PokerNow JSON the exported stack already excludes dead money.
    // The CSV stack line precedes the posts. Replay starts before both.
    if (payload.type === POST.DEAD && !hand.stackBeforeDead) setup.seats[seat].stack += payload.value;
  }
  if (!posts.length) return true;
  const order = ReplayEngine.dealtOrder(setup);
  const blinds = ReplayEngine.blindSeats(order.length);
  if (posts.length === 2 &&
      posts.some(p => p.type === POST.SB && p.seat === order[blinds.sb] && p.amount === setup.sb) &&
      posts.some(p => p.type === POST.BB && p.seat === order[blinds.bb] && p.amount === setup.bb)) return true;
  if (!ReplayEngine.validPosts({ ...setup, posts })) return false;
  setup.posts = posts;
  return true;
}

// A missing blind and a dead post can cancel out in the pot total. For
// unusual postings, independently check each seat against the export.
// Live wagers are street totals, dead chips and refunds are separate.
function matchesContributions(setup, events, seatIndex, last) {
  const street = setup.seats.map(() => 0);
  const paid = setup.seats.map((s, i) => s.sittingOut ? 0 :
    Math.min(s.stack, setup.antes ? setup.antes[i] : setup.ante));
  let refund = false;
  for (const { payload: p } of events) {
    if (p.type === EV.DEAL) { street.fill(0); continue; }
    const i = seatIndex.get(p.seat);
    if (p.type === EV.WIN) {
      if (i == null || last.folded[i]) return false;
    } else if (p.type === EV.UNCALLED) {
      if (i == null || !(p.value > 0)) return false;
      paid[i] -= p.value;
      refund = true;
    } else if (p.type === POST.DEAD) {
      paid[i] += p.value;
    } else if (postTypes.has(p.type) || p.type === EV.CALL || p.type === EV.BET_RAISE) {
      if (i == null || p.value < street[i]) return false;
      paid[i] += p.value - street[i];
      street[i] = p.value;
    }
  }
  // Some exports omit the final uncalled return. The replay can refund
  // one live seat in that case, but never charge a seat extra.
  return paid.every((amount, i) => {
    if (last.committed[i] === amount) return true;
    if (refund || last.folded[i] || !(amount > last.committed[i])) return false;
    refund = true;
    return true;
  });
}

// PokerNow lists its simulated rake as event 19.
function statedRake(h) {
  return h.events.reduce((sum, { payload: p }) => p.type === 19 ? sum + (Number(p.value) || 0) : sum, 0);
}

function toCard(str) {
  return { v: str[0], s: str[1] }; // 'Qc' -> {v:'Q',s:'c'}
}

function money(v, setup) {
  return setup.cents ? (setup.currency || '$') + (v / 100) : String(v);
}

// Occupied seats in clockwise order starting at the button.
function seatOrder(players, dealerSeat) {
  const phys = players.map((p) => p.seat).sort((a, b) => a - b);
  let i = phys.indexOf(dealerSeat);
  if (i < 0) {
    // dead button on an empty seat — use the occupied seat just before it
    i = -1;
    for (let k = 0; k < phys.length; k++) if (phys[k] < dealerSeat) i = k;
    if (i < 0) i = phys.length - 1;
  }
  return phys.slice(i).concat(phys.slice(0, i));
}

// Bomb pots, Omaha and other games have no hold'em decisions to measure.
export function sideGame(h) {
  if (h.bombPot) return 'Bomb pot';
  if (!h.gameType || h.gameType === 'th') return h.doubleBoard ? 'Double board hand' : null;
  return /^(?:plo|omaha)/.test(h.gameType) ? 'Omaha hand' : 'Other game';
}

// Their chips still count. Add up one player's result from the log alone, or
// null if chips are missing.
export function chipResult(h, id) {
  const net = {};
  let street = {}, pot = 0;
  let outside = (h.dead || 0) - (h.rake || 0); // money that enters or leaves beside the players
  for (const p of h.players) net[p.seat] = -Math.min(p.stack, (h.antes ? h.antes[p.seat] : h.ante) || 0);
  for (const { payload: p } of h.events) {
    const { type, seat, value } = p;
    if (type === EV.DEAL) street = {};
    if (type === EV.WIN) pot += value;
    if (type === EV.CASH_OUT) outside += value;
    if (type === EV.WIN || type === EV.UNCALLED || type === EV.CASH_OUT) net[seat] += value;
    if (type === POST.DEAD) net[seat] -= value;
    else if (type === BOMB || postTypes.has(type) || type === EV.CALL || type === EV.BET_RAISE) {
      net[seat] += (street[seat] || 0) - value; // wagers are street totals
      street[seat] = value;
    }
    for (const [to, amount] of p.receivedBounties || []) net[to] += amount;
    for (const [from, amount] of p.paidBounties || []) net[from] -= amount;
  }
  const seat = h.players.find(p => p.id === id)?.seat;
  const players = h.players.filter(dealtIn).length;
  const off = Object.values(net).reduce((sum, n) => sum + n, -outside);
  // PokerStars and GGPoker set h.rake. A split pot can lose a cent there.
  if (seat == null || !(h.rake == null ? [0, -statedRake(h)].includes(off) : Math.abs(off) <= 1)) return null;
  return { valid: true, number: parseInt(h.number, 10), stats: {
    v: STATS_VERSION, hero: seatOrder(h.players, h.dealerSeat).indexOf(seat), pos: null, players, format: formatForCount(players),
    bb: h.bigBlind || 0, cents: h.cents !== false, ...(CURRENCIES.includes(h.currency) ? { currency: h.currency } : {}),
    vpip: false, pfr: false, tbOpp: false, tb: false, flop: false, sd: false, wsd: false, agg: 0, calls: 0, net: net[seat], pot,
  } };
}

export function convertHand(h, heroId, roster, members) {
  if (sideGame(h)) return null;
  const players = h.players || [];
  if (players.length < 2) return null;

  const order = seatOrder(players, h.dealerSeat);
  const physToIdx = new Map(order.map((s, i) => [s, i]));
  const bySeat = new Map(players.map((p) => [p.seat, p]));

  // hole cards from players[].hand, plus any showdown reveals
  const cardsBySeat = new Map();
  for (const p of players) {
    if (Array.isArray(p.hand) && p.hand[0] && p.hand[1]) {
      cardsBySeat.set(p.seat, [toCard(p.hand[0]), toCard(p.hand[1])]);
    }
  }
  // Cards turned over one at a time arrive as ['As', null] and [null, 'Ah'].
  const shown = new Map();
  for (const { payload: p } of h.events) {
    if (p.type !== EV.SHOW || !Array.isArray(p.cards) || cardsBySeat.has(p.seat)) continue;
    const cards = [0, 1].map(i => p.cards[i] || shown.get(p.seat)?.[i]);
    shown.set(p.seat, cards);
    if (cards[0] && cards[1]) cardsBySeat.set(p.seat, cards.map(toCard));
  }
  // the text log's "Your hand is" names no one; it belongs to whoever the user says they are,
  // unless that player showed other cards
  const heroP = heroId == null ? undefined : players.find((p) => p.id === heroId);
  if (heroP && !cardsBySeat.has(heroP.seat) && !h.notOwner?.has(heroP.id) &&
      Array.isArray(h.yourHand) && h.yourHand.length === 2) {
    cardsBySeat.set(heroP.seat, [toCard(h.yourHand[0]), toCard(h.yourHand[1])]);
  }

  const seats = order.map(physSeat => {
    const p = bySeat.get(physSeat);
    return {
      name: members?.get(String(p.id))?.name || p.name || '',
      ...(p.sittingOut || p.sitOut || p.dealtIn === false ? { sittingOut: true } : {}),
      ...(p.away && { away: true }), // dealt in, but the site folds for this player
      stack: p.stack || 0,
      cards: cardsBySeat.get(physSeat) || null,
    };
  });

  const setup = {
    sb: h.smallBlind || 0,
    bb: h.bigBlind || 0,
    ante: h.ante || 0,
    // cash amounts are in cents (the replayer divides by 100); tournament chips are whole
    cents: h.cents !== false,
    ...(CURRENCIES.includes(h.currency) ? { currency: h.currency } : {}),
    seats,
  };
  // a big-blind ante is posted by one seat, so it rides per seat
  if (h.antes) setup.antes = order.map((physSeat) => Number(h.antes[physSeat]) || 0);
  if (h.dead > 0) setup.dead = h.dead; // a GG cash drop, in the pot before the deal
  const postsValid = applyPosts(setup, h, physToIdx);
  const labels = ReplayEngine.positionsForSetup(setup);
  seats.forEach((seat, i) => { seat.pos = labels[i]; });

  // type 7/8 aren't reliably call vs bet, so classify by the committed value
  // vs the current street bet: over it is a bet/raise, otherwise a call.
  const actions = [];
  const board = [];
  const run1ByStreet = {}; // street (1=flop,2=turn,3=river) -> cards, for run-twice reconstruction
  const laterRuns = { 2: {}, 3: {} };
  const wonBySeat = {};     // seat index -> total chips collected this hand (cents)
  const wonByRun = [{}, {}, {}]; // the same for each runout
  const bounty = {};        // seat index -> chips won or paid for a 7-2 win, outside the pot
  const cashOut = {};       // seat index -> money an all-in cash-out added or took, outside the pot
  let street = 0;
  let streetBet = setup.posts?.findLast(p => p.type === POST.STRADDLE)?.amount ?? setup.bb;
  let winTotal = 0;

  for (const e of h.events) {
    const p = e.payload;
    const idx = physToIdx.get(p.seat);
    switch (p.type) {
      case EV.CHECK:
        actions.push({ seat: idx, type: 'check', street });
        break;
      case EV.CALL:
      case EV.BET_RAISE:
        if (p.value > streetBet) {
          actions.push({ seat: idx, type: streetBet > 0 ? 'raise' : 'bet', amount: p.value, street });
          streetBet = p.value;
        } else {
          actions.push({ seat: idx, type: 'call', amount: p.value, street });
        }
        break;
      case EV.FOLD:
        actions.push({ seat: idx, type: 'fold', street });
        break;
      case EV.DEAL:
        if (Array.isArray(p.cards)) {
          const cards = p.cards.map(toCard);
          if (laterRuns[p.run]) {
            laterRuns[p.run][p.turn] = cards; // hand was run twice or three times
          } else {
            run1ByStreet[p.turn] = cards;
            street = p.turn; // 1=flop, 2=turn, 3=river — run 1 drives the action streets
            for (const c of cards) board.push(c);
            streetBet = 0;
          }
        }
        break;
      case EV.WIN:
        winTotal += p.value || 0;
        if (idx != null) {
          const run = wonByRun[p.runNumber - 1] || wonByRun[0];
          for (const won of [wonBySeat, run]) won[idx] = (won[idx] || 0) + (p.value || 0);
        }
        break;
      case EV.CASH_OUT:
        if (idx != null) cashOut[idx] = (cashOut[idx] || 0) + p.value;
        break;
      case EV.UNCALLED:
        break; // both sides return uncalled bets; nothing to track
      case EV.BOUNTY:
        for (const [list, sign] of [[p.receivedBounties, 1], [p.paidBounties, -1]]) {
          for (const [seat, amount] of list || []) {
            const i = physToIdx.get(seat);
            if (i != null) bounty[i] = (bounty[i] || 0) + sign * amount;
          }
        }
        break;
      default:
        break;
    }
  }

  // Run it twice: the other boards share the streets dealt before the all-in
  // (a later run only re-deals from the divergence point onward).
  const [board2, board3] = Object.values(laterRuns).map(run =>
    Object.keys(run).length ? [1, 2, 3].flatMap(st => run[st] || run1ByStreet[st] || []) : null);

  // rebuild and compare to the log's payout (both return uncalled bets, so the pot
  // less rake should equal it); mismatch = mis-parse
  const rake = Number(h.rake) || 0;
  let valid = false;
  let runResults = null;
  try {
    const frames = ReplayEngine.buildReplay(setup, actions, board);
    const last = frames[frames.length - 1];
    // A stated rake explains a payout that is short by exactly that amount.
    const short = last.pot - rake - winTotal;
    const difference = short === statedRake(h) ? 0 : short;
    // GGPoker can drop a cent when it splits a pot. PokerNow is exact.
    valid = postsValid && (setup.posts
      ? Math.abs(difference) <= (h.rake == null ? 0 : 1) && matchesContributions(setup, h.events, physToIdx, last)
      : Math.abs(difference) <= 1);
    if (setup.posts && last.pot === 0) {
      // A walk with only a BB has no prize. Some logs only record the
      // uncalled return. Require evidence before reporting a known zero.
      const [bb] = setup.posts;
      const refunded = h.events.some(({ payload: p }) => p.type === EV.UNCALLED &&
        physToIdx.get(p.seat) === bb.seat && p.value === bb.amount);
      valid = valid && setup.posts.length === 1 && last.handOver && !last.folded[bb.seat] &&
        actions.every(a => a.type === 'fold') && (refunded || wonBySeat[bb.seat] === 0);
      if (valid) wonBySeat[bb.seat] = 0;
    }

    // Run it twice: use the run named with each payout. If the log names none,
    // award half the pot per board to that board's winner(s) and only keep it
    // if the split reconciles with the payouts.
    const twice = board.length === 5 && board2?.length === 5;
    const paid = wonByRun.filter(won => Object.keys(won).length);
    if (twice && paid.length > 1) {
      runResults = paid.map((won, i) => ({ run: i + 1, won }));
    } else if (twice && !board3) {
      const contenders = [];
      for (let i = 0; i < seats.length; i++) {
        if (!last.folded[i] && seats[i].cards && seats[i].cards.length === 2) contenders.push(i);
      }
      if (contenders.length >= 2) {
        const r1 = boardResult(board, contenders, seats, winTotal / 2);
        const r2 = boardResult(board2, contenders, seats, winTotal / 2);
        const sum = {};
        for (const m of [r1, r2]) for (const k in m) sum[k] = (sum[k] || 0) + m[k];
        const keys = new Set([...Object.keys(sum), ...Object.keys(wonBySeat)]);
        let ok = true;
        for (const k of keys) if (Math.abs((sum[k] || 0) - (wonBySeat[k] || 0)) > 2) ok = false;
        if (ok) runResults = [{ run: 1, won: r1 }, { run: 2, won: r2 }];
      }
    }
  } catch {
    valid = false;
  }

  // summary for the picker list; the hero's seat index rides on the replay for stats
  const heroSeat = heroId == null ? undefined : players.find((p) => p.id === heroId);
  const heroIdx = heroSeat ? physToIdx.get(heroSeat.seat) : null;
  const heroCards = heroSeat ? cardsBySeat.get(heroSeat.seat) || null : null;
  const names = [];
  if (heroSeat) names.push(seats[heroIdx].name);
  for (const s of order) {
    const nm = seats[physToIdx.get(s)].name;
    if (!heroSeat || s !== heroSeat.seat) names.push(nm);
  }

  return {
    number: parseInt(h.number, 10),
    valid,
    summary: {
      stakes: `${money(setup.sb, setup)}/${money(setup.bb, setup)}`,
      players: names,
      heroCards: heroCards || null,
      board: board.slice(),
      potLabel: winTotal ? `${money(winTotal, setup)} pot` : null,
      runTwice: !!board2,
    },
    replay: { setup, actions, board, board2, ...(board3 && { board3 }), won: wonBySeat, runResults, hero: heroIdx == null ? null : heroIdx,
      ...(Object.keys(bounty).length > 0 && { bounty }),
      ...(Object.keys(cashOut).length > 0 && { cashOut }),
      ...(heroId != null && heroIdx == null && { heroAbsent: true }),
      ...(members?.size && { refs: order.map(n => members.get(String(bySeat.get(n).id))?.ref || null) }),
      ...(roster && { roster: order.map(phys => {
        const id = bySeat.get(phys).id;
        if (id == null) return null;
        if (!roster.has(id)) roster.set(id, roster.size);
        return roster.get(id);
      }) }),
    },
  };
}

export const isDeal = hand => Array.isArray(hand?.players) && hand.players.length >= 2;

// The roster and the player picker count the same deals.
export function isHoldemDeal(hand) {
  return isDeal(hand) && (!hand.gameType || hand.gameType === 'th');
}

// Distinct players + how many hands each was dealt into; names can change, so keep the most-used.
export function rosterFromHands(rawHands) {
  const byId = new Map();
  for (const h of rawHands) {
    if (!isHoldemDeal(h)) continue;
    const seen = new Set();
    for (const p of h.players) {
      if (!p || p.sittingOut || p.sitOut || p.dealtIn === false || p.stack === 0 || p.id == null || !String(p.id).trim() || seen.has(p.id)) continue;
      seen.add(p.id);
      let rec = byId.get(p.id);
      if (!rec) { rec = { id: p.id, count: 0, names: new Map() }; byId.set(p.id, rec); }
      rec.count++;
      const nm = typeof p.name === 'string' ? p.name.trim() : '';
      if (nm) rec.names.set(nm, (rec.names.get(nm) || 0) + 1);
    }
  }
  const roster = [];
  for (const rec of byId.values()) {
    let name = '', best = -1;
    for (const [nm, c] of rec.names) if (c > best) { best = c; name = nm; }
    roster.push({ id: rec.id, name: name || 'Unknown', count: rec.count });
  }
  roster.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return roster;
}

// Hands the given player was dealt into, pivoted around them.
export function convertHandsFor(rawHands, heroId) {
  const out = [];
  for (const h of rawHands || []) {
    if (!Array.isArray(h.players) || !h.players.some((p) => p && p.id === heroId)) continue;
    try {
      const conv = convertHand(h, heroId);
      if (conv) out.push(conv);
    } catch {
      // skip an unparseable hand, keep the rest
    }
  }
  return out;
}

// Every convertible hand, pivoted around the exporter — for importing without a player filter.
export function convertAllHands(rawHands, pivotId) {
  const out = [];
  // Distinguish players with the same display name if the log has no owner.
  const roster = pivotId == null ? new Map() : null;
  for (const h of rawHands || []) {
    try {
      const conv = convertHand(h, pivotId, roster);
      if (conv) out.push(conv);
    } catch {
      // skip an unparseable hand, keep the rest
    }
  }
  return out;
}

// PokerNow numbers a straddle 6. Everything after this uses POST.STRADDLE.
function readStraddle(hand) {
  if (!Array.isArray(hand?.events)) return;
  const posts = hand.events.filter(e => e?.payload?.type === 6);
  for (const { payload } of posts) payload.type = POST.STRADDLE;
  // Better to skip a straddled hand than to replay it without the post.
  if (hand.straddleSeat != null && !posts.length) hand.invalidPosts = true;
}

// Parse + validate the export and pull the player roster.
export function parsePokerNowLog(jsonText) {
  let data;
  try {
    data = JSON.parse(jsonText);
  } catch {
    throw new Error('NOT_JSON');
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.hands)) {
    throw new Error('NOT_POKERNOW');
  }
  data.hands.forEach(readStraddle);
  return {
    gameId: data.gameId ?? data.tableId,
    startedAt: data.startedAt ?? data.sessionStartAt ?? data.createdAt,
    exportHeroId: data.playerId ?? null,
    players: rosterFromHands(data.hands),
    rawHands: data.hands,
  };
}
