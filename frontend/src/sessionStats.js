// hero stats from imported replays. per-hand records are stored on the replay
// (replay.stats) so the stats page only ever aggregates small objects.
import { ReplayEngine } from './replayerEngine.js';
import { CURRENCIES, cutName, dealtIn, dealtCount, formatForCount } from './handFormat.js';
import { playedTime } from './historyDates.js';

export const STATS_VERSION = 3;

// pseudo-observations an opponent's rate is shrunk toward the GTO rate with
export const PRIOR_WEIGHT = 20;

// per opponent, per hand: [hands, bet opportunities, bets, bets faced, folds, calls, raises]
export const OPP = { hands: 0, betOpp: 1, bet: 2, faced: 3, fold: 4, call: 5, raise: 6 };

// the one seat holding cards; showdown reveals make it ambiguous, so null then
export function inferHeroSeat(replay) {
  const seats = (replay && replay.setup && replay.setup.seats) || [];
  const withCards = seats.map((s, i) => (dealtIn(s) && s.cards?.length === 2 ? i : -1)).filter(i => i >= 0);
  return withCards.length === 1 ? withCards[0] : null;
}

// across many hands the log owner is the name that holds cards most often
export function inferHeroName(replays) {
  const counts = new Map();
  for (const r of replays) {
    if (r?.heroAbsent || (r?.roster && r.hero == null)) continue;
    const seats = (r && r.setup && r.setup.seats) || [];
    for (const s of seats) {
      if (dealtIn(s) && s.cards?.length === 2 && s.name) counts.set(s.name, (counts.get(s.name) || 0) + 1);
    }
  }
  let best = null, n = 0;
  for (const [name, c] of counts) if (c > n) { best = name; n = c; }
  return best;
}

export function heroSeatByName(replay, name) {
  const seats = (replay && replay.setup && replay.setup.seats) || [];
  const matches = seats.flatMap((s, i) => dealtIn(s) && s.name === name && s.cards?.length === 2 ? [i] : []);
  return matches.length === 1 ? matches[0] : null;
}

// what every other seat did with its first river decision: bet when it could,
// and fold / call / raise when it faced a bet. later raises are not counted.
export function riverActions(replay, hero) {
  const out = Object.create(null);
  if (!replay) return out;
  const seats = (replay.setup && replay.setup.seats) || [];
  // This compact legacy breakdown only has display names. If two active
  // players share one, let the ID-based profile view handle attribution.
  const names = seats.map(s => dealtIn(s) && !s.away && typeof s.name === 'string' ? cutName(s.name.trim(), 40) : '');
  const rec = (i) => {
    const name = names[i];
    if (i === hero || !name || names.indexOf(name) !== names.lastIndexOf(name) ||
      (Array.isArray(replay.hiddenOpponents) && replay.hiddenOpponents.includes(i))) return null;
    return out[name] || (out[name] = [1, 0, 0, 0, 0, 0, 0]);
  };
  seats.forEach((_, i) => rec(i));
  let live = false;
  const aggressors = new Set(), faced = new Set();
  for (const a of (Array.isArray(replay.actions) ? replay.actions : [])) {
    if ((a.street || 0) !== 3) continue;
    const r = rec(a.seat);
    if (!live) {
      if (r) { r[OPP.betOpp]++; if (a.type === 'bet') r[OPP.bet]++; }
    } else if (r && !aggressors.has(a.seat) && !faced.has(a.seat)) {
      faced.add(a.seat);
      r[OPP.faced]++;
      if (a.type === 'fold') r[OPP.fold]++;
      else if (a.type === 'call') r[OPP.call]++;
      else if (a.type === 'raise') r[OPP.raise]++;
    }
    if (a.type === 'raise') break; // Any remaining players now face a raise.
    if (a.type === 'bet') { live = true; aggressors.add(a.seat); }
  }
  return out;
}

// items: [{ stats }]; one row per opponent name, most hands first
export function aggregateOpponents(items) {
  const by = new Map();
  for (const it of items) {
    const opp = it && it.stats && it.stats.opp;
    if (!opp || typeof opp !== 'object') continue;
    for (const name of Object.keys(opp)) {
      const row = opp[name];
      if (!Array.isArray(row)) continue;
      let acc = by.get(name);
      if (!acc) { acc = { name, hands: 0, betOpp: 0, bet: 0, faced: 0, fold: 0, call: 0, raise: 0 }; by.set(name, acc); }
      for (const k of Object.keys(OPP)) acc[k] += Number(row[OPP[k]]) || 0;
    }
  }
  return [...by.values()].sort((a, b) => b.hands - a.hands || a.name.localeCompare(b.name));
}

