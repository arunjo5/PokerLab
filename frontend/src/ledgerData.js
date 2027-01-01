import { useEffect, useState } from 'react';
import { apiCall, jsonBody } from './api.js';
import { sessionIndex } from './reviewSession.js';

export async function readLedgers(filter, signal, onWait) {
  const records = [], seen = new Set();
  let cursor = '', pro = true;
  do {
    const query = cursor ? '?cursor=' + encodeURIComponent(cursor) : filter;
    const data = await apiCall('/api/bankroll' + query, { signal, retryLimit: 2, onWait });
    signal.throwIfAborted();
    if (!data.ok || !Array.isArray(data.records)) throw new Error(data.error || 'Couldn’t load your bankroll.');
    pro &&= data.plan === 'pro';
    records.push(...data.records);
    cursor = data.nextCursor;
    if (cursor && seen.has(cursor)) throw new Error('Couldn’t load the rest of your sessions.');
    seen.add(cursor);
  } while (cursor);
  return { pro, records };
}

// A game saved before two IDs were linked is stored under one of them, or once
// under each. Update the entry that has hands and drop the others.
export const linkedFirst = (a, b) => !!b.sessionId - !!a.sessionId;
export async function findLedgers({ key, aliases = [] }, signal, onWait) {
  const found = await Promise.all([key, ...aliases].map(k => readLedgers('?key=' + k, signal, onWait)));
  const [prior, ...spare] = found.flatMap(r => r.records).sort(linkedFirst);
  return { pro: found.every(r => r.pro), prior, spare };
}

export async function dropLedgers(records, signal, onWait) {
  for (const { key, updatedAt } of records) {
    const result = await ledgerWrite('DELETE', { key, version: updatedAt }, signal, onWait);
    if (!result.ok || !result.deleted) throw new Error(result.error || 'Couldn’t remove the earlier entry.');
  }
}

// A ledger can outlive the library selection. Only offer a link when there
// are still matching hands on this account or in the current tab.
export function useLedgers(filter = '', listSessions = false) {
  const [revision, setRevision] = useState(0);
  const [result, set] = useState(null);
  const key = JSON.stringify([filter, revision, listSessions]);
  useEffect(() => {
    const ac = new AbortController();
    const { signal } = ac;
    Promise.all([
      readLedgers(filter, signal),
      listSessions ? sessionIndex(signal).catch(() => null) : null,
    ]).then(([data, sessions]) => {
      if (!signal.aborted) set({ ...data, sessions, key });
    }).catch(error => { if (!signal.aborted) set({ key, error: error.message }); });
    return () => ac.abort();
  }, [filter, key, listSessions]);
  return { ...(result?.key === key && result), reload: () => setRevision(n => n + 1) };
}

// Postgres reorders object keys, and a later export can list the same rows in another order.
const results = rows => JSON.stringify((rows || []).map(p => [p.name, p.net]).sort());
// An empty list means the plan can't save opponents, not that they are gone.
export const sameOpponents = (next, saved) => !next?.length || results(next) === results(saved);

// JSON numbers are stored with 16 digits, so minutes can come back with another last digit.
export const sameField = (key, a, b) => a === b || (key === 'minutes' && Math.abs(a - b) < 1e-6);

export function ledgerWrite(method, data, signal, onWait) {
  return apiCall('/api/bankroll', { method, signal, retryLimit: signal ? 2 : 0, onWait, ...jsonBody(data) });
}

export function ledgerPayload(ledger, sessionId, pro, prior) {
  const { key, label, hero, unit, start, end, minutes, buyIn, buyOut, stack, net, opponents } = ledger;
  return {
    record: { key: prior?.key || key, label, hero, unit, start, end, minutes, buyIn, buyOut, stack, net,
      opponents: pro ? opponents : [], sessionId: sessionId || null },
    version: prior?.updatedAt || null,
  };
}
