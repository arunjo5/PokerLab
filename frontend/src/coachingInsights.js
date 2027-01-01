// The same screened decisions drive session review and coaching. Payouts
// describe results only. They never determine which actions get flagged.
import { screenHand } from './handReview.js';
import { ReplayEngine } from './replayerEngine.js';
import { aggregate, analyzeHand, handLabel, isWalk, sessionKey, sessionName, threeBetOpportunity } from './sessionStats.js';
import { preflop } from './sessionGrading.js';
import { cardsToKey } from './solverEngine.js';
import { dealtCount, formatForCount } from './handFormat.js';
import { playedTime, sittings } from './historyDates.js';

const streets = ReplayEngine.STREET_NAMES;
const maxExamples = 6;
const periodHands = 50;
const percent = n => Math.round(100 * n) + '%';

// Thresholds surface recurring decisions for study, not optimal frequencies.
// One observation per hand per rule, even if a player acts more than once.
// `agrees` lists the preflop guide's answers that would also count as a hit.
const common = [
  {
    id: 'river-calls', title: 'Calling large river bets', mode: 'river', config: { decision: 'facing' },
    minimum: 6, rate: .6, event: 'Calls against bets of at least 75% pot, heads up on the river',
    guide: 'Compare the price of each call with the bluffs you can name in the bettor’s range.',
  },
  {
    id: 'bb-folds', title: 'Folding the big blind', mode: 'preflop', config: { position: 'BB', decision: 'facing' },
    minimum: 8, rate: .75, event: 'Big blind folds against a single open to 2–3 bb',
    agrees: ['Fold'],
    guide: 'Separate early opens from steals. Check how the price and your cards change your decision.',
  },
  {
    id: 'oop-entries', title: 'Defending out of position', mode: 'preflop', config: { decision: 'facing' },
    minimum: 10, rate: .7, event: 'Calls or raises from the blinds against a single 2–3 bb open, out of position',
    agrees: ['Call', '3-bet'],
    guide: 'Review the weakest hands you continued with. Playing heads up or facing a wide button range can justify more defenses.',
  },
  {
    id: 'river-value', title: 'Checking back strong hands', mode: 'river', config: { decision: 'leading' },
    minimum: 6, rate: .3, event: 'River check-backs with two pair or better improving the board, among check-backs with known cards',
    guide: 'Consider whether a smaller bet could get called by a weaker hand. A strong hand alone does not establish missed value.',
  },
  {
    id: 'bet-sizing', title: 'Varying bet sizes', mode: 'sizing', config: {},
    minimum: 10, rate: .25, event: 'Small and large opening bets on the same street, heads up with at least a pot behind',
    guide: 'Compare the boards and hands behind each size. Different textures or ranges may explain the split.',
  },
];

const headsUpRules = [
  {
    id: 'button-folds', title: 'Folding the button', mode: 'preflop', config: { position: 'BTN', decision: 'leading' },
    minimum: 12, rate: .25, event: 'First-in folds from the button at 12 bb or deeper',
    agrees: ['Fold'],
    guide: 'The button acts last after the flop. Compare your closest folds with a small raise or a limp.',
  },
  {
    id: 'limp-checks', title: 'Checking against limps', mode: 'preflop', config: { position: 'BB', decision: 'vsLimp' },
    minimum: 12, rate: .90, event: 'Big blind checks after the button limps',
    agrees: ['Check'],
    guide: 'Checking costs nothing. Look for stronger holdings that could raise for value against a frequent limper.',
  },
  {
    id: 'threebet-folds', title: 'Folding to 3-bets', mode: 'preflop', config: { position: 'BTN', decision: 'vs3bet' },
    minimum: 8, rate: .70, event: 'Button folds against a non-all-in 3-bet after opening to 2–3 bb',
    agrees: ['Fold'],
    guide: 'Compare the price and stack depth. Which suited hands could call in position and which premiums could 4-bet?',
  },
  {
    id: 'passive-defense', title: 'Calling without reraising', mode: 'preflop', config: { position: 'BB', decision: 'facing' },
    minimum: 16, rate: .90, event: 'Calls among big blind defenses against 2–3 bb button opens',
    agrees: ['Call', 'Fold'],
    guide: 'Look through your strongest calls. Consider 3-betting for value against a wide opening range.',
  },
];