// the solver's villain model: observed counts per river stat, null where there is no data
export function opponentModel(o) {
  if (!o) return null;
  return {
    bet: o.betOpp > 0 ? { hits: o.bet, opps: o.betOpp } : null,
    fold: o.faced > 0 ? { hits: o.fold, opps: o.faced } : null,
    raise: o.faced > 0 ? { hits: o.raise, opps: o.faced } : null,
  };
}

// Preflop frames have no board-deal offsets. Both players need room to put in
// more chips or a raise would be impossible (e.g. a heads-up shove).
export function threeBetOpportunity(state, hero) {
  if (!state || state.raiseLocked === hero || state.acted?.[hero]) return false;
  return state.stacks[hero] + state.streetContrib[hero] > state.toCall &&
    state.stacks.some((stack, i) => i !== hero && !state.folded[i] && stack + state.streetContrib[i] > state.toCall);
}

// one hand from the hero's seat; null when there's no hero or the hand can't be replayed
export function analyzeHand(replay, heroSeat) {
  if (!replay || !replay.setup || !Array.isArray(replay.setup.seats)) return null;
  // A revealed opponent is never the owner when the log records their absence.
  if (replay.heroAbsent || (replay.roster && replay.hero == null)) return null;
  const setup = replay.setup;
  const hero = heroSeat != null ? heroSeat : (replay.hero != null ? replay.hero : inferHeroSeat(replay));
  if (hero == null || hero < 0 || hero >= setup.seats.length) return null;
  const players = dealtCount(replay);
  if (!dealtIn(setup.seats[hero]) || players < 2) return null;
  const actions = Array.isArray(replay.actions) ? replay.actions : [];
  const board = Array.isArray(replay.board) ? replay.board : [];
  let frames;
  try { frames = ReplayEngine.buildReplay(setup, actions, board); } catch { return null; }
  if (!frames || !frames.length) return null;
  const last = frames[frames.length - 1];

  let vpip = false, pfr = false, tbOpp = false, tb = false, agg = 0, calls = 0;
  let raisesBefore = 0;
  let foldStreet = null;
  for (const [index, a] of actions.entries()) {
    const street = a.street || 0;
    if (a.seat === hero) {
      if (a.type === 'fold') foldStreet = street;
      if (street === 0) {
        if (a.type === 'call' || a.type === 'bet' || a.type === 'raise') vpip = true;
        const raised = a.type === 'raise' || a.type === 'bet';
        // The first raise can be a shove. A side pot must still be possible
        // to count this as a 3-bet opportunity. Preflop has no deal frames.
        if (raisesBefore === 1 && !pfr && !tbOpp && !setup.seats[hero].away) {
          if (threeBetOpportunity(frames[index], hero)) { tbOpp = true; tb = raised; }
        }
        if (raised) pfr = true;
      }
      if (a.type === 'bet' || a.type === 'raise') agg++;
      else if (a.type === 'call') calls++;
    }
    if (street === 0 && (a.type === 'raise' || a.type === 'bet')) raisesBefore++;
  }

  const live = last.folded.filter(f => !f).length;
  const flop = board.length >= 3 && (foldStreet == null || foldStreet >= 1);
  const sd = board.length >= 5 && live >= 2 && !last.folded[hero];
  const won = (replay.won && Number(replay.won[hero])) || 0;
  const net = won + (replay.bounty?.[hero] || 0) + (Number(replay.cashOut?.[hero]) || 0) - (last.committed[hero] || 0);

  return {
    v: STATS_VERSION,
    hero,
    pos: setup.posts || players !== setup.seats.length ? ReplayEngine.posLabel(setup, hero) : setup.seats[hero].pos || null,
    players,
    format: formatForCount(players),
    bb: Number(setup.bb) || 0,
    cents: !!setup.cents,
    ...(setup.currency ? { currency: setup.currency } : {}),
    vpip, pfr, tbOpp, tb, flop, sd,
    wsd: sd && won > 0,
    agg, calls,
    net,
    pot: last.pot || 0,
    opp: riverActions(replay, hero),
  };
}

const pct = (n, d) => (d > 0 ? (100 * n) / d : null);
const bb100 = (netBb, hands) => (hands > 0 ? (netBb / hands) * 100 : null);

