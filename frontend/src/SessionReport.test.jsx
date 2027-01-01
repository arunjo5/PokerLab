import { webcrypto } from 'node:crypto';
import { chooseOption } from './testDropdown.js';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validSave } from '../../backend/src/lib/bankroll.ts';
import { sessionRequest } from '../../backend/src/lib/sessionData.ts';
import { AuthProvider } from './AuthContext.jsx';
import App from './App.jsx';
import { SaveLedger } from './LedgerPanel.jsx';
import SessionReport from './SessionReport.jsx';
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
const earlier = (label, at, cents = true, handId) => ({
  handId, playedAt: at, session: { id: label, label, at }, stats: { cents, net: 0, bb: 100, agg: 0, calls: 0, vpip: true },
});

const history = [
  earlier('Friday', '2026-10-09T12:00:00Z'), earlier('Later', '2026-10-20T12:00:00Z'),
  earlier('Tournament', '2026-10-04T12:00:00Z', false),
  { ...earlier('Only bomb pots', '2026-10-12T12:00:00Z'), insight: null },
  // saved from an export that began before this one
  earlier('Same game', '2026-10-15T20:10:00Z', true, 'example-before'),
  earlier('Same game', '2026-10-15T20:30:00Z', true, 'example-0'),
];

async function open(plan, { sessions = [], saved = history, storedBefore = 0 } = {}) {
  const records = [];
  vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
    if (url === '/api/auth/session') return ok({ user: { id: 'player', name: 'Alex', email: 'player@example.test' } });
    if (url === '/api/auth/providers') return ok({});
    if (url === '/api/billing/status') return ok({ plan, saved: 500, saveCap: plan === 'pro' ? 10000 : 500 });
    if (url.startsWith('/api/searches?')) return ok({ searches: [] });
    if (url === '/api/sessions?list=1') return ok({ sessions });
    if (url === '/api/stats/hands?limit=100') return ok({ hands: saved });
    if (url === '/api/sessions') {
      const body = JSON.parse(options.body);
      return ok(body.op === 'check' ? { existing: [] } : { ...body.session, hands: body.items.length + storedBefore, complete: true });
    }
    if (url === '/api/players') return ok({ profiles: [] });
    if (url.startsWith('/api/observations')) return ok({ added: 12, duplicates: 0 });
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
}

const ledgerFile = (text = csv) => new File([text], 'poker_now_ledger_pglTest.csv');
async function choose(...files) {
  fireEvent.click(await screen.findByRole('button', { name: 'Import ledger' }));
  const modal = screen.getByRole('dialog', { name: 'Import hand history' });
  fireEvent.change(modal.querySelector('input[type="file"]'), { target: { files } });
  fireEvent.click(await within(modal).findByRole('button', { name: /Alex/ }));
}

