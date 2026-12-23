import { ReplayEngine as E } from './replayerEngine.js';
import { band, defendLimit, openLimit } from './preflopGuide.js';
import { cardsToKey, solve } from './solverEngine.js';
import { exactRangeEquity } from './trainingMath.js';
import { personalDrill } from './trainingPersonal.js';
import { openRange, facingRange, trainingSolve, trainingResult } from './trainingSolve.js';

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
    const seats = setup.seats.map(({ stack, pos, cards }, i) => ({
      stack, pos, ...(i === hero && { cards }),
    }));
    return {
      hero, decisions: decisions.map(({ frame, street, type, pot, call, eligiblePot, board }) =>
        ({ frame, street, type, pot, call, eligiblePot, board })),
      replay: {
        setup: { seats, sb: setup.sb, bb: setup.bb, ante: setup.ante, antes: setup.antes },
        actions: actions.map(({ street, seat, type, amount }) => ({ street, seat, type, amount })),
      },
    };
  });
}

// Share hand strength bands with the preflop trainer. Compare participation,
// allowing either calls or raises when defending. Avoid grading marginal
// disagreements as large deviations or imposing one exact bet size.
function preflop(row, d) {
  const { hero, replay: { setup, actions } } = row;
  const { seats, bb: blind } = setup;
  const positions = E.positionsForCount(seats.length);
  const pos = positions[hero];
  if (!pos || setup.ante || setup.antes?.some(Boolean) || !d.call ||
      !['fold', 'call', 'raise'].includes(d.type)) return null;
  const earlier = actions.slice(0, d.frame);
  const order = positions.slice(3).concat(positions.slice(0, 3));
  if (earlier.length !== order.indexOf(pos) || earlier.some((a, i) => order[i] !== positions[a.seat])) return null;
  const prior = earlier.filter(a => a.type !== 'fold');
  const opener = prior[0];
  const open = opener?.amount / blind;
  if (prior.length > 1 || (opener && (opener.type !== 'raise' || !(open >= 2 && open <= 4)))) return null;
  if (seats.some((seat, i) => seat.stack < 20 * blind && !earlier.some(a => a.seat === i && a.type === 'fold'))) return null;
  const left = seats.length - d.frame - 1;
  const from = positions[opener?.seat];
  const late = ['BTN', 'SB', 'CO'].includes(from);
  const limit = opener ? defendLimit(pos, late, open) : openLimit(seats.length, left);
  const tier = band(cardsToKey(...seats[hero].cards));
  const context = opener ? pos + ' facing a ' + bb(open) + ' open from ' + from :
    pos + ' first in with ' + left + (left === 1 ? ' player' : ' players') + ' behind';
  const option = opener ? 'defending' : 'opening';
  const play = tier <= limit;
  const agrees = play === (d.type !== 'fold');
  const edge = tier === limit || tier === limit + 1;
  const target = play ? 'Continue' : 'Fold';
  const explanation = context + '. This hand falls ' + (play ? 'inside' : 'outside') + ' the ' + option +
    ' range. ' + (agrees ? 'Your decision matches the guide.' :
      edge ? 'Close to the cutoff. Check how the table plays.' :
      play ? 'Review what you could gain by staying in.' : 'Compare weaker hands with the cost of entering this pot.');
  return { points: agrees ? 100 : edge ? 50 : 0, target, explanation, limit, tier };
}

function priceCheck(drill) {
  const price = 100 * drill.call / (drill.eligiblePot + drill.call);
  const cards = drill.seats[drill.hero].cards;
  const equity = [facingRange, openRange].map(keys => exactRangeEquity(cards, keys, drill.board).equity);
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
    const known = setup.seats[hero].cards?.length === 2;
    let river = false;
    for (const d of decisions) {
      const { street, frame, type } = d;
      totals[street]++;
      if (!known) { unknown++; continue; }
      const spot = { index, street, frame };
      if (street === 0) {
        const review = preflop(row, d);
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
  const streets = totals.map((total, i) => ({ street: E.STREET_NAMES[i], total, graded: 0, points: 0 }));
  let graded = 0, points = 0, solved = 0, loss = 0;
  for (const entry of entries) {
    if (entry.points == null) continue;
    const street = streets[entry.street];
    street.graded++;
    street.points += entry.points;
    graded++;
    points += entry.points;
    if (entry.loss != null) { solved++; loss += entry.loss; }
  }
  for (const street of streets) {
    street.score = street.graded >= MIN_STREET ? Math.round(street.points / street.graded) : null;
  }
  const total = totals.reduce((a, b) => a + b, 0);
  const share = total ? graded / total : 0;
  const confidence = graded < 20 || share < .25 ? 'Low' : graded < 50 || share < .5 ? 'Moderate' : 'Higher';
  return {
    score: graded >= MIN_SCORE ? Math.round(points / graded) : null,
    confidence, coverage: Math.round(100 * share), total, graded, solved, loss, streets,
    complete: checked === queued && !failed,
  };
}
