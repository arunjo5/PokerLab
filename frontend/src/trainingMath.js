import { cardToId, evaluate7, expandRangeKey, RANK } from './pokerEngine.js';

export const round = n => Math.round(n * 10) / 10;
const share = ({ wins, ties, total }) => 100 * (wins + ties / 2) / total;

function showdown() {
  const stats = { wins: 0, ties: 0, total: 0 };
  return {
    add(hero, other, board) {
      const a = evaluate7(...hero, ...board), b = evaluate7(...other, ...board);
      if (a > b) stats.wins++;
      if (a === b) stats.ties++;
      stats.total++;
    },
    result: () => ({ ...stats, equity: share(stats) }),
  };
}

// With both hands exposed, 45 cards remain on the flop and 44 on the
// turn. Unordered turn/river pairs have identical showdown weights.
export function exactEquity(hand, other, board) {
  const a = hand.map(cardToId), b = other.map(cardToId), table = board.map(cardToId);
  const known = new Set([...a, ...b, ...table]);
  if (a.length !== 2 || b.length !== 2 || ![3, 4].includes(table.length) ||
      known.size !== table.length + 4 || known.has(NaN)) throw new Error('Invalid equity matchup');
  const stats = showdown();
  for (let i = 0; i < 52; i++) if (!known.has(i)) {
    if (table.length === 4) stats.add(a, b, [...table, i]);
    else for (let j = i + 1; j < 52; j++) if (!known.has(j)) stats.add(a, b, [...table, i, j]);
  }
  return stats.result();
}

function available(key, known) {
  return expandRangeKey(key).filter(pair => pair.every(c => !known.has(cardToId(c))));
}

// A class with one remaining combo carries one sixth the weight of an
// unblocked pocket pair. Accumulating counts also keeps split pots exact.
export function exactRangeEquity(hand, keys, board, limit = Infinity) {
  const known = new Set(hand.concat(board).map(cardToId));
  const groups = [], hands = [];
  const stats = { wins: 0, ties: 0, total: 0 };
  for (const key of new Set(keys)) {
    const pairs = available(key, known);
    if (!pairs.length) continue;
    for (const pair of pairs) {
      const { wins, ties, total, equity } = exactEquity(hand, pair, board);
      hands.push(equity);
      stats.wins += wins;
      stats.ties += ties;
      stats.total += total;
    }
    groups.push({ key, count: pairs.length });
    if (groups.length === limit) break;
  }
  if (!groups.length) throw new Error('No legal opponent combinations');
  return { ...stats, groups, hands, equity: share(stats) };
}

export function riverShare(hand, board, keys) {
  const a = hand.map(cardToId), table = board.map(cardToId);
  const known = new Set([...a, ...table]);
  const stats = showdown();
  for (const key of keys) {
    for (const pair of available(key, known)) stats.add(a, pair.map(cardToId), table);
  }
  return stats.result();
}

function matches(query, board, pair) {
  const [a, b] = pair.map(c => RANK[c.v]);
  const ranks = board.map(c => RANK[c.v]);
  const cards = [...board, ...pair];
  switch (query) {
    case 'set': return a === b && ranks.includes(a);
    case 'overpair': return a === b && a > Math.max(...ranks);
    case 'two pair': return a !== b && ranks.includes(a) && ranks.includes(b);
    case 'full house': return isFullHouse(cards);
    case 'straight': {
      const present = new Set([...ranks, a, b]);
      if (present.has(14)) present.add(1);
      for (let low = 1; low <= 10; low++) if ([0, 1, 2, 3, 4].every(n => present.has(low + n))) return true;
      return false;
    }
    case 'flush':
    case 'flush draw': {
      const most = Math.max(...pair.map(c => cards.filter(x => c.s === x.s).length));
      return query === 'flush' ? most >= 5 : most === 4;
    }
    default: throw new Error('Unknown range question');
  }
}

// Some questions are on the turn, so a seven-card evaluator cannot be used.
function isFullHouse(cards) {
  if (cards.length === 7) return (evaluate7(...cards.map(cardToId)) >>> 20) === 6;
  const counts = new Map();
  for (const c of cards) counts.set(c.v, (counts.get(c.v) || 0) + 1);
  const [top, next] = [...counts.values()].sort((a, b) => b - a);
  return top === 3 && next >= 2;
}

export function qualifyingKeys(query, hand, board, keys) {
  const known = new Set(hand.concat(board).map(cardToId));
  return keys.filter(key => available(key, known).some(pair => matches(query, board, pair)));
}

export function percentage(value, difficulty, detail) {
  const tolerance = { basic: 5, intermediate: 3, advanced: 1 }[difficulty];
  const target = round(value) + '%';
  return {
    kind: 'percent', options: [],
    solution: { category: 'math', value, tolerance, target, detail: detail + ' Allow ±' + tolerance + ' percentage points.' },
  };
}

export function sizingTask({ plan, fraction, note, street }, stack, pot, difficulty) {
  let prompt, amount, exact, detail;
  if (plan === 'plan') {
    const next = street === 'flop' ? 'turn' : 'river';
    // Keep a legal bet available even with only five big blinds behind.
    const ratio = Math.min(fraction, Math.floor((stack - 1) * 100 / (pot + 2)) / 100);
    prompt = 'Size a bet so a call leaves a ' + Math.round(ratio * 100) + '% pot shove on the ' + next + '.';
    exact = (stack - ratio * pot) / (1 + 2 * ratio);
    amount = round(exact);
    detail = 'After a call the stack is ' + round(stack - amount) + ' bb and the pot is ' +
      round(pot + 2 * amount) + ' bb. Dividing gives about ' +
      round(100 * (stack - amount) / (pot + 2 * amount)) + '% of the pot.';
  } else {
    const cap = Math.round(fraction * 100) + '% pot';
    if (plan === 'ceiling') {
      prompt = 'They call up to ' + cap + ' and fold above it. Maximize value.';
      amount = Math.min(stack, Math.floor(pot * fraction * 10 + 1e-8) / 10);
      detail = 'Round the call ceiling down to a legal bet in 0.1 bb steps.';
    } else {
      prompt = 'They fold at ' + cap + ' or more. Find the cheapest successful bluff.';
      amount = Math.max(1, Math.ceil(pot * fraction * 10 - 1e-8) / 10);
      detail = 'Round the fold threshold up to the next legal 0.1 bb step when needed.';
    }
  }
  const tolerance = plan === 'plan' ? ({ basic: .05, intermediate: .025, advanced: 0 }[difficulty] * amount) : 0;
  const target = 'Bet ' + amount + ' bb';
  return { prompt, solution: { category: 'math', value: 'bet', size: amount, exact, tolerance, target, detail: detail + ' ' + note } };
}
