// PokerStars and GGPoker text hand histories. The two share one grammar, so one
// reader covers both and returns the raw hands the PokerNow converter already
// takes, keeping a single conversion path into the replayer.
import { rosterFromHands } from './pokernowImport.js';
import { POST } from './replayerEngine.js';
import { CURRENCIES } from './handFormat.js';

const EV = { CHECK: 0, CALL: 7, BET_RAISE: 8, DEAL: 9, WIN: 10, FOLD: 11, SHOW: 12, END: 15, UNCALLED: 16, CASH_OUT: 'cashOut' };

const HEADER = /^(?:PokerStars|Poker Hand|GGPoker)\b[^#]*#([\w-]+):\s*(.*)$/;
const TABLE = /Seat #(\d+) is the button/;
const SEAT = /^Seat (\d+): (.+?) \(([^()]*?) in chips[^()]{0,60}\)(.*)$/;
const SUMMARY_SEAT = /^Seat (\d+):/;
const BOARD_MARK = /^\*\*\* (FIRST |SECOND |THIRD |FOURTH )?(FLOP|TURN|RIVER)\b[^*]*\*\*\*(.*)$/;
const SHOWDOWN = /^\*\*\* (FIRST |SECOND |THIRD )?SHOW ?DOWN\b/;
const DEALT = /^Dealt to (.+?) \[([^\]]+)\]\s*$/;
const COLLECT = /^(.+?) collected (\S+) from /;
const CASHED_OUT = /^(.+?) cashed out the hand for (\S+)/; // PokerStars, already less the fee
const UNCALLED = /^Uncalled bet \(([^)]+)\) returned to (.+?)\s*$/;
const DROP = /^Cash Drop to Pot\s*:\s*total\s+(\S+)/i;
const DEDUCT = /\|\s*(?:Rake|Jackpot|Bingo|Fortune|Tax|Cap)\s+(\S+)/g;
const STAMP = /(\d{4})\/(\d{2})\/(\d{2})[ T-]+(\d{1,2}):(\d{2}):(\d{2})( \(?ET\b)?/g; // before autumn 2008: 2008/01/23 - 15:01:31 (ET)
const EASTERN = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' });
const ALL_IN = /\s+and is all[- ]?in\s*$/i;
const RUN = { 'FIRST ': 1, 'SECOND ': 2, 'THIRD ': 3, 'FOURTH ': 4 };
const STREET = { FLOP: 1, TURN: 2, RIVER: 3 };
const CARD = /^[2-9TJQKA][shdc]$/;
const CURRENCY = new RegExp('[$' + CURRENCIES.join('') + ']');

// a header in the opening lines, so a file that starts with a banner still counts
export function isHandHistoryText(text) {
  let seen = 0;
  for (const line of String(text).replace(/^\uFEFF/, '').split(/\r?\n/, 40)) {
    const s = line.trim();
    if (!s) continue;
    if (HEADER.test(s)) return true;
    if (++seen >= 5) break;
  }
  return false;
}

// chips as integers: money becomes cents, tournament chips stay whole
function amount(str, mult) {
  const n = parseFloat(String(str).replace(/[^\d.]/g, ''));
  return Number.isFinite(n) ? Math.round(n * mult) : null;
}
function cardsIn(str) {
  const out = String(str).trim().split(/\s+/);
  return out.length && out.every((c) => CARD.test(c)) ? out : null;
}
// the last bracket group holds the cards a street just added
function lastGroup(str) {
  const groups = String(str).match(/\[[^\]]*\]/g);
  return groups ? cardsIn(groups[groups.length - 1].slice(1, -1)) : null;
}
// PokerStars names Eastern Time, in brackets when the player's own clock comes
// first. GG prints a clock without a zone, so it is read as UTC.
function stampTime(desc) {
  const stamps = [...String(desc).matchAll(STAMP)];
  const m = stamps.find((s) => s[7]) || stamps[0];
  if (!m) return null;
  const clock = Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5], m[6]);
  if (!m[7]) return clock;
  // four hours behind UTC in summer, five in winter
  const summer = clock + 4 * 3600e3;
  return Number(EASTERN.format(summer)) === Number(m[4]) ? summer : clock + 5 * 3600e3;
}
// fixed and pot limit, short deck and two-board hold'em are other games
const OTHER_HOLDEM = /(?:6\+|split)\s+hold\s?'?em|hold\s?'?em\s+(?:fixed |pot )?limit\b/i;
function gameTypeOf(desc) {
  if (OTHER_HOLDEM.test(desc)) return 'other';
  if (/hold\s?'?em/i.test(desc)) return 'th';
  if (/omaha/i.test(desc)) return 'plo';
  return 'other';
}
// the blind pair sits in the last parenthesised group carrying a slash;
// GG nests the ante inside it: (100/200(30))
function blindSpec(desc) {
  const groups = String(desc).match(/\([^()]*/g) || [];
  for (let i = groups.length - 1; i >= 0; i--) {
    const inner = groups[i].slice(1);
    if (inner.includes('/')) return inner;
  }
  return null;
}
// a cap or an ante can follow the pair, so read only the two numbers
function headerBlinds(desc, mult) {
  const m = /([\d.,]+)\D{0,4}\/\D{0,4}([\d.,]+)/.exec(blindSpec(desc) || '');
  return m ? [amount(m[1], mult) || 0, amount(m[2], mult) || 0] : [0, 0];
}

// the seat stacks alone decide the unit: a bounty or re-buy line is priced in
// dollars even at a table that plays in tournament chips
function currencySymbol(lines, desc) {
  for (const raw of lines) {
    const m = SEAT.exec(raw.trim());
    if (m) return m[3].match(CURRENCY)?.[0];
  }
  return blindSpec(desc)?.match(CURRENCY)?.[0];
}

function parseHand(id, desc, lines) {
  const currency = currencySymbol(lines, desc);
  const money = !!currency;
  const mult = money ? 100 : 1;
  const hand = {
    id, label: id, number: 0, gameType: gameTypeOf(desc), at: stampTime(desc),
    players: [], events: [], smallBlind: 0, bigBlind: 0, ante: 0,
    cents: money, currency, rake: 0, dead: 0, dealerSeat: -1,
    stackBeforeDead: true, // seat lines come before the posts
    ...(/^AF/.test(id) && { allInOrFold: true }), // GG numbers these tables AF...
  };
  const posts = [];
  const bySeat = new Map();
  const byName = new Map();
  const antes = new Map();
  const summarySeats = new Set();
  const dealt = new Set(); // seats that posted or acted
  let heroName = null;
  let inSummary = false;
  let street = 0;
  let paid = new Map(); // seat -> chips committed on this street
  let payRun = 1; // runout that the following payouts belong to

  const seatOf = (name) => (byName.has(name) ? byName.get(name) : null);
  // action lines start with an exact seat name; chat and table notices never do
  function actorOf(line) {
    const i = line.indexOf(': ');
    for (let at = i; at > 0; at = line.indexOf(': ', at + 1)) {
      const seat = seatOf(line.slice(0, at));
      if (seat != null) return { seat, rest: line.slice(at + 2).trim() };
    }
    return null;
  }
  const paidBy = (seat) => paid.get(seat) || 0;
  const commit = (seat, total) => paid.set(seat, total);
  const hasPost = (type) => posts.some((e) => e.payload.type === type);
  // a dead post is in the pot but gives no credit toward a call
  function post(type, seat, value) {
    if (type !== POST.DEAD) commit(seat, value);
    if (value > 0) posts.push({ payload: { type, seat, value } });
  }
  const level = headerBlinds(desc, mult);
  // a fixed-limit header names the bets instead of the blinds. the smaller bet is the big blind
  const namesBlinds = /\b(?:no|pot) limit\b/i.test(desc);
  // a player who is all-in for a blind can post less than the level
  const short = ({ seat, rest }, v) => ALL_IN.test(rest) || bySeat.get(seat).stack - (antes.get(seat) || 0) <= v;
  const cashedOut = new Map(); // PokerStars: seat -> what the site paid
  // The site settles a cash-out, so it never enters the pot.
  const cashOut = (seat, value) => hand.events.push({ payload: { type: EV.CASH_OUT, seat, value } });

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;

    let m = BOARD_MARK.exec(line);
    if (m) {
      const run = RUN[m[1]] || 1;
      const cards = lastGroup(m[3]);
      // All-In or Fold hands have no flop line, only the turn line shows the flop
      const flop = m[2] === 'TURN' && !hand.events.some((e) => e.payload.type === EV.DEAL) && cardsIn(/\[([^\]]*)/.exec(m[3])?.[1]);
      if (flop?.length === 3) hand.events.push({ payload: { type: EV.DEAL, cards: flop, turn: 1, run } });
      if (cards && run <= 3) hand.events.push({ payload: { type: EV.DEAL, cards, turn: STREET[m[2]], run } });
      if (run === 1) { street = STREET[m[2]]; paid = new Map(); }
      continue;
    }
    if (/^\*\*\* SUMMARY \*\*\*/.test(line)) { inSummary = true; continue; }
    if ((m = SHOWDOWN.exec(line))) { payRun = RUN[m[1]] || 1; continue; }
    if (/^\*\*\* /.test(line)) continue;

    if (inSummary) {
      if (/^Total pot/.test(line)) {
        DEDUCT.lastIndex = 0;
        let d;
        while ((d = DEDUCT.exec(line))) hand.rake += amount(d[1], mult) || 0;
      } else if ((m = SUMMARY_SEAT.exec(line))) {
        const seat = Number(m[1]);
        summarySeats.add(seat);
        // PokerStars names a mucked hand only here
        const muck = / mucked \[([^\]]+)\]$/.exec(line);
        const cards = muck && cardsIn(muck[1]);
        if (cards?.length === 2) hand.events.push({ payload: { type: EV.SHOW, seat, cards } });
        // PokerStars keeps this pot and prints no "collected" line for it.
        if (cashedOut.has(seat) && line.includes('pot not awarded as player cashed out')) {
          for (const [, won] of line.matchAll(/ won \(([^)]+)\)/g)) {
            hand.events.push({ payload: { type: EV.WIN, seat, value: amount(won, mult) || 0 } });
          }
        }
      }
      continue;
    }

    if ((m = SEAT.exec(line))) {
      if (/out of hand/i.test(m[4])) continue;
      const seat = Number(m[1]);
      const p = { seat, id: m[2], name: m[2], stack: amount(m[3], mult) || 0, ...(/sitting out/i.test(m[4]) && { away: true }) };
      bySeat.set(seat, p);
      byName.set(p.name, seat);
      hand.players.push(p);
      continue;
    }
    if ((m = DROP.exec(line))) { hand.dead += amount(m[1], mult) || 0; continue; }
    if (!hand.players.length) {
      if ((m = TABLE.exec(line))) hand.dealerSeat = Number(m[1]);
      continue;
    }
    if ((m = DEALT.exec(line))) {
      const cards = cardsIn(m[2]);
      const seat = seatOf(m[1]);
      if (cards && seat != null) { bySeat.get(seat).hand = cards; heroName = m[1]; }
      continue;
    }
    if ((m = UNCALLED.exec(line))) {
      const seat = seatOf(m[2]);
      if (seat != null) hand.events.push({ payload: { type: EV.UNCALLED, seat, value: amount(m[1], mult) || 0 } });
      continue;
    }
    if ((m = COLLECT.exec(line))) {
      const seat = seatOf(m[1]);
      const run = payRun > 1 && { runNumber: payRun };
      if (seat != null) { hand.events.push({ payload: { type: EV.WIN, seat, value: amount(m[2], mult) || 0, ...run } }); continue; }
    }
    if ((m = CASHED_OUT.exec(line))) {
      const seat = seatOf(m[1]);
      if (seat != null) { cashedOut.set(seat, amount(m[2], mult) || 0); continue; }
    }

    // from here on the player decides for himself
    if (line.endsWith(' has returned')) delete bySeat.get(seatOf(line.slice(0, -13)))?.away;

    const actor = actorOf(line);
    if (!actor) continue;
    const { seat } = actor;
    const rest = actor.rest.replace(ALL_IN, '');
    if (/^(?:posts|straddles?|folds|checks|calls|bets|raises)\b/i.test(rest)) dealt.add(seat);
    if (/^(?:checks|calls|bets|raises)\b/.test(rest)) delete bySeat.get(seat).away; // came back
    let a;
    if ((a = /^posts the ante\b\s*(\S+)/.exec(rest)) || (a = /^posts ante\b\s*(\S+)/.exec(rest))) {
      antes.set(seat, amount(a[1], mult) || 0);
    } else if ((a = /^posts small (?:&|and) big blinds?\s*(\S+)/i.exec(rest))) {
      const v = amount(a[1], mult) || 0;
      const live = Math.min(v, hand.bigBlind || v);
      post(POST.DEAD, seat, v - live);
      post(POST.LIVE, seat, live);
    } else if ((a = /^posts missed blind\s*(\S+)/i.exec(rest))) {
      post(POST.DEAD, seat, amount(a[1], mult) || 0);
    } else if ((a = /^posts small blind\s*(\S+)/.exec(rest))) {
      // the regular one comes first, any other is dead
      const v = amount(a[1], mult) || 0;
      if (!hand.smallBlind) hand.smallBlind = namesBlinds && short(actor, v) ? Math.max(v, level[0]) : v;
      post(hasPost(POST.SB) || hasPost(POST.BB) ? POST.DEAD : POST.SB, seat, v);
    } else if ((a = /^posts big blind\s*(\S+)/.exec(rest))) {
      const v = amount(a[1], mult) || 0;
      if (!hand.bigBlind) hand.bigBlind = short(actor, v) ? Math.max(v, level[namesBlinds ? 1 : 0]) : v;
      post(hasPost(POST.BB) ? POST.LIVE : POST.BB, seat, v);
    } else if ((a = /^(?:posts )?(?:a )?straddles?(?: of)?\s*(\S+)/i.exec(rest))) {
      post(POST.STRADDLE, seat, amount(a[1], mult) || 0);
    } else if (/^folds\b/.test(rest)) {
      hand.events.push({ payload: { type: EV.FOLD, seat } });
    } else if (/^checks\b/.test(rest)) {
      hand.events.push({ payload: { type: EV.CHECK, seat } });
    } else if ((a = /^calls\s*(\S+)/.exec(rest))) {
      // calls and bets name the added chips; raises name the new street total
      const total = paidBy(seat) + (amount(a[1], mult) || 0);
      commit(seat, total);
      hand.events.push({ payload: { type: EV.CALL, seat, value: total, street } });
    } else if ((a = /^bets\s*(\S+)/.exec(rest))) {
      const total = paidBy(seat) + (amount(a[1], mult) || 0);
      commit(seat, total);
      hand.events.push({ payload: { type: EV.BET_RAISE, seat, value: total, street } });
    } else if ((a = /^raises\s*\S+\s+to\s+(\S+)/.exec(rest))) {
      const total = amount(a[1], mult) || 0;
      commit(seat, total);
      hand.events.push({ payload: { type: EV.BET_RAISE, seat, value: total, street } });
    } else if ((a = /^shows \[([^\]]+)\]/.exec(rest))) {
      const cards = cardsIn(a[1]);
      if (cards && cards.length === 2) hand.events.push({ payload: { type: EV.SHOW, seat, cards } });
    } else if ((a = /^(Receives Cashout|Pays Cashout Risk) \(([^)]+)\)/i.exec(rest))) {
      cashOut(seat, (amount(a[2], mult) || 0) * (/^pays/i.test(a[1]) ? -1 : 1));
    }
  }

  // a PokerStars cash-out replaces whatever the pot would have paid
  for (const [seat, paidOut] of cashedOut) {
    cashOut(seat, hand.events.reduce((sum, { payload: p }) => p.type === EV.WIN && p.seat === seat ? sum - p.value : sum, paidOut));
  }
  hand.events.push({ payload: { type: EV.END } });
  // tournaments deal absent players in, then post and fold for them
  hand.players = hand.players.filter((p) => dealt.has(p.seat) ||
    (!p.away && (!summarySeats.size || summarySeats.has(p.seat))));
  // An ante can take the small blind's last chips, and then the file has no line
  // for that blind. Let the engine place both. Other games are only added up.
  const first = hand.players.find((p) => p.seat > hand.dealerSeat) || hand.players[0];
  const broke = antes.get(first?.seat) >= first?.stack;
  if (hand.gameType !== 'th' || (hasPost(POST.BB) && (hasPost(POST.SB) || !broke))) hand.events.unshift(...posts);
  const live = new Set(hand.players.map((p) => p.seat));
  hand.events = hand.events.filter((e) => e.payload.seat == null || live.has(e.payload.seat));
  // everyone posting the same ante is the plain case; a big-blind ante is per seat
  const posted = [...antes.entries()].filter(([seat, v]) => v > 0 && live.has(seat));
  if (posted.length) {
    const first = posted[0][1];
    if (posted.length === live.size && posted.every(([, v]) => v === first)) hand.ante = first;
    else { hand.antes = {}; for (const p of hand.players) hand.antes[p.seat] = antes.get(p.seat) || 0; }
  }
  hand.smallBlind ||= level[0];
  hand.bigBlind ||= level[1];
  hand.hero = heroName;
  return hand;
}

