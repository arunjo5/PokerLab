import { RANK } from './pokerEngine.js';

// A deliberately simple, pure-action teaching baseline. Wider bands include
// progressively weaker kickers and suited connectors. No claim of GTO mixes.
export function band(key) {
  const a = RANK[key[0]], b = RANK[key[1]], suited = key[2] === 's';
  if (a === b) return a >= 12 ? 0 : a >= 10 ? 1 : a >= 7 ? 2 : a >= 5 ? 3 : 4;
  if (a === 14 && b === 13) return 0;
  if (['AQs','AQo','AJs','KQs'].includes(key)) return 1;
  if (['AJo','KQo','ATs','KJs','QJs','JTs','KTs','QTs','A5s'].includes(key)) return 2;
  if (suited) {
    if (a === 14 || b >= 9 || (a - b === 1 && b >= 6)) return 3;
    if (b >= 8 || (a - b <= 2 && b >= 5) || key === '54s') return 4;
    if (a === 13 && b >= 6 || b >= 7 || a - b <= 3 && b >= 4) return 5;
    return a >= 12 || a - b <= 3 ? 6 : 7;
  }
  if (['ATo','KJo','QJo'].includes(key)) return 3;
  if (b >= 10) return 4;
  if (a === 14 && b >= 8 || b >= 9) return 5;
  if (a === 14 || b >= 8 || a - b === 1 && b >= 6) return 6;
  return a === 13 || b >= 5 || a - b <= 2 && b >= 4 ? 7 : 8;
}

export function openLimit(count, left) {
  return count === 2 ? 7 : Math.max(2, 8 - Math.max(2, left));
}

export function defendLimit(pos, loose, open) {
  const pricePenalty = open >= 4 ? 2 : open >= 3 ? 1 : 0;
  const bbLimit = loose ? (open === 2 ? 7 : 6) : 5;
  return pos === 'BB' ? bbLimit - pricePenalty : Math.max(1, (loose ? 4 : 2) - pricePenalty);
}

// Anchor the preflop trainer and imported-hand reviews to the same simple
// guide. A band is an ordinal teaching aid, not a solved mixed strategy.
export function preflopAdvice({ key, seats, pos, left, stack, decision, from, open = 1, threeBet }) {
  const tier = band(key);
  const headsUp = seats === 2;
  const shallow = stack < 30;
  const late = ['BTN', 'SB', 'CO'].includes(from);
  let limit, raiseLimit;
  if (decision === 'leading') {
    limit = openLimit(seats, left);
    // Preserve room to complete the small blind with weaker holdings heads up.
    raiseLimit = headsUp ? shallow ? 4 : 5 : limit;
  } else if (decision === 'vsLimp') {
    limit = 8; // BB can always check.
    raiseLimit = shallow ? 2 : 3;
  } else if (decision === 'vs3bet') {
    const expensive = threeBet >= 4 * open || threeBet >= stack * .25;
    limit = (headsUp ? 4 : 3) - Number(expensive) - Number(!headsUp && !late);
    raiseLimit = Number(shallow);
  } else {
    limit = defendLimit(pos, late, open);
    if (headsUp && open > 2) limit++;
    if (shallow && open > 2) limit--;
    if (pos === 'SB') limit = Math.min(limit, late ? 3 : 1);
    raiseLimit = pos === 'SB' ? limit : headsUp && open <= 3 ? 2 : late ? 1 : 0;
  }
  limit = Math.max(0, limit);
  const action = tier > limit ? 'fold' : tier <= raiseLimit ? 'raise' : decision === 'vsLimp' ? 'check' : 'call';
  return { tier, limit, action };
}

export function actionName(action, decision) {
  if (action === 'raise') {
    return { leading: 'Open raise', vsLimp: 'Raise over limp', facing: '3-bet', vs3bet: '4-bet' }[decision];
  }
  if (action === 'call') return decision === 'leading' ? 'Limp' : 'Call';
  return action === 'check' ? 'Check' : 'Fold';
}
