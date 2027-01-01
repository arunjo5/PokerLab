// PokerNow's text log (the .csv download): one table event per line, newest
// first. Rebuilt into the raw hands the JSON export gives, so the converter,
// roster, and hand picker are shared with the JSON path.
import { BOMB, rosterFromHands } from './pokernowImport.js';
import { POST } from './replayerEngine.js';

const EV = { CHECK: 0, CALL: 7, BET_RAISE: 8, DEAL: 9, WIN: 10, FOLD: 11, SHOW: 12, END: 15, UNCALLED: 16, BOUNTY: 18 };
const SUIT = { '♠': 's', '♥': 'h', '♦': 'd', '♣': 'c' };

// "10♥" -> "Th", "A♣" -> "Ac"; null for anything else
export function cardCode(str) {
  const s = String(str).trim();
  const suit = SUIT[s.slice(-1)];
  const rank = s.slice(0, -1) === '10' ? 'T' : s.slice(0, -1);
  return suit && /^[2-9TJQKA]$/.test(rank) ? rank + suit : null;
}
function cardList(list) {
  const out = String(list).split(',').map(cardCode);
  return out.length && out.every(Boolean) ? out : null;
}

// minimal RFC 4180 reader: quoted fields, doubled quotes, LF or CRLF
export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// the header row names an entry column, quoted or not
export function isPokerNowCsv(text) {
  const first = String(text).replace(/^\uFEFF/, '').trimStart().split(/\r?\n/, 1)[0] || '';
  const cells = parseCsv(first)[0] || [];
  return cells.some((c) => c.trim().toLowerCase() === 'entry');
}

const START = /^-- starting hand #(\d+)(?: \(id: ([^)]+)\))?\s*(.*?)\s*(?:\(dealer: "(.*) @ ([^"\s]+)"\))?\s*--$/;
const END = /^-- ending hand #(\d+) --$/;
const LEVEL = /^The game's (small|big) blind was changed from [\d.]+ to (\d+(?:\.\d+)?)\.?$/;
const STACK = /#(\d+) "(.*?) @ ([^"\s]+)" \(([\d.]+)\)/g;
const ACTOR = /^"(.*) @ ([^"\s]+)" (.+)$/;
const BOARD = /^(Flop|Turn|River)(?: \(second (run|board)\))?:\s*(?:.*?\s)?\[([^\]]+)\]$/;
const UNCALLED = /^Uncalled bet of (\d+(?:\.\d+)?) returned to "(.*) @ ([^"\s]+)"$/;
const BOUNTY = /^(paid|collected) (\d+(?:\.\d+)?) (?:for|from) the 7-2 bounty/;
const SIGNED_IN = /^The player ".*" changed the ID from (\S+) to (\S+) because authenticated login\.?$/;
const STREET = { Flop: 1, Turn: 2, River: 3 };