// Bomb pots and other games are saved without an insight. Their result
// counts, their play doesn't.
export const moneyOnly = row => row.insight === null;
export const moneyNote = n => n.toLocaleString('en-US') + (n === 1 ? ' hand counts' : ' hands count') +
  ' toward the net result only. Bomb pots, All-In or Fold, Omaha, other games and hands dealt while you were away are left out of the playing stats.';

// Everyone folded to this player's blind. Trackers leave these hands out of
// VPIP and PFR. A row without the flop flag stays in.
export const isWalk = s => !s.vpip && s.flop === false && !s.unsettled &&
  (s.net > 0 || (s.net === 0 && s.pos === 'BB'));

function bucket() {
  return { hands: 0, extra: 0, acted: 0, bbHands: 0, net: 0, netBb: 0, vpip: 0, pfr: 0, tbOpp: 0, tb: 0, flop: 0, sd: 0, wsd: 0, agg: 0, calls: 0 };
}
function add(b, s, extra) {
  if (s.unsettled) b.unsettled = true;
  b.net += s.net;
  if (extra) { b.extra++; return; }
  b.hands++;
  if (!isWalk(s)) b.acted++;
  if (!s.unsettled && s.bb > 0) { b.netBb += s.net / s.bb; b.bbHands++; }
  if (s.vpip) b.vpip++;
  if (s.pfr) b.pfr++;
  if (s.tbOpp) b.tbOpp++;
  if (s.tb) b.tb++;
  if (s.flop) b.flop++;
  if (s.sd) b.sd++;
  if (s.wsd) b.wsd++;
  b.agg += s.agg;
  b.calls += s.calls;
}
function finish(b) {
  return {
    hands: b.hands,
    extra: b.extra,
    played: b.hands + b.extra,
    net: b.unsettled ? null : b.net,
    bb100: b.unsettled ? null : bb100(b.netBb, b.bbHands),
    vpip: pct(b.vpip, b.acted),
    pfr: pct(b.pfr, b.acted),
    threeBet: pct(b.tb, b.tbOpp),
    wtsd: pct(b.sd, b.flop),
    wsd: b.unsettled ? null : pct(b.wsd, b.sd),
    af: b.calls > 0 ? b.agg / b.calls : (b.agg > 0 ? Infinity : null),
    // raw counts so the page can say "3 of 12 opportunities"
    counts: { acted: b.acted, vpip: b.vpip, pfr: b.pfr, tb: b.tb, tbOpp: b.tbOpp, flop: b.flop, sd: b.sd, wsd: b.wsd, agg: b.agg, calls: b.calls, bbHands: b.bbHands },
  };
}

// Old imports have no session. Group them by upload day, like sessionKey in backend/src/lib/sessionSql.ts.
export function sessionKey(item) {
  return item.session?.id || 'day:' + String(item.createdAt || '').slice(0, 10);
}

// drop PokerNow's generated export names; keep anything a person would have typed
export function cleanSessionLabel(label) {
  if (!label) return null;
  const name = String(label)
    .replace(/\.(json|csv|txt)$/i, '')
    .replace(/^poker[_ -]?now[_ -]?(log|hand[_ -]?history)?[_ -]*/i, '')
    .trim();
  const s = name.replace(/[_-]+/g, ' ').trim();
  // A game ID has about 25 characters, with digits among them.
  if (!s || /^(?:hands game )?pgl/i.test(s) || /^(?=.*\d)[A-Za-z0-9]{20,}$/.test(s)) return null;
  // PokerStars file names have spaces, and stakes such as $0.05-$0.10
  return name.includes(' ') ? name : s;
}

