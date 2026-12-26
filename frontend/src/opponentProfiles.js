import { playedTime } from './historyDates.js';
import { handFormat } from './handFormat.js';
import { unitFor } from './reviewSession.js';
import { byReference } from './playerDirectory.js';
import { screenHand } from './handReview.js';
import { ReplayEngine as E } from './replayerEngine.js';
import { handLabel, sessionKey } from './sessionStats.js';
import { ipKeys, oopKeys, riverBoard, spot as sampleSpot } from './playgroundExample.js';

const playing = seat => seat && seat.stack > 0 && !seat.sittingOut && !seat.sitOut && seat.dealtIn !== false;
const label = seat => typeof seat?.name === 'string' ? seat.name.trim() : '';
const positionStats = () => ({ hands: 0, vpip: 0, pfr: 0, threeBet: 0, chances: 0 });
const streetStats = () => ({ betOpp: 0, bet: 0, faced: 0, fold: 0, call: 0, raise: 0 });

export const sizeLabels = ['Under ⅓', '⅓ to ½', 'Over ½ to ¾', 'Over ¾ to pot', 'Overbet'];
function sizeBucket(fraction) {
  if (fraction < 1 / 3) return 0;
  if (fraction <= .5) return 1;
  if (fraction <= .75) return 2;
  return fraction <= 1 ? 3 : 4;
}

