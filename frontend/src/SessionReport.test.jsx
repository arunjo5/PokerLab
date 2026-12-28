import { webcrypto } from 'node:crypto';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validSave } from '../../backend/src/lib/bankroll.ts';
import { AuthProvider } from './AuthContext.jsx';
import App from './App.jsx';
import { SaveLedger } from './LedgerPanel.jsx';
import { readLedgers } from './ledgerData.js';
import { invalidateStatsHands } from './statsHands.js';

const csv = [
  'player_nickname,player_id,session_start_at,session_end_at,buy_in,buy_out,stack,net',
  'Alex,p1,2026-10-15T20:00:00Z,2026-10-15T21:30:00Z,5000,4400,0,-600',
  'Sam,p2,2026-10-15T20:00:00Z,2026-10-15T21:30:00Z,5000,5300,0,300',
  'Lee,p3,2026-10-15T20:00:00Z,2026-10-15T21:30:00Z,5000,5300,0,300',
].join('\n');
const log = {
  gameId: 'pglTest', playerId: 'p1',
  hands: Array.from({ length: 12 }, (_, i) => ({
    number: String(i + 1), id: 'example-' + i, startedAt: '2026-10-15T20:30:00Z',
    gameType: 'th', dealerSeat: 0, smallBlind: 50, bigBlind: 100,
    players: [
      { id: 'p1', seat: 0, name: 'Alex', stack: 5000, hand: i % 2 ? ['Ac', 'Ad'] : ['7c', '2d'] },
      { id: i % 2 ? 'p2' : 'p3', seat: 1, name: i % 2 ? 'Sam' : 'Lee', stack: 5000 },
    ],
    events: [
      { type: 3, seat: 0, value: 50 }, { type: 2, seat: 1, value: 100 },
      { type: 11, seat: 0 }, { type: 16, seat: 1, value: 50 }, { type: 10, seat: 1, value: 100 },
    ].map(payload => ({ payload })),
  })),
};
const ok = data => ({ ok: true, status: 200, json: async () => data });
const click = name => fireEvent.click(screen.getByRole('button', { name }));
const writes = () => fetch.mock.calls.filter(([, options]) => options?.body);
const earlier = (label, at, cents = true) => ({
  playedAt: at, session: { id: label, label, at }, stats: { cents, net: 0, bb: 100, agg: 0, calls: 0, vpip: true },
});

async function upload(plan) {
  const records = [];
  vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
    if (url === '/api/auth/session') return ok({ user: { id: 'player', name: 'Alex', email: 'player@example.test' } });
    if (url === '/api/auth/providers') return ok({});
    if (url === '/api/billing/status') return ok({ plan, saved: 500, saveCap: plan === 'pro' ? 10000 : 500 });
    if (url.startsWith('/api/searches?')) return ok({ searches: [] });
    if (url === '/api/sessions?list=1') return ok({ sessions: [] });
    if (url === '/api/stats/hands?limit=100') return ok({ hands: [
      earlier('Friday', '2026-10-09T12:00:00Z'), earlier('Later', '2026-10-20T12:00:00Z'),
      earlier('Tournament', '2026-10-04T12:00:00Z', false),
    ] });
    if (url === '/api/sessions') {
      const body = JSON.parse(options.body);
      return ok(body.op === 'check' ? { existing: [] } : { ...body.session, hands: body.items.length, complete: true });
    }
    if (url === '/api/players') return ok({ profiles: [] });
    if (url === '/api/observations') return ok({ added: 12, duplicates: 0 });
    if (url.startsWith('/api/bankroll')) {
      if (options.method === 'POST') {
        records.push(JSON.parse(options.body).record);
        return ok({ saved: true });
      }
      return ok({ plan, records: records.slice() });
    }
    return { ok: false, status: 404, json: async () => ({}) };
  }));
  render(<AuthProvider><App/></AuthProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'Import ledger' }));
  const modal = screen.getByRole('dialog', { name: 'Import hand history' });
  const files = [new File([csv], 'poker_now_ledger_pglTest.csv'), new File([JSON.stringify(log)], 'poker_now_log_pglTest.json')];
  fireEvent.change(modal.querySelector('input[type="file"]'), { target: { files } });
  fireEvent.click(await within(modal).findByRole('button', { name: /Alex/ }));
  await screen.findByText('The ledger matches the result from these hands.');
  await screen.findByRole('button', { name: 'Save session' });
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  window.history.replaceState(null, '', '/analytics/bankroll');
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('Worker', class { postMessage() {} terminate() {} });
});
afterEach(() => {
  vi.unstubAllGlobals();
  invalidateStatsHands();
  window.history.replaceState(null, '', '/');
});

