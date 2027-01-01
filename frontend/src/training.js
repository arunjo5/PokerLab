// Shared between the exercise picker, result sheet and spaced reviews.
// The only reproducible inputs stored on the server are a seed and settings
// or a reference to a hand the user already chose to save.
export const FREE_HISTORY = 5;
export const FREE_DAILY = 20;
export const FREE_BANK = 25;

export const modes = {
  preflop: { name: 'Preflop trainer', copy: 'Open, defend or 3-bet from each seat.', group: 'Preflop' },
  equity: { name: 'Equity trainer', copy: 'Estimate your equity against a hand or range.', group: 'Equity' },
  odds: { name: 'Pot odds', copy: 'Find the break-even equity for a call.', group: 'Pot odds' },
  river: { name: 'River decisions', copy: 'Catch bluffs and find thin value.', group: 'River' },
  sizing: { name: 'Bet sizing', copy: 'Choose a size for the board and stacks.', group: 'Bet sizing', pro: true },
  ranges: { name: 'Range reading', copy: 'Find the hands that fit the board and blockers.', group: 'Ranges', pro: true },
  texture: { name: 'Board texture', copy: 'Read draws, blockers and range advantage.', group: 'Texture', pro: true },
  exploit: { name: 'Exploit trainer', copy: 'Adjust to a specific opponent’s tendencies.', group: 'Exploits', pro: true },
};
export const modeName = key => modes[key]?.name || (key === 'personal' ? 'Personal hands' :
  key === 'daily' ? 'Daily practice' : 'Mistake bank');
export const titleCase = value => value ? value[0].toUpperCase() + value.slice(1) : '';
export const countLabel = (n, word = 'hand') => n.toLocaleString('en-US') + ' ' + word + (n === 1 ? '' : 's');
export const profiles = {
  balanced: { name: 'Balanced', fold: 45, raise: 10, bet: 50 },
  station: { name: 'Calling station', fold: 20, raise: 5, bet: 35 },
  nit: { name: 'Nit', fold: 65, raise: 8, bet: 30 },
  maniac: { name: 'Maniac', fold: 30, raise: 25, bet: 80 },
  passive: { name: 'Loose passive', fold: 38, raise: 3, bet: 20 },
};
export function ratesFor(profile) {
  const { fold, raise, bet } = profiles[profile] || profiles.balanced;
  return { fold, raise, bet };
}

// Blend small samples with the default profile. Bet opportunities are
// distinct from the times the opponent was facing a bet.
export function estimatedRates(opponent) {
  const blend = (key, sample) => Math.round((100 * opponent[key] + profiles.balanced[key] * 20) / (sample + 20));
  const fold = blend('fold', opponent.faced);
  return { fold, raise: Math.min(100 - fold, blend('raise', opponent.faced)), bet: blend('bet', opponent.betOpp) };
}

export function defaults(mode) {
  const profile = mode === 'exploit' ? 'station' : 'balanced';
  return {
    seats: mode === 'preflop' ? 6 : 2, position: 'any', stack: 100,
    street: mode === 'preflop' ? 'preflop' : ['river', 'exploit'].includes(mode) ? 'river' : 'any',
    difficulty: 'basic', decision: 'any', profile, rates: ratesFor(profile),
  };
}

export function allowed(item, pro) {
  if (item.archived) return false;
  if (pro || item.mode === 'personal') return true;
  if (!modes[item.mode] || modes[item.mode].pro) return false;
  const { rates, ...settings } = defaults(item.mode);
  const config = item.ref.config;
  return Object.keys(settings).every(k => config[k] === settings[k]) &&
    Object.keys(rates).every(k => config.rates[k] === rates[k]);
}

export function accuracy(row) {
  return row.graded ? Math.round(100 * row.correct / row.graded) + '%' : '—';
}

// The example ranges ignore the bet size. Against a big river bet a call must also beat the
// stronger half of the range, which takes an EV of half the pot. A bet above the pot stands
// for the stronger third, and that takes two thirds of the pot.
export function onlyBeatsBluffs(ev, pot, call, chipsPerBb) {
  const before = pot - call;
  // PokerNow rounds a bet of three quarters of the pot down.
  return call + 1 / chipsPerBb > .75 * before && ev < pot * (call > before ? 2 / 3 : 1 / 2);
}

// Folding such a hand is no mistake. The session score leaves these folds ungraded too.
export function foldedBluffCatcher({ drill, answer, loss }) {
  const { mode, call, eligiblePot, chipsPerBb } = drill;
  return mode === 'personal' && answer?.value === 'fold' && onlyBeatsBluffs(loss, eligiblePot, call, chipsPerBb);
}

// The solver can disagree with an exercise's own baseline. Never count that against the player.
const evGap = row => row.grade.matched || foldedBluffCatcher(row) ? 0 : row.loss;

function scores(records) {
  const graded = records.filter(r => typeof r.grade.correct === 'boolean');
  const solved = records.filter(r => Number.isFinite(r.loss));
  return {
    count: records.length, graded: graded.length, correct: graded.filter(r => r.grade.correct).length,
    ms: records.reduce((sum, row) => sum + row.ms, 0),
    solved: solved.length, evLoss: +solved.reduce((sum, row) => sum + evGap(row), 0).toFixed(4),
  };
}

function groups(records, label) {
  const buckets = new Map();
  for (const row of records) {
    const key = label(row.drill) || 'Unknown';
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(row);
  }
  return [...buckets].map(([label, rows]) => ({ label, ...scores(rows), review: rows.filter(reasonFor).length }));
}

