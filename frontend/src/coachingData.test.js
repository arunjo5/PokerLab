import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.doUnmock('./coachingInsights.js');
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('analyzes in the page after a release removed the analysis files', async () => {
  vi.resetModules();
  const { runAnalysis } = await import('./coachingData.js');
  // Neither file can be fetched any more in a tab that was opened before the release.
  vi.doMock('./coachingInsights.js', () => { throw new TypeError('Failed to fetch dynamically imported module'); });
  const terminate = vi.fn();
  vi.stubGlobal('Worker', class extends EventTarget {
    postMessage() { this.onerror(new Event('error')); }
    terminate() { terminate(); }
  });
  const cards = text => text.match(/../g).map(([v, s]) => ({ v, s }));
  const replay = { hero: 0, board: [], won: { 1: 3 }, setup: { sb: 1, bb: 2, seats: [
    { pos: 'BTN', stack: 100, cards: cards('7c2d') }, { pos: 'BB', stack: 100 },
  ] }, actions: [{ seat: 0, type: 'fold', street: 0 }] };
  const rows = [{ id: 'h1', name: 'Hand #1', replay }];
  await expect(runAnalysis(rows, { pro: true }, new AbortController().signal)).resolves.toMatchObject({ hands: 1 });
  expect(terminate).toHaveBeenCalledOnce();
});
