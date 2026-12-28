import { ReplayEngine as E } from './replayerEngine.js';
import { preflopAdvice, actionName } from './preflopGuide.js';
import { dealtIn, formatLabel, handFormat } from './handFormat.js';
import { cardsToKey, solve } from './solverEngine.js';
import { exactRangeEquity } from './trainingMath.js';
import { personalDrill } from './trainingPersonal.js';
import { studyRanges, trainingSolve, trainingResult } from './trainingSolve.js';

export const AUTO_CHECKS = 8;
export const MIN_SCORE = 5;
export const MIN_STREET = 3;
const pct = n => +n.toFixed(1) + '%';
const bb = n => +n.toFixed(2) + ' bb';

// Pass only information needed for reconstruction. The board for a decision
// ends at its street. No opponent cards, outcome, player names or payouts.
export function gradingInputs(hands) {
  return hands.map(({ hero, replay, decisions }) => {
    const { setup, actions } = replay;
    const seats = setup.seats.map((seat, i) => ({
      stack: seat.stack, pos: seat.pos, ...(!dealtIn(seat) && { sittingOut: true }), ...(i === hero && { cards: seat.cards }),
    }));
    return {
      hero, decisions: decisions.map(({ frame, street, type, pot, call, eligiblePot, board }) =>
        ({ frame, street, type, pot, call, eligiblePot, board })),
      replay: {
        setup: {
          seats, sb: setup.sb, bb: setup.bb, ante: setup.ante, antes: setup.antes,
          ...(setup.posts && { posts: setup.posts.map(({ seat, amount, type }) => ({ seat, amount, type })) }),
        },
        actions: actions.map(({ street, seat, type, amount }) => ({ street, seat, type, amount })),
      },
    };
  });
}

// Grade only uncomplicated action sequences. Never use a later fold to decide
// which ranges or stacks the opener could reasonably have faced.
function preflop(row, d, format) {
  const { hero, replay: { setup, actions } } = row;
  const { seats, bb: blind } = setup;
  // The guide assumes two regular blinds. Keep unusual posts for pot and
  // stack reconstruction on later streets, where the actual price matters.
  if (!format || setup.posts || setup.ante || setup.antes?.some(Boolean)) return null;
  const dealt = E.dealtOrder(setup);
  const positions = E.positionsForCount(dealt.length);
  const position = seat => positions[dealt.indexOf(seat)];
  const pos = position(hero);
  const order = dealt.slice(3).concat(dealt.slice(0, 3));
  const earlier = actions.slice(0, d.frame);
  if (earlier.some((a, i) => a.street > 0 || order[i] !== a.seat)) return null;
  const prior = earlier.filter(a => a.type !== 'fold');
  const [first, second] = prior;
  const left = dealt.length - order.indexOf(hero) - 1;
  const open = first?.amount / blind;
  const threeBet = second?.amount / blind;
  const headsUp = dealt.length === 2;
  let decision, context, opponent;
  if (earlier.length === order.indexOf(hero) && !prior.length && d.call > 0) {
    decision = 'leading';
    context = pos + ' first in with ' + left + (left === 1 ? ' player' : ' players') + ' behind';
  } else if (headsUp && d.frame === 1 && pos === 'BB' && first?.type === 'call' && !d.call) {
    decision = 'vsLimp';
    context = 'BB facing a button limp';
    opponent = first.seat;
  } else if (first?.type === 'raise' && open >= 2 && open <= 4 && d.call > 0) {
    if (earlier.length === order.indexOf(hero) && prior.length === 1) {
      decision = 'facing';
      context = pos + ' facing a ' + bb(open) + ' open from ' + position(first.seat);
      opponent = first.seat;
    } else if (prior.length === 2 && first.seat === hero && second.type === 'raise' &&
      earlier.length === dealt.length && threeBet >= 2 * open - 1 && threeBet <= 5 * open) {
      decision = 'vs3bet';
      context = pos + ' facing a ' + bb(threeBet) + ' 3-bet from ' + position(second.seat);
      opponent = second.seat;
    }
  }
  if (!decision || !(decision === 'vsLimp' ? ['check','raise'] : ['call','raise','fold']).includes(d.type)) return null;
  const behind = order.slice(order.indexOf(hero) + 1);
  // Avoid applying a deeper guide where a remaining short stack can shove.
  const otherStack = Math.min(opponent == null ? Infinity : seats[opponent].stack,
    ...behind.filter(i => !earlier.some(a => a.seat === i && a.type === 'fold')).map(i => seats[i].stack));
  const stack = Math.min(seats[hero].stack, otherStack) / blind;
  if (stack < (headsUp ? 12 : 20) || (decision === 'vs3bet' && threeBet >= stack)) return null;
  const advice = preflopAdvice({
    key: cardsToKey(...seats[hero].cards), seats: dealt.length, pos, left, stack, decision,
    from: position(first?.seat), open, threeBet,
  });
  const { tier, limit, action } = advice;
  const size = actions[d.frame].amount / blind;
  const unusual = d.type === 'raise' && (decision === 'leading' || decision === 'vsLimp'
    ? size > 4 || size < 2
    : decision === 'facing' ? size > 5 * open || size < 2 * open - 1 : size > 4 * threeBet || size < 2 * threeBet - open);
  const marginal = tier === limit || tier === limit + 1;
  const alternative = d.type !== 'fold' && action !== 'fold';
  const points = action === d.type ? unusual ? 50 : 100 : marginal || alternative ? 50 : 0;
  const target = actionName(action, decision);
  const played = actionName(d.type, decision) + (d.type === 'raise' ? ' to ' + bb(size) : '');
  const note = action === d.type ? unusual ? 'This size falls outside the guide. Review how much you risk.' :
    'Your action matches the guide.' : alternative ? 'The guide takes a different line with this holding. Compare both options.' :
    marginal ? 'This holding is close to the cutoff. Consider the opponent’s tendencies.' :
    action === 'fold' ? 'Consider the cost of continuing with the weaker part of your range.' :
    'The guide plays this holding. Review what you could gain by continuing.';
  const explanation = context + ' · ' + bb(stack) + ' effective. ' + note;
  return { points, target, played, explanation, limit, tier };
}

