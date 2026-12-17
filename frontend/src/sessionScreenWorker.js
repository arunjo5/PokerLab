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

function readHand(hand, pivot, roster) {
  try {
    if (hand.players.some(p => !p || (p.name != null && typeof p.name !== 'string'))) return null;
    // A malformed deal with an unbounded turn would make replay try to
    // advance through nonexistent streets. Skip just that hand.
    for (const { payload } of hand.events) {
      if (payload.type === 9 && Array.isArray(payload.cards) && ![1, 2, 3].includes(payload.turn)) return null;
    }
    return convertHand(hand, pivot, roster);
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

  const { rawHands, exportHeroId, heroId } = input;
  const all = heroId === '__all__' || heroId == null;
  const pivot = all ? exportHeroId ?? null : heroId;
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
    if (!all && !hand.players.some(p => p?.id === pivot)) { absent++; return; }
    const h = readHand(hand, pivot, roster);
    if (!h?.valid || !Number.isFinite(h.number)) { skipped++; return; }
    const row = { ...h, handId: h.id || null, id: 'local-' + i, name: 'Hand #' + h.number };
    rows.push(row);
    screener?.add(row);
  }, options);
  const report = screener?.finish() ?? null;
  if (report) report.absent += absent;
  return { rows, report, skipped, total: indices.length };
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