function formatRules(format) {
  if (format !== 'heads-up') return common;
  const rates = { 'bb-folds': .55, 'oop-entries': .85 };
  return [...common.map(rule => rates[rule.id] ? { ...rule, rate: rates[rule.id] } : rule), ...headsUpRules];
}

function bucket(agrees = []) {
  return { sample: 0, hits: 0, agreed: 0, agrees, examples: [], sb: 0, byDay: new Map(), seats: new Map() };
}

// Hands with a replay come first, because only they can be opened.
export function addExample(examples, item, limit) {
  const gap = item.archived ? -1 : examples.findIndex(e => e.archived);
  examples.splice(gap < 0 ? examples.length : gap, 0, item);
  examples.splice(limit);
}

function record(group, hit, hand, frame, action, practiceOnly) {
  if (group.capture) return group.capture(hit, frame, action);
  group.sample++;
  group.seats.set(hand.seats, 1 + (group.seats.get(hand.seats) || 0));
  if (hand.day) {
    const day = group.byDay.get(hand.day) || { sample: 0, hits: 0 };
    day.sample++;
    if (hit) day.hits++;
    group.byDay.set(hand.day, day);
  }
  if (!hit) return;
  group.hits++;
  if (group.agrees.includes(hand.targets[frame])) group.agreed++;
  if (hand.pos === 'SB') group.sb++;
  if (!practiceOnly) {
    const { id, label, pos, key } = hand;
    addExample(group.examples, { id, label, pos, key, frame, action, ...(hand.archived && { archived: true }) }, maxExamples);
  }
}

function readHand(row) {
  const { replay } = row;
  const hero = replay?.hero;
  if (!Number.isInteger(hero) || replay.heroAbsent) return null;
  const result = screenHand(replay, hero);
  if (!result) return null;
  const seat = replay.setup.seats[hero];
  const seats = dealtCount(replay);
  if (seats < 2) return null;
  const pos = seats === replay.setup.seats.length ? seat.pos || 'Unknown' : ReplayEngine.posLabel(replay.setup, hero);
  const key = seat.cards?.length === 2 ? cardsToKey(...seat.cards) : null;
  const format = formatForCount(seats), targets = {};
  if (key) for (const d of result.decisions) if (!d.street) targets[d.frame] = preflop({ hero, replay }, d, format)?.target;
  return {
    id: row.id, label: handLabel(row.name), pos, key, seats, format, targets,
    ...result, netBb: result.net == null ? null : result.net / replay.setup.bb,
  };
}

