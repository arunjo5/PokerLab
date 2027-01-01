import { handDate } from './historyDates.js';
import { parseCsv } from './pokernowCsv.js';
import { isHoldemDeal } from './pokernowImport.js';
import { unitFor } from './reviewSession.js';
import { nickname } from './playerDirectory.js';

const MAX_AMOUNT = 1_000_000_000_000;
const fields = {
  name: ['playernickname', 'nickname', 'playername', 'name', 'player'],
  id: ['playerid', 'id'],
  start: ['sessionstartat', 'sessionstart', 'sessionstarttime', 'starttime', 'startat', 'start'],
  end: ['sessionendat', 'sessionend', 'sessionendtime', 'endtime', 'endat', 'end'],
  buyIn: ['buyin'], buyOut: ['buyout', 'cashout'], stack: ['stack', 'currentstack'], escrow: ['nitescrow'],
  net: ['net', 'profitloss', 'netresult'], game: ['gameid', 'tableid'],
};
const normalize = s => s.toLowerCase().replace(/[\s_-]/g, '');
const money = ['buyIn', 'buyOut', 'stack', 'net'];

export function isLedger(text) {
  if (text.trimStart().startsWith('{')) return false;
  const first = text.trimStart().split(/[\r\n]/, 1)[0];
  const names = parseCsv(first)[0]?.map(normalize) || [];
  return names.includes('buyin') && !names.includes('entry');
}

function amount(raw, decimal) {
  if (!raw) return 0;
  const match = /^([+-]?)(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(raw);
  if (!match) throw new Error('Invalid ledger amount. Use the original CSV from PokerNow.');
  const integer = Number(match[2].replace(/,/g, ''));
  const n = decimal ? integer * 100 + Number((match[3] || '').padEnd(2, '0')) : integer;
  if (n > MAX_AMOUNT) throw new Error('A ledger amount is too large.');
  return match[1] === '-' ? -n : n;
}

// PokerNow exports UTC timestamps. Do not infer time played from hands,
// the system clock, or the end time of someone else's seat.
function timestamp(s) {
  if (!s) return null;
  if (typeof s !== 'string') return NaN;
  const parts = /^(\d{4})-(\d\d)-(\d\d)[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(Z|[+-]\d\d:?\d\d)?$/.exec(s);
  if (!parts) return NaN;
  const [, y, m, d, zone] = parts;
  const local = s.replace(' ', 'T');
  const day = Date.UTC(+y, +m - 1, +d);
  if (new Date(day).getUTCDate() !== +d || +m < 1 || +m > 12 || +s.slice(11, 13) > 23) return NaN;
  return Date.parse(zone ? local : local + 'Z');
}

const lastEnd = rows => rows.every(s => s.end) ? new Date(Math.max(...rows.map(s => s.end))).toISOString() : null;

function summarize(stints) {
  stints.sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity));
  // PokerNow leaves the start empty until a seat is dealt a hand. Ignore
  // seats that were never played once the player has one that was.
  const played = stints[0].start ? stints.filter(s => s.start || s.net) : stints;
  const first = played[0];
  const totals = { id: first.id, name: first.name, buyIn: 0, buyOut: 0, stack: 0, net: 0 };
  const ends = new Map();
  let ms = 0, counted = 0;
  for (const line of played) {
    if (line.start && line.start < ends.get(line.id)) throw new Error('This ledger has overlapping seats for one player. Check the original export.');
    ends.set(line.id, line.end);
    for (const field of money) totals[field] += line[field];
    // Linked IDs can hold two seats at once. Count that time only once.
    if (line.start && line.end > counted) {
      ms += line.end - Math.max(line.start, counted);
      counted = line.end;
    }
  }
  const complete = played.every(s => s.start && s.end);
  return {
    ...totals, stints,
    start: first.start ? new Date(first.start).toISOString() : null,
    end: lastEnd(played),
    minutes: complete && ms > 0 ? ms / 60000 : null,
  };
}

