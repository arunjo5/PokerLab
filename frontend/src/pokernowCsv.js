// PokerNow's text log (the .csv download): one table event per line, newest
// first. Rebuilt into the raw hands the JSON export gives, so the converter,
// roster, and hand picker are shared with the JSON path.
import { rosterFromHands } from './pokernowImport.js';
import { POST } from './replayerEngine.js';

const EV = { CHECK: 0, CALL: 7, BET_RAISE: 8, DEAL: 9, WIN: 10, FOLD: 11, SHOW: 12, END: 15, UNCALLED: 16 };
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

const START = /^-- starting hand #(\d+) \(id: ([^)]+)\)\s*(.*?)\s*(?:\(dealer: "(.*) @ ([^"\s]+)"\))?\s*--$/;
const END = /^-- ending hand #(\d+) --$/;
const LEVEL = /^The game's (small|big) blind was changed from [\d.]+ to (\d+(?:\.\d+)?)\.?$/;
const STACK = /#(\d+) "(.*?) @ ([^"\s]+)" \(([\d.]+)\)/g;
const ACTOR = /^"(.*) @ ([^"\s]+)" (.+)$/;
const BOARD = /^(Flop|Turn|River)(?: \((second) run\))?:\s*(?:.*?\s)?\[([^\]]+)\]$/;
const UNCALLED = /^Uncalled bet of (\d+(?:\.\d+)?) returned to "(.*) @ ([^"\s]+)"$/;
const STREET = { Flop: 1, Turn: 2, River: 3 };

function gameTypeOf(label) {
  if (/hold'?em/i.test(label)) return 'th';
  if (/omaha/i.test(label)) return 'plo';
  return label ? 'other' : 'th';
}

// Postings contribute to the opening pot without becoming player decisions.
// A returning player's missed small blind is dead, the big blind is live.
function applyPost(hand, seat, text) {
  const match = /^posts (?:an? )?([a-z -]+) of (\d+(?:\.\d+)?)(?: and go(?:es)? all[ -]in)?\.?$/i.exec(text);
  const value = match?.[2];
  if (seat == null || !value || Number(value) <= 0) {
    hand.invalidPosts = true;
    return;
  }
  const kind = match[1].toLowerCase();
  let type;
  if (kind === 'ante') {
    hand.ante = value;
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
    if (cards) hand.events.push({ payload: { type: EV.DEAL, cards, turn: STREET[m[1]], run: m[2] ? 2 : 1 } });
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
  else if ((a = rest.match(/^shows (?:an? )?(.+?)\.?$/))) { const cards = cardList(a[1]); if (cards && cards.length === 2) hand.events.push({ payload: { type: EV.SHOW, seat, cards } }); }
  else if ((a = rest.match(/^collected (\d+(?:\.\d+)?) from pot/))) hand.events.push({ payload: { type: EV.WIN, seat, value: a[1] } });
}

// Integer exports already use cents. A decimal anywhere in the money fields
// means the whole file uses dollar amounts, including whole-dollar posts.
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
  let previous;
  for (const h of hands) {
    for (const p of h.players) p.stack = chips(p.stack);
    for (const { payload } of h.events) if (payload.value != null) payload.value = chips(payload.value);
    h.smallBlind = chips(h.smallBlind);
    h.bigBlind = chips(h.bigBlind);
    h.ante = chips(h.ante);
    // A forced all-in can be smaller than the announced stakes. Keep the
    // posted amount on the event and the price of a full call on the hand.
    for (const { payload: post } of h.events) {
      if (post.type !== POST.BB && post.type !== POST.SB) continue;
      const key = post.type === POST.BB ? 'bigBlind' : 'smallBlind';
      const level = chips(h.level[key]);
      const player = h.players.find(p => p.seat === post.seat);
      if (level > post.value && player?.stack === post.value + h.ante) h[key] = level;
    }
    // Retain the stakes label on a missing-SB hand at the same blind level.
    // Only recorded events contribute chips, so never synthesize a post.
    if (!h.smallBlind && h.bigBlind) {
      if (h.bigBlind === chips(h.level.bigBlind)) h.smallBlind = chips(h.level.smallBlind);
      if (!h.smallBlind && h.bigBlind === previous?.bigBlind && !previous.invalidPosts) h.smallBlind = previous.smallBlind;
    }
    delete h.level;
    previous = h;
  }
}

function seatOf(hand, id) {
  const p = hand.players.find((x) => x.id === id);
  return p ? p.seat : null;
}

// A vacant button may be unnamed or absent from "Player stacks". Place it
// on the occupied seat before the first regular blind, just as for JSON.
function dealerSeat(hand) {
  const named = seatOf(hand, hand.dealerId);
  if (named != null) return named;
  const sb = hand.events.find(e => e.payload.type === POST.SB)?.payload.seat;
  if (hand.players.length === 2 && sb != null) return sb;
  const first = sb ?? hand.events.find(e => e.payload.type === POST.BB)?.payload.seat;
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
  // the download is newest first; the order column is the true sequence
  const ordered = lines.every((l) => Number.isFinite(l.order)) ? lines.sort((a, b) => a.order - b.order) : lines.reverse();

  const hands = [];
  const level = {};
  let hand = null;
  for (const { entry, at } of ordered) {
    let m;
    if ((m = entry.match(LEVEL))) {
      level[m[1] + 'Blind'] = m[2];
      continue;
    }
    if ((m = entry.match(START))) {
      hand = { number: m[1], id: m[2], gameType: gameTypeOf(m[3]), dealerId: m[5] || null, players: [], events: [], smallBlind: 0, bigBlind: 0, ante: 0, yourHand: null };
      hand.level = { ...level };
      if (at) hand.at = at;
      continue;
    }
    if (!hand) {
      // Players can voluntarily show between the end marker and the next
      // deal. Only reveals belong to the completed hand in this interval.
      if (hands.length && ACTOR.exec(entry)?.[3].startsWith('shows ')) applyLine(hands.at(-1), entry);
      continue;
    }
    if ((m = entry.match(END))) {
      hand.events.push({ payload: { type: EV.END } });
      hand.dealerSeat = dealerSeat(hand);
      delete hand.dealerId;
      hands.push(hand);
      hand = null;
      continue;
    }
    applyLine(hand, entry);
  }

  normalizeAmounts(hands);
  const heroId = inferHero(hands);
  for (const h of hands) {
    if (!h.yourHand) continue;
    const hero = heroId ? h.players.find((p) => p.id === heroId) : null;
    if (hero) { hero.hand = h.yourHand; delete h.yourHand; }
  }
  return { exportHeroId: heroId, players: rosterFromHands(hands), rawHands: hands };
}
