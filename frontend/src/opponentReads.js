import { aggregateOpponents, OPP } from './sessionStats.js';
import { cachedStatsHands, loadStatsHands } from './statsHands.js';
import { directoryRequest, loadObservations } from './playerDirectory.js';
import { archivedRivers } from './opponentProfiles.js';
import { cutName } from './handFormat.js';

// The same hand can be saved both as a replay and in the compact table
// history. Count it once. Pre-linking imports have no reliable identity
// mapping, so keep their samples distinct from confirmed profiles.
export function riverReads(items, directory, archive) {
  const observed = new Set(archive.map(h => h.handKey));
  const labels = new Map();
  for (const p of directory) {
    const name = cutName(p.name, 40);
    labels.set(name, (labels.get(name) || 0) + 1);
  }
  const list = archivedRivers(directory, archive).map(({key,name,...totals}) => {
    const short = cutName(name, 40);
    const unique = labels.get(short) === 1 ? short : cutName(short, 31) + ' · ' + key.slice(-6);
    return {name: unique, ...totals};
  });
  const linked = new Map(list.map(p => [p.name,p]));
  function add(p) {
    const prior = linked.get(p.name);
    if (prior) for (const k of Object.keys(OPP)) prior[k] += p[k];
    else { linked.set(p.name,p); list.push(p); }
  }
  aggregateOpponents(items.filter(h => h.observationKey && !observed.has(h.observationKey))).forEach(add);
  for (const p of aggregateOpponents(items.filter(h => !h.observationKey))) {
    if (linked.has(p.name) || labels.has(p.name)) p.name = cutName(p.name, 29) + ' · unlinked';
    add(p);
  }
  return list.sort((a,b) => b.hands - a.hands || a.name.localeCompare(b.name));
}

// Both the trainer and the solver start from the complete sample. Keep
// exact-size alternatives separate and pass only the chosen counts into
// the solve, so saving a spot never copies the rest of the profile.
export function opponentSamples(items, directory, archive) {
  const reads = riverReads(items, directory, archive);
  const tables = new Map();
  function group(n, field, row) {
    if (!Number.isInteger(n) || n < 2 || n > 10) return;
    if (!tables.has(n)) tables.set(n, { items:[], archive:[] });
    tables.get(n)[field].push(row);
  }
  const tracked = new Set(archive.map(h => h.handKey));
  for (const row of items) {
    if (row.stats?.opp && !tracked.has(row.observationKey)) group(row.stats.players, 'items', row);
  }
  for (const row of archive) group(row.seats.length, 'archive', row);
  if (tables.size < 2) return reads;
  const byName = new Map(reads.map(r => [r.name,r]));
  for (const [n, group] of tables) {
    for (const row of riverReads(group.items, directory, group.archive)) {
      const player = byName.get(row.name);
      if (player) (player.tables ??= {})[n] = row;
    }
  }
  return reads;
}

export const tableLabel = count => Number(count) === 2 ? 'Heads-up game' : count + '-handed';

export function selectedRead(player, count) {
  if (!player) return null;
  if (!player.tables && !count) return player;
  const { tables, ...all } = player;
  return count ? tables?.[count] ?? null : all;
}

const reads = new WeakMap();
export async function loadOpponentReads(account) {
  const items = cachedStatsHands(account) || await loadStatsHands(account);
  const hit = reads.get(items);
  if (hit?.until > Date.now()) return hit.list;
  // An older server may have saved-hand stats but no identity endpoints.
  const signal = new AbortController().signal;
  // Any other failure would quietly leave out the table history.
  const directory = await directoryRequest(null,signal).catch(e => {
    if (e.status === 404) return null;
    throw e;
  });
  const archive = directory?.profiles.length ? await loadObservations(signal) : [];
  const list = opponentSamples(items, directory?.profiles || [], archive);
  if (directory) reads.set(items, { list, until: Date.now()+120000 });
  return list;
}