function observe(samples, sizing, hand, replay, practiceOnly) {
  const { actions, setup, hero } = replay;
  const [first, reply] = hand.decisions;
  const hu = hand.seats === 2;
  // Preflop guide thresholds assume a standard blind structure.
  const regularPreflop = !setup.posts && !setup.dead && first?.street === 0;
  if (hu && regularPreflop && !setup.ante && !setup.antes?.some(Boolean)) {
    const [button, bigBlind] = ReplayEngine.dealtOrder(setup);
    const stack = Math.min(setup.seats[button].stack, setup.seats[bigBlind].stack);
    if (stack >= 12 * setup.bb) {
      if (hero === button && first.frame === 0) {
        record(samples['button-folds'], first.type === 'fold', hand, 0, 'first-in fold', practiceOnly);
        const [open, raise] = actions;
        if (first.type === 'raise' && reply?.street === 0 && reply.frame === 2 && raise.type === 'raise' &&
          open.amount >= 2 * setup.bb && open.amount <= 3 * setup.bb && raise.amount < stack &&
          raise.amount >= 2 * open.amount - setup.bb && raise.amount <= 5 * open.amount) {
          record(samples['threebet-folds'], reply.type === 'fold', hand, reply.frame,
            'fold vs ' + +(raise.amount / setup.bb).toFixed(2) + ' bb', practiceOnly);
        }
      } else if (hero === bigBlind && first.frame === 1 && actions[0].type === 'call' && !first.call) {
        record(samples['limp-checks'], first.type === 'check', hand, first.frame, 'check vs limp', practiceOnly);
      }
    }
  }
  // The hero must face the opener directly. Exclude limps, callers, 3-bets
  // and short-stack all-ins. The BB has position when the SB opens.
  if (regularPreflop && first.call > 0 && ['SB', 'BB'].includes(hand.pos)) {
    const prior = actions.slice(0, first.frame).filter(a => a.type !== 'fold');
    const [open] = prior;
    if (prior.length === 1 && open.type === 'raise' && open.amount >= 2 * setup.bb && open.amount <= 3 * setup.bb &&
        open.amount < setup.seats[open.seat].stack && open.amount < setup.seats[hero].stack) {
      const folded = first.type === 'fold';
      const line = first.type + ' vs ' + +(open.amount / setup.bb).toFixed(2) + ' bb';
      if (hand.pos === 'BB') record(samples['bb-folds'], folded, hand, first.frame, line, practiceOnly);
      if (hu && !folded) record(samples['passive-defense'], first.type === 'call', hand, first.frame, line, practiceOnly);
      if (hu || ReplayEngine.posLabel(setup, open.seat) !== 'SB') {
        record(samples['oop-entries'], !folded, hand, first.frame, line, practiceOnly);
      }
    }
  }

  for (const d of hand.decisions) {
    // One frame is added per action and per dealt street.
    const index = d.frame - d.street;
    if (d.street === 3 && d.type === 'check' && hand.key && index === actions.length - 1 &&
        actions[index - 1]?.street === 3 && actions[index - 1].type === 'check') {
      record(samples['river-value'], d.category === 'value', hand, d.frame, 'check back', practiceOnly);
    }
    // PokerNow rounds a three-quarter bet down, so judge the whole percent we show.
    if (d.street === 3 && d.call > 0 && d.eligiblePot > d.call && Math.round(100 * d.call / (d.eligiblePot - d.call)) >= 75) {
      const prior = actions.slice(0, index);
      const live = hand.seats - prior.filter(a => a.type === 'fold').length;
      const wagers = prior.filter(a => a.street === 3 && a.type !== 'check');
      if (live === 2 && wagers.length === 1 && wagers[0].type === 'bet') {
        record(samples['river-calls'], d.type === 'call', hand, d.frame, 'call vs ' + percent(d.call / (d.eligiblePot - d.call)) + ' pot', practiceOnly);
      }
    }
    if (d.type !== 'bet' || !d.street || !d.pot) continue;
    const prior = actions.slice(0, index);
    const state = ReplayEngine.liveState(setup, prior, replay.board);
    const live = state.stacks.filter((_, i) => !state.folded[i]);
    if (live.length !== 2 || Math.min(...live) < d.pot || Math.min(...live) <= d.paid) continue;
    const size = d.paid / d.pot;
    const line = percent(size) + ' pot';
    record(sizing[d.street].small, size <= .35, hand, d.frame, line, practiceOnly);
    record(sizing[d.street].large, size >= .9, hand, d.frame, line, practiceOnly);
  }
}

function rateChange(group, splitDay, rule, sizes) {
  const before = { hits: 0, sample: 0 }, after = { hits: 0, sample: 0 };
  for (const [day, values] of group.byDay) {
    const side = day < splitDay ? before : after;
    side.hits += values.hits;
    side.sample += values.sample;
    if (sizes) side.large = (side.large || 0) + sizes.large.byDay.get(day).hits;
  }
  if (Math.min(before.sample, after.sample) < rule.minimum) return null;
  // Both extremes must pass the threshold. Track the less common extreme
  // to avoid counting a player who always uses the same size as varying it.
  if (sizes) {
    for (const side of [before, after]) {
      side.small = side.hits;
      side.hits = Math.min(side.small, side.large);
    }
  }
  const prior = before.hits / before.sample, current = after.hits / after.sample;
  if (prior < rule.rate && current < rule.rate) return null;
  // A difference within 1.96 standard errors can be chance.
  const pooled = (before.hits + after.hits) / (before.sample + after.sample);
  const error = Math.sqrt(pooled * (1 - pooled) * (1 / before.sample + 1 / after.sample));
  const changed = Math.abs(current - prior) > 1.96 * error;
  return {
    before, after, delta: Math.round(100 * (current - prior)), changed,
    recurring: prior >= rule.rate && current >= rule.rate,
    cleared: changed && prior >= rule.rate && current < rule.rate,
  };
}

