// Opening charts for the range picker. The score reads them in a worker, so keep React out.
const RANK_ORDER = [...'AKQJT98765432'];

// Expand standard range notation ("44+, A2s+, K9s+, T9s, ATo+, A4s-A5s") into hand keys.
export const RIDX = Object.fromEntries(RANK_ORDER.map((r, i) => [r, i])); // A=0 (best) … 2=12

function expandToken(tok) {
  tok = tok.trim();
  if (!tok) return [];
  if (tok.includes('-')) { // dash range, e.g. 55-99 or A4s-A5s
    const [a, b] = tok.split('-').map(s => s.trim());
    const out = [];
    if (a.length === 2 && a[0] === a[1]) {
      for (let i = Math.min(RIDX[a[0]], RIDX[b[0]]); i <= Math.max(RIDX[a[0]], RIDX[b[0]]); i++) out.push(RANK_ORDER[i] + RANK_ORDER[i]);
    } else {
      const hi = a[0], suit = a[2]; // same high card + suitedness, varying low card
      for (let i = Math.min(RIDX[a[1]], RIDX[b[1]]); i <= Math.max(RIDX[a[1]], RIDX[b[1]]); i++) out.push(hi + RANK_ORDER[i] + suit);
    }
    return out;
  }
  const plus = tok.endsWith('+');
  const core = plus ? tok.slice(0, -1) : tok;
  if (core.length === 2 && core[0] === core[1]) { // pair
    if (!plus) return [core];
    const out = [];
    for (let i = RIDX[core[0]]; i >= 0; i--) out.push(RANK_ORDER[i] + RANK_ORDER[i]);
    return out;
  }
  const hi = core[0], lo = core[1], suit = core[2]; // suited / offsuit
  if (!plus) return [hi + lo + suit];
  const out = [];
  for (let i = RIDX[lo]; i > RIDX[hi]; i--) out.push(hi + RANK_ORDER[i] + suit);
  return out;
}

export function expandNotation(notation) {
  const out = new Set();
  for (const tok of notation.split(',')) for (const k of expandToken(tok)) out.add(k);
  return [...out];
}

// Standard RFI (raise-first-in) opening ranges by position.
export const POS_6MAX = [
  ['UTG',         '44+, A2s+, K9s+, Q9s+, J9s+, T9s, 98s, 87s, 76s, ATo+, KJo+'],
  ['UTG+1',       '22+, A2s+, K8s+, Q9s+, J9s+, T9s, 98s, 87s, 76s, 65s, 54s, ATo+, KTo+, QJo, JTo'],
  ['Cutoff',      '22+, A2s+, K6s+, Q8s+, J8s+, T8s+, 97s+, 86s+, 75s+, 65s, 54s, 43s, 32s, A8o+, A5o, KTo+, QTo+, JTo, T9o, 98o'],
  ['Button',      '22+, A2s+, K2s+, Q4s+, J6s+, T6s+, 95s+, 85s+, 74s+, 63s+, 53s+, 43s, 32s, A2o+, K7o+, Q9o+, J9o+, T9o, 98o'],
  ['Small Blind', '22+, A2s+, K2s+, Q3s+, J4s+, T4s+, 94s+, 84s+, 73s+, 63s+, 53s+, 43s, 32s, A2o+, K4o+, Q8o+, J9o+, T9o, 98o'],
];
export const POS_9MAX = [
  ['UTG',         '77+, ATs+, A5s, KTs+, QTs+, J9s+, T9s, 98s, AQo+'],
  ['UTG+1',       '77+, ATs+, A5s, KTs+, QTs+, J9s+, T9s, 98s, AQo+'],
  ['UTG+2',       '77+, A8s+, A4s-A5s, K9s+, Q9s+, J9s+, T9s, 98s, AJo+'],
  ['Lojack',      '44+, A2s+, K9s+, Q9s+, J9s+, T9s, 98s, 87s, 76s, ATo+, KJo+'],
  ['Hijack',      '22+, A2s+, K8s+, Q9s+, J9s+, T9s, 98s, 87s, 76s, 65s, 54s, ATo+, KTo+, QJo, JTo'],
  ['Cutoff',      '22+, A2s+, K6s+, Q8s+, J8s+, T8s+, 97s+, 86s+, 75s+, 65s, 54s, 43s, 32s, A8o+, A5o, KTo+, QTo+, JTo, T9o, 98o'],
  ['Button',      '22+, A2s+, K2s+, Q4s+, J6s+, T6s+, 95s+, 85s+, 74s+, 63s+, 53s+, 43s, 32s, A2o+, K7o+, Q9o+, J9o+, T9o, 98o'],
  ['Small Blind', '22+, A2s+, K2s+, Q3s+, J4s+, T4s+, 94s+, 84s+, 73s+, 63s+, 53s+, 43s, 32s, A2o+, K4o+, Q8o+, J9o+, T9o, 98o'],
];

// Seats with the same number of players behind open the same hands at both table sizes.
const openers = POS_9MAX.map(([, notation]) => new Set(expandNotation(notation)));
export const presetOpens = (key, left) => openers[Math.min(7, Math.max(0, 8 - left))].has(key);
