import { handDate } from './historyDates.js';
import { parseCsv } from './pokernowCsv.js';
import { isHoldemDeal } from './pokernowImport.js';
import { unitFor } from './reviewSession.js';

const MAX_AMOUNT = 1_000_000_000_000;
const fields = {
  name: ['playernickname', 'nickname', 'playername', 'name', 'player'],
  id: ['playerid', 'id'],
  start: ['sessionstartat', 'sessionstart', 'sessionstarttime', 'starttime', 'startat', 'start'],
  end: ['sessionendat', 'sessionend', 'sessionendtime', 'endtime', 'endat', 'end'],
  buyIn: ['buyin'], buyOut: ['buyout', 'cashout'], stack: ['stack', 'currentstack'],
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

function summarize(stints) {
  stints.sort((a, b) => a.start - b.start);
  const first = stints[0];
  const totals = { id: first.id, name: first.name, buyIn: 0, buyOut: 0, stack: 0, net: 0 };
  let ms = 0, end = null;
  for (const line of stints) {
    if (end && line.start && line.start < end) throw new Error('This ledger has overlapping seats for one player. Check the original export.');
    for (const field of money) totals[field] += line[field];
    if (line.start && line.end) ms += line.end - line.start;
    end = line.end;
  }
  const complete = stints.every(s => s.start && s.end);
  return {
    ...totals, stints,
    start: first.start ? new Date(first.start).toISOString() : null,
    end: stints.every(s => s.end) ? new Date(Math.max(...stints.map(s => s.end))).toISOString() : null,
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
    const [buyIn, buyOut, stack, net] = money.map(key => amount(get(key), decimal));
    const expected = buyOut + stack - buyIn;
    if (Math.min(buyIn, buyOut, stack) < 0 || (get('net') && net !== expected)) {
      throw new Error('The ledger amounts do not balance. Check the buy-in, buy-out, stack and net columns.');
    }
    if (!grouped.has(id)) grouped.set(id, new Map());
    const seats = grouped.get(id);
    const prior = seats.get(start);
    if (prior && (prior.end !== end || prior.buyIn !== buyIn || prior.buyOut !== buyOut || prior.stack !== stack)) {
      throw new Error('The ledger has conflicting rows for one seat. Use a single export.');
    }
    seats.set(start, { id, name, start, end, buyIn, buyOut, stack, net: expected });
  }
  if (grouped.size > 501) throw new Error('Choose a ledger with at most 501 players.');
  const players = [...grouped.values()].map(seats => summarize([...seats.values()]));
  if (players.some(p => money.some(field => Math.abs(p[field]) > MAX_AMOUNT))) {
    throw new Error('A player’s ledger total is too large.');
  }
  return { players, decimal, gameId };
}

function tableId(name) {
  // Generic renamed files like "ledger_tuesday.csv" are not table IDs.
  return name?.match(/^poker[_ -]?now[_ -](?:log|ledger|hand[_ -]?history|replay)[_-]([A-Za-z0-9_-]+?)(?: \(\d+\))?\.(?:json|txt|csv)$/i)?.[1];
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
  return { ...ledger, players: Array.from(groups.values(), rows => {
    const totals = summarize(rows.flatMap(p => p.stints));
    const member = members.get(String(totals.id));
    return { ...totals, ids: rows.map(p => p.id), name: member?.name || totals.name };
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
    if (span && ((seat.end && span.min > Date.parse(seat.end)) || (seat.start && span.max < Date.parse(seat.start)))) continue;
    const prior = matches.find(row => row.id === seat.id);
    if (prior) { prior.count += p.count; continue; }
    matches.push({ ...seat, logId: p.id, count: p.count, verified: !!((table && ledgerTable) || (span && seat.start && seat.end)) });
  }
  if (!matches.length) return { error: found ? 'Session times do not overlap.' : 'No player IDs match between these files.' };
  return { matches, unit: [...units][0] };
}

// Do not copy source identifiers into a saved report. A player's first seat
// persists across a re-export after cashing out. Untimed ledgers fall back
// to the table identifier or a canonical snapshot independent of row order.
export async function ledgerSummary(ledger, player, unit, scale) {
  const { id, name, start, end, minutes } = player;
  const identity = start || ledger.gameId || tableId(ledger.fileName)
    || ledger.players.map(p => [p.id, p.end, p.buyIn, p.buyOut, p.stack]).sort();
  const input = new TextEncoder().encode(JSON.stringify(['PokerNow', id, identity]));
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', input));
  const key = Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
  if (ledger.players.some(p => money.some(k => Math.abs(p[k] * scale) > MAX_AMOUNT))) {
    throw new Error('The ledger total exceeds the limit. Check your units.');
  }
  const opponents = ledger.players.filter(p => p.id !== id).map(p => ({ name: p.name, net: p.net * scale }));
  return {
    key, label: 'PokerNow', unit, start, end, minutes, hero: name, opponents,
    buyIn: player.buyIn * scale, buyOut: player.buyOut * scale, stack: player.stack * scale, net: player.net * scale,
  };
}
