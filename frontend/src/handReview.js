import { cardToId, evaluate7, RANK } from './pokerEngine.js';
import { POST, ReplayEngine as E, round } from './replayerEngine.js';
import { CAT_NAME } from './solverEngine.js';

const ACTIONS = ['check', 'bet', 'raise', 'call', 'fold'];
const chips = n => Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER;

// Only flag a river check-back when the player's cards actually improve the
// board. Be conservative on paired boards and when the board itself plays.
function valueHand(cards, board) {
  if (cards.length !== 2) return null;
  const score = evaluate7(...cards.concat(board).map(cardToId));
  const category = score >>> 20;
  if (category < 2) return null;
  const high = (score >>> 16) & 15;
  const ranks = board.map(c => RANK[c.v]);
  const suited = board.every(c => c.s === board[0].s);
  if (category === 2 && new Set(ranks).size < 5) return null;
  if ((category === 3 || category === 7) && !cards.some(c => RANK[c.v] === high)) return null;
  if (category === 6 && ranks.filter(r => r === high).length === 3 &&
      ranks.filter(r => r === ((score >>> 12) & 15)).length === 2) return null;
  if ((category === 4 || (category === 8 && suited)) && new Set(ranks).size === 5 &&
      ranks.every(r => (r <= high && r > high - 5) || (high === 5 && r === 14))) return null;
  if (category === 5 && suited && !cards.some(c => c.s === board[0].s && RANK[c.v] > Math.min(...ranks))) return null;
  const name = CAT_NAME[category].toLowerCase();
  return [4, 5, 6, 8].includes(category) ? 'a ' + name : name;
}

// Rank opportunities by stakes in big blinds, then give extra weight to
// specific lines worth studying. Never use the winner or future cards.
function classify(d, st, hero, cards, bb, vpip) {
  const { type, street, pot, call, paid, eligiblePot } = d;
  const streetName = E.STREET_NAMES[street].toLowerCase();
  // Only the part of a wager that an active opponent could match is at risk.
  const cover = st.stacks.reduce((max, stack, i) => i === hero || st.folded[i] ? max
    : Math.max(max, stack + st.streetContrib[i] - st.streetContrib[hero]), 0);
  const risk = Math.min(paid, cover);
  const size = Math.max(call, risk) / bb;
  const weight = Math.round(8 * Math.log2(1 + size + eligiblePot / (4 * bb)));
  const flag = (category, reason, detail, priority = 20) => ({ category, reason, detail, score: priority + weight });
  if (!street && type === 'fold' && cards.length === 2) {
    const [a, b] = cards.map(c => RANK[c.v]);
    if ((a === b && a >= 11) || (Math.max(a, b) === 14 && Math.min(a, b) === 13)) {
      return flag('fold', 'Premium hand folded',
        'Compare the opening and reraising ranges with the effective stacks. Which hands would you continue with here?', 45);
    }
  }
  if (street === 3 && type === 'check' && E.liveActorCount(st) > 1 && E.findNext(st, hero) === hero) {
    const made = valueHand(cards, d.board);
    if (made) return flag('value', 'Possible missed value',
      `You checked back with ${made}. Which weaker hands could have called a small river bet?`, 35);
  }
  if ((type === 'call' || type === 'fold') && call > 0) {
    // A routine preflop fold to a shove is usually uninteresting. Revisit it
    // if the player already entered the pot voluntarily.
    const involved = street > 0 || vpip;
    const expensive = size >= 10 || (!street && size >= 8) ||
      // PokerNow rounds a half-pot bet down, so compare whole percents.
      (street > 0 && size >= 4 && Math.round(100 * call / (eligiblePot - call)) >= (street === 3 ? 50 : 100));
    const allIn = call === st.stacks[hero];
    if (involved && (expensive || (size >= 2 && allIn))) {
      const reason = allIn && type === 'call' ? 'All-in call' : `Large ${streetName} ${type}`;
      const cost = Number(size.toFixed(1)) + ' bb';
      return flag(type, reason, street === 3
        ? `A call costs ${cost}. Which value hands and bluffs would bet this much?`
        : `A call costs ${cost}. Compare the price with the opposing range and consider any players still to act.`, 30);
    }
  }
  if (street && type === 'bet' && risk > pot && pot > 0) {
    return flag('bet', `${E.STREET_NAMES[street]} overbet`,
      `You risked ${Math.round(100 * risk / pot)}% of the pot. Which hands call this size, and which would continue against a smaller bet?`, 25);
  }
  if (type === 'raise' && (street ? size >= 4 || risk >= pot : size >= 8)) {
    return flag('raise', `Large ${streetName} raise`,
      'Compare raising with calling. Which hands can continue against this size, and how much is left to play for?');
  }
  if (street && (eligiblePot >= 40 * bb || size >= 15)) {
    return flag('pot', `Large pot on the ${streetName}`,
      'Compare the remaining stacks with the pot. How does the action on earlier streets narrow each range?', 10);
  }
  return { category: 'routine', score: 0, reason: `${E.STREET_NAMES[street]} ${type}`, detail: '' };
}