function findingsFor({ samples, sizing, rules, format }, periods) {
  const findings = [], coverage = [], trends = [];
  const sizeRule = rules.find(r => r.id === 'bet-sizing');
  const split = ({ small, large }) => small.sample >= sizeRule.minimum &&
    Math.min(small.hits, large.hits) >= small.sample * sizeRule.rate;
  // Compare flop with flop, turn with turn, etc. Keep the best-supported
  // qualifying street rather than mixing natural differences across streets.
  const sizes = sizing.slice(1).sort((a, b) => Number(split(b)) - Number(split(a)) || b.small.sample - a.small.sample)[0];
  for (const rule of rules) {
    const sizingRule = rule === sizeRule;
    const group = sizingRule ? sizes.small : samples[rule.id];
    const { sample, hits } = group;
    const threshold = sizingRule ? 'At least 25% each at ≤35% pot and ≥90% pot' : percent(rule.rate) + ' or more';
    const event = sizingRule ? sizes.street + ' bets of ≤35% or ≥90% pot, heads up with at least a pot behind' : rule.event;
    coverage.push({ id: rule.id, format, title: rule.title, event: rule.event, threshold, sample, minimum: rule.minimum });
    // Leave out a pattern when the guide plays nearly all of these hands the same way.
    const shared = group.agreed > 0 && hits - group.agreed < .05 * sample;
    if (periods && !shared) {
      const change = rateChange(group, periods.after.start, rule, sizingRule && sizes);
      const title = sizingRule ? sizes.street + ' sizing · less common extreme' : rule.title;
      if (change) trends.push({ format, id: rule.id, title, threshold, ...change });
    }
    if (shared || (sizingRule ? !split(sizes) : sample < rule.minimum || hits < sample * rule.rate)) continue;
    const config = { ...rule.config };
    if (rule.mode === 'preflop') {
      config.position ||= group.sb > hits / 2 ? 'SB' : 'BB';
      // Short-handed covers three to six players. Practice at the usual size.
      config.seats = format === 'full-ring' ? 9 : [...group.seats].sort((a, b) => b[1] - a[1])[0][0];
    }
    if (sizingRule) config.street = sizes.street.toLowerCase();
    const hands = sizingRule ? [...group.examples.slice(0, 3), ...sizes.large.examples.slice(0, 3)] : group.examples;
    findings.push({
      ...rule, event, format, threshold, config, sample, hands, hits: sizingRule ? hits + sizes.large.hits : hits,
      split: sizingRule ? { small: hits, large: sizes.large.hits } : null,
      confidence: sample >= 50 ? 'Higher' : sample >= 20 ? 'Moderate' : 'Low',
    });
  }
  return { findings, coverage, trends };
}

function totals() {
  return { hands: 0, acted: 0, settled: 0, netBb: 0, vpip: 0, pfr: 0, tb: 0, tbOpp: 0, flops: 0, showdowns: 0, settledShowdowns: 0, paid: 0, showdownNet: 0 };
}

function add(t, hand, flop, sd, paid) {
  t.hands++;
  if (!isWalk({ ...hand, flop })) t.acted++;
  if (hand.vpip) t.vpip++;
  if (hand.pfr) t.pfr++;
  if (hand.tbOpp) t.tbOpp++;
  if (hand.tb) t.tb++;
  if (flop) t.flops++;
  if (sd) t.showdowns++;
  if (hand.netBb == null) return;
  t.settled++;
  t.netBb += hand.netBb;
  if (sd) {
    t.settledShowdowns++;
    if (paid) t.paid++;
    t.showdownNet += hand.netBb;
  }
}

