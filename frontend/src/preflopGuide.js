import { RANK } from './pokerEngine.js';
import { ReplayEngine } from './replayerEngine.js';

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

// Bands the raiser opens. Seat names differ by table size, so count the players behind him.
export function openedBy(seats, from) {
  const at = ReplayEngine.positionsForCount(seats).indexOf(from);
  return openLimit(seats, at > 2 ? seats + 2 - at : 2 - at);
}

export function defendLimit(pos, from, opened, open) {
  const late = opened > 4, tight = opened < 3;
  if (pos === 'SB') return !late ? 1 : open >= 4 ? 2 : 3;
  // Outside the blinds you pay for the whole raise at any size.
  if (pos !== 'BB') return late ? open >= 3 ? 3 : 4 : tight && open >= 3 ? 1 : 2;
  // The big blind acts last after the flop.
  if (from === 'SB') return open >= 3 ? 6 : 7;
  return (late ? open === 2 ? 7 : 6 : tight ? 4 : 5) - (open >= 4 ? 2 : open >= 3 ? 1 : 0);
}

// Anchor the preflop trainer and imported-hand reviews to the same simple
// guide. A band is an ordinal teaching aid, not a solved mixed strategy.
export function preflopAdvice({ key, seats, pos, left, stack, decision, from, open = 1, threeBet }) {
  const tier = band(key);
  // A little more than 2 bb is almost the same price. Judge it like 2 bb.
  if (decision === 'facing' && open < 2.25) open = 2;
  const headsUp = seats === 2;
  const shallow = stack < 30;
  let limit, raiseLimit;
  if (decision === 'leading') {
    limit = openLimit(seats, left);
    // Preserve room to complete the small blind with weaker holdings heads up.
    raiseLimit = headsUp ? shallow ? 4 : 5 : limit;
  } else if (decision === 'vsLimp') {
    limit = 8; // BB can always check.
    raiseLimit = 5;
  } else if (decision === 'vs3bet') {
    const expensive = threeBet >= 4 * open || threeBet >= stack * .25;
    // Keep about half of the hands you raised.
    const opened = headsUp ? 6 : openLimit(seats, left);
    limit = opened - (opened > 3 ? 2 : 1) - Number(expensive);
    raiseLimit = Number(shallow);
  } else {
    const opened = openedBy(seats, from);
    limit = defendLimit(pos, from, opened, open);
    if (headsUp && open > 2 && !shallow) limit++;
    // Short stacks reraise more against wide ranges. They don't fold more.
    raiseLimit = headsUp ? open <= 3 ? 2 : 1 : shallow ? Math.min(3, opened - 2) : Number(opened > 4);
    // The small blind reraises or folds.
    if (pos === 'SB') raiseLimit = Math.max(limit, raiseLimit);
  }
  limit = Math.max(limit, raiseLimit);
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
