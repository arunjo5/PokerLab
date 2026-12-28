import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import App from './App.jsx';
import { AuthProvider } from './AuthContext.jsx';
import { encodeScenario, buildShareUrl } from './scenario.js';
import { encodeReplay } from './replayShare.js';

class FakeWorker {
  constructor() { FakeWorker.instances.push(this); this.onmessage = null; this.posted = []; this.terminated = false; }
  postMessage(m) { this.posted.push(m); }
  terminate() { this.terminated = true; }
}
FakeWorker.instances = [];

const ok = (data) => ({ ok: true, status: 200, json: async () => data });
const fail = (status = 500) => ({ ok: false, status, json: async () => ({}) });

// url-substring router; first matching key wins, sane auth defaults
function mockFetch(routes = {}) {
  const fn = vi.fn(async (url, opts = {}) => {
    const u = String(url);
    for (const key of Object.keys(routes)) {
      if (u.includes(key)) {
        const h = routes[key];
        return typeof h === 'function' ? h(u, opts) : h;
      }
    }
    if (u.includes('/api/auth/session')) return ok({ user: null });
    if (u.includes('/api/auth/providers')) return ok({});
    if (u.includes('/api/auth/csrf')) return ok({ csrfToken: 'tok' });
    return fail(404);
  });
  global.fetch = fn;
  return fn;
}

const callsTo = (substr, method) =>
  global.fetch.mock.calls.filter(([u, o]) =>
    String(u).includes(substr) && (!method || ((o && o.method) || 'GET') === method));

const c = (s) => ({ v: s[0], s: s[1] });
const USER = { name: 'Arun', email: 'a@b.c' };
const P_AA = { kind: 'hand', hand: [c('As'), c('Ah')] };
const P_KK = { kind: 'hand', hand: [c('Ks'), c('Kh')] };

const scenarioEnc = (pot = '', callAmt = '') => encodeScenario({
  players: [P_AA, P_KK], board: [], playerNames: ['Hero', 'Villain'], pot, callAmt,
});

const histRow = (id, over = {}) => ({
  id, players: [P_AA, P_KK], board: [], playerNames: ['Hero', 'Villain'],
  odds: {}, favorite: false, createdAt: '2026-01-01T00:00:00Z',
  scenario: scenarioEnc('100', '50'), ...over,
});

const REPLAY_HAND = {
  setup: {
    sb: 50, bb: 100, ante: 0, cents: false,
    seats: [
      { name: 'rex', stack: 10000, pos: 'BTN', cards: null },
      { name: 'pranad', stack: 8000, pos: 'SB', cards: [c('Ah'), c('Kh')] },
      { name: 'luc', stack: 12000, pos: 'BB', cards: [c('Qd'), c('Qs')] },
    ],
  },
  actions: [
    { seat: 0, type: 'fold', street: 0 },
    { seat: 1, type: 'call', street: 0 },
    { seat: 2, type: 'check', street: 0 },
  ],
  board: [c('2c'), c('7d'), c('Jh')],
  board2: null, won: null, runResults: null,
};

const renderApp = () => render(
  <AuthProvider>
    <App />
  </AuthProvider>
);

const potInputs = () => {
  const [pot, call] = screen.getAllByPlaceholderText('0');
  return { pot, call };
};
const setPotCall = (p, ca) => {
  const { pot, call } = potInputs();
  fireEvent.change(pot, { target: { value: p } });
  fireEvent.change(call, { target: { value: ca } });
};
const resultRow = (lbl) => screen.getByText(lbl, { selector: 'span.lbl' }).closest('.pot-result-row');
const rowVal = (lbl) => resultRow(lbl).querySelector('.val').textContent;

async function liveWorker() {
  await waitFor(() => {
    expect(FakeWorker.instances.some((w) => !w.terminated && w.posted.length > 0)).toBe(true);
  });
  const live = FakeWorker.instances.filter((w) => !w.terminated && w.posted.length > 0);
  return live[live.length - 1];
}

// equities: P0 (800+25)/1000 = 82.5%, P1 (150+25)/1000 = 17.5%
function pushBatch(w) {
  act(() => {
    w.onmessage({
      data: {
        jobId: w.posted[0].jobId, type: 'batch', deltaValid: 1000,
        deltaWins: { 0: 800, 1: 150 },
        deltaTies: { 0: 50, 1: 50 },
        deltaTieShares: { 0: 25, 1: 25 },
      },
    });
  });
}

const findChip = () => screen.findByRole('button', { name: /Arun/ });

function dealFlop() {
  fireEvent.click(document.querySelectorAll('.board .board-strip-btn')[0]);
  ['A of spades', 'K of diamonds', 'Q of hearts'].forEach((l) => fireEvent.click(screen.getByLabelText(l)));
  fireEvent.click(document.querySelector('.picker-foot .btn-primary'));
}

async function openDrawer() {
  fireEvent.click(await findChip());
  fireEvent.click(screen.getByText('Hand history'));
  return screen.findByRole('dialog', { name: 'Hand history' });
}

const readBlob = (blob) => new Promise((res, rej) => {
  const fr = new FileReader();
  fr.onload = () => res(fr.result);
  fr.onerror = rej;
  fr.readAsText(blob);
});

