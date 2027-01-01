import { apiCall, jsonBody } from './api.js';
import { IMPORT_VERSION } from './saveSession.js';

const endpoint = '/api/sessions';

export async function listSessions(signal) {
  const result = await apiCall(endpoint + '?list=1', { signal });
  if (!result.ok || !Array.isArray(result.sessions)) throw new Error(result.error || 'Could not load sessions.');
  return result.sessions;
}

export async function writeSession(body, signal, onWait) {
  const result = await apiCall(endpoint, { method: 'POST', ...jsonBody(body), signal, retryLimit: 2, onWait });
  signal?.throwIfAborted();
  if (!result.ok) throw new Error(result.error || 'Could not update the session.');
  return result;
}

export async function checkExisting(hands, signal, onWait, gameKey) {
  const existing = new Map(), sessions = new Map();
  let currency;
  for (let i = 0; i < hands.length; i += 1000) {
    const handIds = hands.slice(i, i + 1000).map(h => h.handId);
    const result = await writeSession({ op: 'check', handIds, id: gameKey }, signal, onWait);
    if (!Array.isArray(result.existing)) throw new Error('Couldn’t check library space.');
    result.existing.forEach(id => existing.set(id, true));
    result.stored?.forEach(row => existing.set(row.handId, row));
    for (const { handIds = [], ...session } of result.sessions || []) {
      if (!sessions.has(session.id)) sessions.set(session.id, { ...session, deals: new Set() });
      handIds.forEach(id => sessions.get(session.id).deals.add(id));
      currency ??= session.currency;
    }
  }
  return { existing, sessions: [...sessions.values()], currency };
}

// Read every page before publishing results. A stale cursor must never
// produce a plausible-looking chart with part of the sample missing.
export async function reportHistory(session, signal) {
  const items = [], cursors = new Set(), counts = new Map();
  const params = new URLSearchParams(session ? { session } : {});
  for (;;) {
    const page = await apiCall(endpoint + '?' + params, { signal, retryLimit: 2 });
    signal?.throwIfAborted();
    if (!page.ok || !Array.isArray(page.items) || cursors.has(page.nextCursor)) {
      throw new Error(page.error || 'Could not load the complete session. Please refresh.');
    }
    for (const row of page.items) {
      const { id, expected, complete } = row.session || {};
      if (complete && expected != null) {
        const group = counts.get(id) || { expected, hands: new Set() };
        if (group.expected !== expected || group.hands.has(row.handId)) {
          throw new Error('Session changed while loading. Please refresh.');
        }
        group.hands.add(row.handId);
        counts.set(id, group);
      }
      items.push(row);
    }
    if (!page.nextCursor) {
      for (const group of counts.values()) {
        if (group.hands.size !== group.expected) throw new Error('Could not load the complete session. Please refresh.');
      }
      return items;
    }
    cursors.add(page.nextCursor);
    params.set('cursor', page.nextCursor);
  }
}

// A replay is an optional extension of one report hand. Keep standalone
// legacy imports until the corresponding full session has been imported.
export function mergeHistory(rows, items) {
  const byId = new Map(rows.map(r => [r.id, r]));
  const byKey = new Map(rows.filter(r => r.handId).map(r => [r.handId, r]));
  const results = [], seen = new Set();
  for (const item of items) {
    const { handId, session, replayId } = item;
    if (!session.complete || seen.has(handId)) continue;
    seen.add(handId);
    const saved = byId.get(replayId) || byKey.get(handId);
    if (saved) byId.delete(saved.id);
    // An older release may have saved a replay of a bomb pot. Leave it out.
    const row = item.insight === null ? null : saved;
    const opp = row?.stats?.opp || row?.replay?.stats?.opp;
    results.push({ ...row, ...item, id: row?.id || 'report-' + handId,
      stats: { ...item.stats, ...(opp && { opp }), ...(item.insight?.[2] && { unsettled: true }) }, archived: !row,
      createdAt: session.importedAt, label: item.name });
  }
  return [...results, ...byId.values()];
}

async function prepareReport(hands, signal, progress, replaces) {
  signal.throwIfAborted();
  const unavailable = () => {
    throw new Error('Could not load the report tools. Retry, or reload the page and import the file again.');
  };
  const local = async () => {
    const { buildReportItems } = await import('./reportData.js').catch(unavailable);
    signal.throwIfAborted();
    return buildReportItems(hands, null, false);
  };
  if (typeof Worker !== 'function' || !Worker.prototype?.addEventListener) return local();
  // A tab that lost its worker may be outdated. It must not replace a stored report.
  const fallback = async () => replaces ? unavailable() : local();
  let worker;
  try {
    worker = new Worker(new URL('./reportWorker.js', import.meta.url), { type: 'module' });
  } catch { return fallback(); }
  let abort;
  try {
    return await new Promise((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      worker.onmessage = ({ data }) => {
        if (data.items) resolve(data.items);
        else if (data.error) reject(new Error(data.error));
        else progress('Checking decisions', data.done, data.total);
      };
      worker.onmessageerror = () => reject(new Error('Could not prepare session statistics.'));
      // A deploy removes this file while the review is open.
      worker.onerror = event => { event.preventDefault(); resolve(fallback()); };
      worker.postMessage(hands);
    });
  } finally {
    signal.removeEventListener('abort', abort);
    worker.terminate();
  }
}

export async function saveReport({ replaces, currency, ...session }, hands, signal, progress, onPrepared, uploadId = crypto.randomUUID(), onWait, extras = []) {
  const records = [...await prepareReport(hands, signal, progress, replaces), ...extras];
  const expected = records.length, encoder = new TextEncoder();
  let offset = 0, receipt;
  while (offset < expected) {
    signal.throwIfAborted();
    const items = [];
    let bytes = 0;
    while (items.length < 500 && offset + items.length < expected) {
      const item = records[offset + items.length];
      const size = encoder.encode(JSON.stringify(item)).length + 1;
      if (items.length && bytes + size > 800 * 1024) break;
      items.push(item);
      bytes += size;
    }
    const final = offset + items.length === expected;
    progress('Saving statistics', offset, expected);
    receipt = await writeSession({ op: 'save', session: { ...session, importVersion: IMPORT_VERSION, ...(currency && { currency }) }, expected, offset, items, final,
      ...((offset || !final) && { uploadId }) }, signal, onWait);
    if (!receipt.id || (final && !receipt.complete)) throw new Error('Session incomplete. Retry with the full log.');
    session = { ...session, id: receipt.id, label: receipt.label || session.label };
    offset += items.length;
  }
  onPrepared?.(new Map(records.map(item => [item.handId, item])));
  return { ...session, hands: receipt?.hands };
}