function gameTypeOf(label) {
  if (/hold'?em/i.test(label)) return 'th';
  if (/omaha/i.test(label)) return 'plo';
  return label ? 'other' : 'th';
}

// Postings contribute to the opening pot without becoming player decisions.
// A returning player's missed small blind is dead, the big blind is live.
function applyPost(hand, seat, text) {
  const bomb = /^posts a bet of (\d+(?:\.\d+)?).*\(bomb pot bet\)/i.exec(text);
  if (bomb) {
    hand.bombPot = true;
    if (seat != null) hand.events.push({ payload: { type: BOMB, seat, value: bomb[1] } });
    return;
  }
  const match = /^posts (?:an? )?([a-z -]+) of (\d+(?:\.\d+)?)(?: and go(?:es)? all[ -]in)?\.?$/i.exec(text);
  const value = match?.[2];
  if (seat == null || !value || Number(value) <= 0) {
    hand.invalidPosts = true;
    return;
  }
  const kind = match[1].toLowerCase();
  let type;
  if (kind === 'ante') {
    // A short all-in ante says nothing about the others.
    if (Number(value) > Number(hand.ante)) hand.ante = value;
    return;
  } else if (kind === 'small blind' && !hand.smallBlind) {
    hand.smallBlind = value;
    type = POST.SB;
  } else if (kind === 'big blind' && !hand.bigBlind) {
    hand.bigBlind = value;
    type = POST.BB;
  } else if (kind === 'straddle') {
    type = POST.STRADDLE;
  } else if (/^dead (?:small |big )?blind$|^(?:missed|missing|penalty) small blind$/.test(kind)) {
    type = POST.DEAD;
    hand.stackBeforeDead = true;
  } else if (kind === 'big blind' || /^(?:extra|live) (?:big )?blind$|^(?:missed|missing|penalty) big blind$/.test(kind)) {
    type = POST.LIVE;
  } else {
    // A payout can balance even with the wrong contributors. Reject this
    // hand rather than inferring forced money from an ambiguous description.
    hand.invalidPosts = true;
    return;
  }
  hand.events.push({ payload: { type, seat, value } });
}

// one event line inside a hand; anything unrecognised is table chatter
function applyLine(hand, line) {
  let m;
  if ((m = line.match(/^Player stacks: (.*)$/))) {
    hand.players = [];
    for (const s of m[1].matchAll(STACK)) hand.players.push({ seat: Number(s[1]), name: s[2], id: s[3], stack: s[4] });
    return;
  }
  if ((m = line.match(/^Your hand is (.+)$/))) { hand.yourHand = cardList(m[1]); return; }
  if ((m = line.match(BOARD))) {
    const cards = cardList(m[3]);
    if (m[2] === 'board') hand.doubleBoard = true;
    if (cards) hand.events.push({ payload: { type: EV.DEAL, cards, turn: STREET[m[1]], run: m[2] ? 2 : 1 } });
    else hand.invalidPosts = true; // damaged suits, skip the hand rather than its board
    return;
  }
  if ((m = line.match(UNCALLED))) {
    const seat = seatOf(hand, m[3]);
    if (seat != null) hand.events.push({ payload: { type: EV.UNCALLED, seat, value: m[1] } });
    return;
  }
  if (!(m = line.match(ACTOR))) return;
  const seat = seatOf(hand, m[2]);
  const rest = m[3];
  if (/^posts /i.test(rest)) return applyPost(hand, seat, rest);
  if (seat == null) return;
  let a;
  if (/^folds/.test(rest)) hand.events.push({ payload: { type: EV.FOLD, seat } });
  else if (/^checks/.test(rest)) hand.events.push({ payload: { type: EV.CHECK, seat } });
  else if ((a = rest.match(/^calls (\d+(?:\.\d+)?)/))) hand.events.push({ payload: { type: EV.CALL, seat, value: a[1] } });
  else if ((a = rest.match(/^(?:bets|raises to) (\d+(?:\.\d+)?)/))) hand.events.push({ payload: { type: EV.BET_RAISE, seat, value: a[1] } });
  else if ((a = rest.match(/^shows (?:an? )?(.+?)\.?$/))) {
    // The cards can be turned over one at a time.
    hand.shown ||= {};
    const before = hand.shown[seat] || [];
    const cards = hand.shown[seat] = [...new Set([...before, ...(cardList(a[1]) || [])])];
    if (before.length < 2 && cards.length === 2) hand.events.push({ payload: { type: EV.SHOW, seat, cards } });
  }
  else if ((a = rest.match(BOUNTY))) hand.events.push({ payload: { type: EV.BOUNTY, [a[1] === 'paid' ? 'paidBounties' : 'receivedBounties']: [[seat, a[2]]] } });
  else if ((a = rest.match(/^collected (\d+(?:\.\d+)?) from pot/))) {
    const run = / on the second run\b/.test(rest) && { runNumber: 2 };
    hand.events.push({ payload: { type: EV.WIN, seat, value: a[1], ...run } });
  }
}

// Tables that count cents always print decimals. A log without any was played
// in whole chips, which the JSON export marks with cents: false.
function normalizeAmounts(hands) {
  const decimal = hands.some(h => h.players.some(p => p.stack.includes('.')) ||
    h.events.some(e => e.payload.value?.includes('.')) || String(h.ante).includes('.'));
  function chips(raw) {
    if (!raw) return 0;
    if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) throw new Error('Invalid PokerNow amount.');
    const [whole, fraction = ''] = raw.split('.');
    const amount = decimal ? Number(whole) * 100 + Number(fraction.padEnd(2, '0')) : Number(whole);
    if (!Number.isSafeInteger(amount)) throw new Error('PokerNow amount is too large.');
    return amount;
  }
  // Logs from early 2021 announce the blinds in cents next to decimal amounts.
  const announced = raw => decimal && raw && !raw.includes('.') ? chips(raw) / 100 : chips(raw);
  let previous;
  for (const h of hands) {
    for (const p of h.players) p.stack = chips(p.stack);
    for (const { payload } of h.events) {
      if (payload.value != null) payload.value = chips(payload.value);
      for (const pair of payload.paidBounties || payload.receivedBounties || []) pair[1] = chips(pair[1]);
    }
    h.smallBlind = chips(h.smallBlind);
    h.bigBlind = chips(h.bigBlind);
    h.ante = chips(h.ante);
    // A forced all-in can be smaller than the announced stakes. Keep the
    // posted amount on the event and the price of a full call on the hand.
    for (const { payload: post } of h.events) {
      if (post.type !== POST.BB && post.type !== POST.SB) continue;
      const key = post.type === POST.BB ? 'bigBlind' : 'smallBlind';
      // Only changes are announced. Before the first one, go by the last hand.
      const level = announced(h.level[key]) || previous?.[key];
      const player = h.players.find(p => p.seat === post.seat);
      if (level > post.value && player?.stack === post.value + h.ante) h[key] = level;
    }
    // Retain the stakes label on a missing-SB hand at the same blind level.
    // Only recorded events contribute chips, so never synthesize a post.
    if (!h.smallBlind && h.bigBlind) {
      if (h.bigBlind === announced(h.level.bigBlind)) h.smallBlind = announced(h.level.smallBlind);
      if (!h.smallBlind && h.bigBlind === previous?.bigBlind && !previous.invalidPosts) h.smallBlind = previous.smallBlind;
    }
    h.cents = decimal;
    delete h.level;
    delete h.shown;
    if (h.bigBlind) previous = h; // bomb pots have no blinds
  }
}

