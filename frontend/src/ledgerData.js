import { useEffect, useState } from 'react';
import { apiCall, jsonBody } from './api.js';
import { sessionIndex } from './reviewSession.js';

export async function readLedgers(filter, signal) {
  const records = [], seen = new Set();
  let cursor = '', pro = true;
  do {
    const query = cursor ? '?cursor=' + encodeURIComponent(cursor) : filter;
    const data = await apiCall('/api/bankroll' + query, { signal, retryLimit: 2 });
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

export function ledgerWrite(method, data, signal) {
  return apiCall('/api/bankroll', { method, signal, retryLimit: signal ? 2 : 0, ...jsonBody(data) });
}

export function ledgerPayload(ledger, sessionId, pro, prior) {
  const { key, label, hero, unit, start, end, minutes, buyIn, buyOut, stack, net, opponents } = ledger;
  return {
    record: { key, label, hero, unit, start, end, minutes, buyIn, buyOut, stack, net,
      opponents: pro ? opponents : [], sessionId: sessionId || null },
    version: prior?.updatedAt || null,
  };
}