// A playable PokerNow decision, followed by the big blind collecting the pot.
const pnPlayer = (seat, id, name) => ({ seat, id, name, stack: 10000 });
const pnHand = (n, players) => ({
  number: String(n), gameType: 'th', dealerSeat: players[0].seat,
  smallBlind: 50, bigBlind: 100, players,
  events: [{ payload: { type: 11, seat: players[0].seat } }, { payload: { type: 10, seat: players[1].seat, value: 100 } }],
});
const PN_AB = () => [pnPlayer(0, 'p_alice', 'alice'), pnPlayer(1, 'p_bob', 'bob')];
const pnAbLog = (nums) => ({ playerId: 'p_alice', hands: nums.map((n) => pnHand(n, PN_AB())) });
function dropPnLog(scope, log) {
  const file = new File([JSON.stringify(log)], 'log.json', { type: 'application/json' });
  fireEvent.change(scope.querySelector('input[type="file"]'), { target: { files: [file] } });
}
const enterHand = (input, v) => {
  fireEvent.change(input, { target: { value: v } });
  fireEvent.keyDown(input, { key: 'Enter' });
};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/calculator');
  FakeWorker.instances = [];
  vi.stubGlobal('Worker', FakeWorker);
  mockFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  delete navigator.sendBeacon;
  delete document.visibilityState;
  window.history.replaceState(null, '', '/');
});

