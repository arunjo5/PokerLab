import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { seedAccount } from '../dev/seedAccount.js';
import App from './App.jsx';
import { chooseOption } from './testDropdown.js';
import { AuthProvider } from './AuthContext.jsx';

const hands = seedAccount().hands;
const ok = data => ({ ok: true, status: 200, json: async () => data });
const button = name => screen.findByRole('button', { name });

function open(path, { plan = 'pro', previewLimit = plan === 'pro' ? null : 3, remaining = null, fail = false, reports, rows = hands } = {}) {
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
    if (url.startsWith('/api/sessions?')) return ok({ items: reports, nextCursor: null });
    if (url.startsWith('/api/stats/review')) {
      reads.push(url);
      if (url.includes('cursor=more')) {
        return ok({ hands: rows.slice(100), previewLimit, nextCursor: fail ? 'more' : null });
      }
      return ok({ hands: rows.slice(0, 101), previewLimit, nextCursor: 'more', sessionHistory: !!reports });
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
    const daily = await screen.findByRole('region', { name: 'Today’s practice' });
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
    expect(screen.getByText(/^\d+ saved hands · /)).toBeVisible();
    expect(reads).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /Open exploit solver/i })).toBeNull();
  });

  it('says how many saved hands the opponent stats leave out', async () => {
    const session = { id: 'stars', label: 'November', expected: 98, complete: true };
    const stats = { hero: 0, players: 6, format: 'short-handed', cents: false, bb: 10, net: 0 };
    const insight = [1, null, 0, [0, 0, 0, 0], [0, 0, 0, 0], [], [], 0, 0, 0];
    // none of the 98 hands has a replay; two are in the table history, one counts for money only
    open('/analytics/opponents', { reports: Array.from({ length: 98 }, (_, i) => ({
      handId: 'stars-' + i, name: 'Hand #' + i, playedAt: null, insight: i === 2 ? null : insight, session, stats,
      ...(i < 2 && { observationKey: String(i).repeat(64) }) })) });
    expect(await screen.findByText(/These stats leave out 95 hands without a saved replay or table history/)).toBeVisible();
  });

  it('respects a server preview even when billing still reports Pro', async () => {
    open('/analytics/performance', { previewLimit: 3 });
    expect(await screen.findByText('Aggression by street')).toBeVisible();
    expect(screen.queryByText('Starting hands')).toBeNull();
    expect(screen.queryByText('River EV from saved hands')).toBeNull();
  });

  it('keeps the filters when the result unit changes', async () => {
    const seats = ['BTN', 'SB', 'BB'].map(pos => ({ pos, name: pos, stack: 200 }));
    const group = (cents, size, n) => Array.from({ length: n }, (_, i) => ({
      id: [cents, size, i].join('-'), name: 'Hand #' + (i + 1),
      replay: { hero: 0, setup: { sb: 1, bb: 2, cents, seats: size === 2 ? [seats[0], seats[2]] : seats }, board: [],
        actions: Array.from({ length: size - 1 }, (_, seat) => ({ seat, type: 'fold', street: 0 })) },
    }));
    open('/analytics/performance', { rows: [...group(true, 2, 3), ...group(true, 3, 4), ...group(false, 2, 2), ...group(false, 3, 1)] });
    expect(await screen.findByText(/7 hands played/)).toHaveTextContent('Cash ($)');
    chooseOption(screen.getByRole('combobox', { name: 'Table format' }), 'heads-up');
    expect(await screen.findByText(/3 hands played/)).toHaveTextContent('Cash ($)');
    chooseOption(screen.getByRole('combobox', { name: 'Result unit' }), 'chips');
    expect(await screen.findByText(/\d hands played/)).toHaveTextContent('2 hands played · Chips');
    expect(screen.getByRole('combobox', { name: 'Table format' })).toHaveTextContent('Heads-up');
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
