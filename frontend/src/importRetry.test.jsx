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
  hands: Array.from({ length: 26 }, (_, i) => ({
    number: String(i + 1), id: 'pn-' + (i + 1), gameType: 'th', dealerSeat: 0,
    smallBlind: 50, bigBlind: 100,
    players: [
      { seat: 0, id: 'a', name: 'alice', stack: 10000 },
      { seat: 1, id: 'b', name: 'bob', stack: 10000 },
    ],
    events: [{ payload: { type: 10, seat: 0, value: 150 } }],
  })),
};

async function startImport(upload) {
  let signedIn = true;
  const history = vi.fn(async () => ok({ searches: [] }));
  vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
    if (url === '/api/auth/session') return ok({ user: signedIn ? user : null });
    if (url === '/api/auth/providers') return ok({});
    if (url === '/api/auth/csrf') return ok({ csrfToken: 'token' });
    if (url === '/api/auth/signout') { signedIn = false; return ok({}); }
    if (url === '/api/billing/status') return ok(signedIn ? { plan: 'pro', saveCap: 5000 } : { plan: 'free', saveCap: 25 });
    if (url === '/api/searches/import' && options.method === 'POST') return upload(JSON.parse(options.body).items);
    if (url.startsWith('/api/searches?')) return history();
    return unavailable;
  }));
  render(<AuthProvider><App /></AuthProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'Import hands' }));
  const dialog = screen.getByRole('dialog', { name: 'Import hand history' });
  const file = new File([JSON.stringify(log)], 'table.json', { type: 'application/json' });
  fireEvent.change(dialog.querySelector('input[type="file"]'), { target: { files: [file] } });
  fireEvent.click(await within(dialog).findByRole('button', { name: /All hands/ }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Select all' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Import 26 hands' }));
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

describe('multi-batch hand imports', () => {
  it('reports partial results and retries only the failed hand in the same session', async () => {
    const upload = vi.fn()
      .mockResolvedValueOnce(ok({ saved: 22, duplicates: 2, dropped: 1 }))
      .mockResolvedValueOnce(unavailable)
      .mockResolvedValueOnce(ok({ saved: 1, duplicates: 0, dropped: 0 }));
    const history = await startImport(upload);
    const report = await screen.findByRole('alert');
    expect(report).toHaveTextContent('22 saved · 2 duplicates · 1 over limit · 1 failed');
    expect(screen.getByRole('dialog', { name: 'Hand history' })).toBeInTheDocument();
    expect(upload).toHaveBeenCalledTimes(2);
    const [[first], [failed]] = upload.mock.calls;
    expect(first.map(item => item.handId)).toEqual(log.hands.slice(0, 25).map(hand => hand.id));
    expect(failed.map(item => item.handId)).toEqual(['pn-26']);
    const session = first[0].replay.session;
    expect(session).toMatchObject({ id: expect.any(String), label: 'table' });
    expect(failed[0].replay.session).toEqual(session);

    const reads = history.mock.calls.length;
    fireEvent.click(within(report).getByRole('button', { name: 'Retry failed hands' }));
    expect(await screen.findByText('1 hand added to history')).toBeInTheDocument();
    expect(upload).toHaveBeenCalledTimes(3);
    expect(upload).toHaveBeenLastCalledWith(failed);
    expect(history).toHaveBeenCalledTimes(reads + 1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([1, 2])('stops uploading and ignores late results on sign-out during batch %i', async batch => {
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const upload = vi.fn();
    if (batch === 2) upload.mockResolvedValueOnce(ok({ saved: 25, duplicates: 0, dropped: 0 }));
    upload.mockReturnValueOnce(pending);
    const history = await startImport(upload);
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(batch));
    expect(screen.getByText(/Importing 26 hands/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Alex/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByRole('button', { name: 'Sign in' });
    expect(screen.queryByText(/Importing 26 hands/)).toBeNull();
    const reads = history.mock.calls.length;
    await act(async () => { finish(batch === 1 ? ok({ saved: 25 }) : unavailable); });
    expect(upload).toHaveBeenCalledTimes(batch);
    expect(history).toHaveBeenCalledTimes(reads);
    expect(screen.queryByRole('dialog', { name: 'Hand history' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry failed hands' })).toBeNull();
    expect(screen.queryByText(/added to history/)).toBeNull();
  });
});