describe('App (calculator)', () => {
  it('renders the toolbar and the pot-odds panel', () => {
    renderApp();
    expect(screen.queryByRole('button', { name: /clear all/i })).toBeNull(); // hidden until there's an entry
    expect(screen.getByRole('button', { name: /replayer/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /solver/i })).toBeInTheDocument();
    expect(screen.getByText('Pot odds')).toBeInTheDocument();
    expect(screen.getAllByPlaceholderText('0').length).toBeGreaterThanOrEqual(2);
  });

  it('computes pot odds from the pot and call inputs', () => {
    renderApp();
    const inputs = screen.getAllByPlaceholderText('0');
    fireEvent.change(inputs[0], { target: { value: '100' } });
    fireEvent.change(inputs[1], { target: { value: '50' } });
    expect(screen.getByText('25.0%')).toBeInTheDocument();
  });

  it('deals the board flop as one button, with turn and river locked until prior streets', () => {
    renderApp();
    const strip = () => document.querySelectorAll('.board .board-strip-btn');
    expect(strip()).toHaveLength(3);
    expect(strip()[0].title).toBe('Deal flop');
    expect(strip()[1]).toBeDisabled();
    expect(strip()[2]).toBeDisabled();
    dealFlop();
    expect(document.querySelector('.picker-overlay')).toBeNull();
    expect(strip()[0].querySelectorAll('.board-flop-cards > *')).toHaveLength(3);
    expect(strip()[1]).not.toBeDisabled();
  });

  it('Clear all is hidden until there is an entry, and disappears again after clearing', () => {
    renderApp();
    expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull();
    dealFlop();
    expect(screen.getByRole('button', { name: 'Clear all' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull();
  });
});

describe('ResultsPanel pot odds / MDF', () => {
  it('MDF toggle swaps the heading and input labels both ways', () => {
    renderApp();
    expect(screen.getByRole('heading', { name: 'Pot Odds' })).toBeInTheDocument();
    expect(screen.getByText('Pot (before bet)')).toBeInTheDocument();
    expect(screen.getByText('To call')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'MDF' }));
    expect(screen.getByRole('heading', { name: 'MDF' })).toBeInTheDocument();
    expect(screen.getByText('Pot (before bet)')).toBeInTheDocument();
    expect(screen.getByText('Bet')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pot Odds' }));
    expect(screen.getByRole('heading', { name: 'Pot Odds' })).toBeInTheDocument();
    expect(screen.getByText('To call')).toBeInTheDocument();
  });

  it('computes MDF = pot/(pot+bet) and renders the bet-into-pot line', () => {
    renderApp();
    fireEvent.click(screen.getByRole('button', { name: 'MDF' }));
    setPotCall('100', '50');
    expect(rowVal('MDF')).toBe('66.7%');
    expect(resultRow('Bet : pot').textContent).toMatch(/50into100/);
  });

  it('shows N/A for empty, zero, negative, and non-numeric inputs in both modes', () => {
    renderApp();
    fireEvent.click(screen.getByRole('button', { name: 'MDF' }));
    expect(rowVal('MDF')).toBe('N/A');
    expect(rowVal('Bet : pot')).toBe('N/A');
    setPotCall('100', '0');
    expect(rowVal('MDF')).toBe('N/A');
    fireEvent.click(screen.getByRole('button', { name: 'Pot Odds' }));
    setPotCall('-50', '50');
    expect(rowVal('Pot odds')).toBe('N/A');
    expect(rowVal('Risk : reward')).toBe('N/A');
    setPotCall('abc', '50');
    expect(rowVal('Pot odds')).toBe('N/A');
  });

  it('risk : reward shows the call amount to win pot+call', () => {
    renderApp();
    setPotCall('100', '50');
    expect(resultRow('Risk : reward').textContent).toMatch(/50to win150/);
  });

  it('toggling MDF and back preserves the entered amounts', () => {
    renderApp();
    setPotCall('100', '50');
    expect(rowVal('Pot odds')).toBe('25.0%');
    fireEvent.click(screen.getByRole('button', { name: 'MDF' }));
    expect(rowVal('MDF')).toBe('66.7%');
    fireEvent.click(screen.getByRole('button', { name: 'Pot Odds' }));
    expect(rowVal('Pot odds')).toBe('25.0%');
    expect(potInputs().pot).toHaveValue(100);
    expect(potInputs().call).toHaveValue(50);
  });

  it('colors rows vs pot odds, neutralizes them in MDF, and gates the meta header on results', async () => {
    window.location.hash = '#s=' + scenarioEnc();
    renderApp();
    const w = await liveWorker();
    setPotCall('100', '50');
    expect(document.querySelector('.results-meta').textContent).toBe('');
    pushBatch(w);
    expect(screen.getAllByText('82.5%').length).toBeGreaterThan(0);
    expect(document.querySelector('.results-meta').textContent).toBe('pot odds threshold: 25.0%');
    const rows = () => document.querySelectorAll('.results-table tbody tr');
    expect(rows()[0].className).toBe('eq-row-pos');
    expect(rows()[1].className).toBe('eq-row-neg');
    fireEvent.click(screen.getByRole('button', { name: 'MDF' }));
    expect(rows()[0].className).toBe('eq-row-neutral');
    expect(rows()[1].className).toBe('eq-row-neutral');
    expect(document.querySelector('.results-meta').textContent).toBe('min defense frequency: 66.7%');
  });
});

describe('optimistic history CRUD', () => {
  it('star fills before the PATCH resolves, sends {favorite:true}, and reverts on a failed response', async () => {
    let resolvePatch;
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches/h1': () => new Promise((res) => { resolvePatch = res; }),
      '/api/searches': ok({ searches: [histRow('h1', { name: 'one' })] }),
    });
    renderApp();
    await openDrawer();
    const row = (await screen.findByText('one')).closest('.hist-row');
    fireEvent.click(within(row).getByLabelText('Favorite'));
    expect(within(row).getByLabelText('Unfavorite')).toBeInTheDocument();
    const [, opts] = callsTo('/api/searches/h1', 'PATCH')[0];
    expect(opts.credentials).toBe('include');
    expect(JSON.parse(opts.body)).toEqual({ favorite: true });
    await act(async () => { resolvePatch(fail(500)); });
    expect(within(row).getByLabelText('Favorite')).toBeInTheDocument();
  });

  it('star also reverts when the PATCH rejects', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches/h1': () => { throw new Error('net'); },
      '/api/searches': ok({ searches: [histRow('h1', { name: 'one' })] }),
    });
    renderApp();
    await openDrawer();
    const row = (await screen.findByText('one')).closest('.hist-row');
    fireEvent.click(within(row).getByLabelText('Favorite'));
    expect(within(row).getByLabelText('Unfavorite')).toBeInTheDocument();
    await waitFor(() => expect(within(row).getByLabelText('Favorite')).toBeInTheDocument());
  });

  it('delete removes the row immediately, issues the DELETE, and restores on failure', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches/h1': () => { throw new Error('net'); },
      '/api/searches': ok({ searches: [histRow('h1', { name: 'one' })] }),
    });
    renderApp();
    await openDrawer();
    await screen.findByText('one');
    fireEvent.click(screen.getByLabelText('Delete'));
    fireEvent.click(screen.getByText('Delete hand'));
    expect(screen.queryByText('one')).toBeNull();
    const dels = callsTo('/api/searches/h1', 'DELETE');
    expect(dels).toHaveLength(1);
    expect(dels[0][1].credentials).toBe('include');
    expect(await screen.findByText('one')).toBeInTheDocument();
  });

  it('clear-all sends one bulk delete, keeps starred rows, and does not roll back on failure', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches/': () => { throw new Error('net'); },
      '/api/searches': ok({
        searches: [
          histRow('h1', { name: 'one' }),
          histRow('h2', { name: 'two', favorite: true }),
          histRow('h3', { name: 'three' }),
        ],
      }),
    });
    renderApp();
    const drawer = await openDrawer();
    await screen.findByText('one');
    fireEvent.click(within(drawer).getByText('Clear all'));
    fireEvent.change(within(drawer).getByRole('textbox', { name: /Type CLEAR/ }), { target: { value: 'CLEAR' } });
    fireEvent.click(within(drawer).getByText('Clear'));
    expect(screen.queryByText('one')).toBeNull();
    expect(screen.queryByText('three')).toBeNull();
    expect(screen.getByText('two')).toBeInTheDocument();
    const delUrls = callsTo('/api/searches', 'DELETE').map(([u]) => String(u));
    expect(delUrls).toEqual(['/api/searches']);
    await act(async () => {});
    expect(screen.queryByText('one')).toBeNull();
    expect(screen.getByText('two')).toBeInTheDocument();
  });

  it('loading a scenario row touches it and fills the calculator', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches/h1': ok({}),
      '/api/searches': ok({ searches: [histRow('h1', { name: 'one' })] }),
    });
    renderApp();
    await openDrawer();
    fireEvent.click(await screen.findByText('one'));
    const patches = callsTo('/api/searches/h1', 'PATCH');
    expect(patches).toHaveLength(1);
    expect(JSON.parse(patches[0][1].body)).toEqual({ touch: true });
    expect(screen.queryByRole('dialog', { name: 'Hand history' })).toBeNull();
    expect(potInputs().pot).toHaveValue(100);
    expect(potInputs().call).toHaveValue(50);
    expect(screen.getAllByText('Hero').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Villain').length).toBeGreaterThan(0);
  });

  it('loading a replay row touches it and opens the replayer instead of the calculator', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches/r1': ok({}),
      '/api/searches': ok({
        searches: [{ id: 'r1', isReplay: true, replay: REPLAY_HAND, favorite: false, createdAt: '2026-01-01T00:00:00Z' }],
      }),
    });
    renderApp();
    await openDrawer();
    fireEvent.click(await screen.findByText('Full hand'));
    expect(JSON.parse(callsTo('/api/searches/r1', 'PATCH')[0][1].body)).toEqual({ touch: true });
    expect(await screen.findByText('Hand Replayer')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Hand history' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Upload log' })).toBeNull();
  });
});

