import { playedTime } from './historyDates.js';
import { dealtCount, handFormat } from './handFormat.js';
import { unitFor } from './reviewSession.js';
import { byReference } from './playerDirectory.js';
import { screenHand } from './handReview.js';
import { ReplayEngine as E } from './replayerEngine.js';
import { handLabel, sessionKey, threeBetOpportunity } from './sessionStats.js';
import { ipKeys, oopKeys, riverBoard, spot as sampleSpot } from './playgroundExample.js';

const playing = seat => seat && seat.stack > 0 && !seat.sittingOut && !seat.sitOut && seat.dealtIn !== false;
const label = seat => typeof seat?.name === 'string' ? seat.name.trim() : '';
const positionStats = () => ({ hands: 0, acted: 0, vpip: 0, pfr: 0, threeBet: 0, chances: 0 });
const streetStats = () => ({ betOpp: 0, bet: 0, faced: 0, fold: 0, call: 0, raise: 0 });

export const sizeLabels = ['Under ⅓', '⅓ to ½', 'Over ½ to ¾', 'Over ¾ to pot', 'Overbet'];
// Table history keeps four decimals. Compare replays at the same precision.
function sizeBucket(fraction) {
  const size = Math.round(fraction * 10000);
  if (size < 3333) return 0;
  if (size <= 5000) return 1;
  if (size <= 7500) return 2;
  return size <= 10000 ? 3 : 4;
}

function newProfile(name) {
  return {
    name, ...positionStats(), positions: new Map(), streets: [null, streetStats(), streetStats(), streetStats()],
    sizes: sizeLabels.map(() => 0), sessions: new Set(), history: [], tables: new Map(), river: null,
  };
}

// Matching is deliberately conservative. When two seats share a display name
// in one deal, that name cannot identify either player throughout that import.
function ambiguousNames(rows) {
  const ambiguous = new Map();
  for (const { replay, createdAt } of rows) {
    if (!Array.isArray(replay?.setup?.seats)) continue;
    const seen = new Set();
    for (const seat of replay.setup.seats) {
      const name = label(seat);
      if (seen.has(name)) {
        const key = sessionKey({ session: replay.session, createdAt });
        if (!ambiguous.has(key)) ambiguous.set(key, new Set());
        ambiguous.get(key).add(name);
      }
      seen.add(name);
    }
  }
  return ambiguous;
}

// Read the pot *before* each wager and the two effective stacks at the start
// of the river. No opponent hole cards or showdown results enter the model.
function observations(replay) {
  const { setup, actions, hero } = replay;
  const state = E.initState(setup);
  const seats = setup.seats.map(() => ({
    vpip: false, pfr: false, chances: false, threeBet: false, preflop: 'No preflop action', streets: [null, {}, {}, {}],
  }));
  let opens = 0, river = null, bettor = null, potPlayers = 0;
  for (const action of actions) {
    const { seat, street = 0, type } = action;
    const hand = seats[seat];
    if (state.street !== street) {
      bettor = null;
      while (state.street < street) E.advanceStreet(state);
      potPlayers = E.activeCount(state);
      if (street === 3 && Number.isInteger(hero) && !state.folded[hero] && E.activeCount(state) === 2 && E.liveActorCount(state) === 2) {
        const other = state.folded.findIndex((out, i) => !out && i !== hero);
        const pot = state.pot / setup.bb;
        const stack = Math.min(state.stacks[hero], state.stacks[other]) / setup.bb;
        if (pot > 0 && pot <= 1e6 && stack > 0 && stack <= 1e6) {
          river = { other, pot, stack, villain: state.nextSeat === other ? 'OOP' : 'IP' };
        }
      }
    }
    if (street === 0) {
      const raised = type === 'raise' || type === 'bet';
      if (opens === 1 && !hand.pfr && !hand.chances && threeBetOpportunity(state, seat)) {
        hand.chances = true;
        hand.threeBet = raised;
      }
      if (raised || type === 'call') hand.vpip = true;
      if (raised) { hand.pfr = true; opens++; }
      hand.preflop = hand.pfr ? 'Raised' : hand.vpip ? 'Called' : type === 'check' ? 'Checked' : 'Folded';
    } else {
      const obs = hand.streets[street];
      obs.players = potPlayers;
      // Folding with nobody's bet to face passes up a bet too.
      if (state.toCall === 0 && (type === 'check' || type === 'bet' || type === 'fold')) {
        obs.open = type;
        if (type === 'bet' && state.pot > 0) obs.fraction = action.amount / state.pot;
      } else if (bettor != null && state.toCall > 0 && obs.open !== 'bet' && !obs.response) {
        // Check then call is both a chance to bet and a response to a bet.
        // A bettor facing a raise is a different decision.
        obs.response = type;
        obs.bettor = bettor;
      }
    }
    if (type === 'bet') bettor = seat;
    if (type === 'raise') bettor = null;
    E.applyAction(state, action);
  }
  return { seats, river };
}

