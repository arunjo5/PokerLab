import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';
import { AuthProvider } from './AuthContext.jsx';
import { ErrorBoundary } from './ErrorBoundary.jsx';
import { keepPractice, keptPractice } from './navigation.js';
import { encodeScenario } from './scenario.js';

// As after a release that removed the files an open tab has not loaded yet.
vi.mock('./TrainingView.jsx', () => { throw new TypeError('Failed to fetch dynamically imported module'); });
vi.mock('./SessionReport.jsx', () => { throw new TypeError('Failed to fetch dynamically imported module'); });
vi.mock('./Playground.jsx', () => { throw new TypeError('Failed to fetch dynamically imported module'); });
// A page that is part of the main file but fails while rendering.
vi.mock('./StatsView.jsx', () => ({ StatsView() { throw new Error('broken'); } }));

class FakeWorker {
  postMessage() {}
  terminate() {}
}
const ok = data => ({ ok: true, status: 200, json: async () => data });
const card = s => ({ v: s[0], s: s[1] });
const player = (seat, id, name) => ({ seat, id, name, stack: 10000 });
const log = { playerId: 'p_ann', hands: ['1', '2'].map(number => ({
  number, gameType: 'th', dealerSeat: 0, smallBlind: 50, bigBlind: 100,
  players: [player(0, 'p_ann', 'ann'), player(1, 'p_bob', 'bob')],
  events: [{ payload: { type: 11, seat: 0 } }, { payload: { type: 10, seat: 1, value: 100 } }],
})) };
const open = path => {
  window.history.replaceState(null, '', path);
  render(<AuthProvider><App/></AuthProvider>);
};
const go = name => fireEvent.click(within(screen.getByRole('navigation', { name: 'Primary' })).getByRole('button', { name }));

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('fetch', vi.fn(async url => ok(String(url).includes('/api/auth/session') ? { user: { id: 'u1', name: 'Ann' } } : {})));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('a page file that cannot be loaded', () => {
  it('keeps the header and the hand on the table', async () => {
    const hand = (...cards) => ({ kind: 'hand', hand: cards.map(card) });
    open('/calculator#s=' + encodeScenario({ players: [hand('As', 'Ah'), hand('Ks', 'Kh')], board: [], playerNames: [], pot: '', callAmt: '' }));
    await screen.findByRole('button', { name: 'Ann' });
    go('Training');
    expect(await screen.findByRole('alert')).toHaveTextContent('This page didn’t load');
    expect(screen.getByRole('button', { name: 'Reload' })).toBeVisible();
    go('Calculator');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.querySelectorAll('.seat.filled')).toHaveLength(2);
  });

  it('keeps a running practice set for the reload', async () => {
    keepPractice('u1', { run: { id: 'set', mode: 'odds', index: 1, phase: 'question', entries: [{ key: 'a' }, { key: 'b' }], records: [{}] } });
    open('/training');
    expect(await screen.findByRole('alert')).toHaveTextContent('This page didn’t load');
    expect(keptPractice('u1').run).toMatchObject({ id: 'set', index: 1 });
    sessionStorage.clear();
  });

  async function importLog() {
    open('/calculator');
    fireEvent.click(await screen.findByRole('button', { name: 'Import hands' }));
    const file = new File([JSON.stringify(log)], 'log.json', { type: 'application/json' });
    fireEvent.change(screen.getByRole('dialog').querySelector('input[type="file"]'), { target: { files: [file] } });
    fireEvent.click((await screen.findByText('ann')).closest('button'));
    await screen.findByRole('button', { name: 'Session report' });
  }

  it('keeps an unsaved import when an ordinary page fails while rendering', async () => {
    await importLog();
    go('Analytics');
    expect(screen.getByRole('alert')).toHaveTextContent('This page didn’t load. Reload PokerLab to try again. Save your open session');
    window.history.back();
    expect(await screen.findByRole('button', { name: 'Save session' })).toBeEnabled();
  });

  it('asks to finish a save before the reload', async () => {
    await importLog();
    const saved = { id: 's1', label: 'Friday', complete: true, saved: 2, duplicates: 0, dropped: 0, limit: { plan: 'free', cap: 500, used: 2, atCap: false } };
    fetch.mockImplementation(async (url, { method, body } = {}) => method !== 'POST' ? ok({ profiles: [] }) :
      url === '/api/players' ? { ok: false, status: 503, json: async () => ({ error: 'Offline' }) } : ok({ ...saved, existing: [],
        stored: JSON.parse(body).items?.map(({ handId }, i) => ({ id: 'db' + i, handId, duplicate: false })) }));
    fireEvent.click(screen.getByRole('button', { name: 'Save session' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Save session' }));
    expect(await dialog.findByLabelText(/All my hands/)).toBeChecked();
    fireEvent.click(dialog.getByRole('button', { name: 'Save session' }));
    await screen.findByText(/Player statistics incomplete/);
    go('Analytics');
    expect(screen.getByRole('alert')).toHaveTextContent('Save your open session');
  });

  it('leaves an unsaved import open when only its report is missing', async () => {
    await importLog();
    fireEvent.click(screen.getByRole('button', { name: 'Session report' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The session report didn’t load');
    expect(screen.getByRole('button', { name: 'Save session' })).toBeEnabled();
  });

  it('replaces only the sample panel on the home page', async () => {
    open('/');
    expect(await screen.findByRole('alert')).toHaveTextContent('The sample hands didn’t load');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Poker analysis');
  });
});

it('tries again on another page and keeps a working page mounted', () => {
  let mounts = 0;
  const Page = ({ broken }) => {
    React.useEffect(() => { mounts++; }, []);
    if (broken) throw new Error('broken');
    return 'fine';
  };
  const at = (page, broken) => <ErrorBoundary page={page} text="Not loaded"><Page broken={broken}/></ErrorBoundary>;
  const { rerender } = render(at('leaks'));
  rerender(at('performance'));
  expect(mounts).toBe(1);
  rerender(at('performance', true));
  expect(screen.getByRole('alert')).toHaveTextContent('Not loaded');
  rerender(at('opponents'));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('fine')).toBeVisible();
});