describe('Session reports', () => {
  it('analyzes the full paired import, compares like units and opens a scored decision before any save', async () => {
    await upload('pro');
    expect(await screen.findByText('0 of 12')).toBeInTheDocument();
    expect(screen.getByText('−$4.00')).toBeInTheDocument();
    expect(screen.getByText('Session score')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Compare with an earlier session'));
    const compare = await screen.findByLabelText('Compare against');
    fireEvent.click(compare);
    expect(screen.getAllByRole('option')).toHaveLength(1);
    fireEvent.click(screen.getByRole('option'));
    expect(compare).toHaveTextContent('Friday');
    fireEvent.click(screen.getByText('Opponent strategies'));
    const lineup = await screen.findByRole('table', { name: 'Opponents this session' });
    fireEvent.click(within(lineup).getByRole('button', { name: 'Sam' }));
    expect(screen.getByRole('heading', { name: 'Sam' })).toBeInTheDocument();
    fireEvent.click(screen.getByText(/Review decisions \(/));
    fireEvent.click(screen.getAllByRole('button', { name: 'Review decision' })[0]);
    expect(screen.getByRole('region', { name: 'Decision breakdown' })).toHaveTextContent(/Hand #\d+/);
    expect(writes()).toEqual([]);
  });

  it.each(['free', 'pro'])('saves just a %s summary independently of the hand cap, including after a tab change', async plan => {
    await upload(plan);
    if (plan === 'free') {
      expect(await screen.findByText('Session score')).toBeVisible();
      expect(screen.queryByText('Compare with an earlier session')).toBeNull();
      expect(screen.getByText('Hourly')).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Save hands' })).toBeNull();
    }
    expect(writes()).toEqual([]);
    click('Save session');
    const modal = within(screen.getByRole('dialog', { name: 'Save session' }));
    fireEvent.click(await modal.findByLabelText(/Statistics only/));
    fireEvent.click(modal.getByRole('button', { name: 'Save session' }));
    await screen.findByText(/Session saved · 12 hands in report/);
    const report = writes().map(([, opts]) => JSON.parse(opts.body)).find(b => b.op === 'save');
    expect(report.items).toHaveLength(12);
    expect(report.items[0]).not.toHaveProperty('replay');
    expect(writes().some(([url]) => url === '/api/searches/import')).toBe(false);
    const [[url, options]] = writes().filter(([url]) => url === '/api/bankroll');
    expect(url).toBe('/api/bankroll');
    const data = JSON.parse(options.body);
    expect(validSave(data)).toBe(true);
    expect(data.record).toMatchObject({ sessionId: report.session.id, net: -600, minutes: 90 });
    expect(data.record.opponents).toHaveLength(plan === 'pro' ? 2 : 0);
    expect(options.body).not.toContain('example-');
    click('Hand review');
    expect(screen.getByRole('button', { name: 'All hands 12' })).toBeInTheDocument();
    if (plan === 'free') expect(screen.getByRole('button', { name: 'Key hands 5' })).toBeInTheDocument();
    click('Session report');
    expect(await screen.findByText(/Ledger linked/)).toBeInTheDocument();
    expect(writes().filter(([url]) => url === '/api/bankroll')).toHaveLength(1);
  });

  it('preserves the original label and link on re-import and retries a conflict without submitting again', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 409, json: async () => ({ error: 'Entry changed.' }) })));
    const prior = { key: 'f'.repeat(64), sessionId: 'old', label: 'Friday', unit: '$', net: 0, updatedAt: '2026-10-16T00:00:00.000Z' };
    const reload = vi.fn();
    render(<SaveLedger ledger={{ ...prior, label: 'PokerNow' }} prior={prior} sessionId="new" pro={false} reload={reload}/>);
    click('Update bankroll entry');
    await screen.findByRole('alert');
    expect(JSON.parse(writes()[0][1].body)).toMatchObject({ record: { label: 'Friday', sessionId: 'old' }, version: prior.updatedAt });
    click('Retry');
    expect(reload).toHaveBeenCalledOnce();
    expect(writes()).toHaveLength(1);
  });

  it('rejects a repeated cursor instead of double-counting a page of results', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok({ records: [], nextCursor: 'page' })));
    await expect(readLedgers('', new AbortController().signal)).rejects.toThrow(/rest of your sessions/);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