function addHand(profile, hand) {
  const { position, players, sessionId, river } = hand;
  if (!profile.positions.has(position)) profile.positions.set(position, positionStats());
  if (!profile.tables.has(players)) profile.tables.set(players, positionStats());
  for (const totals of [profile, profile.positions.get(position), profile.tables.get(players)]) {
    totals.hands++;
    if (acted(hand)) totals.acted++;
    for (const key of ['vpip', 'pfr', 'chances', 'threeBet']) if (hand[key]) totals[key]++;
  }
  profile.sessions.add(sessionId);
  if (river && (!profile.river || river.playedAt > profile.river.playedAt)) profile.river = river;
  for (let i = 1; i <= 3; i++) {
    const obs = hand.streets[i], counts = profile.streets[i];
    addDecision(counts, obs.open, obs.response);
    if (obs.fraction != null) profile.sizes[sizeBucket(obs.fraction)]++;
  }
  profile.history.push(hand);
}

function addDecision(counts, open, response) {
  if (open) counts.betOpp++;
  if (open === 'bet') counts.bet++;
  if (response) {
    counts.faced++;
    counts[response]++;
  }
}

// Stable numeric encoding for the server. No hole cards, outcomes, action
// history, raw player IDs or names are needed to recompute a read.
const positions = ['BTN','SB','BB','UTG','UTG1','UTG2','LJ','HJ','CO','MP','MP+1','UTG+3'];
const actions = ['','check','bet','fold','call','raise'];
const pre = ['No preflop action','Folded','Checked','Called','Raised'];
// VPIP and PFR leave out walks and blinds that were already all-in.
const acted = hand => hand.preflop !== pre[0];
export function observationFor(row, sessionId) {
  const { replay } = row;
  const format = handFormat(replay);
  if (!format || !replay.refs || !replay.observationKey) return null;
  const indices = replay.setup.seats.flatMap((s,i) => playing(s) ? [i] : []);
  if (indices.some(i => !replay.refs[i]) || new Set(indices.map(i => replay.refs[i])).size !== indices.length) return null;
  // A player reset during this review stays blank. The others keep their counters.
  const hidden = new Set(replay.hiddenOpponents);
  if (indices.every(i => hidden.has(i))) return null;
  const { seats } = observations(replay);
  return {
    handKey: replay.observationKey, sessionId, playedAt: playedTime(row), format, unit: unitFor(replay),
    seats: indices.map(i => {
      if (hidden.has(i)) return { ref: null, stats: [] };
      const h = seats[i];
      const stats = [2, positions.indexOf(E.posLabel(replay.setup, i)) + 1, pre.indexOf(h.preflop),
        +h.vpip, +h.pfr, +h.chances, +h.threeBet];
      for (const street of h.streets.slice(1)) stats.push(
        actions.indexOf(street.open || ''), actions.indexOf(street.response || ''),
        Math.min(100000, Math.round((street.fraction || 0) * 10000)), indices.indexOf(street.bettor) + 1);
      // Version 2 records how many players still contested the pot when
      // each street started. This can differ from the starting table size.
      for (const street of h.streets.slice(1)) stats.push(street.players || 0);
      return { ref: replay.refs[i], stats };
    }),
  };
}

const encoded = stats => (stats.length === 19 && stats[0] === 1) || (stats.length === 22 && stats[0] === 2);

// The solver and trainer need only river totals. Avoid materializing every
// player's full street and hand histories for each table-size breakdown.
export function archivedRivers(directory, archive) {
  const profiles = new Map(), linked = byReference(directory), used = new Set();
  for (const hand of archive) {
    if (used.has(hand.handKey)) continue;
    used.add(hand.handKey);
    for (const { ref, stats } of hand.seats) {
      const person = linked.get(ref);
      if (!person || person.isSelf || !encoded(stats)) continue;
      if (!profiles.has(person.id)) profiles.set(person.id, { name:person.name, key:person.id, hands:0, ...streetStats() });
      const totals = profiles.get(person.id);
      totals.hands++;
      // Two pre-river streets follow the seven preflop fields.
      addDecision(totals, actions[stats[15]], actions[stats[16]]);
    }
  }
  return [...profiles.values()];
}

