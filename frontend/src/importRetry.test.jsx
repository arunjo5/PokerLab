import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';
import { AuthProvider } from './AuthContext.jsx';

const ok = data => ({ ok: true, status: 200, json: async () => data });
const unavailable = { ok: false, status: 503, json: async () => ({ error: 'Unavailable' }) };
const user = { id: 'player-1', name: 'Alex', email: 'alex@example.test' };

// A complete PokerNow hand with two players and the blinds awarded to the button.
const log = {
  playerId: 'a',
  hands: Array.from({ length: 101 }, (_, i) => ({
    number: String(i + 1), id: 'pn-' + (i + 1), gameType: 'th', dealerSeat: 0,
    smallBlind: 50, bigBlind: 100,
    players: [
      { seat: 0, id: 'a', name: 'alice', stack: 10000 },
      { seat: 1, id: 'b', name: 'bob', stack: 10000 },
    ],
    events: [{ payload: { type: 10, seat: 0, value: 150 } }],
  })),
};

const saved = (items, used, duplicates = 0) => ok({
  saved: items.length - duplicates, duplicates, dropped: 0,
  stored: items.map(({ handId }, i) => ({ handId, id: 'stored-' + handId, duplicate: i < duplicates })),
  limit: { plan: 'pro', cap: 5000, used, atCap: false },
});

async function startSave(upload) {
  let signedIn = true;
  let used = 0;
  const history = vi.fn(async () => ok({ searches: [] }));
  vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
    if (url === '/api/auth/session') return ok({ user: signedIn ? user : null });
    if (url === '/api/auth/providers') return ok({});
    if (url === '/api/auth/csrf') return ok({ csrfToken: 'token' });
    if (url === '/api/auth/signout') { signedIn = false; return ok({}); }
    if (url === '/api/billing/status') return ok(signedIn ? { plan: 'pro', saveCap: 5000, saved: used } : { plan: 'free', saveCap: 25 });
    if (url.startsWith('/api/stats/review')) return ok({ sessions: [], previewLimit: null });
    if (url === '/api/players') return ok({ profiles: [] });
    if (url === '/api/searches/import' && options.method === 'POST') {
      const response = await upload(JSON.parse(options.body).items);
      if (response.ok) used = (await response.json()).limit.used;
      return response;
    }
    if (url.startsWith('/api/searches?')) return history();
    return unavailable;
  }));
  render(<AuthProvider><App /></AuthProvider>);
  fireEvent.click(await screen.findByLabelText('Import hands', { selector: 'button' }));
  const dialog = screen.getByRole('dialog', { name: 'Import hand history' });
  const file = new File([JSON.stringify(log)], 'table.json', { type: 'application/json' });
  fireEvent.change(dialog.querySelector('input[type="file"]'), { target: { files: [file] } });
  fireEvent.click(await within(dialog).findByRole('button', { name: /All hands/ }));
  fireEvent.click(await screen.findByText('Save hands', { selector: 'button' }));
  const picker = within(screen.getByRole('dialog', { name: 'Save hands' }));
  // Check the target's accessible name without computing it for every hand in the picker.
  function clickAction(name) {
    const action = picker.getByText(name, { selector: 'button' });
    expect(action).toHaveAccessibleName(name);
    fireEvent.click(action);
  }
  clickAction('Select all');
  expect(upload).not.toHaveBeenCalled();
  clickAction('Save 101 hands');
  return history;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/calculator');
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('multi-batch saves from session review', () => {
  it('reports partial results and retries only the failed hand in the same session', async () => {
    const upload = vi.fn()
      .mockImplementationOnce(items => saved(items, 100))
      .mockResolvedValueOnce(unavailable)
      .mockImplementationOnce(items => saved(items, 101));
    const history = await startSave(upload);
    const report = await screen.findByRole('alert');
    expect(report).toHaveTextContent('100 saved · 1 remaining');
    const retry = within(report).getByRole('button', { name: 'Retry failed hands' });
    expect(screen.getByRole('heading', { name: 'Session review' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Hand history' })).toBeNull();
    expect(upload).toHaveBeenCalledTimes(2);
    const [[first], [failed]] = upload.mock.calls;
    expect(first.map(item => item.handId)).toEqual(log.hands.slice(0, 100).map(hand => hand.id));
    expect(failed.map(item => item.handId)).toEqual(['pn-101']);
    const session = first[0].replay.session;
    expect(session).toMatchObject({ id: expect.any(String), label: 'table' });
    expect(failed[0].replay.session).toEqual(session);

    const reads = history.mock.calls.length;
    fireEvent.click(retry);
    expect(await screen.findByText('1 hand added to history')).toBeInTheDocument();
    expect(upload).toHaveBeenCalledTimes(3);
    expect(upload).toHaveBeenLastCalledWith(failed);
    expect(history).toHaveBeenCalledTimes(reads + 1);
    expect(screen.queryByRole('button', { name: 'Retry failed hands' })).toBeNull();
    expect(screen.queryByText(/100 saved · 1 remaining/)).toBeNull();
  });

  it('separates already saved hands from newly added hands across batches', async () => {
    const upload = vi.fn()
      .mockImplementationOnce(items => saved(items, 100, 2))
      .mockImplementationOnce(items => saved(items, 101));
    await startSave(upload);
    expect(await screen.findByText('99 hands added, 2 already imported')).toBeInTheDocument();
    expect(upload).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: 'Retry failed hands' })).toBeNull();
  });

  it.each([1, 2])('stops uploading and ignores late results on sign-out during batch %i', async batch => {
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const upload = vi.fn();
    if (batch === 2) upload.mockImplementationOnce(items => saved(items, 100));
    upload.mockReturnValueOnce(pending);
    const history = await startSave(upload);
    await waitFor(() => {
      expect(upload).toHaveBeenCalledTimes(batch);
      const progress = screen.getByRole('progressbar', { name: 'Saving hands' });
      expect(progress).toHaveAttribute('max', '101');
      expect(progress).toHaveAttribute('value', batch === 1 ? '0' : '100');
    });
    const requests = global.fetch.mock.calls.filter(([url]) => url === '/api/searches/import');
    const signal = requests.at(-1)[1].signal;
    expect(signal.aborted).toBe(false);

    const header = within(screen.getByRole('banner'));
    fireEvent.click(header.getByRole('button', { name: 'Alex' }));
    fireEvent.click(header.getByRole('button', { name: 'Sign out' }));
    await screen.findByRole('button', { name: 'Sign in' });
    expect(signal.aborted).toBe(true);
    expect(screen.queryByRole('progressbar', { name: 'Saving hands' })).toBeNull();
    const reads = history.mock.calls.length;
    await act(async () => { finish(batch === 1 ? saved(upload.mock.calls[0][0], 100) : unavailable); });
    expect(upload).toHaveBeenCalledTimes(batch);
    expect(history).toHaveBeenCalledTimes(reads);
    expect(screen.queryByRole('dialog', { name: 'Hand history' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry failed hands' })).toBeNull();
    expect(screen.queryByText(/added to history/)).toBeNull();
  });
});