async function upload(plan, { hands = log.hands, ledger = csv, ...options } = {}) {
  await open(plan, options);
  await choose(ledgerFile(ledger), new File([JSON.stringify({ ...log, hands })], 'poker_now_log_pglTest.json'));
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

  it('counts a bomb pot in the result, matches the ledger and saves it without an insight', async () => {
    const bomb = {
      number: '13', id: 'example-bomb', startedAt: '2026-10-15T20:40:00Z', gameType: 'th', bombPot: true,
      dealerSeat: 0, smallBlind: 50, bigBlind: 100,
      players: [{ id: 'p1', seat: 0, name: 'Alex', stack: 5000 }, { id: 'p2', seat: 1, name: 'Sam', stack: 5000 }],
      events: [
        { type: 1, seat: 0, value: 200 }, { type: 7, seat: 1, value: 200 }, { type: 9, turn: 1, run: 1, cards: ['2c', '7d', '9h'] },
        { type: 8, seat: 1, value: 300 }, { type: 11, seat: 0 }, { type: 16, seat: 1, value: 300 }, { type: 10, seat: 1, value: 400 },
      ].map(payload => ({ payload })),
    };
    // a saved copy of this game that has only its bomb pot in common
    const saved = [...history, earlier('Same bomb pot', '2026-10-15T20:00:00Z'), { ...earlier('Same bomb pot', '2026-10-15T20:00:00Z', true, 'example-bomb'), insight: null }];
    await upload('pro', { hands: [...log.hands, bomb], ledger: csv.replace('4400,0,-600', '4200,0,-800'), saved });
    expect(screen.getByText('−$8.00', { selector: '.rv-loss' })).toBeInTheDocument();
    expect(screen.getByText(/^1 hand counts toward the net result only/)).toBeInTheDocument();
    expect(screen.getByText('Hands played').nextSibling).toHaveTextContent('13');
    expect(await screen.findByText('0 of 12')).toBeInTheDocument();
    expect(screen.getByText(/Save your report for 13 hands/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('Compare with an earlier session'));
    fireEvent.click(await screen.findByLabelText('Compare against'));
    expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual([expect.stringContaining('Friday')]);
    click('Save session');
    const modal = within(screen.getByRole('dialog', { name: 'Save session' }));
    expect(modal.getByText(/covers all 13 hands you played/)).toBeInTheDocument();
    fireEvent.click(await modal.findByLabelText(/Statistics only/));
    fireEvent.click(modal.getByRole('button', { name: 'Save session' }));
    await screen.findByText(/Session saved · 13 hands in report/);
    const report = writes().map(([, opts]) => JSON.parse(opts.body)).find(b => b.op === 'save');
    expect(report.items).toHaveLength(13);
    expect(report.items.at(-1)).toMatchObject({ handId: 'example-bomb', insight: null, stats: { net: -200, vpip: false } });
    expect(() => sessionRequest(report)).not.toThrow();
  });

  it('compares with every hand of an earlier session that was still running', async () => {
    const hand = (at, vpip) => ({ ...earlier('Table B', at), stats: { ...earlier('', at).stats, vpip } });
    await upload('pro', { saved: [
      ...Array(5).fill(hand('2026-10-15T20:10:00Z', false)), ...Array(5).fill(hand('2026-10-15T21:00:00Z', true)),
      earlier('Later', '2026-10-15T20:45:00Z'), hand(null, true),
    ] });
    fireEvent.click(await screen.findByText('Compare with an earlier session'));
    const compare = await screen.findByLabelText('Compare against');
    expect(compare).toHaveTextContent('Table B · 10 hands');
    expect(screen.getByRole('row', { name: /^VPIP/ })).toHaveTextContent('50.0%');
    fireEvent.click(compare);
    expect(screen.getAllByRole('option')).toHaveLength(1);
  });

  it('stops reading saved sessions when the comparison is closed', async () => {
    await upload('pro');
    const summary = await screen.findByText('Compare with an earlier session');
    fetch.mockImplementation(() => new Promise(() => {}));
    fireEvent.click(summary);
    await screen.findByText('Reading earlier sessions…');
    const [url, { signal }] = fetch.mock.calls.at(-1);
    expect(url).toBe('/api/stats/hands?limit=100');
    fireEvent.click(summary);
    await waitFor(() => expect(signal.aborted).toBe(true));
  });

  it('names the size of the stored report when the file holds only part of the game', async () => {
    await upload('pro', { storedBefore: 8 });
    click('Save session');
    const modal = within(screen.getByRole('dialog', { name: 'Save session' }));
    fireEvent.click(await modal.findByLabelText(/Statistics only/));
    fireEvent.click(modal.getByRole('button', { name: 'Save session' }));
    await screen.findByText(/Session saved · 20 hands in report/);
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

  it.each([['a PokerNow log', false, 1], ['a PokerStars or GGPoker file', true, 0]])('offers a ledger only for %s', async (_, textHistory, n) => {
    render(<SessionReport session={{ id: 'game' }} temporary={{ scan: { textHistory } }} hands={[]} unit="$" pro navigate={() => {}}/>);
    expect(await screen.findByText('Playing stats')).toBeInTheDocument();
    expect(screen.queryAllByText(/import the PokerNow hand log and its ledger CSV/)).toHaveLength(n);
  });

  it('shows the ledger saved with a session and leads to Bankroll', async () => {
    const ledger = { key: 'a', sessionId: 'game', label: 'Friday', hero: 'Alex', unit: '$', buyIn: 5000, buyOut: 4400, stack: 0, net: -600 };
    const navigate = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async url => ok(url === '/api/bankroll?session=game' ? { records: [ledger], plan: 'pro' } : {})));
    render(<SessionReport session={{ id: 'game' }} hands={[]} handNet={-600} unit="$" pro navigate={navigate}/>);
    expect(await screen.findByText('The ledger matches the result from these hands.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Session name')).toBeNull();
    click('View bankroll');
    expect(navigate).toHaveBeenCalledWith('bankroll');
  });

  it('compares the ledger with the whole session only, not with filtered hands', async () => {
    const [headsUp, ...rest] = log.hands;
    const events = headsUp.events.slice();
    events.splice(2, 0, { payload: { type: 11, seat: 2 } });
    const threeHanded = { ...headsUp, dealerSeat: 2, events, players: [...headsUp.players, { id: 'p2', seat: 2, name: 'Sam', stack: 5000 }] };
    await upload('pro', { hands: [threeHanded, ...rest] });
    chooseOption(screen.getByRole('combobox', { name: 'Table format' }), 'heads-up');
    expect(await screen.findByText('0 of 11')).toBeInTheDocument();
    expect(screen.queryByText(/The ledger (differs|matches)/)).toBeNull();
    expect(screen.getByText(/The ledger covers the whole session/)).toBeInTheDocument();
    expect(screen.getByText(/Based on the hands that match your filters/)).toBeInTheDocument();
    click('Clear filters');
    expect(screen.getByText('The ledger matches the result from these hands.')).toBeInTheDocument();
  });

  it('keeps the name and link typed for a ledger while another page is open', async () => {
    const saved = [{ id: 's1', label: 'Club', hands: 3 }, { id: 's2', label: 'Home', hands: 5 }];
    await open('free', { sessions: saved });
    await choose(ledgerFile());
    const name = () => screen.findByLabelText('Session name');
    const link = () => screen.getByRole('combobox', { name: 'Link to saved hands' });
    const visit = async page => fireEvent.click(await screen.findByRole('link', { name: page }));
    fireEvent.change(await name(), { target: { value: 'Friday' } });
    chooseOption(link(), 's2');
    await visit('Overview');
    expect(screen.queryByLabelText('Session name')).toBeNull();
    await visit('Bankroll');
    expect(await name()).toHaveValue('Friday');
    expect(link()).toHaveTextContent('Home · 5 hands');
    await visit('Overview');
    saved.pop();
    await visit('Bankroll');
    expect(await name()).toHaveValue('Friday');
    expect(link()).toHaveTextContent('Ledger only');
    click('Discard ledger');
    await choose(ledgerFile());
    expect(await name()).toHaveValue('PokerNow');
  });

  it('preserves the original label and link on re-import and retries a conflict without submitting again', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 409, json: async () => ({ error: 'Entry changed.' }) })));
    const prior = { key: 'f'.repeat(64), sessionId: 'old', label: 'Friday', unit: '$', net: 0, updatedAt: '2026-10-16T00:00:00.000Z' };
    const reload = vi.fn();
    render(<SaveLedger ledger={{ ...prior, label: 'PokerNow' }} prior={prior} pro={false} reload={reload}/>);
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
