import { dealtIn } from './handFormat.js';
import { handDate, timestamp } from './historyDates.js';
import { convertHand, isHoldemDeal } from './pokernowImport.js';
import { sessionScreener } from './reviewSession.js';

const BATCH_SIZE = 100;

async function processBatches(items, visit, { signal, onProgress, yieldBetweenBatches }) {
  for (let start = 0; start < items.length; start += BATCH_SIZE) {
    signal?.throwIfAborted();
    const end = Math.min(start + BATCH_SIZE, items.length);
    for (let i = start; i < end; i++) visit(items[i]);
    onProgress?.(end, items.length);
    if (yieldBetweenBatches && end < items.length) await new Promise(resolve => setTimeout(resolve, 0));
  }
  signal?.throwIfAborted();
}

function readHand(hand, pivot, roster, members) {
  try {
    if (hand.players.some(p => !p || (p.name != null && typeof p.name !== 'string'))) return null;
    // A malformed deal with an unbounded turn would make replay try to
    // advance through nonexistent streets. Skip just that hand.
    for (const { payload } of hand.events) {
      if (payload.type === 9 && Array.isArray(payload.cards) && ![1, 2, 3].includes(payload.turn)) return null;
    }
    return convertHand(hand, pivot, roster, members);
  } catch {
    return null;
  }
}

export async function runScreen(input, options = {}) {
  if (input.rows) {
    const screener = sessionScreener(input.player);
    await processBatches(input.rows, screener.add, options);
    return screener.finish();
  }

  const { rawHands, exportHeroId, heroId, identity } = input;
  const { members, observe, fallback, gameId } = identity || {};
  const table = [], seen = new Set();
  let duplicates = 0;
  const all = heroId === '__all__' || heroId == null;
  const pivot = observe ? null : all ? exportHeroId ?? null : heroId;
  const group = members?.get(String(pivot))?.group;
  const screener = pivot == null ? null : sessionScreener();
  // Anonymous logs use one roster for the entire file, even when players
  // switch seats between batches or share a display name.
  const roster = pivot == null ? new Map() : null;
  const indices = [], rows = [];
  rawHands.forEach((h, i) => {
    if (isHoldemDeal(h)) indices.push(i);
  });

  let absent = 0, skipped = 0;
  await processBatches(indices, i => {
    const hand = rawHands[i];
    const player = group && hand.players.find(p => dealtIn(p) && members.get(String(p.id))?.group === group);
    const seatId = player?.id ?? pivot;
    const included = all || observe || hand.players.some(p => p?.id === seatId && (!members?.size || dealtIn(p)));
    if (!included && !members?.size) { absent++; return; }
    const h = readHand(hand, seatId, roster, members);
    if (!h?.valid || !Number.isFinite(h.number)) { skipped++; return; }
    const playedAt = handDate(hand) || timestamp(fallback);
    const key = h.id || (gameId ? String(gameId) + ':' + h.number : null);
    if (key && seen.has(key)) { duplicates++; return; }
    if (key) seen.add(key);
    const row = { ...h, handId: key, id: 'local-' + i, name: 'Hand #' + h.number };
    if (identity || playedAt) row.replay.playedAt = playedAt;
    if (members?.size) table.push(row);
    if (!included) { absent++; return; }
    rows.push(row);
    screener?.add(row);
  }, options);
  const report = screener?.finish() ?? null;
  if (report) report.absent += absent;
  return { rows, report, skipped, total: indices.length,
    ...(identity && { table, duplicates, observe }) };
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = async ({ data }) => {
    try {
      const onProgress = (done, total) => self.postMessage({ type: 'progress', done, total });
      const result = await runScreen(data, { onProgress });
      self.postMessage({ type: 'done', result });
    } catch (error) {
      self.postMessage({ type: 'error', message: error.message });
    }
  };
}