function priceCheck(drill) {
  const price = 100 * drill.call / (drill.eligiblePot + drill.call);
  const cards = drill.seats[drill.hero].cards;
  const { narrow, wide } = studyRanges(drill.format);
  const equity = [narrow, wide].map(keys => exactRangeEquity(cards, keys, drill.board).equity);
  const low = Math.min(...equity), high = Math.max(...equity);
  const target = low >= price + 3 ? 'Call' : high <= price - 3 ? 'Fold' : null;
  const points = target ? Number(drill.original.value === target.toLowerCase()) * 100 : null;
  const explanation = 'Calling needs ' + pct(price) + '. Equity is ' + pct(equity[0]) +
    ' against the narrower range and ' + pct(equity[1]) + ' against the wider range. ' +
    (target ? 'Both support a ' + target.toLowerCase() + '.' :
      'The price is close or the ranges disagree. Excluded from scoring.');
  return { points, target, explanation };
}

function riverCheck(job) {
  const result = solve(job.board, job.oopKeys, job.ipKeys, job.spot, job.opts);
  const comparison = trainingResult(result, false);
  if (!comparison) return null;
  // This is a tree-wide convergence filter. It cannot bound the EV error
  // for an individual combo or account for incorrect range assumptions.
  if (!(result.meta?.exploitPctPot <= 1)) {
    return { points: null, explanation: 'The river solve did not converge closely enough to score this decision.' };
  }
  const { loss, values, best } = comparison;
  const target = values.find(v => v.ev === best).label;
  const tolerance = Math.max(.1, job.spot.pot * .01);
  const smallGap = Math.max(.5, job.spot.pot * .05);
  const points = loss <= tolerance ? 100 : loss <= smallGap ? 50 : 0;
  const explanation = loss <= tolerance ? 'Within ' + bb(tolerance) + ' of the best estimate.' :
    'Estimated gap of ' + bb(loss) + ' against the example range.';
  return { points, explanation, loss, target, values };
}