// Integer PokerNow exports use the same units as the log. Decimal exports
// are normalized to cents once, without a floating-point currency round-trip.
export function parseLedger(text) {
  if (text.includes('\0')) throw new Error('Use the unedited UTF-8 ledger from PokerNow.');
  const [header, ...rows] = parseCsv(text.trim()).filter(cells => cells.some(s => s.trim()));
  const keys = header?.map(normalize) || [];
  const index = Object.fromEntries(Object.entries(fields).map(([field, aliases]) =>
    [field, keys.findIndex(h => aliases.includes(h))]));
  if (Object.values(fields).some(aliases => keys.filter(k => aliases.includes(k)).length > 1)) {
    throw new Error('This ledger has duplicate columns. Use the unedited CSV.');
  }
  if (index.id < 0 || index.name < 0 || index.buyIn < 0 || (index.buyOut < 0 && index.stack < 0)) {
    throw new Error('The ledger needs player names, IDs, buy-ins and buy-outs or stacks.');
  }
  if (!rows.length || rows.length > 10000) throw new Error('Choose a ledger with 1 to 10,000 rows.');
  const decimal = rows.some(row => money.some(k => row[index[k]]?.includes('.')));
  const grouped = new Map();
  let gameId;
  for (const row of rows) {
    const get = key => row[index[key]]?.trim() || '';
    const id = get('id'), name = get('name').replace(/\s+/g, ' ').slice(0, 80);
    if (row.length !== keys.length || !id || !name || !get('buyIn') || !(get('buyOut') || get('stack'))) {
      throw new Error('A ledger row is incomplete. Export the original CSV from PokerNow.');
    }
    if (get('game')) {
      if (gameId && gameId !== get('game')) throw new Error('Choose a ledger for a single game.');
      gameId = get('game');
    }
    const start = timestamp(get('start')), end = timestamp(get('end'));
    if (Number.isNaN(start) || Number.isNaN(end) || (start && end && start > end)) {
      throw new Error('Check the session dates in the ledger. End times must follow start times.');
    }
    const [buyIn, buyOut, seated, net] = money.map(key => amount(get(key), decimal));
    const escrow = amount(get('escrow'), decimal);
    // Chips held for PokerNow's nit game join the stack when net counts them.
    const held = get('net') && net === buyOut + seated + escrow - buyIn ? escrow : 0;
    const stack = seated + held;
    const expected = buyOut + stack - buyIn;
    if (Math.min(buyIn, buyOut, seated, escrow) < 0 || (get('net') && net !== expected)) {
      throw new Error('The ledger amounts do not balance. Check the buy-in, buy-out, stack and net columns.');
    }
    if (!grouped.has(id)) grouped.set(id, new Map());
    const seats = grouped.get(id);
    const seat = start ?? 'left ' + end;
    const prior = seats.get(seat);
    if (prior && (prior.end !== end || prior.buyIn !== buyIn || prior.buyOut !== buyOut || prior.stack !== stack)) {
      throw new Error('The ledger has conflicting rows for one seat. Use a single export.');
    }
    seats.set(seat, { id, name, start, end, buyIn, buyOut, stack, net: expected });
  }
  if (grouped.size > 501) throw new Error('Choose a ledger with at most 501 players.');
  const players = [...grouped.values()].map(seats => summarize([...seats.values()]));
  if (players.some(p => money.some(field => Math.abs(p[field]) > MAX_AMOUNT))) {
    throw new Error('A player’s ledger total is too large.');
  }
  return { players, decimal, gameId };
}

// PokerNow names its files ledger_ID.csv and poker_now_log_ID.csv. An ID is
// "pgl" and 22 more characters. Renamed files like "ledger_tuesday.csv" have none.
function tableId(name) {
  return name?.match(/(?:^|[^A-Za-z0-9])(pgl[\w-]{22})(?![A-Za-z0-9])/)?.[1];
}

// Combine aliases only after an explicit match. Keep the original stints so
// gaps between devices never count toward hourly results.
export function linkedLedger(ledger, members) {
  if (!ledger || !members?.size) return ledger;
  const groups = new Map();
  for (const p of ledger.players) {
    const member = members.get(String(p.id));
    const group = member?.group || p.id;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(p);
  }
  // The log can hold more IDs of a person than the ledger, which lists a guest
  // who signed in only under the new ID.
  const linked = new Map();
  for (const [id, { group }] of members) linked.set(group, [...(linked.get(group) || []), id]);
  return { ...ledger, players: Array.from(groups.values(), rows => {
    const totals = summarize(rows.flatMap(p => p.stints));
    const member = members.get(String(totals.id));
    // Name everyone who is added up. An older link can belong to a friend.
    const nick = [...new Set(rows.map(p => nickname(p, member)))].filter(Boolean).join(' · ');
    return { ...totals, ids: linked.get(member?.group) || rows.map(p => p.id), name: member?.name || totals.name, nick };
  }) };
}