describe('auto-save commitToHistory + page-exit', () => {
  async function signedInSnapshot(extraRoutes = {}) {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': ok({ search: { id: 'x' } }),
      ...extraRoutes,
    });
    window.location.hash = '#s=' + scenarioEnc();
    renderApp();
    await findChip();
    pushBatch(await liveWorker());
    fireEvent.change(potInputs().pot, { target: { value: '100' } });
  }

  it('resets only after a verified response and prevents a page-exit save from restoring old data', async () => {
    let finish;
    const save = vi.fn().mockResolvedValueOnce(ok({})).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await signedInSnapshot({
      '/api/auth/session': ok({ user: { ...USER, id:'owner' } }),
      '/api/players': ok({ profiles: [] }),
      '/api/account/data': save,
    });
    localStorage.setItem('pokerlab:study-goal:owner', 'my goal');
    localStorage.setItem('pokerlab:study-goal:other', 'another goal');
    sessionStorage.setItem('pokerlab_redirect_v1', 'draft');
    fireEvent.click(await findChip());
    fireEvent.click(screen.getByText('Account settings'));
    fireEvent.click(screen.getByText('Data & Privacy'));
    fireEvent.click(await screen.findByRole('button', { name: 'Reset all poker data' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'RESET ALL DATA' } });
    const submit = dialog.getByRole('button', { name: 'Reset all poker data' });
    fireEvent.click(submit);
    expect(await dialog.findByRole('alert')).toHaveTextContent('Could not confirm');
    expect(localStorage.getItem('holdem_player_names_v1')).toContain('Hero');
    expect(localStorage.getItem('pokerlab:study-goal:owner')).toBe('my goal');
    expect(sessionStorage.getItem('pokerlab_redirect_v1')).toBe('draft');
    const [, opts] = save.mock.lastCall;
    expect(opts).toMatchObject({ method:'POST', credentials:'include',
      headers:{ 'X-PokerLab-Account':'owner', 'Content-Type':'application/json' } });
    expect(JSON.parse(opts.body)).toEqual({ op:'resetData', confirmation:'RESET ALL DATA' });
    fireEvent.click(submit);
    fireEvent(window, new Event('pagehide'));
    await act(async () => finish(ok({ ok:true })));
    expect(screen.getByText(/All poker data reset/)).toBeVisible();
    expect(localStorage.getItem('holdem_player_names_v1')).toBeNull();
    expect(localStorage.getItem('pokerlab:study-goal:owner')).toBeNull();
    expect(localStorage.getItem('pokerlab:study-goal:other')).toBe('another goal');
    expect(sessionStorage.getItem('pokerlab_redirect_v1')).toBeNull();
    expect(localStorage.getItem('holdem_theme_v1')).toBe('dark');
    expect(await findChip()).toBeVisible();
    fireEvent(window, new Event('pagehide'));
    expect(callsTo('/api/searches', 'POST')).toHaveLength(0);
  });

  it('clearAll with no snapshot issues no POST', async () => {
    mockFetch({ '/api/auth/session': ok({ user: USER }) });
    renderApp();
    await findChip();
    dealFlop(); // a board-only entry surfaces Clear all but makes no savable snapshot (no players)
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(callsTo('/api/searches', 'POST')).toHaveLength(0);
  });

  it('clearAll commits the snapshot once with the full body and keepalive', async () => {
    await signedInSnapshot();
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    const posts = callsTo('/api/searches', 'POST');
    expect(posts).toHaveLength(1);
    const [, opts] = posts[0];
    expect(opts.keepalive).toBe(true);
    expect(opts.credentials).toBe('include');
    const body = JSON.parse(opts.body);
    expect(body.name).toBeNull();
    expect(body.players[0]).toEqual(P_AA);
    expect(body.players[1]).toEqual(P_KK);
    expect(body.board).toEqual([]);
    expect(body.playerNames.slice(0, 2)).toEqual(['Hero', 'Villain']);
    expect(body.scenario).toBe(scenarioEnc('100', ''));
    expect(body.odds[0].equity).toBeCloseTo(82.5, 5);
  });

  it('pagehide commits via fetch once and dedupes the second boundary', async () => {
    await signedInSnapshot();
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(callsTo('/api/searches', 'POST')).toHaveLength(1);
    expect(callsTo('/api/searches', 'POST')[0][1].keepalive).toBe(true);
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(callsTo('/api/searches', 'POST')).toHaveLength(1);
  });

  it('uses sendBeacon when hidden via visibilitychange, and ignores visible', async () => {
    await signedInSnapshot();
    const beacon = vi.fn(() => true);
    Object.defineProperty(navigator, 'sendBeacon', { value: beacon, configurable: true });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(beacon).not.toHaveBeenCalled();
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(beacon).toHaveBeenCalledTimes(1);
    const [url, blob] = beacon.mock.calls[0];
    expect(url).toBe('/api/searches');
    expect(blob.type).toBe('application/json');
    const body = JSON.parse(await readBlob(blob));
    expect(body.name).toBeNull();
    expect(body.scenario).toBe(scenarioEnc('100', ''));
    expect(callsTo('/api/searches', 'POST')).toHaveLength(0);
  });

  it('a rejected commit POST resets the dedupe ref so the next boundary retries', async () => {
    await signedInSnapshot({
      '/api/searches': (u, o) => {
        if (((o && o.method) || 'GET') === 'POST') throw new Error('net');
        return ok({ searches: [] });
      },
    });
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(callsTo('/api/searches', 'POST')).toHaveLength(1);
    await act(async () => {});
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(callsTo('/api/searches', 'POST')).toHaveLength(2);
  });

  it('signed out, a boundary never commits even with a populated snapshot', async () => {
    window.location.hash = '#s=' + scenarioEnc();
    renderApp();
    pushBatch(await liveWorker());
    fireEvent.change(potInputs().pot, { target: { value: '100' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(callsTo('/api/searches', 'POST')).toHaveLength(0);
  });

  it('loading a history item pre-marks it saved, so an exit boundary does not re-save it', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches/h1': ok({}),
      '/api/searches': ok({ searches: [histRow('h1', { name: 'one' })] }),
    });
    renderApp();
    await openDrawer();
    fireEvent.click(await screen.findByText('one'));
    pushBatch(await liveWorker());
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(callsTo('/api/searches', 'POST')).toHaveLength(0);
  });
});

