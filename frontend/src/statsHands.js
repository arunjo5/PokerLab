// every imported hand for the stats page and the solver's opponent profiles.
// rows the server sends with a replay still need analysing (missing or older
// stats); the result is written back. cached per signed-in user.
import { mergeHistory, reportHistory } from './sessionArchive.js';
import { useSyncExternalStore } from 'react';
import { apiCall, jsonBody } from './api.js';
import { analyzeHand, inferHeroName, heroSeatByName } from './sessionStats.js';
import { newestFirst } from './historyDates.js';

const cache = { key: null, items: null, revision: 0 };
const listeners = new Set();
function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Imports, pruning and deletions can change both the chart and the opponent list.
export function invalidateStatsHands() {
  cache.key = null;
  cache.items = null;
  cache.revision++;
  listeners.forEach(listener => listener());
}

export function useStatsRevision() {
  return useSyncExternalStore(subscribe, () => cache.revision);
}
const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export function cachedStatsHands(key) {
  return key && cache.key === key ? cache.items : null;
}

export async function loadStatsHands(key, onProgress = () => {}, signal) {
  const revision = cache.revision;
  let items = [], history = false;
  let cursor = null;
  do {
    const res = await apiCall(`/api/stats/hands?limit=${history ? 500 : 100}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { retryLimit: 2, signal });
    signal?.throwIfAborted();
    if (revision !== cache.revision) return [];
    if (!res.ok) throw Object.assign(new Error(res.error || 'Could not load hands'), { code: res.code });
    history ||= !!res.sessionHistory;
    for (const h of res.hands || []) items.push(h);
    cursor = res.nextCursor || null;
    onProgress(`Loading hands… ${items.length.toLocaleString('en-US')}`);
  } while (cursor);
  items.sort(newestFirst); // pages come in the order of saving

  const stale = items.filter(it => it.replay);
  if (stale.length) {
    onProgress(`Analyzing ${plural(stale.length, 'older hand', 'older hands')}…`);
    const heroName = inferHeroName(stale.map(it => it.replay));
    const computed = [];
    for (const it of stale) {
      const seat = it.replay.hero != null ? it.replay.hero : heroSeatByName(it.replay, heroName);
      const stats = analyzeHand(it.replay, seat);
      if (stats) { it.stats = stats; computed.push({ id: it.id, stats }); }
      else delete it.stats;
      delete it.replay;
    }
    for (let i = 0; i < computed.length; i += 100) {
      signal?.throwIfAborted();
      if (revision !== cache.revision) return [];
      const res = await apiCall('/api/stats/backfill', { method: 'POST', ...jsonBody({ items: computed.slice(i, i + 100) }) });
      if (!res.ok) break; // the rest is stored on a later visit
    }
  }
  if (history) items = mergeHistory(items, await reportHistory(null, signal));
  if (revision === cache.revision) { cache.key = key; cache.items = items; }
  return items;
}
