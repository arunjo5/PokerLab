import { allowed, defaults, modes } from './training.js';
import { exercise, makeSet } from './trainingDrills.js';

// Rank missed graded answers, not money won or lost. Recent results matter
// even if today's saved hands don't contain enough decisions for a finding.
function missedSkill(history, pro) {
  const totals = new Map();
  for (const session of history.slice(0, 10)) {
    for (const row of session.byMode || [{ ...session, label: session.mode }]) {
      const mode = row.label;
      if (!Object.hasOwn(modes, mode) || (!pro && modes[mode].pro)) continue;
      const total = totals.get(mode) || { graded: 0, missed: 0, mode };
      total.graded += row.graded;
      total.missed += row.graded - row.correct;
      totals.set(mode, total);
    }
  }
  return [...totals.values()].filter(t => t.graded >= 3 && t.missed > 0)
    .sort((a, b) => b.missed / b.graded - a.missed / a.graded || b.missed - a.missed)[0];
}

const names = { preflop: 'Preflop', equity: 'Equity', river: 'River decisions', exploit: 'Exploit practice' };
function topic(mode, config = {}) {
  const title = config.decision === 'vs3bet' ? 'Button vs 3-bet' :
    config.decision === 'vsLimp' ? 'Big blind vs limp' :
    config.position === 'BTN' ? 'Button opens' :
    config.position === 'BB' ? 'Big blind defense' : config.position === 'SB' ? 'Small blind defense' :
    mode === 'river' && config.decision === 'facing' ? 'Facing a river bet' :
    mode === 'river' && config.decision === 'leading' ? 'River value bets' : names[mode] || modes[mode].group;
  return { mode, title, config };
}

export function dailyPlan({ pro, remaining, focus, goal, history, bank, now = Date.now() }) {
  const limit = pro ? 10 : Math.min(10, remaining);
  if (!limit) return { blocks: [], count: 0 };
  const due = [], keys = new Set();
  let rivers = 0;
  // Retain a place for the chosen focus even on the last exercise of the day.
  const maxDue = Math.min(2, limit - Number(!!focus));
  for (const item of bank) {
    if (due.length >= maxDue) break;
    if (Date.parse(item.due) > now || keys.has(item.key) || !allowed(item, pro)) continue;
    if (item.mode === 'river' && !pro && (rivers || focus?.mode === 'river')) continue;
    if (item.mode === 'river') rivers++;
    keys.add(item.key);
    due.push(item);
  }
  const weak = missedSkill(history, pro);
  const goalMode = pro && Object.hasOwn(modes, goal?.mode) ? goal.mode : null;
  const basics = ['preflop', 'odds', 'equity'];
  const first = basics[Math.floor(now / 86400000) % basics.length];
  // Free includes a single river example and basic exercises only.
  const config = focus?.config;
  const basic = config?.decision === 'vs3bet' ? { position: 'BTN', decision: 'leading' } :
    config?.decision === 'vsLimp' ? { position: 'BB', decision: 'facing' } : config;
  const primary = focus && (!modes[focus.mode].pro || pro)
    ? topic(focus.mode, pro ? config : basic)
    : topic(focus ? 'odds' : goalMode || weak?.mode || first);
  const next = [goalMode, weak?.mode, primary.mode === 'river' ? 'odds' : 'equity', ...basics]
    .find(m => m && m !== primary.mode && (pro || m !== 'river' || !rivers));
  const available = limit - due.length;
  const blocks = [];
  let main = Math.ceil(available * .6);
  if (!pro && primary.mode === 'river') main = Math.min(main, 1 - rivers);
  if (!pro && next === 'river') main = Math.max(main, available - 1);
  if (main) blocks.push({ ...primary, count: main });
  if (available > main) blocks.push({ ...topic(next), count: available - main });
  if (due.length) blocks.push({ title: 'Due for review', count: due.length, entries: due });
  const note = focus ? focus.title + ' · ' + focus.hits + ' of ' + focus.sample + ' opportunities' :
    goalMode ? 'Weekly focus · ' + modes[goalMode].group :
    weak ? modes[weak.mode].group + ' · ' + weak.missed + ' of ' + weak.graded + ' missed recently' :
    'A mix of fundamentals and hands due for review.';
  return { blocks, count: limit, note };
}

export function dailyEntries(plan, pro, seed) {
  return plan.blocks.flatMap(block => {
    if (block.entries) return block.entries;
    const { mode, config, count } = block;
    const settings = { ...defaults(mode), ...(pro ? config : {}) };
    if (pro || !config.decision) return makeSet(mode, settings, count, seed);
    // Select matching examples from the ordinary Free deck. Their references
    // must remain replayable in the Free mistake bank with default settings.
    const matches = [];
    for (let pass = 0; matches.length < count && pass < 5; pass++) {
      for (const entry of makeSet(mode, settings, 100, seed + '-' + pass)) {
        const drill = exercise(entry);
        if (config.position && drill.seats[drill.hero].pos !== config.position) continue;
        if ((config.decision === 'facing') !== (drill.call > (mode === 'preflop' ? 1 : 0))) continue;
        matches.push(entry);
        if (matches.length === count) break;
      }
    }
    if (matches.length < count) throw new Error('Couldn’t build a full set for this focus. Try another exercise.');
    return matches;
  });
}