function newProfile(name) {
  return {
    name, ...positionStats(), positions: new Map(), streets: [null, streetStats(), streetStats(), streetStats()],
    sizes: sizeLabels.map(() => 0), sessions: new Set(), history: [], river: null,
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
  let opens = 0, river = null, bettor = null;
  for (const action of actions) {
    const { seat, street = 0, type } = action;
    const hand = seats[seat];
    if (state.street !== street) {
      bettor = null;
      while (state.street < street) E.advanceStreet(state);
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
      const canRaise = state.streetContrib[seat] + state.stacks[seat] > state.toCall &&
        state.stacks.some((stack, i) => i !== seat && !state.folded[i] && stack + state.streetContrib[i] > state.toCall);
      if (opens === 1 && !hand.pfr && canRaise && !hand.chances) {
        hand.chances = true;
        hand.threeBet = raised;
      }
      if (raised || type === 'call') hand.vpip = true;
      if (raised) { hand.pfr = true; opens++; }
      hand.preflop = hand.pfr ? 'Raised' : hand.vpip ? 'Called' : type === 'check' ? 'Checked' : 'Folded';
    } else {
      const obs = hand.streets[street];
      if (state.toCall === 0 && (type === 'check' || type === 'bet')) {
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

function addHand(profile, row, hand, position, session) {
  if (!profile.positions.has(position)) profile.positions.set(position, positionStats());
  for (const totals of [profile, profile.positions.get(position)]) {
    totals.hands++;
    for (const key of ['vpip', 'pfr', 'chances', 'threeBet']) if (hand[key]) totals[key]++;
  }
  profile.sessions.add(session);
  for (let i = 1; i <= 3; i++) {
    const obs = hand.streets[i], counts = profile.streets[i];
    if (obs.open) counts.betOpp++;
    if (obs.open === 'bet') counts.bet++;
    if (obs.response) {
      counts.faced++;
      counts[obs.response]++;
    }
    if (obs.fraction != null) profile.sizes[sizeBucket(obs.fraction)]++;
  }
  profile.history.push({
    id: row.id, name: handLabel(row.name), createdAt: row.createdAt, playedAt: playedTime(row),
    session: row.replay?.session, position, ...hand,
  });
}

// Stable numeric encoding for the server. No hole cards, outcomes, action
// history, raw player IDs or names are needed to recompute a read.
const positions = ['BTN','SB','BB','UTG','UTG1','UTG2','LJ','HJ','CO','MP','MP+1','UTG+3'];
const actions = ['','check','bet','fold','call','raise'];
const pre = ['No preflop action','Folded','Checked','Called','Raised'];
export function observationFor(row, sessionId) {
  const { replay } = row;
  const format = handFormat(replay);
  if (!format || !replay.refs || !replay.observationKey) return null;
  const indices = replay.setup.seats.flatMap((s,i) => playing(s) ? [i] : []);
  if (indices.some(i => !replay.refs[i]) || new Set(indices.map(i => replay.refs[i])).size !== indices.length) return null;
  const { seats } = observations(replay);
  return {
    handKey: replay.observationKey, sessionId, playedAt: playedTime(row), format, unit: unitFor(replay),
    seats: indices.map(i => {
      const h = seats[i];
      const stats = [1, positions.indexOf(E.posLabel(replay.setup, i)) + 1, pre.indexOf(h.preflop),
        +h.vpip, +h.pfr, +h.chances, +h.threeBet];
      for (const street of h.streets.slice(1)) stats.push(
        actions.indexOf(street.open || ''), actions.indexOf(street.response || ''),
        Math.min(100000, Math.round((street.fraction || 0) * 10000)), indices.indexOf(street.bettor) + 1);
      return { ref: replay.refs[i], stats };
    }),
  };
}

function unpack(stats, self) {
  if (stats.length !== 19 || stats[0] !== 1) return null;
  const streets = [null];
  for (let i = 7; i < 19; i += 4) {
    const response = actions[stats[i+1]] || undefined;
    streets.push({ open: actions[stats[i]] || undefined, response,
      fraction: stats[i+2] ? stats[i+2] / 10000 : undefined,
      against: response && stats[i+3] ? self.has(stats[i+3]-1) ? 'you' : 'others' : null });
  }
  return { position: positions[stats[1]-1] || 'Other', preflop: pre[stats[2]],
    vpip: !!stats[3], pfr: !!stats[4], chances: !!stats[5], threeBet: !!stats[6], streets };
}

export function opponentProfiles(rows, { directory = [], archive = [], wholeTable = false, free = false } = {}) {
  const profiles = new Map();
  const origin = new Map(archive.map(row => [row.handKey, row.sessionId]));
  const ambiguous = ambiguousNames(rows);
  const linked = byReference(directory);
  const used = new Set();
  function get(ref, name) {
    const person = linked.get(ref);
    if (person?.isSelf || (free && person?.tracked === false)) return null;
    const key = person?.id || ref || name;
    if (!profiles.has(key)) profiles.set(key, { ...newProfile(person?.name || name), key,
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
    const session = origin.get(replay.observationKey) || sessionKey({ session: replay.session, createdAt });
    const { seats, river } = observations(replay);
    replay.setup.seats.forEach((seat, i) => {
      if ((mine && i === replay.hero) || !playing(seat)) return;
      const name = label(seat), ref = replay.refs?.[i];
      if (!ref && (!name || /^(?:unknown|anonymous)$/i.test(name) || ambiguous.get(session)?.has(name))) return;
      const profile = get(ref, name);
      if (!profile) return;
      const h = seats[i];
      h.shared = mine;
      for (const s of h.streets.slice(1)) {
        if (s.response && s.bettor != null) s.against = (mine && replay.hero === s.bettor) ||
          linked.get(replay.refs?.[s.bettor])?.isSelf ? 'you' : 'others';
      }
      addHand(profile, row, h, E.posLabel(replay.setup, i), session);
      if (river?.other === i && (!profile.river || playedTime(row) > profile.river.playedAt)) {
        profile.river = {
          ...river, board: replay.board, chipsPerBb: replay.setup.bb, createdAt, playedAt: playedTime(row), name: handLabel(row.name),
        };
      }
    });
  }
  for (const row of archive) {
    if (used.has(row.handKey)) continue;
    used.add(row.handKey);
    const self = new Set(row.seats.flatMap(({ ref }, i) => linked.get(ref)?.isSelf ? [i] : []));
    for (const { ref, stats } of row.seats) {
      const hand = unpack(stats, self);
      if (!hand || !linked.has(ref)) continue;
      const profile = get(ref);
      if (!profile) continue;
      hand.archived = true;
      hand.shared = self.size > 0;
      addHand(profile, { id: row.handKey, name: 'Table observation', playedAt: row.playedAt }, hand, hand.position, row.sessionId);
    }
  }
  const result = [...profiles.values()].sort((a,b) => b.hands - a.hands || a.name.localeCompare(b.name));
  return free ? result.sort((a,b) => Number(b.tracked) - Number(a.tracked)).slice(0,3) : result;
}

export function profileTrends(profile) {
  const sample = profile.history.filter(h => h.playedAt).sort((a,b) => a.playedAt.localeCompare(b.playedAt));
  const midpoint = Math.floor(sample.length/2);
  const periods = midpoint ? [sample.slice(0,midpoint),sample.slice(midpoint)].map(rows => ({
    first: rows[0].playedAt, last: rows.at(-1).playedAt, hands: rows.length,
    vpip: rows.filter(r => r.vpip).length, pfr: rows.filter(r => r.pfr).length,
  })) : [];
  const versus = ['you','others'].map(target => {
    const responses = profile.history.flatMap(h => h.streets.slice(1).filter(s => s.against === target));
    return { target, faced: responses.length, folds: responses.filter(s => s.response === 'fold').length,
      calls: responses.filter(s => s.response === 'call').length, raises: responses.filter(s => s.response === 'raise').length };
  });
  return { periods, versus };
}

export function profileDraft(profile, againstYou = false) {
  const { river, name, hands, streets } = profile;
  let counts = streets[3];
  if (againstYou) {
    // Only observed responses to our own opening bets are attributable.
    // Leave the opening-bet model at equilibrium for this narrower sample.
    counts = streetStats();
    for (const hand of profile.history) {
      const s = hand.streets[3];
      if (s.against !== 'you' || !s.response) continue;
      counts.faced++;
      counts[s.response]++;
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
      source: { kind: 'opponent', profile: true, name, obs: { name, hands, ...counts } },
      custom: { bet: 50, fold: 50, raise: 8 },
    },
  };
}

// Study prompts use opportunity counts rather than total hands. These cutoffs
// only choose examples to investigate, never a baseline for optimal play.
export function studyIdea(profile) {
  const { faced, fold, call, bet, betOpp } = profile.streets[3];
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
    return { filter: 'open', text: `Checked ${betOpp - bet} of ${betOpp} unopened rivers. Compare leading for value with checking to induce a bet.` };
  }
  if (profile.hands >= 30 && profile.vpip - profile.pfr >= .2 * profile.hands) {
    return { filter: 'passive', text: `Called without raising preflop in ${profile.vpip - profile.pfr} of ${profile.hands} hands. Review opportunities to isolate in position.` };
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
  if (filter === 'passive') return hand.vpip && !hand.pfr;
  if (filter.startsWith('size-')) return hand.streets.some(s => s?.fraction != null && 'size-' + sizeBucket(s.fraction) === filter);
  if (filter.startsWith('street-')) return hand.streets.some((s, i) => (s?.open || s?.response) && 'street-' + i === filter);
  if (filter.startsWith('pos-')) return 'pos-' + hand.position === filter;
  return true;
}