// Build a bounded queue from the original decisions. Compare the first
// eligible river action per hand to avoid double counting the same line.
export function planGrades(rows) {
  const totals = [0, 0, 0, 0], entries = [], tasks = [];
  let unknown = 0;
  rows.forEach((row, index) => {
    const { hero, decisions, replay: { setup } } = row;
    const format = handFormat(row.replay);
    const known = setup.seats[hero].cards?.length === 2;
    let river = false;
    for (const d of decisions) {
      const { street, frame, type } = d;
      totals[street]++;
      if (!known) { unknown++; continue; }
      const spot = { index, street, frame, format };
      if (street === 0) {
        const review = preflop(row, d, format);
        if (review) entries.push({ ...spot, ...review });
        continue;
      }
      if (street < 3 && (!d.call || !['call', 'fold'].includes(type))) continue;
      if (river) continue;
      const drill = personalDrill(row, frame);
      if (!drill || drill.seats.filter(s => !s.folded).length !== 2) continue;
      if (street === 3) {
        if (drill.river?.players !== 2) continue;
        const { job } = trainingSolve(drill, drill.original);
        if (!job) continue;
        tasks.push({ spot, pot: drill.eligiblePot, run: () => riverCheck(job) });
        river = true;
      } else if (drill.seats[hero].stack <= drill.call || drill.seats[drill.villain].stack === 0) {
        tasks.push({ spot, pot: drill.eligiblePot, run: () => priceCheck(drill) });
      } else {
        const price = pct(100 * drill.call / (drill.eligiblePot + drill.call));
        entries.push({ ...spot, points: null, explanation: 'Calling ' + bb(drill.call) +
          ' needs ' + price + ' equity if checked down. Future bets can change the price, so this spot stays ungraded.' });
      }
    }
  });
  tasks.sort((a, b) => b.pot - a.pot);
  return { entries, totals, unknown, tasks };
}

// A completed task may be inconclusive. Preserve its explanation without
// treating a missing value as a loss or awarding a perfect score.
export function runChecks(rows, start, count, emit) {
  const { tasks, ...plan } = planGrades(rows);
  if (!start) emit({ type: 'plan', ...plan, queued: tasks.length });
  const end = Math.min(start + count, tasks.length);
  for (let i = start; i < end; i++) {
    const { run, spot } = tasks[i];
    let result;
    try { result = run(); } catch { /* leave this comparison unscored */ }
    emit({ type: 'check', entry: result && { ...spot, ...result } });
  }
  emit({ type: 'done' });
}

export function gradeSummary({ totals, entries, queued, checked, failed }) {
  const byFormat = new Map();
  const streets = totals.map((total, i) => ({ street: E.STREET_NAMES[i], total, graded: 0, points: 0 }));
  let graded = 0, points = 0, solved = 0, loss = 0;
  for (const entry of entries) {
    if (entry.points == null) continue;
    const street = streets[entry.street];
    if (entry.format) {
      if (!byFormat.has(entry.format)) byFormat.set(entry.format, { format: entry.format, label: formatLabel(entry.format), graded: 0, points: 0 });
      const group = byFormat.get(entry.format);
      group.graded++;
      group.points += entry.points;
    }
    street.graded++;
    street.points += entry.points;
    graded++;
    points += entry.points;
    if (entry.loss != null) { solved++; loss += entry.loss; }
  }
  for (const street of streets) {
    street.score = street.graded >= MIN_STREET ? Math.round(street.points / street.graded) : null;
  }
  const formats = [...byFormat.values()].map(g => ({ ...g, score: g.graded >= MIN_SCORE ? Math.round(g.points / g.graded) : null }));
  const total = totals.reduce((a, b) => a + b, 0);
  const share = total ? graded / total : 0;
  const confidence = graded < 20 || share < .25 ? 'Low' : graded < 50 || share < .5 ? 'Moderate' : 'Higher';
  return {
    score: graded >= MIN_SCORE ? Math.round(points / graded) : null,
    confidence, coverage: Math.round(100 * share), total, graded, solved, loss, streets, formats,
    complete: checked === queued && !failed,
  };
}