describe('view switching and toolbar gating', () => {
  it('Solver replaces the calculator and Back returns', () => {
    renderApp();
    fireEvent.click(screen.getByRole('button', { name: 'Solver' }));
    expect(screen.getByText('Spot configuration')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'GTO river solver' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Equity calculator' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Solver' })).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('button', { name: 'Replayer' })).toBeInTheDocument();
  });

  it('Replayer commits the pending hand before taking over, and exits back to calc', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': ok({ search: { id: 'x' } }),
    });
    window.location.hash = '#s=' + scenarioEnc();
    renderApp();
    await findChip();
    pushBatch(await liveWorker());
    fireEvent.change(potInputs().pot, { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Replayer' }));
    expect(callsTo('/api/searches', 'POST')).toHaveLength(1);
    expect(screen.getByText('New hand')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull();
    fireEvent.click(document.querySelector('.replayer-back'));
    expect(screen.getByRole('button', { name: 'Clear all' })).toBeInTheDocument();
  });

  it('signed out: no Favorite button, and no upload entry (it lives in the account menu)', async () => {
    renderApp();
    await screen.findByRole('button', { name: /sign in/i });
    expect(screen.queryByRole('button', { name: 'Favorite' })).toBeNull();
    expect(screen.queryByRole('button', { name: /upload log|import pokernow/i })).toBeNull();
  });

  it('signed in: Favorite renders and the account menu Import opens the upload modal', async () => {
    mockFetch({ '/api/auth/session': ok({ user: USER }) });
    renderApp();
    const chip = await findChip();
    expect(screen.getByRole('button', { name: 'Favorite' })).toBeInTheDocument();
    fireEvent.click(chip);
    fireEvent.click(screen.getByRole('button', { name: 'Import hand history' }));
    expect(screen.getByRole('dialog', { name: 'Import hand history' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Sign in' })).toBeNull();
  });

  it('the solver theme toggle flips the documentElement light class like the calc one', () => {
    renderApp();
    expect(document.documentElement.classList.contains('light')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Solver' }));
    fireEvent.click(screen.getByLabelText('Toggle theme'));
    expect(document.documentElement.classList.contains('light')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByLabelText('Toggle theme'));
    expect(document.documentElement.classList.contains('light')).toBe(false);
  });

  it('the calc theme toggle is an svg icon in both states, never a text glyph', () => {
    renderApp();
    const btn = screen.getByLabelText('Toggle theme');
    expect(btn.querySelector('svg')).toBeInTheDocument();
    expect(btn.textContent).toBe('');
    fireEvent.click(btn); // dark -> light
    expect(btn.querySelector('svg')).toBeInTheDocument();
    expect(btn.textContent).toBe('');
  });
});

describe('context-aware account menu', () => {
  const openChipMenu = async () => { fireEvent.click(await findChip()); return document.querySelector('.user-menu'); };

  it('the replayer menu keeps Import and Hand history but drops Share', async () => {
    mockFetch({ '/api/auth/session': ok({ user: USER }), '/api/searches': ok({ searches: [] }) });
    renderApp();
    await findChip();
    fireEvent.click(screen.getByRole('button', { name: 'Replayer' }));
    expect(screen.getByText('New hand')).toBeInTheDocument();
    const menu = await openChipMenu();
    expect(menu.querySelectorAll('.user-menu-item')).toHaveLength(6);
    expect(within(menu).getByText('Import hand history')).toBeInTheDocument();
    expect(within(menu).getByText('Hand history')).toBeInTheDocument();
    expect(within(menu).getByText('Session stats')).toBeInTheDocument();
    expect(within(menu).getByText('Upgrade to Pro')).toBeInTheDocument();
    expect(within(menu).getByText('Sign out')).toBeInTheDocument();
    expect(within(menu).queryByText('Share')).toBeNull();
  });

  it('the solver menu includes account and library actions', async () => {
    mockFetch({ '/api/auth/session': ok({ user: USER }) });
    renderApp();
    await findChip();
    fireEvent.click(screen.getByRole('button', { name: 'Solver' }));
    expect(screen.getByText('Spot configuration')).toBeInTheDocument();
    const menu = await openChipMenu();
    expect(menu.querySelectorAll('.user-menu-item')).toHaveLength(6);
    expect(within(menu).getByText('Sign out')).toBeInTheDocument();
    expect(within(menu).getByText('Import hand history')).toBeInTheDocument();
    expect(within(menu).getByText('Hand history')).toBeInTheDocument();
    expect(within(menu).queryByText('Share')).toBeNull();
  });
});

describe('modal hoisting across views', () => {
  it('opens the upload dialog from the replayer account menu (was a silent no-op)', async () => {
    mockFetch({ '/api/auth/session': ok({ user: USER }), '/api/searches': ok({ searches: [] }) });
    renderApp();
    await findChip();
    fireEvent.click(screen.getByRole('button', { name: 'Replayer' }));
    fireEvent.click(await findChip());
    fireEvent.click(screen.getByRole('button', { name: 'Import hand history' }));
    expect(screen.getByRole('dialog', { name: 'Import hand history' })).toBeInTheDocument();
  });

  it('opens review from the replayer and saves only the selected hand without opening history', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/billing/status': ok({ plan: 'free', saveCap: 25, saved: 0 }),
      '/api/sessions': (_, { body }) => {
        const request = JSON.parse(body);
        return ok(request.op === 'check' ? { existing: [] } : { ...request.session, hands: 2, complete: true });
      },
      '/api/players': ok({ profiles: [] }),
      '/api/observations': ok({ added: 2, duplicates: 0 }),
      '/api/searches/import': (_, { body }) => ok({
        saved: 1, duplicates: 0, dropped: 0,
        stored: [{ handId: JSON.parse(body).items[0].handId, id: 'stored-1', duplicate: false }],
        limit: { plan: 'free', cap: 25, used: 1, atCap: false },
      }),
      '/api/searches': ok({ searches: [] }),
    });
    renderApp();
    await findChip();
    fireEvent.click(screen.getByRole('button', { name: 'Replayer' }));
    fireEvent.click(await findChip());
    fireEvent.click(screen.getByRole('button', { name: 'Import hand history' }));
    const dialog = screen.getByRole('dialog', { name: 'Import hand history' });
    dropPnLog(dialog, pnAbLog([1, 2]));
    fireEvent.click((await screen.findByText('alice')).closest('button'));
    const save = await screen.findByRole('button', { name: 'Save session' });
    expect(screen.queryByRole('dialog', { name: 'Import hand history' })).toBeNull();
    expect(callsTo('/api/searches', 'POST')).toHaveLength(0);
    fireEvent.click(save);
    fireEvent.click(await screen.findByRole('button', { name: /Choose hands/ }));
    const picker = within(screen.getByRole('dialog', { name: 'Choose replays' }));
    enterHand(picker.getByPlaceholderText(/Type a hand number/), '1');
    fireEvent.click(picker.getByRole('button', { name: 'Add 1 replay' }));
    fireEvent.click(await within(screen.getByRole('dialog', { name: 'Save session' })).findByRole('button', { name: 'Save session' }));
    expect(await screen.findByText(/Session saved · 2 hands in report/)).toBeInTheDocument();
    const report = callsTo('/api/sessions', 'POST').map(([, o]) => JSON.parse(o.body)).find(r => r.op === 'save');
    expect(report.items).toHaveLength(2);
    const posts = callsTo('/api/searches/import', 'POST');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0][1].body)).toMatchObject({
      preserveExisting: true, items: [{ isReplay: true, name: 'Hand #1' }],
    });
    expect(screen.getByRole('heading', { name: 'Session review' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Hand history' })).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Save hands' })).toBeNull();
  });
});

