import { makeDrill, gradeDrill } from './trainingCatalog.js';
import { personalDrill, gradePersonal } from './trainingPersonal.js';
import { screenHand } from './handReview.js';
import { apiCall } from './api.js';
import { FREE_PICKS } from './reviewSession.js';

export function makeSet(mode, config, count, seed) {
  return Array.from({ length: count }, (_, index) => ({
    mode, key: mode + ':' + seed + ':' + index, ref: { config, index, seed },
  }));
}

export function personalSet(rows, pro, temporary) {
  const entries = [];
  const seen = new Set();
  for (const row of (pro ? rows : rows.slice(0, FREE_PICKS))) {
    if (!row.best || row.seat?.cards?.length !== 2 || row.hero > 9) continue;
    const handId = temporary ? temporary.stored.get(row.id)?.id : row.id;
    if (!handId && !temporary) continue;
    const key = [handId || temporary.session.id + ':' + row.id, row.hero, row.best.frame].join(':');
    if (seen.has(key)) continue;
    const drill = personalDrill(row);
    if (!drill) continue;
    seen.add(key);
    entries.push({ mode: 'personal', key: 'hand:' + key, local: !handId,
      ref: handId ? { handId, hero: row.hero, frame: row.best.frame } : null, drill });
  }
  return entries;
}

export function exercise(entry) {
  if (entry.drill) return entry.drill;
  const { config, seed, index } = entry.ref;
  return { ...makeDrill(entry.mode, config, seed, index), config };
}

// Rehydrate only the saved hands in the selected practice set. Temporary
// replays are never posted or copied into the training history.
export async function loadExercise(entry, signal, onWait) {
  if (entry.mode !== 'personal' || entry.drill) {
    // Saved settings may no longer match any exercise.
    try { return exercise(entry); } catch { return null; }
  }
  const { handId, hero, frame } = entry.ref;
  const data = await apiCall('/api/searches/' + encodeURIComponent(handId), { signal, retryLimit: 2, onWait });
  if (data.status === 404) return null; // deleted since the mistake bank was loaded
  if (!data.ok) throw new Error(data.error);
  const replay = data.search?.replay;
  const result = screenHand(replay, hero);
  if (!result) return null;
  const best = result.decisions.find(d => d.frame === frame);
  if (!best) return null;
  return personalDrill({ ...data.search, ...result, replay, hero, best, seat: replay.setup.seats[hero] }, frame);
}

export function grade(drill, answer) {
  return drill.mode === 'personal' ? gradePersonal(drill, answer) : gradeDrill(drill, answer);
}