function seatOf(hand, id) {
  const p = hand.players.find((x) => x.id === id || x.guestId === id);
  return p ? p.seat : null;
}

// A guest who signs in keeps the seat under a new ID. Use it for the earlier
// hands too, unless both IDs were dealt into one hand.
function renameId(hands, from, to) {
  const dealt = (h, id) => h.players.some(p => p.id === id);
  if (hands.some(h => dealt(h, from) && dealt(h, to))) return;
  for (const h of hands) {
    for (const p of h.players) if (p.id === from) Object.assign(p, { id: to, guestId: from });
    if (h.dealerId === from) h.dealerId = to;
  }
}

const postedSeat = (hand, type) => hand.events.find(e => e.payload.type === type)?.payload.seat;

// A vacant button may be unnamed or absent from "Player stacks". It is on the
// last small blind's seat, and a new player can sit between it and the blinds.
// If that is unknown, use the occupied seat before the first regular blind.
function dealerSeat(hand, lastSmall) {
  const named = seatOf(hand, hand.dealerId);
  if (named != null) return named;
  const sb = postedSeat(hand, POST.SB);
  if (hand.players.length === 2 && sb != null) return sb;
  if (lastSmall != null && !hand.players.some(p => p.seat === lastSmall)) return lastSmall;
  const first = sb ?? postedSeat(hand, POST.BB);
  if (first == null) return -1;
  const seats = hand.players.map(p => p.seat).sort((a, b) => a - b);
  return seats.at(seats.indexOf(first) - 1);
}

const sameCards = (a, b) => a && b && a.length === b.length && [...a].sort().join() === [...b].sort().join();

