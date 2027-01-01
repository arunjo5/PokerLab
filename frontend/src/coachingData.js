import { useEffect, useState } from 'react';
import { sessionHands, unitFor } from './reviewSession.js';
import { useStatsRevision } from './statsHands.js';
import { newestFirst } from './historyDates.js';
import { analyzeCoaching } from './coachingInsights.js';

export function groupImports(rows) {
  const groups = new Map();
  // Reports are paged by hand ID, but examples and lists start with the latest hands.
  for (const row of [...rows].sort(newestFirst)) {
    // The report comes from the latest import. An older replay can have another unit or lack the currency.
    const unit = unitFor(row.stats ? { setup: row.stats } : row.replay);
    if (!groups.has(unit)) groups.set(unit, []);
    groups.get(unit).push(row);
  }
  return new Map([...groups].sort((a, b) => b[1].length - a[1].length));
}

// Work off the main thread on large libraries. Never display a partial
// finding or a result produced for an old account, currency or plan.
export async function runAnalysis(rows, options, signal) {
  signal.throwIfAborted();
  // Imported with this file: a release removes files that an open tab has not loaded yet.
  const local = async () => analyzeCoaching(rows, options);
  if (typeof Worker !== 'function' || !Worker.prototype?.addEventListener) return local();
  let worker;
  try {
    worker = new Worker(new URL('./coachingWorker.js', import.meta.url), { type: 'module' });
  } catch { return local(); }
  let cancel;
  try {
    return await new Promise((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
      worker.onerror = event => { event.preventDefault(); resolve(local()); };
      worker.onmessageerror = () => reject(new Error('Could not read the analysis.'));
      worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.analysis);
      worker.postMessage({ rows, options });
    });
  } finally {
    worker.terminate();
    signal.removeEventListener('abort', cancel);
  }
}

// A full Pro library can span many pages. Reuse it briefly across Training,
// the analytics tabs and replay returns, in memory in this app instance only.
export function useSavedImports(account, pro, enabled, cache) {
  const revision = useStatsRevision();
  const [refresh, setRefresh] = useState(0);
  const [state, setState] = useState(null);
  const scope = JSON.stringify([account, pro, revision]);
  const key = JSON.stringify([scope, refresh, enabled]);
  useEffect(() => {
    if (!enabled) return;
    const prior = cache?.current;
    if (prior?.scope === scope && Date.now() - prior.time < 120000) {
      setState({ key, ...prior.value });
      return;
    }
    if (cache) cache.current = null;
    const ac = new AbortController();
    const report = value => { if (!ac.signal.aborted) setState({ key, ...value }); };
    sessionHands(null, ac.signal, count => report({ count })).then(({ rows, analytics, previewLimit }) => {
      if (ac.signal.aborted) return;
      const value = { groups: groupImports(analytics || rows), paid: pro && previewLimit === null };
      if (cache) cache.current = { scope, value, time: Date.now() };
      report(value);
    }).catch(() => report({ error: 'Couldn’t load your saved hands.' }));
    return () => ac.abort();
  }, [key, scope, enabled, pro, cache]);
  function reload() {
    if (cache) cache.current = null;
    setRefresh(n => n + 1);
  }
  return { ...(state?.key === key ? state : null), reload };
}

export function useAnalysis(rows, pro, sessionReport = false) {
  const [state, setState] = useState(null);
  useEffect(() => {
    if (!rows) return;
    const ac = new AbortController();
    runAnalysis(rows, { pro, sessionReport }, ac.signal).then(result => {
      if (!ac.signal.aborted) setState({ rows, pro, result });
    }).catch(() => {
      if (!ac.signal.aborted) setState({ rows, pro, error: 'Couldn’t analyze these hands.' });
    });
    return () => ac.abort();
  }, [rows, pro, sessionReport]);
  return state && state.rows === rows && state.pro === pro ? state : {};
}