function collect(performance, row, hand, pro, formatDays) {
  const { replay, createdAt } = row;
  const { hero, won, actions, board = [] } = replay || {};
  const session = row.session || replay?.session;
  const folded = hand.decisions?.find(d => d.type === 'fold');
  const flop = hand.counts ? hand.flop : board.length >= 3 && folded?.street !== 0;
  const sd = hand.counts ? hand.sd : board.length === 5 && !folded && hand.seats - actions.filter(a => a.type === 'fold').length >= 2;
  const paid = hand.counts ? hand.wsd : won?.[hero] > 0;
  add(performance.total, hand, flop, sd, paid);
  if (hand.day) for (const days of [performance.days, formatDays]) {
    if (!days.has(hand.day)) days.set(hand.day, totals());
    add(days.get(hand.day), hand, flop, sd, paid);
  }
  if (hand.counts) {
    performance.aggression.forEach((street, i) => {
      street.decisions += hand.counts[i];
      street.aggressive += hand.aggressive[i];
    });
  }
  for (const d of hand.decisions || []) {
    const street = performance.aggression[d.street];
    street.decisions++;
    if (d.type === 'raise' || d.type === 'bet') street.aggressive++;
  }
  if (!pro) return;

  const id = sessionKey({ ...row, session });
  const at = Date.parse(playedTime(row)) || null;
  if (!performance.sessions.has(id)) {
    performance.sessions.set(id, { ...totals(), id, label: sessionName({ label: session?.label, at }), at, added: createdAt });
  }
  const group = performance.sessions.get(id);
  if (at && (!group.at || at < group.at)) {
    group.at = at;
    group.label = sessionName({ label: session?.label, at });
  }
  add(group, hand, flop, sd, paid);
  if (!performance.positions.has(hand.pos)) {
    performance.positions.set(hand.pos, { ...totals(), pos: hand.pos });
  }
  add(performance.positions.get(hand.pos), hand, flop, sd, paid);
  if (hand.key) {
    performance.holdings.push({
      ...(hand.archived && { archived: true }), key: hand.key, id: hand.id, label: hand.label, pos: hand.pos, netBb: hand.netBb,
    });
  }
}

function newSample(format) {
  const rules = formatRules(format);
  const samples = Object.fromEntries(rules.map(rule => [rule.id, bucket(rule.agrees)]));
  const sizing = streets.map(street => ({ street, small: bucket(), large: bucket() }));
  return { format, samples, sizing, rules, days: new Map() };
}

// A sitting that runs past midnight UTC counts on the day it began, as in Bankroll.
function playingDays(rows) {
  const times = rows.map(row => playedTime(row)).filter(Boolean).sort();
  return new Map(sittings(times.map(playedAt => ({ playedAt }))).flatMap(group =>
    group.map(({ playedAt }) => [playedAt, group[0].playedAt.slice(0, 10)])));
}

// Split between playing days so an import order or a missing timestamp can
// never manufacture an improvement. Each half must qualify independently.
function periodsFor(days) {
  const sorted = [...days.keys()].sort();
  if (sorted.length < 2) return null;
  const split = Math.floor(sorted.length / 2);
  function period(labels) {
    const sum = totals();
    for (const label of labels) {
      const day = days.get(label);
      for (const key of Object.keys(sum)) sum[key] += day[key];
    }
    return { ...sum, start: labels[0], end: labels.at(-1) };
  }
  return { before: period(sorted.slice(0, split)), after: period(sorted.slice(split)) };
}

function preflopRates(hand, replay) {
  let raises = 0;
  for (const [i, action] of replay.actions.entries()) {
    if (action.street) break;
    const raised = action.type === 'raise' || action.type === 'bet';
    if (action.seat === replay.hero) {
      if (raises === 1 && !hand.pfr && !hand.tbOpp) {
        const state = ReplayEngine.liveState(replay.setup, replay.actions.slice(0, i), []);
        if (threeBetOpportunity(state, replay.hero)) { hand.tbOpp = true; hand.tb = raised; }
      }
      if (raised) hand.pfr = true;
    }
    if (raised) raises++;
  }
}

// Each rule needs one opportunity and its outcome. Save only those facts,
// positional totals and the holding class, without a board or an action log.
export function coachingFacts(hand, stats) {
  const { samples, sizing } = newSample(stats.format);
  const facts = [], counts = [0, 0, 0, 0], aggressive = [0, 0, 0, 0];
  function capture(group, id) {
    group.capture = (hit, frame, action) => facts.push([id, +hit, frame, hit ? action : null]);
  }
  for (const [id, group] of Object.entries(samples)) capture(group, id);
  sizing.forEach(({ small, large }, i) => {
    capture(small, i * 2);
    capture(large, i * 2 + 1);
  });
  for (const d of hand.decisions) {
    counts[d.street]++;
    if (d.type === 'raise' || d.type === 'bet') aggressive[d.street]++;
  }
  const key = hand.seat.cards?.length === 2 ? cardsToKey(...hand.seat.cards) : null;
  observe(samples, sizing, { ...hand, seats: stats.players, pos: stats.pos, key }, hand.replay);
  return [1, key, +(hand.net == null), counts, aggressive, facts];
}