const DATE = { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' };
const DATE_TIME = { ...DATE, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' };
// Older releases stored the suggested name without its time zone.
export const withZone = name => /^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d\d\s[AP]M$/.test(name) ? name + ' UTC' : name;
export function sessionName(session, fallbackAt) {
  if (session?.complete != null && !session.legacy && session.label) return withZone(session.label);
  const label = cleanSessionLabel(session && session.label);
  if (label) return withZone(label);
  const d = new Date((session && session.at) || fallbackAt || NaN);
  return Number.isNaN(d.getTime()) ? 'Session' : d.toLocaleString('en-US', DATE_TIME);
}

// A session without a typed name is named by its start. Lists need not repeat that day.
export const dateInName = (name, at) => !!at && name.includes(new Date(at).toLocaleDateString('en-US', DATE));

// "PokerNow #12" was the import default; anything else is the user's own name
export function handLabel(name) {
  const m = /^PokerNow #(\d+)$/i.exec(name || '');
  if (m) return `Hand #${m[1]}`;
  return name || 'Hand';
}

// Older cash histories did not record a symbol and were displayed as dollars.
// Separate units before ranking results, computing rates or drawing a chart.
function unitOf(stats) {
  if (!stats.cents) return 'chips';
  return CURRENCIES.includes(stats.currency) ? stats.currency : '$';
}
export function resultUnits(items) {
  const units = new Set();
  for (const { stats } of items) if (stats) units.add(unitOf(stats));
  return ['$', ...CURRENCIES, 'chips'].filter(unit => units.has(unit));
}

// running total in hand order, for the chart
export function cumulativeNet(items, unit = resultUnits(items)[0]) {
  const rows = items
    .filter(it => it.stats && !it.stats.unsettled && unitOf(it.stats) === unit)
    .map(it => ({ ...it, playedAt: playedTime(it), number: Number(/#(\d+)$/.exec(it.name)?.[1]) || 0 }))
    // hands of one report share the import time, so their numbers settle a tie
    .sort((a, b) => Number(!a.playedAt) - Number(!b.playedAt) ||
      String(a.playedAt || '').localeCompare(String(b.playedAt || '')) ||
      String(a.createdAt || '').localeCompare(String(b.createdAt || '')) ||
      a.number - b.number || String(a.id).localeCompare(String(b.id)));
  let run = 0;
  return rows.map((it, i) => {
    run += it.stats.net;
    return { i: i + 1, id: it.id, name: it.name, net: it.stats.net, cum: run, createdAt: it.createdAt || null, playedAt: it.playedAt, session: it.session || null };
  });
}

const POS_ORDER = ['UTG', 'UTG1', 'UTG2', 'UTG+3', 'MP', 'MP1', 'LJ', 'HJ', 'CO', 'BTN', 'SB', 'BB'];

// items: [{ id, name, createdAt, session, stats }]; rows without stats are skipped
export function aggregate(items, unit = resultUnits(items)[0]) {
  const all = bucket();
  const byPos = new Map();
  const bySession = new Map();
  const scored = [];
  for (const it of items) {
    const s = it.stats;
    if (!s || unitOf(s) !== unit) continue;
    const extra = moneyOnly(it);
    add(all, s, extra);
    const pos = extra ? null : s.pos || '?';
    if (pos && !byPos.has(pos)) byPos.set(pos, bucket());
    if (pos) add(byPos.get(pos), s);
    const key = sessionKey(it);
    const playedAt = playedTime(it);
    if (!bySession.has(key)) {
      bySession.set(key, { key, label: it.session?.label || null, ...(it.insight !== undefined && { complete: true }), at: playedAt, added: it.createdAt, b: bucket() });
    }
    const group = bySession.get(key);
    if (playedAt && (!group.at || playedAt < group.at)) group.at = playedAt;
    add(group.b, s, extra);
    scored.push({ ...(it.archived && { archived: true }), id: it.id, name: it.name || null, net: s.net, pot: s.pot, pos, bb: s.bb, playedAt, createdAt: it.createdAt || null, session: it.session || null });
  }
  const won = scored.filter(h => h.net > 0).sort((a, b) => b.net - a.net).slice(0, 5);
  const lost = scored.filter(h => h.net < 0).sort((a, b) => a.net - b.net).slice(0, 5);
  const positions = [...byPos.entries()]
    .map(([pos, b]) => ({ pos, ...finish(b) }))
    .sort((a, b) => (POS_ORDER.indexOf(a.pos) === -1 ? 99 : POS_ORDER.indexOf(a.pos)) - (POS_ORDER.indexOf(b.pos) === -1 ? 99 : POS_ORDER.indexOf(b.pos)));
  const sessions = [...bySession.values()]
    .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')) ||
      String(b.added || '').localeCompare(String(a.added || '')))
    .map(sx => ({ key: sx.key, label: sx.label, ...(sx.complete && { complete: true }), at: sx.at, ...finish(sx.b) }));
  return { unit, cents: !!unit && unit !== 'chips', ...finish(all), positions, sessions, biggest: { won, lost } };
}

// "Sat Sep 6 · cash.json" style label for an import batch
export function sessionLabel(fileName) {
  const base = String(fileName || '').replace(/\.(json|csv|txt)$/i, '').trim();
  return base || null;
}

// The API takes 100 characters, without control characters or half an emoji.
export const fitLabel = s => s.replace(/\p{Cc}+/gu, ' ').trim().slice(0, 100).replace(/\p{Cs}/gu, '');