// Walk the same actions and street transitions as buildReplay, keeping only
// hero decisions. Each transition adds one frame, including each street deal.
export function screenHand(replay, hero) {
  const { setup, actions, board = [], won } = replay || {};
  const seats = setup?.seats;
  if (!Array.isArray(seats) || seats.length < 2 || seats.length > 10 ||
      !Number.isInteger(hero) || hero < 0 || hero >= seats.length ||
      !Array.isArray(actions) || actions.length > 512 || !Array.isArray(board) ||
      !E.STREET_BOARD.includes(board.length)) return null;
  if (!chips(setup.bb) || !setup.bb || !chips(setup.sb ?? 0) || !chips(setup.ante ?? 0) || !chips(setup.dead ?? 0) ||
      (setup.antes != null && (!Array.isArray(setup.antes) || !setup.antes.every(chips)))) return null;
  const seen = new Set();
  function validCard(c) {
    if (typeof c?.v !== 'string' || typeof c.s !== 'string') return false;
    const id = cardToId(c);
    if (!Number.isInteger(id) || seen.has(id)) return false;
    seen.add(id);
    return true;
  }
  if (!board.every(validCard)) return null;
  for (const s of seats) {
    if (!chips(s?.stack) || (s.cards != null &&
        (!Array.isArray(s.cards) || ![0, 2].includes(s.cards.length) || !s.cards.every(validCard)))) return null;
  }
  const player = seats[hero];
  if (!player.stack || player.sittingOut || player.sitOut || player.dealtIn === false) return null;

  let st;
  try { st = E.initState(setup); } catch { return null; }
  const decisions = [];
  let frame = 0, vpip = false;
  for (const action of actions) {
    const { street = 0, type, seat, amount } = action || {};
    if (st.handOver || !Number.isInteger(street) || street < st.street || street > 3 ||
        board.length < E.STREET_BOARD[street] || !ACTIONS.includes(type) ||
        !Number.isInteger(seat) || seat < 0 || seat >= seats.length || st.folded[seat] || st.allin[seat]) return null;
    while (st.street < street) { E.advanceStreet(st, board); frame++; }
    const invested = st.streetContrib[seat];
    const call = Math.min(st.stacks[seat], Math.max(0, round(st.toCall - invested)));
    // PokerNow asks the last player with chips to call a blind that is all-in
    // for no more than theirs. Nothing is owed, so this is not a decision.
    if (type === 'call' && st.nextSeat == null && E.liveActorCount(st) <= 1) {
      E.applyAction(st, action);
      frame++;
      continue;
    }
    const aggressive = type === 'bet' || type === 'raise';
    if ((st.acted[seat] && !call) || (type === 'call' && !call) || (type === 'check' && call) ||
        (type === 'raise' && !st.toCall) || (type === 'bet' && st.toCall) ||
        (aggressive && (!chips(amount) || amount <= st.toCall || round(amount - invested) > st.stacks[seat]))) return null;
    if (seat === hero && !player.away) {
      const paid = aggressive ? amount - invested : type === 'call' ? call : 0;
      if (!street && paid > 0) vpip = true;
      // A short call cannot win unmatched chips or an opposing side pot.
      // Earlier streets and dead money, including antes, are already in play.
      const excess = st.streetContrib.reduce((sum, n) => sum + Math.max(0, n - invested - call), 0);
      const eligiblePot = round(st.pot - excess);
      const price = call > 0 ? 100 * call / (eligiblePot + call) : null;
      const d = { frame, street, type, pot: st.pot, eligiblePot, call, paid, price, board: board.slice(0, st.boardDealt) };
      decisions.push({ ...d, ...classify(d, st, hero, player.cards || [], setup.bb, vpip) });
    }
    E.applyAction(st, action);
    frame++;
  }
  // With no small blind, a walk returns the entire big blind. Only a
  // confirmed zero award to that seat settles a zero pot.
  const post = setup.posts?.length === 1 ? setup.posts[0] : null;
  const payouts = won && typeof won === 'object' ? Object.values(won) : [];
  const refundedWalk = post?.type === POST.BB && st.handOver && !st.folded[post.seat] &&
    st.pot === 0 && st.street === 0 && actions.every(a => a.type === 'fold') &&
    payouts.length === 1 && won[post.seat] === 0;
  // A short blind can also put the table all-in before anyone acts. A big
  // blind returned in full can still win a dead small blind or a cash drop.
  const forced = (st.committed[hero] > 0 || won?.[hero] > 0) && (st.handOver || st.allin[hero] ||
    (st.nextSeat == null && E.liveActorCount(st) <= 1));
  if (!decisions.length && !refundedWalk && !forced && !player.away) return null;
  const settled = refundedWalk || (st.pot > 0 && payouts.every(chips) && payouts.some(n => n > 0));
  const net = settled ? (won[hero] ?? 0) + (replay.bounty?.[hero] || 0) + (Number(replay.cashOut?.[hero]) || 0) - st.committed[hero] : null;
  return { decisions, net, pot: st.pot, vpip };
}