export function matchLedger(log, ledger) {
  const table = log.gameId || tableId(log.fileName);
  const ledgerTable = ledger.gameId || tableId(ledger.fileName);
  if (table && ledgerTable && table !== ledgerTable) return { error: 'The table IDs on these files differ.' };
  const times = new Map();
  const units = new Set();
  for (const h of log.rawHands) {
    if (!isHoldemDeal(h)) continue;
    units.add(unitFor({ setup: { cents: h.cents !== false, currency: h.currency } }));
    const at = Date.parse(handDate(h));
    if (!Number.isFinite(at)) continue;
    for (const p of h.players) {
      if (!p) continue;
      const prior = times.get(p.id);
      times.set(p.id, { min: Math.min(prior?.min ?? at, at), max: Math.max(prior?.max ?? at, at) });
    }
  }
  if (units.size > 1) return { error: 'Choose a log with a single currency or chip unit.' };
  const ids = new Map(ledger.players.flatMap(p => (p.ids || [p.id]).map(id => [id, p])));
  let found = false;
  const matches = [];
  for (const p of log.players) {
    const seat = ids.get(String(p.id));
    if (!seat) continue;
    found = true;
    const span = times.get(p.id);
    // A seat starts a few milliseconds after its first hand. Allow a minute, so
    // a player who was dealt only that hand still matches.
    if (span && ((seat.end && span.min > Date.parse(seat.end)) || (seat.start && span.max + 60000 < Date.parse(seat.start)))) continue;
    const prior = matches.find(row => row.id === seat.id);
    if (prior) { prior.count += p.count; continue; }
    matches.push({ ...seat, logId: p.id, count: p.count, verified: !!((table && ledgerTable) || (span && seat.start && seat.end)) });
  }
  if (!matches.length) return { error: found ? 'Session times do not overlap.' : 'No player IDs match between these files.' };
  return { matches, unit: [...units][0] };
}

async function ledgerKey(id, identity) {
  const input = new TextEncoder().encode(JSON.stringify(['PokerNow', id, identity]));
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', input));
  return Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
}

// Uses every row, played or not, because saved entries have keys made this way.
function snapshot({ stints }) {
  const { id } = stints.find(s => !s.start) || stints[0];
  return [id, lastEnd(stints), ...['buyIn', 'buyOut', 'stack'].map(k => stints.reduce((n, s) => n + s[k], 0))];
}

// Do not copy source identifiers into a saved report. A player's first seat
// persists across a re-export after cashing out. Untimed ledgers fall back
// to a canonical snapshot independent of row order. Saved entries use that key.
export async function ledgerSummary(ledger, player, unit, scale) {
  const { id, name, start, end, minutes } = player;
  const untimed = ledger.gameId || ledger.players.map(snapshot).sort();
  const key = await ledgerKey(id, start || untimed);
  // The game may have been saved for another ID before it was linked.
  const seats = (player.ids || []).filter(v => v !== id).map(v => player.stints.find(s => s.id === v && s.start));
  const aliases = await Promise.all(seats.filter(Boolean).map(s => ledgerKey(s.id, new Date(s.start).toISOString())));
  // Older entries with an unplayed seat have the key without a start.
  const unplayed = start && player.stints.find(s => !s.start);
  if (unplayed) aliases.push(await ledgerKey(unplayed.id, untimed));
  if (ledger.players.some(p => money.some(k => Math.abs(p[k] * scale) > MAX_AMOUNT))) {
    throw new Error('The ledger total exceeds the limit. Check your units.');
  }
  // PokerNow leaves the start empty until a player is dealt a hand.
  const dealt = p => p.stints.some(s => s.start);
  const dated = ledger.players.some(dealt);
  const opponents = ledger.players.filter(p => p.id !== id && (!dated || p.net || dealt(p)))
    .map(p => ({ name: p.name, net: p.net * scale }));
  return {
    key, ...(aliases.length && { aliases }), label: 'PokerNow', unit, start, end, minutes, hero: name, opponents,
    buyIn: player.buyIn * scale, buyOut: player.buyOut * scale, stack: player.stack * scale, net: player.net * scale,
  };
}