// the log never names its owner: match "Your hand is" against a showdown reveal
function inferHero(hands) {
  for (const h of hands) {
    if (!h.yourHand) continue;
    for (const e of h.events) {
      if (e.payload.type === EV.SHOW && sameCards(e.payload.cards, h.yourHand)) {
        const p = h.players.find((x) => x.seat === e.payload.seat);
        if (p) return p.id;
      }
    }
  }
  return null;
}

// text -> { exportHeroId, players, rawHands }, the same shape as the JSON parser
export function parsePokerNowCsv(text) {
  const rows = parseCsv(String(text).replace(/^\uFEFF/, ''));
  if (!rows.length) throw new Error('NOT_POKERNOW');
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const iEntry = header.indexOf('entry'), iOrder = header.indexOf('order'), iTime = header.indexOf('at');
  if (iEntry < 0) throw new Error('NOT_POKERNOW');
  const lines = rows.slice(1)
    .filter((r) => r.length > iEntry && r[iEntry] !== '')
    .map((r) => ({ entry: r[iEntry].trim(), order: iOrder >= 0 ? Number(r[iOrder]) : NaN, at: r[iTime] }));
  // The download is newest first unless it was sorted again. Two joined exports
  // can start with the older one, so count every step.
  const times = lines.map((l) => Date.parse(l.at));
  const rising = times.filter((t, i) => t > times[i - 1]).length;
  const falling = times.filter((t, i) => t < times[i - 1]).length;
  if (rising <= falling) lines.reverse();
  // The order column is the true sequence. A spreadsheet rounds it, and rows
  // with equal values stay in time order.
  if (lines.every((l) => Number.isFinite(l.order))) lines.sort((a, b) => a.order - b.order);

  const hands = [];
  const level = {};
  let hand = null, small, big; // seats of the last blinds
  for (const { entry, at } of lines) {
    let m;
    if ((m = entry.match(LEVEL))) {
      level[m[1] + 'Blind'] = m[2];
      continue;
    }
    if ((m = entry.match(SIGNED_IN))) {
      renameId(hand ? [...hands, hand] : hands, m[1], m[2]);
      continue;
    }
    if ((m = entry.match(START))) {
      // Logs from before November 2022 have no hand ID. The start time identifies the deal.
      const id = m[2] || (at ? m[1] + '@' + at : null);
      hand = { number: m[1], id, gameType: gameTypeOf(m[3]), dealerId: m[5] || null, players: [], events: [], smallBlind: 0, bigBlind: 0, ante: 0, yourHand: null };
      hand.level = { ...level };
      if (at) hand.at = at;
      continue;
    }
    if (!hand) {
      // Players can voluntarily show between the end marker and the next
      // deal, and 7-2 bounties are paid there. Both belong to the completed hand.
      const rest = hands.length && ACTOR.exec(entry)?.[3];
      if (rest && (rest.startsWith('shows ') || BOUNTY.test(rest))) applyLine(hands.at(-1), entry);
      continue;
    }
    if ((m = entry.match(END))) {
      hand.events.push({ payload: { type: EV.END } });
      hand.dealerSeat = dealerSeat(hand, small);
      delete hand.dealerId;
      const bb = postedSeat(hand, POST.BB);
      if (bb != null) {
        // A dead small blind belongs to the previous big blind's seat.
        small = postedSeat(hand, POST.SB) ?? big;
        big = bb;
      }
      hands.push(hand);
      hand = null;
      continue;
    }
    applyLine(hand, entry);
  }

  // Whoever showed a card that isn't in "Your hand is" does not own the log.
  const notOwner = new Set();
  for (const h of hands) for (const p of h.players) {
    if (h.yourHand && h.shown?.[p.seat]?.some(c => !h.yourHand.includes(c))) notOwner.add(p.id);
  }
  normalizeAmounts(hands);
  const heroId = inferHero(hands);
  for (const h of hands) {
    h.notOwner = notOwner;
    if (!h.yourHand) continue;
    const hero = heroId ? h.players.find((p) => p.id === heroId) : null;
    if (hero) { hero.hand = h.yourHand; delete h.yourHand; }
  }
  return { exportHeroId: heroId, players: rosterFromHands(hands), rawHands: hands };
}