function unpack(stats, self, players) {
  if (!encoded(stats)) return null;
  const streets = [null];
  for (let i = 7; i < 19; i += 4) {
    const response = actions[stats[i+1]] || undefined;
    // Old multi-player observations do not establish a pot's size.
    const remaining = stats[18 + streets.length];
    streets.push({ open: actions[stats[i]] || undefined, response,
      players: remaining >= 2 && remaining <= players ? remaining : players === 2 && (stats[i] || response) ? 2 : null,
      fraction: stats[i+2] ? stats[i+2] / 10000 : undefined,
      against: response && stats[i+3] ? self.has(stats[i+3]-1) ? 'you' : 'others' : null });
  }
  return { position: positions[stats[1]-1] || 'Other', preflop: pre[stats[2]],
    vpip: !!stats[3], pfr: !!stats[4], chances: !!stats[5], threeBet: !!stats[6], streets };
}

// Replays saved before player IDs existed take them from the table history of
// the same deal. Both list the dealt seats clockwise, but after a dead button
// an older parser can start at another seat, so every nickname has to fit.
function historyRefs(replay, archived, linked) {
  const { seats } = replay.setup;
  const dealt = seats.flatMap((seat, i) => playing(seat) ? [i] : []);
  if (archived?.seats.length !== dealt.length) return null;
  for (const start of dealt.keys()) {
    const refs = [];
    dealt.forEach((i, n) => { refs[i] = archived.seats[(n + start) % dealt.length].ref; });
    const fits = dealt.every(i => {
      const known = linked.get(refs[i])?.refs.find(r => r.ref === refs[i]);
      return !known || known.aliases.includes(label(seats[i]));
    });
    if (fits) return refs;
  }
  return null;
}

export function opponentProfiles(rows, { directory = [], archive = [], wholeTable = false, free = false } = {}) {
  const profiles = new Map();
  const origin = new Map(archive.map(row => [row.handKey, row]));
  const ambiguous = ambiguousNames(rows);
  const linked = byReference(directory);
  const used = new Set();
  // An unlinked ID can still mark our seat in a past hand without identifying the player.
  const ownSeats = (row, hero) => new Set(row.seats.flatMap((seat, i) =>
    seat.self || linked.get(seat.ref)?.isSelf || (hero && seat.ref === hero) ? [i] : []));
  function get(ref, name) {
    const person = linked.get(ref);
    if (person?.isSelf || (free && person?.tracked === false)) return null;
    const key = person?.id || ref || name;
    if (!profiles.has(key)) profiles.set(key, { ...newProfile(person?.name || name), key, ref: person?.refs[0].ref || ref,
      aliases: person?.refs.flatMap(r => r.aliases) || [], tracked: !!person?.tracked });
    return profiles.get(key);
  }
  for (const row of rows) {
    const { replay, createdAt } = row;
    if (!replay?.setup?.seats) continue;
    const mine = Number.isInteger(replay.hero) && !replay.heroAbsent && playing(replay.setup.seats[replay.hero]);
    if (!mine && !wholeTable) continue;
    const pivot = mine ? replay.hero : replay.setup.seats.findIndex(playing);
    if (!screenHand(replay, pivot)) continue;
    if (replay.observationKey) {
      if (used.has(replay.observationKey)) continue;
      used.add(replay.observationKey);
    }
    const archived = origin.get(replay.observationKey);
    const refs = replay.refs || historyRefs(replay, archived, linked);
    const session = archived?.sessionId || sessionKey({ session: replay.session, createdAt });
    const { seats, river } = observations(replay);
    const players = dealtCount(replay);
    // An ID that you moved out of your own player belongs to someone else.
    const hero = refs?.[replay.hero];
    const moved = linked.get(hero)?.refs.find(r => r.ref === hero).other;
    const self = new Set(replay.setup.seats.flatMap((seat, i) => playing(seat) &&
      (linked.get(refs?.[i])?.isSelf || (mine && i === replay.hero && !moved)) ? [i] : []));
    const own = archived && ownSeats(archived, mine && !moved && hero);
    replay.setup.seats.forEach((seat, i) => {
      if (self.has(i) || !playing(seat) || seat.away) return;
      const name = label(seat), ref = refs?.[i];
      if (!replay.refs && ref === null) return; // Reset by the owner.
      // An explicit new import after Reset all may have recorded the same
      // deal again. Only fresh archive counters can re-enable a hidden seat.
      if (Array.isArray(replay.hiddenOpponents) && replay.hiddenOpponents.includes(i) &&
          !archived?.seats.some(s => ref && s.ref === ref && encoded(s.stats))) return;
      if (ref && archived?.seats.some(s => !s.ref) && !archived.seats.some(s => s.ref === ref)) return;
      if (!ref && (!name || /^(?:unknown|anonymous)$/i.test(name) || ambiguous.get(session)?.has(name))) return;
      const profile = get(ref, name);
      if (!profile) return;
      // Importing again corrects the table history, but not every stored replay.
      const stats = archived?.seats.find(s => ref && s.ref === ref)?.stats || [];
      const counted = stats[0] === 2 && unpack(stats, own, archived.seats.length);
      const h = counted || seats[i];
      h.shared = self.size > 0;
      if (!counted) for (const s of h.streets.slice(1)) {
        if (s.response && s.bettor != null) s.against = self.has(s.bettor) ? 'you' : 'others';
      }
      const playedAt = playedTime(row) || archived?.playedAt, title = handLabel(row.name);
      addHand(profile, { ...h, id: row.id, name: title, createdAt, playedAt, players, session: replay.session,
        position: h.position || E.posLabel(replay.setup, i), sessionId: session, river: river?.other === i ? {
          ...river, board: replay.board, chipsPerBb: replay.setup.bb, createdAt, playedAt, name: title,
        } : null });
    });
  }
  for (const row of archive) {
    if (used.has(row.handKey)) continue;
    used.add(row.handKey);
    const self = ownSeats(row);
    for (const { ref, stats } of row.seats) {
      const hand = unpack(stats, self, row.seats.length);
      if (!hand || !linked.has(ref)) continue;
      const profile = get(ref);
      if (!profile) continue;
      hand.archived = true;
      hand.shared = self.size > 0;
      addHand(profile, { ...hand, id: row.handKey, name: 'Table observation', playedAt: row.playedAt,
        players: row.seats.length, sessionId: row.sessionId });
    }
  }
  const result = [...profiles.values()].sort((a,b) => b.hands - a.hands || a.name.localeCompare(b.name));
  return free ? result.sort((a,b) => Number(b.tracked) - Number(a.tracked)).slice(0,3) : result;
}

