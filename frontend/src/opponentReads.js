import { aggregateOpponents, OPP } from './sessionStats.js';
import { cachedStatsHands, loadStatsHands } from './statsHands.js';
import { directoryRequest, loadObservations } from './playerDirectory.js';
import { opponentProfiles } from './opponentProfiles.js';

// The same hand can be saved both as a replay and in the compact table
// history. Count it once. Pre-linking imports have no reliable identity
// mapping, so keep their samples distinct from confirmed profiles.
export function riverReads(items, directory, archive) {
  const observed = new Set(archive.map(h => h.handKey));
  const labels = new Map();
  for (const p of directory) {
    const name = p.name.slice(0, 40);
    labels.set(name, (labels.get(name) || 0) + 1);
  }
  const list = opponentProfiles([], { directory, archive }).map(p => {
    const name = p.name.slice(0, 40);
    const unique = labels.get(name) === 1 ? name : name.slice(0, 31) + ' · ' + p.key.slice(-6);
    return {name: unique, hands:p.hands, ...p.streets[3]};
  });
  const linked = new Map(list.map(p => [p.name,p]));
  const extra = aggregateOpponents(items.filter(h => h.observationKey && !observed.has(h.observationKey)));
  for (const p of extra) {
    const prior = linked.get(p.name);
    if (prior) for (const k of Object.keys(OPP)) prior[k] += p[k];
    else { linked.set(p.name,p); list.push(p); }
  }
  for (const p of aggregateOpponents(items.filter(h => !h.observationKey))) {
    if (linked.has(p.name)) p.name = p.name.slice(0, 29) + ' · unlinked';
    list.push(p);
  }
  return list.sort((a,b) => b.hands - a.hands || a.name.localeCompare(b.name));
}

const reads = new WeakMap();
export async function loadOpponentReads(account) {
  const items = cachedStatsHands(account) || await loadStatsHands(account);
  const hit = reads.get(items);
  if (hit?.until > Date.now()) return hit.list;
  // An older server may have saved-hand stats but no identity endpoints.
  const signal = new AbortController().signal;
  const directory = await directoryRequest(null,signal).catch(() => null);
  const archive = directory?.profiles.length ? await loadObservations(signal) : [];
  const list = directory?.profiles.length ? riverReads(items,directory.profiles,archive) : aggregateOpponents(items);
  if (directory) reads.set(items, { list, until: Date.now()+120000 });
  return list;
}