describe('account slot while the session loads', () => {
  // a session call that stays open until the test lets it go
  function heldSession(user) {
    let release;
    mockFetch({ '/api/auth/session': () => new Promise((res) => { release = () => res(ok({ user })); }) });
    return () => act(async () => { release(); });
  }

  it('a returning account holds its place instead of showing Sign in first', async () => {
    localStorage.setItem('pokerlab_signed_in_v1', '1');
    const release = heldSession(USER);
    renderApp();
    expect(document.querySelector('.nav-end .user-chip-pending')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    await release();
    expect(await findChip()).toBeInTheDocument();
    expect(document.querySelector('.user-chip-pending')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
  });

  it('a first-time visitor gets Sign in straight away', async () => {
    const release = heldSession(null);
    renderApp();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(document.querySelector('.user-chip-pending')).toBeNull();
    await release();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('gives the slot back to Sign in when the remembered session has ended', async () => {
    localStorage.setItem('pokerlab_signed_in_v1', '1');
    const release = heldSession(null);
    renderApp();
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    await release();
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(document.querySelector('.user-chip-pending')).toBeNull();
    expect(localStorage.getItem('pokerlab_signed_in_v1')).toBeNull();
  });

  it('holds the slot in the replayer and solver headers too', async () => {
    localStorage.setItem('pokerlab_signed_in_v1', '1');
    heldSession(USER);
    renderApp();
    fireEvent.click(screen.getByRole('button', { name: 'Replayer' }));
    expect(document.querySelector('.nav-end .user-chip-pending')).not.toBeNull();
    fireEvent.click(document.querySelector('.replayer-back'));
    fireEvent.click(screen.getByRole('button', { name: 'Solver' }));
    expect(document.querySelector('.nav-end .user-chip-pending')).not.toBeNull();
  });
});

describe('calculator table fit', () => {
  // jsdom lays nothing out: give the stage a wrapper width, a top offset and a window height
  function layout({ wrap, top = 70, height }) {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function () {
      return this.classList.contains('stage-wrap') ? wrap : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
      return { top: this.classList.contains('stage-scaler') ? top : 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 };
    });
    vi.stubGlobal('innerHeight', height);
  }
  const stageSize = () => {
    const el = document.querySelector('.stage-scaler');
    return [parseInt(el.style.width, 10), parseInt(el.style.height, 10)];
  };
  afterEach(() => { vi.restoreAllMocks(); });

  it('stays full size when the window has room under it', () => {
    layout({ wrap: 1392, height: 900 });
    renderApp();
    expect(stageSize()).toEqual([1080, 600]);
  });

  it('shrinks on a short window so the equity panel starts on screen', () => {
    layout({ wrap: 1232, height: 720 });
    renderApp();
    expect(stageSize()).toEqual([900, 500]); // (720 - 70 - 150) / 600
  });

  it('stops shrinking at three quarters', () => {
    layout({ wrap: 1232, height: 480 });
    renderApp();
    expect(stageSize()).toEqual([810, 450]);
  });

  it('a narrow window still wins when it asks for less', () => {
    layout({ wrap: 708, height: 720 }); // 700 / 1080 is under the height fit
    renderApp();
    expect(stageSize()).toEqual([700, 388]);
  });

  it('the phone stage ignores the window height', () => {
    layout({ wrap: 383, height: 500 });
    renderApp();
    expect(document.querySelector('.stage').className).toContain('compact');
    expect(stageSize()).toEqual([375, 531]); // 375 / 500 of the 500x708 stage
  });
});

describe('UserChip', () => {
  it('shows the name with an initial avatar, or an image avatar when set', async () => {
    mockFetch({ '/api/auth/session': ok({ user: USER }) });
    const { unmount } = renderApp();
    const chip = await findChip();
    expect(chip.querySelector('.user-avatar').textContent).toBe('A');
    expect(document.querySelector('img.user-avatar-img')).toBeNull();
    unmount();
    mockFetch({ '/api/auth/session': ok({ user: { ...USER, image: 'http://x/a.png' } }) });
    renderApp();
    await findChip();
    const img = document.querySelector('img.user-avatar-img');
    expect(img).toBeInTheDocument();
    expect(img).toHaveAttribute('src', 'http://x/a.png');
  });

  it('opens a menu with the account header and the seven items', async () => {
    mockFetch({ '/api/auth/session': ok({ user: USER }) });
    renderApp();
    fireEvent.click(await findChip());
    const menu = document.querySelector('.user-menu');
    expect(within(menu).getByText('Arun')).toBeInTheDocument();
    expect(within(menu).getByText('a@b.c')).toBeInTheDocument();
    expect(menu.querySelectorAll('.user-menu-item')).toHaveLength(7);
    expect(within(menu).getByText('Account settings')).toBeInTheDocument();
    expect(within(menu).getByText('Import hand history')).toBeInTheDocument();
    expect(within(menu).getByText('Hand history')).toBeInTheDocument();
    expect(within(menu).getByText('Session stats')).toBeInTheDocument();
    expect(within(menu).getByText('Share')).toBeInTheDocument();
    expect(within(menu).getByText('Upgrade to Pro')).toBeInTheDocument();
    expect(within(menu).getByText('Sign out')).toBeInTheDocument();
  });

  it('Hand history closes the menu and opens the drawer; the list is prefetched at sign-in and refreshed on open', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': ok({ searches: [] }),
    });
    renderApp();
    fireEvent.click(await findChip());
    fireEvent.click(screen.getByText('Hand history'));
    expect(document.querySelector('.user-menu')).toBeNull();
    expect(await screen.findByRole('dialog', { name: 'Hand history' })).toBeInTheDocument();
    expect(await screen.findByText('No saved hands yet')).toBeInTheDocument();
    expect(callsTo('/api/searches', 'GET')).toHaveLength(2);
  });

  it('Share closes the menu and opens the share modal with the scenario url', async () => {
    mockFetch({ '/api/auth/session': ok({ user: USER }) });
    renderApp();
    fireEvent.click(await findChip());
    fireEvent.click(screen.getByText('Share'));
    expect(document.querySelector('.user-menu')).toBeNull();
    const expected = buildShareUrl({
      players: Array(9).fill(null), board: [],
      playerNames: Array(9).fill(null), pot: '', callAmt: '',
    });
    expect(expected).toContain('#s=');
    expect(screen.getByDisplayValue(expected)).toBeInTheDocument();
  });

  it('mousedown outside closes the menu; inside keeps it open', async () => {
    mockFetch({ '/api/auth/session': ok({ user: USER }) });
    renderApp();
    fireEvent.click(await findChip());
    fireEvent.mouseDown(screen.getByText('Hand history'));
    expect(document.querySelector('.user-menu')).not.toBeNull();
    fireEvent.mouseDown(document.body);
    expect(document.querySelector('.user-menu')).toBeNull();
  });

  it('Sign out POSTs /api/auth/signout and swaps the chip for the Sign in button', async () => {
    let signedIn = true;
    mockFetch({
      '/api/auth/signout': () => { signedIn = false; return ok({}); },
      '/api/auth/session': () => ok({ user: signedIn ? USER : null }),
    });
    renderApp();
    fireEvent.click(await findChip());
    fireEvent.click(screen.getByText('Sign out'));
    await screen.findByRole('heading', { name: /Poker analysis/ });
    expect(await screen.findByRole('button', { name: /sign in/i })).toBeInTheDocument();
    expect(callsTo('/api/auth/signout', 'POST')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /Arun/ })).toBeNull();
  });
});