// Reports keep no opponents. A hand without a replay or table history is in no profile.
// Rows without an insight count for money only and never belong there.
export const missingOpponents = rows => rows?.filter(r => !r.replay && !r.observationKey && r.insight !== null).length || 0;

// Rebuild every denominator from the selected hands. In particular, a
// filtered model must never inherit the board of a different river spot.
export function scopeProfile(profile, { position, players, recent, pot } = {}) {
  if (!position && !players && !recent && !pot) return profile;
  const scoped = { ...newProfile(profile.name), key: profile.key };
  let sample = profile.history;
  if (players) sample = sample.filter(h => h.players === Number(players));
  if (position) sample = sample.filter(h => h.position === position);
  if (recent) sample = sample.filter(h => h.playedAt).sort((a,b) => b.playedAt.localeCompare(a.playedAt)).slice(0,Number(recent));
  if (pot) sample = sample.filter(h => {
    const river = h.streets[3];
    return (river.open || river.response) && (pot === 'heads-up' ? river.players === 2 : river.players > 2);
  });
  for (const hand of sample) addHand(scoped, hand);
  scoped.scope = { ...profile.scope, ...(position && { position }), ...(recent && { recent }), ...(pot && { pot }) };
  return scoped;
}

export function readContext(profile, direct = false) {
  const { position, recent, pot } = profile.scope || {};
  const tables = [...profile.tables.keys()].sort((a,b) => a-b);
  const format = tables.length === 1 ? (tables[0] === 2 ? 'Heads-up game' : tables[0] + '-handed')
    : tables.length > 1 ? 'Mixed table sizes' : '';
  return [format, position, recent && 'Last ' + recent + ' dated hands',
    pot && (pot === 'heads-up' ? 'Heads-up rivers' : 'Multiway rivers'), direct && 'Against your bets'].filter(Boolean).join(' · ');
}

export const readConfidence = n => n < 12 ? 'Low' : n < 50 ? 'Moderate' : 'Higher';

