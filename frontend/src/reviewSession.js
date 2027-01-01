// Review a single import, never an opponent's hand inferred from showdown cards.
import { apiCall, jsonBody } from './api.js';
import { listSessions, mergeHistory, reportHistory } from './sessionArchive.js';
import { screenHand } from './handReview.js';
import { handLabel } from './sessionStats.js';
import { CURRENCIES } from './handFormat.js';
import { newestFirst } from './historyDates.js';

const endpoint = '/api/stats/review';
export const FREE_PICKS = 5;

export async function sessionIndex(signal) {
  return (await listSessions(signal)).filter(s => s.hands > 0 || s.complete === false);
}

// Without a session filter the same account-scoped endpoint pages through
// all saved imports. Never use partial pages for a coaching recommendation.
export async function sessionHands(session, signal, onProgress) {
  const byId = new Map(), cursors = new Set();
  let cursor = '', previewLimit = null, history = false;
  do {
    const query = new URLSearchParams(session == null ? {} : { session });
    if (cursor) query.set('cursor', cursor);
    if (history) query.set('limit', '500');
    const params = query.toString();
    const page = await apiCall(params ? endpoint + '?' + params : endpoint, { signal, retryLimit: 2 });
    signal?.throwIfAborted();
    if (!page.ok || !Array.isArray(page.hands)) throw new Error(page.error || 'Could not load this session.');
    history ||= !!page.sessionHistory;
    if (page.previewLimit !== null) previewLimit = FREE_PICKS;
    for (const h of page.hands) byId.set(h.id, h);
    onProgress?.(byId.size);
    cursor = page.nextCursor;
    if (cursor && cursors.has(cursor)) throw new Error('Could not finish loading this session.');
    cursors.add(cursor);
  } while (cursor && !signal?.aborted);
  const rows = [...byId.values()].sort(newestFirst); // pages come in the order of saving
  if (history) {
    const items = await reportHistory(session, signal);
    if (items.length) {
      const analytics = mergeHistory(rows, items);
      // A saved report covers only its measured hands, not extra replays.
      return { rows, analytics: session == null ? analytics : analytics.filter(r => r.stats), previewLimit };
    }
  }
  return { rows, previewLimit };
}

export function saveReviewFlag(id, hero, flagged, options) {
  return apiCall(endpoint, { method: 'PATCH', ...jsonBody({ id, hero, flagged }), ...options });
}

function seats(replay) {
  return Array.isArray(replay?.setup?.seats) ? replay.setup.seats : [];
}

function playerKey(replay, i) {
  // Unattributed imports can have repeated display names. New logs keep
  // import-local player numbers, without saving the site's account IDs.
  const id = replay.roster?.[i];
  if (Number.isInteger(id)) return 'id:' + id;
  const name = seats(replay)[i]?.name;
  return typeof name === 'string' && name.trim() ? 'name:' + name.trim() : null;
}

export function reviewPlayers(rows) {
  const names = new Map();
  for (const { replay } of rows) {
    const seat = seats(replay)[replay?.hero];
    if (Number.isInteger(replay?.hero) && seat) {
      const name = String(seat.name || 'Imported player');
      names.set(name, 1 + (names.get(name) || 0));
    }
  }
  // A pivot selected at import is authoritative, even if the name changed.
  if (names.size) return { hero: [...names].sort((a, b) => b[1] - a[1])[0][0], choices: [] };

  const roster = new Map();
  for (const { replay } of rows) {
    if (replay?.heroAbsent) continue;
    seats(replay).forEach((seat, i) => {
      const key = playerKey(replay, i);
      if (!key || !seat) return;
      const player = roster.get(key) || { key, label: String(seat.name || 'Unknown'), count: 0 };
      player.count++;
      roster.set(key, player);
    });
  }
  const choices = [...roster.values()].sort((a, b) => b.count - a.count);
  const used = new Map();
  for (const player of choices) {
    const label = player.label;
    const n = 1 + (used.get(label) || 0);
    if (n > 1) player.label += ' (' + n + ')';
    used.set(label, n);
  }
  return { hero: null, choices };
}

export function unitFor(replay) {
  const s = replay?.setup;
  if (!s?.cents) return 'chips';
  return CURRENCIES.includes(s.currency) ? s.currency : '$';
}

function seatFor(replay, player) {
  if (replay?.heroAbsent) return null;
  if (!player) return Number.isInteger(replay?.hero) ? replay.hero : null;
  const matches = seats(replay).map((_, i) => i).filter(i => playerKey(replay, i) === player);
  return matches.length === 1 ? matches[0] : null;
}

// Accumulate one player across an entire session, including files that arrive
// in batches. Only rank once all of the hands are available.
export function sessionScreener(player = null) {
  const hands = [];
  let absent = 0, skipped = 0;
  function add(row) {
    if (!row?.replay) { skipped++; return; }
    const r = row.replay, hero = seatFor(r, player);
    const seat = seats(r)[hero];
    if (hero == null || !seat || seat.sittingOut || seat.sitOut || seat.dealtIn === false) { absent++; return; }
    const result = screenHand(r, hero);
    if (!result) { skipped++; return; }
    const best = result.decisions.reduce((top, d) => !top || d.score >= top.score ? d : top, null);
    hands.push({ ...row, ...result, hero, seat, best, label: handLabel(row.name),
      marked: r.reviewFlags?.[hero] === true, unit: unitFor(r) });
  }
  function finish() {
    const ranked = hands.filter(h => h.best?.score > 0).sort((a, b) =>
      b.best.score - a.best.score ||
      b.best.pot / b.replay.setup.bb - a.best.pot / a.replay.setup.bb ||
      String(a.id).localeCompare(String(b.id)));
    return { hands, ranked, absent, skipped };
  }
  return { add, finish };
}

export function screenSession(rows, player = null) {
  const screener = sessionScreener(player);
  for (const row of rows) screener.add(row);
  return screener.finish();
}

export function reviewAmount(value, unit, signed = false) {
  if (!Number.isFinite(value)) return '—';
  const sign = value < 0 ? '−' : signed && value > 0 ? '+' : '';
  const money = unit !== 'chips';
  const digits = money ? 2 : 0;
  return sign + (money ? unit : '') + Math.abs(value / (money ? 100 : 1))
    .toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: 2 });
}
