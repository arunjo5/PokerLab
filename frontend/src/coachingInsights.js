// The same screened decisions drive session review and coaching. Payouts
// describe results only. They never determine which actions get flagged.
import { screenHand } from './handReview.js';
import { ReplayEngine } from './replayerEngine.js';
import { aggregate, analyzeHand, handLabel, sessionKey, sessionName } from './sessionStats.js';
import { cardsToKey } from './solverEngine.js';

const streets = ReplayEngine.STREET_NAMES;
const maxExamples = 6;
const percent = n => Math.round(100 * n) + '%';

// Thresholds surface recurring decisions for study, not optimal frequencies.
// One observation per hand per rule, even if a player acts more than once.
const rules = [
  {
    id: 'river-calls', title: 'Calling large river bets', mode: 'river', config: { decision: 'facing' },
    minimum: 6, rate: .6, event: 'Calls against bets of at least 75% pot, heads up on the river',
    guide: 'Compare the price of each call with the bluffs you can name in the bettor’s range.',
  },
  {
    id: 'bb-folds', title: 'Folding the big blind', mode: 'preflop', config: { position: 'BB', decision: 'facing' },
    minimum: 8, rate: .75, event: 'Big blind folds against a single open to 2–3 bb',
    guide: 'Separate early opens from steals. Check how the price and your cards change your decision.',
  },
  {
    id: 'oop-entries', title: 'Defending out of position', mode: 'preflop', config: { decision: 'facing' },
    minimum: 10, rate: .7, event: 'Calls or raises from the blinds against a single 2–3 bb open, out of position',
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

function bucket() {
  return { sample: 0, hits: 0, examples: [], sb: 0, headsUp: 0, fullRing: 0 };
}

function record(group, hit, hand, frame, action, practiceOnly) {
  group.sample++;
  if (!hit) return;
  group.hits++;
  if (hand.pos === 'SB') group.sb++;
  if (hand.seats === 2) group.headsUp++;
  if (hand.seats > 6) group.fullRing++;
  if (!practiceOnly && group.examples.length < maxExamples) {
    const { id, label, pos, key } = hand;
    group.examples.push({ id, label, pos, key, frame, action });
  }
}

function readHand(row) {
  const { replay } = row;
  const hero = replay?.hero;
  if (!Number.isInteger(hero) || replay.heroAbsent) return null;
  const result = screenHand(replay, hero);
  if (!result) return null;
  const seat = replay.setup.seats[hero];
  const pos = typeof seat.pos === 'string' && seat.pos ? seat.pos : 'Unknown';
  const key = seat.cards?.length === 2 ? cardsToKey(...seat.cards) : null;
  return {
    id: row.id, label: handLabel(row.name), pos, key, seats: replay.setup.seats.length,
    ...result, netBb: result.net == null ? null : result.net / replay.setup.bb,
  };
}

function observe(samples, sizing, hand, replay, practiceOnly) {
  const { actions, setup, hero } = replay;
  const first = hand.decisions[0];
  // The hero must face the opener directly. Exclude limps, callers, 3-bets
  // and short-stack all-ins. The BB has position when the SB opens.
  if (first?.street === 0 && first.call > 0 && ['SB', 'BB'].includes(hand.pos)) {
    const prior = actions.slice(0, first.frame).filter(a => a.type !== 'fold');
    const [open] = prior;
    if (prior.length === 1 && open.type === 'raise' && open.amount >= 2 * setup.bb && open.amount <= 3 * setup.bb &&
        open.amount < setup.seats[open.seat].stack && open.amount < setup.seats[hero].stack) {
      const folded = first.type === 'fold';
      const line = first.type + ' vs ' + +(open.amount / setup.bb).toFixed(2) + ' bb';
      if (hand.pos === 'BB') record(samples['bb-folds'], folded, hand, first.frame, line, practiceOnly);
      if (hand.seats === 2 || setup.seats[open.seat].pos !== 'SB') {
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
    if (d.street === 3 && d.call > 0 && d.eligiblePot > d.call && d.call >= .75 * (d.eligiblePot - d.call)) {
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

function findingsFor(samples, sizing, pro, practiceOnly) {
  const findings = [], coverage = [];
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
    coverage.push({ id: rule.id, title: rule.title, event: rule.event, threshold, sample, minimum: rule.minimum });
    if (sizingRule ? !split(sizes) : sample < rule.minimum || hits < sample * rule.rate) continue;
    const config = { ...rule.config };
    if (rule.mode === 'preflop') {
      config.position ||= group.sb > hits / 2 ? 'SB' : 'BB';
      config.seats = group.headsUp > hits / 2 ? 2 : group.fullRing > hits / 2 ? 9 : 6;
    }
    if (sizingRule) config.street = sizes.street.toLowerCase();
    const hands = sizingRule ? [...group.examples.slice(0, 3), ...sizes.large.examples.slice(0, 3)] : group.examples;
    findings.push({
      ...rule, event, threshold, config, sample, hands, hits: sizingRule ? hits + sizes.large.hits : hits,
      split: sizingRule ? { small: hits, large: sizes.large.hits } : null,
      confidence: sample >= 50 ? 'Higher' : sample >= 20 ? 'Moderate' : 'Low',
    });
  }
  findings.sort((a, b) => b.sample - a.sample || b.hits - a.hits);
  return {
    findings: pro ? findings : findings.slice(0, 1),
    hasSample: coverage.some(c => c.sample >= c.minimum),
    ...(pro && !practiceOnly && { coverage }),
  };
}

function totals() {
  return { hands: 0, settled: 0, netBb: 0, vpip: 0, flops: 0, showdowns: 0, settledShowdowns: 0, paid: 0, showdownNet: 0 };
}

function add(t, hand, flop, sd, paid) {
  t.hands++;
  if (hand.vpip) t.vpip++;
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

function collect(performance, row, hand, pro) {
  const { replay, createdAt } = row;
  const { hero, won, actions, session, board = [] } = replay;
  const folded = hand.decisions.find(d => d.type === 'fold');
  const flop = board.length >= 3 && folded?.street !== 0;
  const sd = board.length === 5 && !folded && hand.seats - actions.filter(a => a.type === 'fold').length >= 2;
  const paid = won?.[hero] > 0;
  add(performance.total, hand, flop, sd, paid);
  for (const d of hand.decisions) {
    const street = performance.aggression[d.street];
    street.decisions++;
    if (d.type === 'raise' || d.type === 'bet') street.aggressive++;
  }
  if (!pro) return;

  const id = sessionKey({ session, createdAt });
  const at = Date.parse(session?.at) || Date.parse(createdAt) || 0;
  if (!performance.sessions.has(id)) {
    performance.sessions.set(id, { ...totals(), id, label: sessionName(session, createdAt), at });
  }
  add(performance.sessions.get(id), hand, flop, sd, paid);
  if (!performance.positions.has(hand.pos)) {
    performance.positions.set(hand.pos, { ...totals(), pos: hand.pos });
  }
  add(performance.positions.get(hand.pos), hand, flop, sd, paid);
  if (hand.key) {
    performance.holdings.push({
      key: hand.key, id: hand.id, label: hand.label, pos: hand.pos, netBb: hand.netBb,
    });
  }
}

export function analyzeCoaching(rows, { pro = false, practiceOnly = false, sessionReport = false } = {}) {
  const samples = Object.fromEntries(rules.map(rule => [rule.id, bucket()]));
  const sizing = streets.map(street => ({ street, small: bucket(), large: bucket() }));
  const performance = {
    total: totals(), positions: new Map(), sessions: new Map(), holdings: [],
    aggression: streets.map(street => ({ street, decisions: 0, aggressive: 0 })),
  };
  let hands = 0;
  const items = [];
  for (const row of rows) {
    const hand = row && readHand(row);
    if (!hand) continue;
    hands++;
    observe(samples, sizing, hand, row.replay, practiceOnly);
    if (sessionReport) {
      const stats = analyzeHand(row.replay);
      if (stats) items.push({ stats });
    } else if (!practiceOnly) collect(performance, row, hand, pro);
  }
  const output = { hands, skipped: rows.length - hands, ...findingsFor(samples, sizing, pro, practiceOnly) };
  if (sessionReport) return { ...output, stats: aggregate(items) };
  if (practiceOnly) return output;
  return {
    ...output, total: performance.total, aggression: performance.aggression,
    ...(pro && {
      positions: [...performance.positions.values()].sort((a, b) => b.hands - a.hands || a.pos.localeCompare(b.pos)),
      holdings: performance.holdings,
      sessions: [...performance.sessions.values()].sort((a, b) => b.at - a.at),
    }),
  };
}
