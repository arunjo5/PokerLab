import { runScreen } from './sessionScreenWorker.js';

export function screenFile(parsed, heroId, options) {
  return screen({ rawHands: parsed.rawHands, exportHeroId: parsed.exportHeroId, heroId, identity: options?.identity }, options);
}

export function screenRows(rows, player, options) {
  return screen({ rows, player }, options);
}

// PokerNow logs name no currency, so their cash reads as dollars. Imported again
// without a ledger, a game keeps the currency that was chosen for it before.
export function inCurrency(scan, currency) {
  const { rows, table, report, extras } = scan;
  const cash = row => (row.replay?.setup || row.stats).cents;
  if (!currency || scan.ledger || scan.textHistory || ![...rows, ...extras].some(cash)) return scan;
  const signed = text => text && text.replaceAll('$', currency);
  function change(row) {
    if (!cash(row)) return row;
    if (!row.replay) return { ...row, stats: { ...row.stats, currency } };
    const { replay, summary, unit } = row;
    return { ...row, replay: { ...replay, setup: { ...replay.setup, currency } }, ...(unit && { unit: currency }),
      summary: { ...summary, stakes: signed(summary.stakes), potLabel: signed(summary.potLabel) } };
  }
  return { ...scan, rows: rows.map(change), table: table?.map(change), extras: extras.map(change),
    report: report && { ...report, hands: report.hands.map(change), ranked: report.ranked.map(change) } };
}

// Each file/player selection owns its worker. Changing either can cancel a
// scan immediately, without allowing an earlier report to replace a new one.
async function screen(input, { signal, onProgress } = {}) {
  signal?.throwIfAborted();
  const fallback = () => runScreen(input, { signal, onProgress, yieldBetweenBatches: true });
  if (typeof Worker !== 'function' || !Worker.prototype?.addEventListener) return fallback();

  let worker;
  try {
    worker = new Worker(new URL('./sessionScreenWorker.js', import.meta.url), { type: 'module' });
  } catch {
    return fallback();
  }

  let abort;
  try {
    return await new Promise((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal?.addEventListener('abort', abort, { once: true });
      worker.onmessage = ({ data }) => {
        if (data.type === 'progress') onProgress?.(data.done, data.total);
        if (data.type === 'done') resolve(data.result);
        if (data.type === 'error') reject(new Error(data.message));
      };
      worker.onmessageerror = () => reject(new Error('Could not read the session review.'));
      // Some browsers accept the constructor but cannot load module workers.
      worker.onerror = event => {
        event.preventDefault();
        resolve(fallback());
      };
      worker.postMessage(input);
    });
  } finally {
    signal?.removeEventListener('abort', abort);
    worker.terminate();
  }
}