function fromHistory(row) {
  const [, key, unknown, counts, aggressive, facts, grades] = row.insight;
  const { stats } = row;
  const targets = Object.fromEntries(grades.filter(g => !g[0]).map(g => [g[1], g[5]]));
  return { ...stats, pos: stats.pos || 'Unknown', id: row.id, label: handLabel(row.name),
    key, counts, aggressive, facts, targets, archived: row.archived, seats: stats.players,
    netBb: unknown || !stats.bb ? null : stats.net / stats.bb };
}

export function analyzeCoaching(rows, { pro = false, practiceOnly = false, sessionReport = false } = {}) {
  const formats = new Map();
  const performance = {
    total: totals(), positions: new Map(), sessions: new Map(), holdings: [], days: new Map(),
    aggression: streets.map(street => ({ street, decisions: 0, aggressive: 0 })),
  };
  let hands = 0;
  const items = [];
  const dayOf = pro && !sessionReport ? playingDays(rows) : new Map();
  for (const row of rows) {
    const hand = row?.insight?.[0] === 1 ? fromHistory(row) : row && readHand(row);
    if (!hand) continue;
    hands++;
    if (!formats.has(hand.format)) formats.set(hand.format, newSample(hand.format));
    const { samples, sizing, days } = formats.get(hand.format);
    hand.day = dayOf.get(playedTime(row));
    if (hand.facts) {
      for (const [id, hit, frame, action] of hand.facts) {
        const group = typeof id === 'number' ? sizing[id >> 1]?.[id % 2 ? 'large' : 'small'] :
          Object.hasOwn(samples, id) && samples[id];
        if (group) record(group, hit, hand, frame, action, practiceOnly);
      }
    } else observe(samples, sizing, hand, row.replay, practiceOnly);
    if (sessionReport) {
      const stats = row.insight ? row.stats : analyzeHand(row.replay);
      if (stats) items.push({ stats });
    } else if (!practiceOnly) {
      if (!hand.facts) preflopRates(hand, row.replay);
      collect(performance, row, hand, pro, days);
    } else if (hand.day) {
      if (!performance.days.has(hand.day)) performance.days.set(hand.day, totals());
    }
  }
  const periods = periodsFor(performance.days);
  // Normal rates differ several-fold between table sizes. Compare like with like.
  const comparisons = [...formats.values()].map(({ format, days }) => ({ format, ...periodsFor(days) }))
    .filter(({ before, after }) => before && Math.min(before.hands, after.hands) >= periodHands);
  const reports = [...formats.values()].map(group => findingsFor(group, periods));
  const coverage = reports.flatMap(r => r.coverage);
  const trends = reports.flatMap(r => r.trends);
  const findings = reports.flatMap(r => r.findings);
  const priority = f => {
    const trend = trends.find(t => t.id === f.id && t.format === f.format);
    return trend?.recurring ? 2 : trend?.cleared ? 0 : 1;
  };
  findings.sort((a, b) => priority(b) - priority(a) || b.sample - a.sample || b.hits - a.hits);
  const output = {
    hands, skipped: rows.length - hands, findings: pro ? findings : findings.slice(0, 2),
    hasSample: coverage.some(c => c.sample >= c.minimum),
    ...(pro && !practiceOnly && { coverage, trends, periods }),
  };
  if (sessionReport) return { ...output, stats: aggregate(items) };
  if (practiceOnly) return output;
  return {
    ...output, total: performance.total, aggression: performance.aggression,
    ...(pro && {
      comparisons,
      positions: [...performance.positions.values()].sort((a, b) => b.hands - a.hands || a.pos.localeCompare(b.pos)),
      holdings: performance.holdings,
      sessions: [...performance.sessions.values()].sort((a, b) => b.at - a.at ||
        String(b.added || '').localeCompare(String(a.added || ''))),
    }),
  };
}
