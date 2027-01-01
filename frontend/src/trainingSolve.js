import { cardToId } from './pokerEngine.js';
import { cardsToKey, comboCardsFor, rangeKey } from './solverEngine.js';

const allKeys = new Set(Array.from({ length: 169 }, (_, i) => rangeKey(Math.floor(i / 13), i % 13)));
const broad = 'AA KK QQ JJ TT 99 88 77 66 55 44 33 22 AKs AQs AJs ATs A9s A5s A4s KQs KJs KTs QJs QTs JTs T9s 98s 87s 76s 65s 54s AKo AQo AJo KQo KJo QJo'.split(' ');
const betting = 'AA KK QQ JJ TT 99 88 77 66 55 44 33 22 AKs AQs AJs ATs A5s KQs KJs QJs JTs T9s 98s 87s 76s 65s AKo AQo KQo'.split(' ');
export { broad as openRange, betting as facingRange };
const unique = keys => [...new Set(keys)].filter(k => allKeys.has(k));
const eps = 1e-8;
// The EV of a single hand settles much later than the exploitability of a range.
const ITERATIONS = 2048;

// Illustrative postflop priors by starting table, before exposed cards are
// removed. Keep ranges bounded so repeated river solves fit in a web worker.
const short = { wide: broad, narrow: betting };
const rangesByFormat = {
  'short-handed': short,
  'heads-up': {
    wide: unique([...broad, ...'A8s A7s A6s A3s A2s K9s K8s K7s K6s K5s Q9s Q8s J9s J8s T8s 97s 86s 75s 64s 53s ATo A9o A8o A5o KTo QTo JTo T9o 98o'.split(' ')]),
    narrow: unique([...betting, ...'ATs A9s A4s A3s KTs QTs T8s 97s 86s 75s 54s AJo ATo KJo QJo JTo'.split(' ')]),
  },
  'full-ring': {
    wide: broad.filter(k => !['A9s', 'A4s', 'QTs', '54s', 'KJo', 'QJo'].includes(k)),
    narrow: betting.filter(k => !['22', '33', '44', '65s', '76s', 'KQo'].includes(k)),
  },
};

export function studyRanges(format) {
  return rangesByFormat[format] || short;
}

export function trainingRanges(drill) {
  const cards = drill.seats?.[drill.hero]?.cards || [];
  const { wide, narrow } = studyRanges(drill.format);
  return {
    hero: unique([...(drill.heroRange || wide), cardsToKey(...cards)]),
    villain: unique(drill.range || (drill.call ? narrow : wide)),
  };
}

function sizes(pot, stack, unit, custom) {
  const amounts = [pot / 2, pot, custom].filter(Boolean).map(n => Math.round(n * unit) / unit);
  return [...new Set(amounts)].filter(n => n >= 1 && n < stack - eps)
    .sort((a, b) => a - b)
    .map((n, i) => ({ id: 'b' + i, pct: n * 100 / pot, on: true }));
}

// The full Solver starts at the beginning of the street. Training instead
// conditions both ranges on what was already known at the current decision.
function riverSetup(drill, hero, ours, theirs, spot, custom) {
  const river = drill.river;
  if (river && river.players !== 2) return null;
  const pot = river?.pot ?? drill.pot - drill.call;
  if (!(pot > 0)) return null;
  const opening = river?.opening ?? drill.call;
  // The results show the replies to one bet size, so offer the one that was bet.
  // An all-in needs no size of its own.
  const made = opening < spot.stack - eps ? [{ id: 'b0', pct: opening * 100 / pot, on: true }] : [];
  return {
    board: drill.board, spot: { ...spot, pot, betSizes: opening ? made : spot.betSizes },
    oopSide: { kind: 'range', keys: hero ? theirs : ours },
    ipSide: { kind: 'range', keys: hero ? ours : theirs },
    ...(custom && { exploit: { mode: 'exploit', source: { kind: 'custom' }, villain: hero ? 'OOP' : 'IP', custom } }),
  };
}