describe('URL hash auto-load', () => {
  it('loads a #s= scenario, strips the hash, and shows a toast that expires at 3.6s', async () => {
    vi.useFakeTimers();
    window.location.hash = '#s=' + scenarioEnc('100', '50');
    renderApp();
    await act(async () => {});
    expect(screen.getByText('Loaded shared scenario')).toBeInTheDocument();
    expect(window.location.hash).toBe('');
    expect(screen.getAllByText('Hero').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Villain').length).toBeGreaterThan(0);
    expect(potInputs().pot).toHaveValue(100);
    expect(potInputs().call).toHaveValue(50);
    act(() => { vi.advanceTimersByTime(3599); });
    expect(screen.getByText('Loaded shared scenario')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.queryByText('Loaded shared scenario')).toBeNull();
  });

  it('a #r= replay hash mounts straight into the replayer and strips the hash', async () => {
    window.location.hash = '#r=' + encodeReplay(REPLAY_HAND);
    renderApp();
    expect(await screen.findByText('Hand Replayer')).toBeInTheDocument();
    expect(window.location.hash).toBe('');
    expect(screen.getByText('rex')).toBeInTheDocument();
    expect(screen.getByText('Blinds posted')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Upload log' })).toBeNull();
  });

  it('a hash-loaded scenario is pre-marked saved, so the first boundary does not auto-save', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': ok({ search: { id: 'x' } }),
    });
    window.location.hash = '#s=' + scenarioEnc();
    renderApp();
    await findChip();
    pushBatch(await liveWorker());
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(callsTo('/api/searches', 'POST')).toHaveLength(0);
  });
});