export function profileTrends(profile) {
  const sample = profile.history.filter(h => h.playedAt).sort((a,b) => a.playedAt.localeCompare(b.playedAt));
  const midpoint = Math.floor(sample.length/2);
  const periods = midpoint ? [sample.slice(0,midpoint),sample.slice(midpoint)].map(rows => ({
    first: rows[0].playedAt, last: rows.at(-1).playedAt, hands: rows.length,
    acted: rows.filter(acted).length, vpip: rows.filter(r => r.vpip).length, pfr: rows.filter(r => r.pfr).length,
  })) : [];
  const versus = ['you','others'].map(target => {
    const responses = profile.history.flatMap(h => h.streets.slice(1).filter(s => s.against === target));
    return { target, faced: responses.length, folds: responses.filter(s => s.response === 'fold').length,
      calls: responses.filter(s => s.response === 'call').length, raises: responses.filter(s => s.response === 'raise').length };
  });
  return { periods, versus };
}

export function profileDraft(profile, againstYou = false) {
  const { name, hands, streets } = profile;
  let river = profile.river;
  let counts = streets[3];
  if (againstYou) {
    // Only observed responses to our own opening bets are attributable.
    // Leave the opening-bet model at equilibrium for this narrower sample.
    counts = streetStats();
    river = null;
    for (const hand of profile.history) {
      const s = hand.streets[3];
      if (s.against !== 'you' || !s.response) continue;
      counts.faced++;
      counts[s.response]++;
      if (hand.river && (!river || hand.playedAt > river.playedAt)) river = hand.river;
    }
  }
  if (!counts.betOpp && !counts.faced) return null;
  const spot = river ? {
    pot: river.pot, stack: river.stack, chipsPerBb: river.chipsPerBb, allIn: true,
    betSizes: sampleSpot.betSizes.filter(b => {
      const size = Math.round(river.pot * b.pct / 100 * river.chipsPerBb) / river.chipsPerBb;
      return size >= 1 && size < river.stack;
    }),
  } : sampleSpot;
  return {
    board: river?.board ?? riverBoard, spot,
    oopSide: { kind: 'range', keys: oopKeys }, ipSide: { kind: 'range', keys: ipKeys },
    exploit: {
      mode: 'exploit', villain: river?.villain ?? 'IP',
      source: { kind: 'opponent', profile: true, name, context: readContext(profile, againstYou),
        example: river?.name, obs: { name, hands, ...counts } },
      custom: { bet: 50, fold: 50, raise: 8 },
    },
  };
}

// Limps and cold calls. A big blind calling a raise is defending, and
// heads-up there is nobody to isolate from.
const isPassive = hand => hand.vpip && !hand.pfr && hand.position !== 'BB' && hand.players > 2;

// Study prompts use opportunity counts rather than total hands. These cutoffs
// only choose examples to investigate, never a baseline for optimal play.
export function studyIdea(profile, direct = null) {
  const { faced, fold, call, bet, betOpp } = direct || profile.streets[3];
  if (faced >= 12 && fold / faced >= .6) {
    return { filter: 'response', text: `Folded to ${fold} of ${faced} river bets. Compare small and large bluffs against this fold rate in the solver.` };
  }
  if (faced >= 12 && call / faced >= .65) {
    return { filter: 'response', text: `Called ${call} of ${faced} river bets. Test thinner value bets and check which weaker hands could call.` };
  }
  if (betOpp >= 12 && bet / betOpp >= .7) {
    return { filter: 'open', text: `Bet ${bet} of ${betOpp} unopened rivers. Review bluff catchers against several possible betting ranges.` };
  }
  if (betOpp >= 12 && bet / betOpp <= .3) {
    return { filter: 'open', text: `Did not bet on ${betOpp - bet} of ${betOpp} unopened rivers. Compare leading for value with checking to induce a bet.` };
  }
  const calls = profile.history.filter(isPassive).length;
  if (!direct && !profile.scope?.pot && profile.hands >= 30 && calls >= .2 * profile.hands) {
    return { filter: 'passive', text: `Limped or cold-called in ${calls} of ${profile.hands} hands. Review opportunities to isolate in position.` };
  }
  return {
    filter: 'all',
    text: Math.max(faced, betOpp) < 12
      ? 'Few river observations. Study the individual hands before changing your strategy.'
      : 'No pronounced river tendency in this sample. Compare the observed model with GTO before making adjustments.',
  };
}

export function matchingHand(hand, filter) {
  const river = hand.streets[3];
  if (filter === 'response') return !!river.response;
  if (filter === 'open') return !!river.open;
  if (filter === 'passive') return isPassive(hand);
  if (filter.startsWith('size-')) return hand.streets.some(s => s?.fraction != null && 'size-' + sizeBucket(s.fraction) === filter);
  if (filter.startsWith('street-')) return hand.streets.some((s, i) => (s?.open || s?.response) && 'street-' + i === filter);
  if (filter.startsWith('pos-')) return 'pos-' + hand.position === filter;
  return true;
}
