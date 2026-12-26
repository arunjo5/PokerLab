import { runScreen } from './sessionScreenWorker.js';

export function screenFile(parsed, heroId, options) {
  return screen({ rawHands: parsed.rawHands, exportHeroId: parsed.exportHeroId, heroId, identity: options?.identity }, options);
}

export function screenRows(rows, player, options) {
  return screen({ rows, player }, options);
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