export function trainingSolve(drill, answer, ranges = trainingRanges(drill)) {
  const { seats, board, config, call, sizing } = drill;
  const mine = seats?.[drill.hero], other = seats?.[drill.villain];
  const unsupported = { note: 'EV requires a heads-up river decision with both of your cards.' };
  if (drill.street !== 'river' || drill.kind !== 'action' || !answer || !mine || !other || mine === other ||
      seats.filter(s => !s.folded).length !== 2 || mine.folded || other.folded ||
      mine.cards?.length !== 2 || board?.length !== 5) return unsupported;
  if (drill.mode === 'sizing' && drill.solution?.category === 'math') {
    return { note: 'This exercise sets an exact response to your bet. River EV would assume a different strategy.' };
  }
  const blocked = new Set([...mine.cards, ...board].map(c => c ? cardToId(c) : null));
  if (blocked.size !== 7 || ![...blocked].every(Number.isInteger)) return unsupported;
  const ours = unique([...ranges.hero, cardsToKey(...mine.cards)]), theirs = unique(ranges.villain);
  if (!theirs.some(key => comboCardsFor(key).some(cc => cc.every(c => !blocked.has(cardToId(c)))))) {
    return { note: 'Every hand in that opponent range is blocked. Choose another range.', editable: true };
  }

  const committed = mine.bet ?? 0;
  const stack = Math.min(committed + mine.stack, (other.bet ?? (committed + call)) + other.stack);
  const pot = drill.eligiblePot ?? drill.pot;
  const chipsPerBb = drill.chipsPerBb || (sizing?.step ? 1 / sizing.step : 100);
  const hero = drill.river ? Number(drill.river.oop !== drill.hero) : Number(mine.pos === 'BTN' || other.pos === 'BB');
  const value = answer.value;
  const sized = value === 'bet' || value === 'raise';
  const to = sized ? Math.min(stack, answer.size) : null;
  const unavailable = { note: 'This action or size cannot be compared in the river solver.' };
  if (![stack, pot, call, committed].every(Number.isFinite) || !(pot > call) ||
      stack <= committed || call < 0 || committed + call > stack + eps ||
      !(call ? ['fold', 'call', 'raise'] : ['check', 'bet']).includes(value) ||
      (sized && (!Number.isFinite(to) || to <= committed + call + eps ||
        answer.size > committed + mine.stack + eps ||
        (to < stack - eps && to < (call ? committed + 2 * call : 1) - eps) ||
        (sizing && (answer.size < sizing.min - eps || answer.size > sizing.max + eps)) ||
        Math.abs(to * chipsPerBb - Math.round(to * chipsPerBb)) > eps))) return unavailable;
  const spot = { pot, stack, chipsPerBb, allIn: true, betSizes: sizes(pot, stack, chipsPerBb, to) };
  const raiseTo = value === 'raise' ? to : sizing?.action === 'raise' ? Math.min(stack, sizing.suggested) : null;
  const startHere = { call, committed, ...(raiseTo > committed + call + eps && { raiseTo }) };
  const line = [{ seat: hero, type: value, ...(sized && { to }) }];
  const opts = { iterations: ITERATIONS, reviewNode: { hero, heroCombo: mine.cards, startHere, line } };
  const custom = config?.profile && config.profile !== 'balanced' ? config.rates : null;
  // The rates describe replies to a bet, not what a player who already bet does against a raise.
  if (custom && !call) {
    const model = {};
    for (const name of ['bet', 'fold', 'raise']) {
      if (Number.isFinite(custom[name])) model[name] = { rate: custom[name] / 100 };
    }
    opts.exploit = { villain: 1 - hero, model };
  }
  return {
    job: { jobId: 1, board, spot, oopKeys: hero ? theirs : ours, ipKeys: hero ? ours : theirs, opts },
    draft: riverSetup(drill, hero, ours, theirs, spot, custom), editable: true,
  };
}

export function trainingResult(result, modeled) {
  const values = modeled ? result?.exploit?.actionValues : result?.actionValues;
  if (!Array.isArray(values) || values.length < 2 || !values.every(a => Number.isFinite(a?.ev)) ||
      values.filter(a => a.played).length !== 1) return null;
  const best = Math.max(...values.map(a => a.ev));
  const loss = best - values.find(a => a.played).ev;
  return { loss: loss < eps ? 0 : loss, values, best, locks: result.exploit?.locks };
}
