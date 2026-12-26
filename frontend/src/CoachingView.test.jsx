import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { seedAccount } from '../dev/seedAccount.js';
import App from './App.jsx';
import { AuthProvider } from './AuthContext.jsx';

const hands = seedAccount().hands;
const ok = data => ({ ok: true, status: 200, json: async () => data });
const button = name => screen.findByRole('button', { name });

function open(path, { plan = 'pro', previewLimit = plan === 'pro' ? null : 3, remaining = null, fail = false } = {}) {
  const reads = [], writes = [];
  vi.stubGlobal('Worker', class { postMessage() {} terminate() {} });
  vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
    if (url === '/api/auth/session') return ok({ user: { id: 'alice', name: 'Alice' } });
    if (url === '/api/auth/providers') return ok({});
    if (url === '/api/billing/status') return ok({ plan, saved: hands.length, saveCap: plan === 'pro' ? 5000 : 25 });
    if (url.startsWith('/api/searches?')) return ok({ searches: [] });
    if (url === '/api/training') {
      if (options.body) writes.push(JSON.parse(options.body));
      return ok({ plan, remaining, history: [], bank: [] });
    }
    if (url.startsWith('/api/stats/review')) {
      reads.push(url);
      if (url.endsWith('cursor=more')) {
        return ok({ hands: hands.slice(100), previewLimit, nextCursor: fail ? 'more' : null });
      }
      return ok({ hands: hands.slice(0, 101), previewLimit, nextCursor: 'more' });
    }
    return { ok: false, status: 404, json: async () => ({}) };
  }));
  window.history.replaceState(null, '', path);
  render(<AuthProvider><App/></AuthProvider>);
  return { reads, writes, retry: () => { fail = false; } };
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
  localStorage.clear();
  sessionStorage.clear();
});

describe('Coaching across Analytics and Training', () => {
  it('follows the daily recommendation to the evidence and reserves one paid set only on Start', async () => {
    const { reads, writes } = open('/training');
    // The panel appears after both pages of saved hands have been analyzed.
    const daily = await screen.findByRole('region', { name: 'Today’s practice' }, { timeout: 3000 });
    fireEvent.click(within(daily).getByRole('button', { name: 'View finding' }));
    expect(await screen.findByText(/162 hands played/)).toBeVisible();
    expect(window.location.pathname).toBe('/analytics/leaks');
    fireEvent.click((await screen.findAllByRole('button', { name: 'Practice' }))[0]);
    expect(await screen.findByText('Targeted practice')).toBeVisible();
    expect(window.location.pathname).toBe('/training');
    expect(reads.filter(url => url.endsWith('cursor=more'))).toHaveLength(1);
    expect(writes).toEqual([]);
    fireEvent.click(await button('Start 10 hands'));
    expect(await button('Submit answer')).toBeVisible();
    expect(writes).toEqual([expect.objectContaining({ op: 'start', mode: 'daily', count: 10, custom: true })]);
  });

  it('can practice the top Free finding using only the last exercise', async () => {
    const { writes } = open('/analytics/leaks', { plan: 'free', remaining: 1 });
    fireEvent.click(await button('Practice'));
    fireEvent.click(await button('Start 1 hand'));
    expect(await button('Submit answer')).toBeVisible();
    expect(writes).toEqual([expect.objectContaining({ op: 'start', mode: 'daily', count: 1, custom: false })]);
  });

  it('loads a limited opponent overview on Free', async () => {
    const { reads } = open('/analytics/opponents', { plan: 'free' });
    expect(await screen.findByText(/Free includes three opponent profiles/)).toBeVisible();
    expect(reads).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /Open exploit solver/i })).toBeNull();
  });

  it('respects a server preview even when billing still reports Pro', async () => {
    open('/analytics/performance', { previewLimit: 3 });
    expect(await screen.findByText('Aggression by street')).toBeVisible();
    expect(screen.queryByText('Starting hands')).toBeNull();
    expect(screen.queryByText('River EV from saved hands')).toBeNull();
  });

  it('discards partial pages on a repeated cursor and supports a clean retry', async () => {
    const { retry } = open('/analytics/leaks', { plan: 'free', fail: true });
    expect(await screen.findByText('Couldn’t load your saved hands.')).toBeVisible();
    expect(screen.queryByText('Supporting hands')).toBeNull();
    retry();
    fireEvent.click(await button('Retry'));
    expect(await screen.findByText(/162 hands played/)).toBeVisible();
  });
});