export const EV_THRESHOLD = .5;
export const reasonLabels = { ev: 'EV gap', incorrect: 'Incorrect', unsure: 'Unsure', bookmark: 'Bookmarked' };
export function reasonFor(row) {
  if (row.grade.correct === false) return 'incorrect';
  if (evGap(row) >= EV_THRESHOLD) return 'ev';
  if (row.unsure || row.timeout) return 'unsure';
  if (row.bookmark) return 'bookmark';
  return null;
}

// Only fixed categories go into reports, never prompts or hand details.
function decisionType(drill) {
  if (drill.mode === 'equity') return drill.range ? 'equity-range' : 'equity-hand';
  if (['odds', 'texture', 'ranges', 'sizing'].includes(drill.mode)) return drill.mode;
  if (drill.street === 'preflop') {
    if (drill.config?.decision === 'vs3bet') return 'vs-3bet';
    if (drill.config?.decision === 'vsLimp') return 'vs-limp';
    if (!drill.seats.some(seat => seat.bet > 1)) return 'unraised';
    return drill.seats[drill.hero].pos === 'BB' ? 'bb-defense' : 'raised';
  }
  return drill.street + (drill.call > 0 ? '-facing' : '-bet');
}

function reviewOutcomes(rows, previous) {
  let recurring = 0, resolved = 0;
  for (const row of rows) {
    const prior = previous.get(row.entry.key);
    if (!prior || !['incorrect', 'ev'].includes(prior.reason)) continue;
    const reason = reasonFor(row);
    if (reason === 'incorrect' || reason === 'ev') recurring++;
    // A clean ungraded comparison or an unavailable solve cannot establish
    // improvement. Only count the first clean review after a miss.
    else if (!reason && prior.stage === 0 &&
      (prior.reason === 'incorrect' ? row.grade.correct === true : Number.isFinite(evGap(row)))) resolved++;
  }
  return { recurring, resolved };
}

export function summarize(run, now, previous = new Map()) {
  const rows = run.records;
  const focus = new Map();
  for (const row of rows) {
    if (['incorrect', 'ev', 'unsure'].includes(reasonFor(row))) {
      const street = titleCase(row.drill.street);
      const group = modes[row.drill.mode]?.group || modeName(row.drill.mode);
      const name = group === street ? modeName(row.drill.mode) : street + ' · ' + group;
      focus.set(name, (focus.get(name) || 0) + 1);
    }
  }
  return {
    id: run.id, mode: run.mode, at: new Date(now).toISOString(), ...scores(rows),
    byStreet: groups(rows, d => titleCase(d.street)),
    byPosition: groups(rows, d => d.seats[d.hero].pos),
    byMode: groups(rows, d => d.mode),
    byDecision: groups(rows, decisionType),
    reviews: reviewOutcomes(rows, previous),
    weakest: [...focus].sort((a, b) => b[1] - a[1])[0]?.[0] || '',
  };
}

const intervals = [0, 1, 3, 7, 14, 30, 60, 90, 120, 180, 365];
function schedule(row, previous, now, pro) {
  const reason = reasonFor(row);
  if (!reason && !previous) return null;
  // Only a new estimate or the baseline clears an EV gap. Otherwise repeat the step.
  const open = pro && !reason && previous.reason === 'ev' && !Number.isFinite(evGap(row));
  const stage = reason ? 0 : open ? previous.stage : Math.min(previous.stage + 1, intervals.length - 1);
  const days = open ? Math.max(1, intervals[stage]) : intervals[stage];
  const { drill, entry } = row;
  const title = modeName(drill.mode) + ' · ' + titleCase(drill.street) + ' · ' + (drill.seats[drill.hero].pos || 'Hero');
  return {
    key: entry.key, mode: drill.mode, title,
    reason: reason || previous.reason, due: new Date(now + days * 86400000).toISOString(), stage,
    ref: entry.ref,
  };
}

export function finishPayload(run, bank, now = Date.now(), pro = false) {
  // A reviewed spot can be on a page of the bank that is not loaded.
  const reviewed = run.records.map(row => row.entry).filter(entry => entry.reason);
  const old = new Map([...reviewed, ...bank].map(item => [item.key, item]));
  const changes = new Map(), local = new Map();
  for (const row of run.records) {
    const { key } = row.entry;
    const item = schedule(row, old.get(key), now, pro);
    if (!item) continue;
    if (row.entry.local) {
      local.set(key, { ...item, local: true, drill: row.drill });
    } else {
      changes.set(key, { key, item });
    }
  }
  return {
    body: { op: 'finish', id: run.id, summary: summarize(run, now, old), changes: [...changes.values()] },
    local: [...local.values()],
  };
}

export function combinedBank(saved, local) {
  const items = new Map([...saved, ...local].map(item => [item.key, item]));
  return [...items.values()].sort((a, b) => a.due.localeCompare(b.due));
}

export function recordAnswer(run, record) {
  const records = [...run.records, record];
  const done = records.length === run.entries.length;
  const review = !run.deferred || done;
  return {
    ...run, records, phase: review ? 'feedback' : 'question',
    index: done && run.deferred ? 0 : run.deferred ? records.length : records.length - 1,
    since: Date.now(),
  };
}

export function answerLabel(drill, answer) {
  if (!answer) return 'Time expired';
  if (drill.kind === 'percent') return answer.value + '%';
  if (Array.isArray(answer.value)) return answer.value.join(', ') || 'None';
  if (Number.isFinite(answer.size)) return (answer.value === 'bet' ? 'Bet ' : 'Raise to ') + +answer.size.toFixed(3) + ' bb';
  return drill.options?.find(opt => opt.value === answer.value)?.label || titleCase(answer.value);
}