// text -> { exportHeroId, owners, players, rawHands }, the shape the PokerNow parsers
// return plus every name whose hole cards the file shows
export function parseHandHistory(text) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);
  const hands = [];
  let head = null;
  let body = [];
  for (const line of lines) {
    const m = HEADER.exec(line.trim());
    if (m) {
      if (head) hands.push(parseHand(head[1], head[2], body));
      head = m;
      body = [];
    } else if (head) body.push(line);
  }
  if (head) hands.push(parseHand(head[1], head[2], body));
  if (!hands.length) throw new Error('NOT_HAND_HISTORY');

  // files arrive newest-first or oldest-first; timestamps settle the order
  if (hands.every((h) => h.at != null)) hands.sort((a, b) => a.at - b.at || String(a.id).localeCompare(String(b.id)));
  // positions are for picking hands from this file; the label is the site's own number
  hands.forEach((h, i) => { h.number = i + 1; });

  const heroes = new Map();
  for (const h of hands) if (h.hero) heroes.set(h.hero, (heroes.get(h.hero) || 0) + 1);
  let exportHeroId = null, best = 0;
  for (const [name, n] of heroes) if (n > best) { best = n; exportHeroId = name; }
  for (const h of hands) delete h.hero;

  return { exportHeroId, owners: [...heroes.keys()], players: rosterFromHands(hands), rawHands: hands };
}