describe('release navigation and unsaved work', () => {
  it('opens the public homepage and keeps the sample calculator spot while browsing plans', async () => {
    window.history.replaceState(null, '', '/');
    renderApp();
    expect(screen.getByRole('heading', { name: /Poker analysis/ })).toBeInTheDocument();
    const demo = await screen.findByRole('tablist', { name: 'Sample hands' });
    expect(within(demo).getAllByRole('tab')).toHaveLength(3);
    fireEvent.click(screen.getByRole('link', { name: 'Open calculator' }));
    fireEvent.click(screen.getByRole('button', { name: 'Try sample hand' }));
    expect(window.location.pathname).toBe('/calculator');
    fireEvent.click(screen.getByRole('button', { name: 'Pricing' }));
    expect(window.location.pathname).toBe('/pricing');
    fireEvent.click(screen.getByRole('button', { name: 'Calculator' }));
    expect(potInputs().pot).toHaveValue(100);
    expect(potInputs().call).toHaveValue(50);
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(potInputs().pot).toHaveValue(null);
    expect(potInputs().call).toHaveValue(null);
    expect(callsTo('/api/searches', 'POST')).toHaveLength(0);
  });

  it('opens the featured flop without auto-saving it or replacing an edited hand on return', async () => {
    window.history.replaceState(null, '', '/');
    mockFetch({ '/api/auth/session': ok({ user: USER }) });
    renderApp();
    await findChip();
    const table = screen.getByRole('img', { name: /Pocket aces.*king-queen/i });
    expect(within(table).getByText('66.2%')).toBeInTheDocument();
    expect(within(table).getByText('33.8%')).toBeInTheDocument();
    expect(within(table).queryByRole('button')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try sample hand' }));
    expect(window.location.pathname).toBe('/calculator');
    const worker = await liveWorker();
    const { players, board } = worker.posted[0];
    const code = ({ v, s }) => v + s;
    expect(players[0].hand.map(code)).toEqual(['As', 'Ah']);
    expect(players[4].hand.map(code)).toEqual(['Kc', 'Qc']);
    expect(board.map(code)).toEqual(['Ac', 'Jc', '4d']);
    pushBatch(worker);
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(callsTo('/api/searches', 'POST')).toHaveLength(0);
    setPotCall('72', '24');
    fireEvent.click(screen.getByRole('button', { name: 'PokerLab' }));
    expect(screen.queryByRole('button', { name: 'Try sample hand' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Explore Pro' })).toHaveAttribute('href', '#demo');
    fireEvent.click(screen.getByRole('link', { name: 'Open calculator' }));
    expect(potInputs().pot).toHaveValue(72);
    expect(potInputs().call).toHaveValue(24);
  });

  it('retains a custom solver pot through pricing, including a browser back navigation', async () => {
    window.history.replaceState(null, '', '/solver');
    renderApp();
    const pot = screen.getByLabelText('Pot size');
    fireEvent.change(pot, { target: { value: '27' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pricing' }));
    expect(document.title).toContain('Plans & pricing');
    window.history.back();
    expect(await screen.findByLabelText('Pot size')).toHaveValue(27);
    expect(document.title).toContain('GTO river solver');
  });

  it('restores a guest draft on the pricing page and commits the edited hand after sign-in', async () => {
    const beforeRedirect = renderApp();
    await screen.findByRole('button', { name: 'Sign in' });
    fireEvent.click(screen.getByRole('button', { name: 'Try sample hand' }));
    setPotCall('84', '28');
    fireEvent.click(screen.getByRole('button', { name: 'Pricing' }));
    window.dispatchEvent(new Event('pokerlab:redirect'));
    const draft = sessionStorage.getItem('pokerlab_redirect_v1');
    expect(draft).toBeTruthy();
    beforeRedirect.unmount();
    // The OAuth callback starts the app again on its root URL.
    window.history.replaceState(null, '', '/');
    mockFetch({ '/api/auth/session': ok({ user: USER }), '/api/searches': ok({ searches: [] }) });
    const next = renderApp();
    await waitFor(() => expect(window.location.pathname).toBe('/pricing'));
    expect(sessionStorage.getItem('pokerlab_redirect_v1')).toBeNull();
    const page = within(next.container);
    fireEvent.click(page.getByRole('button', { name: 'Calculator' }));
    expect(page.getByLabelText('Pot (before bet)')).toHaveValue(84);
    pushBatch(await liveWorker());
    fireEvent.click(page.getByRole('button', { name: 'Clear all' }));
    expect(callsTo('/api/searches', 'POST')).toHaveLength(1);
  });

  it('does not save an empty favorite or duplicate one if the tab is hidden during the request', async () => {
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': (_, options) => options.method === 'POST' ? pending : ok({ searches: [] }),
    });
    renderApp();
    await findChip();
    expect(screen.getByRole('button', { name: 'Favorite' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Try sample hand' }));
    setPotCall('90','25');
    pushBatch(await liveWorker());
    fireEvent.click(screen.getByRole('button', { name: 'Favorite' }));
    const dialog = screen.getByRole('dialog', { name: 'Save hand' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Favorite' }));
    const beacon = vi.fn();
    vi.stubGlobal('navigator', { sendBeacon: beacon });
    window.dispatchEvent(new Event('pagehide'));
    expect(beacon).not.toHaveBeenCalled();
    await act(async () => finish(ok({ search: { id: 'favorite' } })));
    expect(screen.getByRole('button', { name: 'Favorited' })).toBeDisabled();
    expect(callsTo('/api/searches', 'POST')).toHaveLength(1);
  });
});

it('labels all four suits in the calculator hand picker and asks for a second player', async () => {
  renderApp();
  fireEvent.click(screen.getByRole('button', { name: 'Deal cards to Player 1' }));
  const picker = within(screen.getByRole('dialog', { name: 'Player 1' }));
  expect(picker.getAllByRole('button', { name: /^A of / })).toHaveLength(4);
  const ace = picker.getByRole('button', { name: 'A of spades' });
  fireEvent.click(ace);
  expect(ace).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(picker.getByRole('button', { name: '10 of hearts' }));
  fireEvent.click(picker.getByRole('button', { name: 'Confirm hand' }));
  expect(screen.getByText('Add an opponent to compare equity.')).toBeInTheDocument();
  expect(screen.queryByText('100.0%')).toBeNull();
  await screen.findByRole('button', { name: 'Sign in' });
});
