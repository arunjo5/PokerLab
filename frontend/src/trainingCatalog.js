import { expandRangeKey, makeDeck, RANK, SUITS } from './pokerEngine.js';
import { band, openLimit, preflopAdvice } from './preflopGuide.js';
import { ReplayEngine } from './replayerEngine.js';
import { rangeKey } from './solverEngine.js';
import { defaults, profiles, ratesFor, titleCase } from './training.js';
import { exactEquity, exactRangeEquity, percentage, qualifyingKeys, riverShare, round, sizingTask } from './trainingMath.js';
import { CATALOG } from './trainingScenarios.js';

export { CATALOG };

// A saved mistake is a seed and an index, not a copy of the answer. Use
// separate streams for ordering and presentation so random access is stable.
function random(seed) {
  let state = 2166136261;
  for (const c of String(seed)) state = Math.imul(state ^ c.charCodeAt(0), 16777619);
  return n => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return Math.floor(n * state / 4294967296);
  };
}

function shuffle(items, rand) {
  const copy = items.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

const fullGrid = Array.from({ length: 169 }, (_, i) => {
  const key = rangeKey(Math.floor(i / 13), i % 13);
  return CATALOG.find(row => row.key === key) || { id: 'preflop-' + key, key, mode: 'preflop', street: 'preflop' };
});

function select(mode, settings, seed, index) {
  const { difficulty, street, decision } = settings;
  const pool = mode === 'preflop' && difficulty !== 'basic' ? fullGrid : CATALOG.filter(row =>
    row.mode === mode && (street === 'any' || row.street === street) &&
    (!row.decision || decision === 'any' || row.decision === decision));
  if (!pool.length) throw new Error('No exercises for these settings');
  const cycle = Math.floor(index / pool.length);
  const deck = shuffle(pool, random([mode, seed, difficulty, cycle]));
  // A suited starter has only four physical combinations. In a 100-question
  // set use pocket pairs and offsuit hands for the last four basic spots.
  if (mode === 'preflop' && cycle >= 4) deck.sort((a, b) => a.key.endsWith('s') - b.key.endsWith('s'));
  return { row: deck[index % deck.length], cycle };
}

const suitNames = { s: 'spade', h: 'heart', d: 'diamond', c: 'club' };
const marks = { s: '♠', h: '♥', d: '♦', c: '♣' };
function deal(row, seed, cycle) {
  // Deal distinct suit patterns before reusing one. Move the text with
  // the cards so blockers and named suits in explanations always agree.
  const suits = shuffle(SUITS, random([seed, row.id]));
  const used = new Set((row.hand + row.board + (row.other || '')).match(/[shdc]/g));
  const map = {};
  let variants = 1;
  for (const s of new Set([...used, ...SUITS])) {
    const index = Math.floor(cycle / variants) % suits.length;
    if (used.has(s)) variants *= suits.length;
    map[s] = suits.splice(index, 1)[0];
  }
  const text = str => str.replace(/spades?|hearts?|diamonds?|clubs?|[♠♥♦♣]/g, word => {
    if (word.length === 1) return marks[map[SUITS.find(s => marks[s] === word)]];
    return suitNames[map[word[0]]] + (word.endsWith('s') ? 's' : '');
  });
  const cards = code => code.match(/../g).map(([v, s]) => ({ v, s: map[s] }));
  return { cards, text, variants };
}

function actions(call, max, min, suggestion) {
  const values = call ? ['fold', 'call'] : ['check'];
  let sizing;
  if (max > call) {
    const action = call ? 'raise' : 'bet';
    const floor = Math.min(min, max);
    const suggested = Math.max(floor, Math.min(max, round(suggestion)));
    values.push(action);
    sizing = { action, min: floor, max, suggested, step: 0.1 };
  }
  return { kind: 'action', options: values.map(value => ({ value, label: titleCase(value) })), sizing };
}

function strategy(value, detail, size) {
  const target = titleCase(value) + (size == null ? '' : (value === 'raise' ? ' to ' : ' ') + size + ' bb');
  return { category: 'strategy', value, size, target, detail };
}

function headsUpResponse(row, config, rand, cards) {
  const { stack, decision, difficulty } = config;
  const limp = decision === 'vsLimp';
  const hero = limp ? 1 : 0;
  const villain = 1 - hero;
  const open = limp ? 1 : stack < 25 ? 2 : difficulty === 'basic' ? 2.5 : [2, 2.5, 3][rand(3)];
  const threeBet = limp ? 1 : stack <= 12 ? stack :
    round(open * (difficulty === 'basic' ? 3 : [2.5, 3, 4][rand(3)]));
  const seats = ['BTN', 'BB'].map((pos, i) => {
    const bet = i ? threeBet : open;
    return { pos, name: i === hero ? 'You' : pos, bet, stack: round(stack - bet), folded: false,
      ...(i === hero && { cards }) };
  });
  const call = round(threeBet - open);
  const pot = round(threeBet + open);
  const min = limp ? 2 : round(2 * threeBet - open);
  const suggested = limp ? Math.min(3.5, stack) : Math.min(stack, round(2.3 * threeBet));
  const { action, tier } = preflopAdvice({ key: row.key, seats: 2, pos: seats[hero].pos, stack, decision, open, threeBet });
  const shove = threeBet === stack;
  const line = shove ? tier <= 3 ? 'call' : 'fold' : action;
  const choices = actions(call, shove ? call : stack, min, suggested);
  // A limp leaves the big blind a free check. The blind is a live bet.
  if (limp) {
    choices.options[1] = { value: 'raise', label: 'Raise' };
    choices.sizing.action = 'raise';
  }
  const note = limp ? 'You can check for free. A raise builds a pot out of position against the button’s limping range.' :
    'Calling costs ' + call + ' bb for a ' + round(100 * call / (pot + call)) + '% break-even price before rake if betting ends here. ' +
    (shove ? 'The big blind is all in, so you cannot reraise.' :
      'You have position after the flop. Compare the price with the risk of a 4-bet at ' + stack + ' bb effective.');
  return {
    street: 'preflop', seats, hero, villain, board: [], pot, call, ...choices,
    history: limp ? ['BTN completes to 1 bb.'] :
      ['BTN raises to ' + open + ' bb.', 'BB 3-bets to ' + threeBet + ' bb.'],
    title: limp ? 'BB vs button limp' : 'BTN vs 3-bet',
    prompt: limp ? 'Check your option or raise?' : 'You opened the button. How do you respond to the 3-bet?',
    solution: strategy(line, note, line === 'raise' ? suggested : undefined),
  };
}

function preflop(row, config, rand, seed, cycle) {
  const { seats: count, decision, stack, difficulty } = config;
  const combos = shuffle(expandRangeKey(row.key), random([seed, row.id]));
  if (count === 2 && ['vsLimp', 'vs3bet'].includes(decision)) {
    return headsUpResponse(row, config, rand, combos[cycle % combos.length]);
  }
  const positions = ReplayEngine.positionsForCount(count);
  const order = positions.slice(3).concat(positions.slice(0, 3));
  const allowed = order.filter((p, i) => decision === 'leading' ? p !== 'BB' : decision !== 'facing' || i > 0);
  const pos = order.includes(config.position) ? config.position : allowed[rand(allowed.length)];
  const turn = order.indexOf(pos);
  const facing = pos === 'BB' || (turn > 0 && (decision === 'facing' || decision === 'any' && rand(2) === 1));
  const opener = facing ? order[rand(turn)] : null;
  const short = stack <= 10;
  const open = !facing ? 1 : short ? stack : difficulty === 'basic' ? 2.5 :
    (difficulty === 'advanced' ? [2, 2.3, 3, 4] : [2, 2.5, 3])[rand(difficulty === 'advanced' ? 4 : 3)];
  const seats = positions.map(p => {
    const bet = p === opener ? open : p === 'BB' ? 1 : p === 'SB' || count === 2 ? 0.5 : 0;
    return { name: p === pos ? 'You' : p, pos: p, stack: round(stack - bet), bet,
      folded: order.indexOf(p) < turn && p !== opener, ...(p === pos && { cards: combos[cycle % combos.length] }) };
  });
  const hero = positions.indexOf(pos), villain = positions.indexOf(opener || 'BB');
  const pot = round(seats.reduce((sum, seat) => sum + seat.bet, 0)), call = round(open - seats[hero].bet);
  const history = [];
  for (const p of order.slice(0, turn)) {
    history.push(p === opener ? p + (short ? ' shoves for ' : ' raises to ') + open + ' bb.' : p + ' folds.');
  }
  if (!history.length) history.push('Blinds posted. You act first.');
  const raise = short || (facing && stack <= 18) ? stack : facing ? Math.min(stack, round(open * (['BB','SB'].includes(pos) ? 4 : 3))) :
    pos === 'SB' ? 3 : stack < 25 ? 2 : 2.5;
  const left = order.length - turn - 1;
  const loose = opener && ['BTN', 'SB', 'CO'].includes(opener);
  const tier = band(row.key);
  let line, rule;
  if (!facing) {
    const weakDraw = short && row.key.endsWith('s') && RANK[row.key[0]] <= 9;
    line = short ? (tier <= openLimit(count, left) && !(weakDraw && left > 2) ? 'raise' : 'fold') :
      preflopAdvice({ key: row.key, seats: count, pos, left, decision: 'leading', stack }).action;
    rule = count === 2 && !short ? 'You post the small blind and have position after the flop. Calling completes the blind, also called limping.' :
      'With ' + left + (left === 1 ? ' player' : ' players') + ' behind, use a ' +
      (short ? 'push-or-fold' : 'raise-or-fold') + ' starting plan.';
  } else if (short) {
    const limit = count === 2 ? stack <= 6 ? 6 : 5 : loose ? 3 : 1;
    line = tier <= limit || (loose && pos === 'BB' && row.key.length === 2) ? 'call' : 'fold';
    rule = 'A late shove can include more weak aces and smaller pairs.' + (pos === 'BB'
      ? ' Closing the action, you need ' + round(100 * call / (pot + call)) + '% equity before rake.'
      : ' Players yet to act can still wake up with a strong hand.');
  } else {
    line = preflopAdvice({ key: row.key, seats: count, pos, left, decision: 'facing', stack, open, from: opener }).action;
    rule = pos === 'BB' ? 'Your posted blind reduces the call to ' + call + ' bb. Consider how much equity you can realize after the flop.' :
      pos === 'SB' ? 'This baseline uses a 3-bet or fold from the small blind to avoid a squeeze from the big blind.' :
      'A ' + opener + ' open leaves ' + left + ' players behind you. Account for a possible squeeze before calling.';
  }
  const note = row.note || (row.key[2] === 's' ? 'Suitedness improves the number of useful flops, especially with position.' :
    row.key[2] === 'o' ? 'Without a shared suit, high cards and kicker quality carry more of the hand’s value.' :
    'A pocket pair can win unimproved, but overcards are more common against a tight opening range.');
  const choices = actions(call, stack, facing ? round(2 * open - 1) : 2, raise);
  if (open === stack) { choices.options = choices.options.slice(0, 2); delete choices.sizing; }
  return { street: 'preflop', seats, hero, villain, board: [], pot, call, history, ...choices,
    title: pos + (facing ? ' vs ' + opener : ' first in'), prompt: facing ? 'How do you respond to the ' + opener + ' open?' : 'First in from ' + pos + '. What’s your play?',
    solution: strategy(line, note + ' ' + rule, line === 'raise' ? raise : undefined) };
}

function bluffLine(pot, bet, { fold, note }) {
  const threshold = 100 * bet / (pot + bet);
  const detail = note + ' Risking ' + bet + ' bb to win ' + pot + ' bb needs ' + round(threshold) +
    '% folds as a pure bluff. The profile folds ' + fold + '% overall. Its response to this size may differ.';
  return fold > threshold ? strategy('bet', detail, bet) : strategy('check', detail);
}

function river(row, config, table) {
  const { rates, stack, profile } = config;
  const { hand, board, pot, call, history } = table;
  const name = profiles[profile]?.name || (profile === 'imported' ? 'Imported opponent' : 'Custom opponent');
  history.push(name + ' · Bets ' + rates.bet + '% · Folds ' + rates.fold + '% · Raises ' + rates.raise + '%.');
  const choices = actions(call, stack, call ? round(2 * call) : 1, call ? 3 * call : pot / 2);
  if (row.decision === 'facing') {
    const loose = row.loose.split(' ');
    // A profile is an exercise assumption, not evidence of exact holdings.
    const count = rates.bet < 25 ? 0 : rates.bet < 45 ? 1 : rates.bet < 70 ? 2 : loose.length;
    const range = [...row.value.split(' '), ...loose.slice(0, count)];
    const result = riverShare(hand, board, range);
    const price = 100 * call / (pot + call);
    const line = result.equity >= price ? 'call' : 'fold';
    const detail = row.note + ' Against ' + range.join(', ') + ' at equal combo weights, you win ' +
      result.wins + ' of ' + result.total + ' and split ' + result.ties + '. That gives ' +
      round(result.equity) + '% equity versus ' + round(price) + '% needed to call. ' +
      'This compares calling with folding. The assumed range widens with bet frequency, which alone cannot identify bluffs.';
    return { ...choices, range, prompt: 'How do you respond to this river bet?', solution: strategy(line, detail) };
  }

  const range = row.range.split(' ');
  const calls = Math.max(0, 100 - rates.fold - rates.raise);
  const prompt = 'First to act on the river. What’s your play?';
  if (row.plan === 'bluff') {
    const bluff = { fold: rates.fold, note: row.note };
    const solution = bluffLine(pot, choices.sizing.suggested, bluff);
    return { ...choices, range, prompt, solution, bluff };
  }
  let line = 'check', fraction, note;
  if (row.plan === 'value') {
    const induce = rates.bet >= 70 && calls < 55;
    line = induce ? 'check' : 'bet';
    fraction = calls >= 60 ? 1 : 0.67;
    note = induce ? 'This frequent bettor may put chips in when checked to. Consider a check-raise.' :
      'A direct value bet avoids a check-back. This profile calls about ' + calls + '% of bets faced.';
  } else if (row.plan === 'thin') {
    line = calls >= 45 && rates.raise <= 12 ? 'bet' : 'check';
    fraction = 0.33;
    note = line === 'bet' ? 'Try a small price to keep weaker hands in against this caller.' :
      'Frequent folds or raises reduce the appeal of a thin value bet. Reassess if they bet.';
  } else {
    note = rates.bet > 65 ? 'Against frequent bets, plan which sizes you can call after checking.' :
      'Checking gives a passive opponent room to check back dominated hands.';
  }
  const size = line === 'bet' ? Math.max(1, Math.min(stack, round(pot * fraction))) : undefined;
  return { ...choices, range, prompt,
    solution: strategy(line, row.note + ' ' + note, size) };
}

function readRange(row, hand, board, difficulty, rand) {
  const keys = row.keys.split(' ');
  const matches = qualifyingKeys(row.query, hand, board, keys);
  const misses = keys.filter(k => !matches.includes(k));
  const n = { basic: 4, intermediate: 6, advanced: 7 }[difficulty];
  const right = shuffle(matches, rand).slice(0, Math.min(n - 1, Math.max(2, n - misses.length)));
  const shown = shuffle([...right, ...shuffle(misses, rand).slice(0, n - right.length)], rand);
  const value = shown.filter(k => right.includes(k));
  const description = row.query === 'two pair' ? 'two pair' : (row.query === 'overpair' ? 'an ' : 'a ') + row.query;
  return { kind: 'range', prompt: 'Which hands could bet with ' + description + '? Select all that fit.',
    options: shown.map(k => ({ value: k, label: k })),
    solution: { category: 'math', value, target: value.join(', '), detail: row.note +
      ' At least one combination must still be possible after removing your cards and the board.' } };
}

function rangeEquityTask(hand, board, keys, difficulty, history) {
  const result = exactRangeEquity(hand, keys, board, difficulty === 'advanced' ? 3 : 2);
  const range = result.groups.map(g => g.key);
  history.push('BB range includes ' + range.join(', ') + '. Each available combination is equally likely.');
  const counts = result.groups.map(g => g.count + ' × ' + g.key).join(', ');
  const detail = 'After blockers, count ' + counts + '. Across ' + result.total +
    ' possible hands and runouts you win ' + result.wins + ' and split ' + result.ties +
    '. Each split contributes half a win.';
  return { range, prompt: 'What is your equity against ' + range.join(', ') + '?',
    ...percentage(result.equity, difficulty, detail) };
}

function postflop(row, config, rand, seed, cycle, index) {
  const { mode, street } = row;
  const { cards, text, variants } = deal(row, seed, cycle);
  const { stack, difficulty } = config;
  const basic = difficulty === 'basic';
  const note = text(row.note);
  let hand = cards(row.hand), board = cards(row.board), other = row.other && cards(row.other);
  const facing = ['odds', 'ranges'].includes(mode) || row.decision === 'facing';
  const hero = facing || mode === 'equity' ? 0 : 1, villain = 1 - hero;
  const potLimit = mode === 'sizing' ? stack * 0.8 : Math.min(60, stack * 1.2);
  const minimum = Math.max(3, Math.floor(potLimit * 0.28));
  const step = basic ? 1 : 10;
  const sizes = Math.floor(step * (potLimit - minimum)) + 1;
  const start = random([seed, row.id, cycle % variants])(sizes);
  const base = round(minimum + ((start + Math.floor(cycle / variants)) % sizes) / step);
  const fractions = basic ? [1/3, 0.5, 1] : difficulty === 'intermediate' ? [0.4, 0.66, 0.75, 1, 1.25] : [0.18, 0.45, 0.8, 1.4, 2];
  const ratio = mode === 'odds' ? (cycle ? fractions[rand(fractions.length)] : row.fraction) : fractions[rand(fractions.length)];
  const call = facing ? Math.min(stack, Math.max(1, round(base * ratio))) : 0;
  const pot = round(base + call);
  const history = [titleCase(street) + ' starts with ' + base + ' bb.'];
  if (facing) history.push('BB ' + (call === stack ? 'shoves for ' : 'bets ') + call + ' bb.');
  let task;
  if (mode === 'equity') {
    // A subsequent pass through the same street gets fresh legal deals.
    if (cycle) {
      const deck = shuffle(makeDeck(), rand);
      hand = deck.slice(0, 2);
      other = deck.slice(2, 4);
      board = deck.slice(4, 4 + board.length);
    }
    if (!basic && index % 2 === 1) {
      other = null;
      const keys = cycle ? shuffle('AA KK QQ JJ TT AKs AQs KQs JTs 98s 76s'.split(' '), rand) : row.range.split(' ');
      task = rangeEquityTask(hand, board, keys, difficulty, history);
    } else {
      const result = exactEquity(hand, other, board);
      const detail = 'You win ' + result.wins + ' of ' + result.total + ' possible runouts and split ' + result.ties +
        '. Each split earns half the pot.' + (cycle ? '' : ' ' + note);
      history.push('Both hands are exposed. Run out the board without further bets.');
      task = { prompt: 'What is your showdown equity?', ...percentage(result.equity, difficulty, detail) };
    }
  } else if (mode === 'odds') {
    const total = round(pot + call);
    const rake = difficulty === 'advanced' ? Math.min(round(0.05 * total), 2.5) : 0;
    const net = round(total - rake);
    history.push('No more betting after your call.' + (rake ? ' Deduct ' + rake + ' bb in rake.' : ' No rake.'));
    const detail = 'Call ' + call + ' bb to play for ' + net + ' bb' + (rake ? ' after rake' : '') +
      '. Divide ' + call + ' by ' + net + ' for the break-even share.' + (cycle ? '' : ' ' + note);
    task = { prompt: 'What equity makes this call break even?', ...percentage(100 * call / net, difficulty, detail) };
  } else if (mode === 'ranges') {
    history.push('Start with the listed classes. A single legal suit combination is enough.');
    task = readRange({ ...row, note }, hand, board, difficulty, rand);
  } else if (mode === 'texture') {
    const [answer, ...rest] = row.choices.map(text);
    const alternatives = shuffle(rest, rand).slice(0, basic ? 2 : 3);
    task = { kind: 'choice', prompt: text(row.question),
      options: shuffle([answer, ...alternatives], rand).map(value => ({ value, label: value })),
      solution: { category: 'math', value: answer, target: answer, detail: note } };
  } else if (mode === 'sizing') {
    history.push('Use 0.1 bb steps. Ignore rake and assume no raises.');
    task = { ...actions(0, stack, 1, base / 2), ...sizingTask({ ...row, note }, stack, base, difficulty) };
  } else {
    task = river({ ...row, note }, config, { hand, board, pot, call, history });
  }
  const seats = ['BTN', 'BB'].map((pos, i) => {
    const bet = i === villain ? call : 0;
    return { pos, name: i === hero ? 'You' : pos, stack: round(stack - bet), bet,
      ...(i === hero ? { cards: hand } : other && { cards: other }) };
  });
  return { ...task, street, pot, call, board, seats, hero, villain, history, title: titleCase(street) + ' · ' + seats[hero].pos };
}

export function makeDrill(mode, config = {}, seed = 0, index = 0) {
  const settings = { ...defaults(mode), ...config };
  if (!config.rates) settings.rates = ratesFor(settings.profile);
  const { row, cycle } = select(mode, settings, seed, index);
  const rand = random([seed, index, mode, settings.difficulty]);
  const drill = mode === 'preflop' ? preflop(row, settings, rand, seed, cycle) : postflop(row, settings, rand, seed, cycle, index);
  return { ...drill, mode, id: row.id, chipsPerBb: 10 };
}

export function gradeDrill(drill, answer) {
  const selected = answer?.value;
  const submittedBluff = drill.bluff && selected === 'bet' && Number.isFinite(answer.size) &&
    answer.size >= drill.sizing.min && answer.size <= drill.sizing.max;
  const { value, category, target, detail, tolerance, size } = submittedBluff
    ? bluffLine(drill.pot, answer.size, drill.bluff) : drill.solution;
  const result = { category, target, detail };
  if (category === 'strategy') {
    const verdict = selected !== value ? 'Consider another line' :
      size && Math.abs(answer.size - size) > size * 0.15 ? 'Revisit the size' : 'Matches the baseline';
    return { ...result, correct: null, verdict };
  }
  let correct = value === selected;
  if (drill.kind === 'percent') correct = Number.isFinite(selected) && selected >= 0 && selected <= 100 &&
    Math.abs(selected - value) <= tolerance + 1e-8;
  if (drill.kind === 'range') correct = Array.isArray(selected) && selected.length === value.length &&
    value.every(k => selected.includes(k));
  if (size != null) correct = correct && Math.abs(answer.size - size) <= tolerance + 1e-8;
  return { ...result, correct, verdict: correct ? 'Correct' : 'Review this spot' };
}
