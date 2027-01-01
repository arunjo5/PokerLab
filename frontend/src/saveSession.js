import { fetchBatch, jsonBody } from './api.js';
import { analyzeHand } from './sessionStats.js';

// Raise this whenever a hand history is read or scored differently. Reports
// with a lower number ask for a new import, which also corrects saved replays.
export const IMPORT_VERSION = 1;
const MAX_HANDS = 100;
const MAX_BYTES = 800 * 1024;
const TOO_LARGE = new Error('A hand is too large to save. Remove it from the selection and try again.');
const payload = (items, reported) => ({ preserveExisting: true, reported, items });

function itemFor({ replay, name, number }, handId, session) {
  const seats = replay.setup?.seats || [];
  return {
    handId, name: name || `Hand #${number}`,
    players: seats.map(s => s.cards?.length === 2 ? { kind: 'hand', hand: s.cards } : null),
    board: replay.board || [], odds: {}, isReplay: true, favorite: false,
    replay: { ...replay, session, importVersion: IMPORT_VERSION, stats: analyzeHand(replay) },
  };
}

// Calculate stats and measure UTF-8 bytes only as each request is needed.
function* batches(groups, session, reported) {
  const encoder = new TextEncoder();
  const overhead = JSON.stringify(payload([], reported)).length;
  let items = [], bytes = overhead;
  for (const [handId, [row]] of groups) {
    const item = itemFor(row, handId, session);
    const size = encoder.encode(JSON.stringify(item)).length;
    if (items.length && (items.length === MAX_HANDS || bytes + 1 + size > MAX_BYTES)) {
      yield items;
      items = [];
      bytes = overhead;
    }
    if (overhead + size > MAX_BYTES) throw TOO_LARGE;
    bytes += (items.length ? 1 : 0) + size;
    items.push(item);
  }
  if (items.length) yield items;
}

function validLimit(limit) {
  return (limit?.plan === 'free' || limit?.plan === 'pro') &&
    Number.isInteger(limit.cap) && limit.cap > 0 && Number.isInteger(limit.used) && limit.used >= 0 &&
    limit.atCap === (limit.used >= limit.cap);
}

// An aggregate count cannot tell Review which saved hand to link to.
function confirmed(data, items) {
  if (!validLimit(data?.limit) || data.dropped !== 0 ||
      !Array.isArray(data.stored) || data.stored.length !== items.length) return false;
  const requested = new Set(items.map(item => item.handId));
  const ids = new Set();
  let duplicates = 0;
  for (const row of data.stored) {
    if (!requested.delete(row?.handId) || typeof row.id !== 'string' || !row.id.trim() ||
        ids.has(row.id) || typeof row.duplicate !== 'boolean') return false;
    ids.add(row.id);
    if (row.duplicate) duplicates++;
  }
  return data.duplicates === duplicates && data.saved === items.length - duplicates;
}

function saveError(response, data) {
  if (response.status === 401) return 'Sign in again to save the remaining hands.';
  if (response.status === 413 || (response.status === 400 && data?.error === 'Field too large')) return TOO_LARGE.message;
  // Without a code, another account signed in.
  if (response.status === 409 && (!data?.code || data.code === 'session_conflict') && data?.error) return data.error;
  if (response.status === 409 && data?.code === 'over_cap') return 'Your history exceeds your plan. Make space before saving.';
  if (response.status === 409) return 'Select fewer hands or make space in your history.';
  if (response.status === 429) {
    const wait = Number(response.headers?.get('Retry-After'));
    return wait > 0 ? `Too many saves. Try again in ${wait} second${wait === 1 ? '' : 's'}.` : 'Too many saves. Try again shortly.';
  }
  return 'Could not save the remaining hands. Please try again.';
}

export async function saveSession(rows, session, { signal, onProgress, retryLimit, onWait, reported = false } = {}) {
  const stored = new Map(), groups = new Map();
  let limit = null;
  const result = error => ({ stored, limit, error, failed: rows.filter(row => !stored.has(row.id)) });
  if (signal?.aborted) return result('Saving stopped.');
  // Keep the same identity on a retry, even after an ambiguous network failure.
  for (const row of rows) {
    const key = row.handId || `local:${session.id}:${row.id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  try {
    for (const items of batches(groups, session, reported)) {
      if (signal?.aborted) return result('Saving stopped.');
      const response = await fetchBatch('/api/searches/import', { retryLimit, onWait,
        method: 'POST', credentials: 'include', signal, ...jsonBody(payload(items, reported)),
      });
      const data = await response.json().catch(() => null);
      if (signal?.aborted) return result('Saving stopped.');
      if (!response.ok) {
        if (validLimit(data?.limit)) limit = data.limit;
        return result(saveError(response, data));
      }
      if (!confirmed(data, items)) return result('Could not confirm the remaining saves. Please retry.');
      limit = data.limit;
      for (const { handId, id, duplicate } of data.stored) {
        groups.get(handId).forEach((row, i) => stored.set(row.id, { handId, id, duplicate: duplicate || i > 0 }));
      }
      onProgress?.(stored.size, rows.length);
    }
    return result(null);
  } catch (error) {
    if (error === TOO_LARGE) return result(error.message);
    return result(signal?.aborted ? 'Saving stopped.' : 'Could not save the remaining hands. Please try again.');
  }
}
