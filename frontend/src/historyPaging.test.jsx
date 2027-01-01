import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import App from './App.jsx';
import { AuthProvider } from './AuthContext.jsx';
import { encodeScenario } from './scenario.js';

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

const verb = (o) => (o && o.method) || 'GET';
const callsTo = (substr, m) =>
  global.fetch.mock.calls.filter(([u, o]) => String(u).includes(substr) && (!m || verb(o) === m));

const paramsOf = (u) => Object.fromEntries(new URL(String(u), 'http://x').searchParams);
// GETs of the list itself, never /api/searches/<id>
const listGets = () => global.fetch.mock.calls
  .filter(([u, o]) => /^\/api\/searches\?/.test(String(u)) && verb(o) === 'GET')
  .map(([u]) => paramsOf(u));
const starredGets = () => listGets().filter(q => q.starred);

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

const page = (searches, nextCursor = null) => ({ searches, nextCursor });

// answers the list endpoint by query: cursor -> that page, starred -> the favorites
// fill, else page 1. `write` handles POST/DELETE.
const listApi = ({ first = {}, byCursor = {}, starred = {}, write } = {}) => (u, o) => {
  if (verb(o) !== 'GET') return write ? write(u, o) : ok({});
  const q = paramsOf(u);
  const pick = q.starred ? starred : q.cursor ? (byCursor[q.cursor] || {}) : first;
  return typeof pick === 'function' ? pick(u, o) : ok(pick);
};

const c = (s) => ({ v: s[0], s: s[1] });
const USER = { name: 'user_test01', email: 'a@b.c' };
const P_AA = { kind: 'hand', hand: [c('As'), c('Ah')] };
const P_KK = { kind: 'hand', hand: [c('Ks'), c('Kh')] };

const scenarioEnc = () => encodeScenario({
  players: [P_AA, P_KK], board: [], playerNames: ['Hero', 'Villain'], pot: '100', callAmt: '50',
});

const histRow = (id, over = {}) => ({
  id, players: [P_AA, P_KK], board: [], playerNames: ['Hero', 'Villain'],
  odds: {}, favorite: false, createdAt: '2026-01-01T00:00:00Z',
  scenario: scenarioEnc(), ...over,
});

const REPLAY_HAND = {
  setup: {
    sb: 50, bb: 100, ante: 0, cents: false,
    seats: [
      { name: 'player_test01', stack: 10000, pos: 'BTN', cards: null },
      { name: 'player_test02', stack: 8000, pos: 'SB', cards: [c('Ah'), c('Kh')] },
      { name: 'player_test03', stack: 12000, pos: 'BB', cards: [c('Qd'), c('Qs')] },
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

// what a paged list row carries for a replay: setup + counts, no action array
const slimReplayRow = (id, over = {}) => ({
  id, isReplay: true, favorite: false, createdAt: '2026-01-01T00:00:00Z',
  replay: { slim: true, setup: REPLAY_HAND.setup, board: REPLAY_HAND.board, actionCount: 3 },
  ...over,
});

const renderApp = () => render(<AuthProvider><App /></AuthProvider>);
const findChip = () => screen.findByRole('button', { name: /user_test01/ });
const toastText = () => document.querySelector('.shared-toast')?.textContent;
const rowNames = () => [...document.querySelectorAll('.hist-row-name')].map(el => el.textContent);
const moreBtn = () => screen.queryByRole('button', { name: /Load more|Loading…/ });
const tabFor = (label) => screen.getByText(label).closest('button');

async function openDrawer() {
  fireEvent.click(await findChip());
  fireEvent.click(screen.getByText('Hand history'));
  return screen.findByRole('dialog', { name: 'Hand history' });
}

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
  window.history.replaceState(null, '', '/');
});

describe('history paging requests', () => {
  it('asks for the first page with limit=60 and credentials', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({ first: page([histRow('h1', { name: 'one' })]) }),
    });
    renderApp();
    await findChip();
    await waitFor(() => expect(listGets()).toHaveLength(1));
    expect(listGets()[0]).toEqual({ limit: '60' });
    expect(callsTo('/api/searches', 'GET')[0][1].credentials).toBe('include');
  });

  it('shows Load more only with a nextCursor, and asks for the next page by cursor', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({
        first: page([histRow('h1', { name: 'one' })], 'c1'),
        byCursor: { c1: page([histRow('h2', { name: 'two' })]) },
      }),
    });
    renderApp();
    await openDrawer();
    await screen.findByText('one');
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('two')).toBeInTheDocument();
    expect(listGets().at(-1)).toEqual({ limit: '60', cursor: 'c1' });
    // the last page came back without a cursor, so the button retires
    expect(moreBtn()).toBeNull();
  });

  it('appends pages deduped by id and re-sorted newest first', async () => {
    const one = histRow('h1', { name: 'one', createdAt: '2026-01-01T00:00:00Z' });
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({
        first: page([histRow('h2', { name: 'two', createdAt: '2026-01-02T00:00:00Z' }), one], 'c1'),
        byCursor: {
          c1: page([
            one, // already on screen
            histRow('h3', { name: 'three', createdAt: '2026-01-03T00:00:00Z' }),
            histRow('h0', { name: 'zero', createdAt: '2025-12-31T00:00:00Z' }),
          ], 'c2'),
        },
      }),
    });
    renderApp();
    await openDrawer();
    await screen.findByText('one');
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await screen.findByText('three');
    expect(rowNames()).toEqual(['three', 'two', 'one', 'zero']);
    expect(screen.getAllByText('one')).toHaveLength(1);
    expect(moreBtn()).toHaveTextContent('Load more'); // c2 keeps it alive
  });

  it('Load more waits out the read limit', async () => {
    const limited = { ok: false, status: 429, headers: new Headers({ 'Retry-After': '1' }), json: async () => ({}) };
    let asked = 0;
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({
        first: page([histRow('h1', { name: 'one' })], 'c1'),
        byCursor: { c1: () => asked++ ? ok(page([histRow('h2', { name: 'two' })])) : limited },
      }),
    });
    renderApp();
    await openDrawer();
    await screen.findByText('one');
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('two')).toBeInTheDocument();
    expect(toastText()).toBeUndefined();
  });

  it('a failed Load more toasts and leaves the button usable', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({
        first: page([histRow('h1', { name: 'one' })], 'c1'),
        byCursor: { c1: () => fail(500) },
      }),
    });
    renderApp();
    await openDrawer();
    await screen.findByText('one');
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(toastText()).toBe('HTTP 500'));
    expect(screen.getByRole('button', { name: 'Load more' })).not.toBeDisabled();
    expect(screen.getByText('one')).toBeInTheDocument();
  });

  it.each([
    ['a lost connection', () => { throw new TypeError('Failed to fetch'); }],
    ['an answer that was cut off', () => ({ ...ok(), json: async () => { throw new SyntaxError('Unexpected end of JSON input'); } })],
  ])('names %s in its own words', async (_, answer) => {
    let first = answer;
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({ first: () => first(), byCursor: { c1: answer } }),
    });
    renderApp();
    const drawer = await openDrawer();
    await waitFor(() => expect(within(drawer).getByRole('alert')).toHaveTextContent("Couldn't load historyNetwork error"));
    first = () => ok(page([histRow('h1', { name: 'one' })], 'c1'));
    fireEvent.click(within(drawer).getByRole('button', { name: 'Try again' }));
    await screen.findByText('one');
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(toastText()).toBe('Could not load more'));
  });

  it('the Starred tab fills favorites once with starred=1&limit=200', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({
        first: page([histRow('h1', { name: 'one' })], 'c1'),
        starred: page([histRow('h9', { name: 'old fave', favorite: true })]),
      }),
    });
    renderApp();
    await openDrawer();
    await screen.findByText('one');
    fireEvent.click(tabFor('Starred'));
    expect(await screen.findByText('old fave')).toBeInTheDocument();
    expect(starredGets()).toEqual([{ limit: '200', starred: '1' }]);
    // flipping back and forth must not refetch the same fill
    fireEvent.click(tabFor('All'));
    fireEvent.click(tabFor('Starred'));
    await act(async () => {});
    expect(starredGets()).toHaveLength(1);
  });

  it('the Starred tab skips the fill when the first page was the whole list', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({ first: page([histRow('h1', { name: 'one', favorite: true })]) }),
    });
    renderApp();
    await openDrawer();
    await screen.findByText('one');
    fireEvent.click(tabFor('Starred'));
    await act(async () => {});
    expect(starredGets()).toHaveLength(0);
    expect(screen.getByText('one')).toBeInTheDocument();
  });
});

describe('favorites on later pages', () => {
  const fave = page([histRow('h9', { name: 'old fave', favorite: true })]);

  it('loads them when Starred was opened before the first page arrived', async () => {
    const first = deferred();
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({ first: () => first.promise, starred: fave }),
    });
    renderApp();
    await openDrawer();
    fireEvent.click(tabFor('Starred'));
    expect(starredGets()).toHaveLength(0);
    await act(async () => { first.resolve(ok(page([histRow('h1', { name: 'one' })], 'c1'))); });
    expect(await screen.findByText('old fave')).toBeInTheDocument();
    expect(starredGets()).toHaveLength(1);
  });

  it('loads them again after a refresh replaces the list under the open tab', async () => {
    const refresh = deferred();
    const first = () => ok(page([histRow('h1', { name: 'one' })], 'c1'));
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({ first: () => (listGets().length > 1 ? refresh.promise : first()), starred: fave }),
    });
    renderApp();
    await openDrawer();
    await screen.findByText('one');
    fireEvent.click(tabFor('Starred'));
    await screen.findByText('old fave');
    await act(async () => { refresh.resolve(first()); });
    expect(await screen.findByText('old fave')).toBeInTheDocument();
    expect(starredGets()).toHaveLength(2);
  });

  it('says so while they load, and does not repeat a failed request by itself', async () => {
    const starred = deferred();
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({ first: page([histRow('h1', { name: 'one' })], 'c1'), starred: () => starred.promise }),
    });
    renderApp();
    await openDrawer();
    await screen.findByText('one');
    fireEvent.click(tabFor('Starred'));
    expect(screen.getByText('Loading favorites…')).toBeInTheDocument();
    expect(screen.queryByText('No favorited hands yet')).toBeNull();
    await act(async () => { starred.resolve(fail(500)); });
    await waitFor(() => expect(toastText()).toMatch(/Could not load favorites/));
    await act(async () => {});
    expect(starredGets()).toHaveLength(1);
    fireEvent.click(tabFor('Starred')); // a click tries again
    await waitFor(() => expect(starredGets()).toHaveLength(2));
  });

  it('offer a retry when they cannot be loaded', async () => {
    const answers = [];
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({
        first: page([histRow('h1', { name: 'one' })], 'c1'),
        starred: () => { const d = deferred(); answers.push(d); return d.promise; },
      }),
    });
    renderApp();
    await openDrawer();
    await screen.findByText('one');
    fireEvent.click(tabFor('Starred'));
    await waitFor(() => expect(answers).toHaveLength(1));
    await act(async () => { answers[0].resolve(fail(500)); });
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load your favorites");
    expect(screen.queryByText('No favorited hands yet')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(answers).toHaveLength(2));
    await act(async () => { answers[1].resolve(ok(page([histRow('h9', { name: 'old fave', favorite: true })]))); });
    expect(screen.getByText('old fave')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('stale-while-revalidate history', () => {
  it('spins on the very first load, and one in-flight request serves both openers', async () => {
    const first = deferred();
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({ first: () => first.promise }),
    });
    renderApp();
    await findChip();
    await waitFor(() => expect(listGets()).toHaveLength(1)); // prefetch
    const drawer = await openDrawer();
    expect(screen.getByText('Loading hand history…')).toBeInTheDocument();
    expect(listGets()).toHaveLength(1); // the open reused the in-flight prefetch
    fireEvent.click(within(drawer).getByLabelText('Close'));
    await openDrawer();
    expect(listGets()).toHaveLength(1); // and so did the reopen
    await act(async () => { first.resolve(ok(page([histRow('h1', { name: 'one' })]))); });
    expect(screen.getByText('one')).toBeInTheDocument();
    expect(screen.queryByText('Loading hand history…')).toBeNull();
  });

  it('keeps the rows on screen while a later refresh is in flight', async () => {
    const first = deferred();
    const second = deferred();
    let n = 0;
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({ first: () => (++n === 1 ? first.promise : second.promise) }),
    });
    renderApp();
    await findChip();
    await waitFor(() => expect(listGets()).toHaveLength(1));
    await act(async () => { first.resolve(ok(page([histRow('h1', { name: 'one' })]))); });
    await openDrawer();
    await waitFor(() => expect(listGets()).toHaveLength(2));
    expect(screen.queryByText('Loading hand history…')).toBeNull();
    expect(screen.getByText('one')).toBeInTheDocument();
    await act(async () => {
      second.resolve(ok(page([histRow('h1', { name: 'one' }), histRow('h2', { name: 'two' })])));
    });
    expect(screen.getByText('two')).toBeInTheDocument();
  });

  it('prefetches the first page at sign-in, before the drawer is ever opened', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({ first: page([histRow('h1', { name: 'one' })]) }),
    });
    renderApp();
    await findChip();
    await waitFor(() => expect(listGets()).toHaveLength(1));
    expect(screen.queryByRole('dialog', { name: 'Hand history' })).toBeNull();
  });

  it('fetches nothing while signed out', async () => {
    mockFetch({ '/api/searches': listApi({ first: page([histRow('h1')]) }) });
    renderApp();
    await screen.findByRole('button', { name: /sign in/i });
    await act(async () => {});
    expect(listGets()).toHaveLength(0);
  });
});

describe('bulk clear', () => {
  const twoRows = () => page([
    histRow('h1', { name: 'one' }),
    histRow('h2', { name: 'two', favorite: true }),
  ], 'c1');

  it('sends one DELETE, then reloads the list and the plan', async () => {
    let cleared = false;
    mockFetch({
      '/api/auth/session': ok({ user: { ...USER, id: 'owner' } }),
      '/api/billing/status': ok({ plan: 'free', saveCap: 25, saved: 2, billingEnabled: true }),
      '/api/searches': listApi({
        first: () => ok(cleared ? page([histRow('h2', { name: 'two', favorite: true })]) : twoRows()),
        write: () => { cleared = true; return ok({ deleted: 1 }); },
      }),
    });
    renderApp();
    const drawer = await openDrawer();
    await screen.findByText('one');
    expect(moreBtn()).toHaveTextContent('Load more');
    const plansBefore = callsTo('/api/billing/status', 'GET').length;
    const listsBefore = listGets().length;
    fireEvent.click(within(drawer).getByText('Clear all'));
    fireEvent.change(within(drawer).getByRole('textbox', { name: /Type CLEAR/ }), { target: { value: 'CLEAR' } });
    fireEvent.click(within(drawer).getByText('Clear'));
    expect(screen.queryByText('one')).toBeNull();
    expect(screen.getByText('two')).toBeInTheDocument();
    expect(moreBtn()).toBeNull();
    const dels = callsTo('/api/searches', 'DELETE');
    expect(dels).toHaveLength(1);
    expect(String(dels[0][0])).toBe('/api/searches');
    expect(dels[0][1]).toMatchObject({ credentials: 'include', headers: { 'X-PokerLab-Account': 'owner' } });
    await waitFor(() => expect(callsTo('/api/billing/status', 'GET')).toHaveLength(plansBefore + 1));
    await waitFor(() => expect(listGets()).toHaveLength(listsBefore + 1));
    expect(screen.queryByText('one')).toBeNull();
    expect(screen.getByText('two')).toBeInTheDocument();
  });

  it('brings back starred hands that were on later pages', async () => {
    let cleared = false;
    const late = deferred();
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({
        first: () => {
          if (!cleared) return listGets().length > 1 ? late.promise : ok(twoRows());
          return ok(page([histRow('h2', { name: 'two', favorite: true }), histRow('h9', { name: 'old fave', favorite: true })]));
        },
        write: () => { cleared = true; return ok({ deleted: 80 }); },
      }),
    });
    renderApp();
    const drawer = await openDrawer(); // this refresh is still running when the hands are cleared
    await screen.findByText('one');
    fireEvent.click(within(drawer).getByText('Clear all'));
    fireEvent.change(within(drawer).getByRole('textbox', { name: /Type CLEAR/ }), { target: { value: 'CLEAR' } });
    fireEvent.click(within(drawer).getByText('Clear'));
    expect(await screen.findByText('old fave')).toBeInTheDocument();
    await act(async () => { late.resolve(ok(twoRows())); });
    expect(rowNames().sort()).toEqual(['old fave', 'two']);
    fireEvent.click(tabFor('Starred'));
    expect(rowNames().sort()).toEqual(['old fave', 'two']);
  });

  it('does not call the library empty while the starred hands are still on their way', async () => {
    const removal = deferred();
    let cleared = false;
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({
        first: () => ok(cleared ? page([histRow('h9', { name: 'old fave', favorite: true })]) : page([histRow('h1', { name: 'one' })], 'c1')),
        write: () => removal.promise,
      }),
    });
    renderApp();
    const drawer = await openDrawer();
    await screen.findByText('one');
    fireEvent.click(within(drawer).getByText('Clear all'));
    fireEvent.change(within(drawer).getByRole('textbox', { name: /Type CLEAR/ }), { target: { value: 'CLEAR' } });
    fireEvent.click(within(drawer).getByText('Clear'));
    expect(screen.queryByText('one')).toBeNull();
    expect(screen.queryByText('No saved hands yet')).toBeNull();
    cleared = true;
    await act(async () => { removal.resolve(ok({ deleted: 80 })); });
    expect(await screen.findByText('old fave')).toBeInTheDocument();
    expect(screen.queryByText('Loading hand history…')).toBeNull();
  });

  it('a failed DELETE toasts and refetches the list', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({ first: twoRows(), write: () => fail(500) }),
    });
    renderApp();
    const drawer = await openDrawer();
    await screen.findByText('one');
    const listsBefore = listGets().length;
    fireEvent.click(within(drawer).getByText('Clear all'));
    fireEvent.change(within(drawer).getByRole('textbox', { name: /Type CLEAR/ }), { target: { value: 'CLEAR' } });
    fireEvent.click(within(drawer).getByText('Clear'));
    expect(screen.queryByText('one')).toBeNull();
    await waitFor(() => expect(toastText()).toBe('Could not clear history'));
    expect(await screen.findByText('one')).toBeInTheDocument();
    expect(listGets()).toHaveLength(listsBefore + 1);
    expect(moreBtn()).toHaveTextContent('Load more'); // the refetch restored the cursor
  });
});

describe('slim replay rows', () => {
  it('pulls the full hand by id before opening the replayer', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches/r1': (u, o) => (verb(o) === 'GET'
        ? ok({ search: { ...slimReplayRow('r1'), replay: REPLAY_HAND } })
        : ok({})),
      '/api/searches': listApi({ first: page([slimReplayRow('r1')]) }),
    });
    renderApp();
    await openDrawer();
    fireEvent.click(await screen.findByText('Full hand'));
    expect(await screen.findByText('Hand Replayer')).toBeInTheDocument();
    expect(callsTo('/api/searches/r1', 'GET')).toHaveLength(1);
    expect(callsTo('/api/searches/r1', 'GET')[0][1].credentials).toBe('include');
    expect(screen.getByText('player_test01')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Hand history' })).toBeNull();
  });

  it('says that the hand is opening until it has loaded', async () => {
    const answer = deferred();
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches/r1': (u, o) => (verb(o) === 'GET' ? answer.promise : ok({})),
      '/api/searches': listApi({ first: page([slimReplayRow('r1')]) }),
    });
    renderApp();
    await openDrawer();
    fireEvent.click(await screen.findByText('Full hand'));
    expect(screen.getByRole('status')).toHaveTextContent('Opening hand…');
    await act(async () => { answer.resolve(ok({ search: { ...slimReplayRow('r1'), replay: REPLAY_HAND } })); });
    expect(await screen.findByText('Hand Replayer')).toBeInTheDocument();
    expect(toastText()).toBeUndefined();
  });

  it('a failed by-id fetch toasts and stays in the drawer', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches/r1': (u, o) => (verb(o) === 'GET' ? fail(500) : ok({})),
      '/api/searches': listApi({ first: page([slimReplayRow('r1')]) }),
    });
    renderApp();
    await openDrawer();
    fireEvent.click(await screen.findByText('Full hand'));
    await waitFor(() => expect(toastText()).toBe('Could not load that hand'));
    expect(screen.queryByText('Hand Replayer')).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Hand history' })).toBeInTheDocument();
  });

  it('opens a non-slim replay straight from the row', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches/r1': ok({}),
      '/api/searches': listApi({
        first: page([{ ...slimReplayRow('r1'), replay: REPLAY_HAND }]),
      }),
    });
    renderApp();
    await openDrawer();
    fireEvent.click(await screen.findByText('Full hand'));
    expect(await screen.findByText('Hand Replayer')).toBeInTheDocument();
    expect(callsTo('/api/searches/r1', 'GET')).toHaveLength(0);
  });
});

describe('toHistoryItem preview fields', () => {
  it('labels a range hero from rangeCount, falling back to the range array', async () => {
    const rangeRow = (id, name, hero) => histRow(id, {
      name, players: [hero], playerNames: ['Hero'],
    });
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({
        first: page([
          rangeRow('g1', 'counted', { kind: 'range', rangeCount: 42 }),
          rangeRow('g2', 'listed', { kind: 'range', range: ['AA', 'KK', 'QQ'] }),
          rangeRow('g3', 'bare', { kind: 'range' }),
          rangeRow('g4', 'single', { kind: 'range', rangeCount: 1 }),
        ]),
      }),
    });
    renderApp();
    await openDrawer();
    await screen.findByText('counted');
    const labelIn = (name) => screen.getByText(name).closest('.hist-row').querySelector('.range-tag').textContent;
    expect(labelIn('counted')).toBe('42 hands');
    expect(labelIn('listed')).toBe('3 hands');
    expect(labelIn('bare')).toBe('0 hands');
    expect(labelIn('single')).toBe('1 hand');
  });

  it('lists a stored hand that cannot be drawn completely next to the others', async () => {
    const seats = (...cards) => ({ sb: 1, bb: 2, seats: [{ name: 'Ann', pos: 'BTN', cards }, { name: 'Bob', pos: 'BB', cards: null }] });
    const replay = (over) => ({ slim: true, hero: 0, setup: seats(c('As'), c('Ks')), board: [], actionCount: 2, ...over });
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({ first: page([
        histRow('fine', { odds: { 0: { equity: 80 }, 1: { equity: 20 } } }),
        histRow('board', { board: [null] }),
        histRow('old', { board: [null], scenario: null }),
        histRow('card', { players: [{ kind: 'hand', hand: [null, c('Ks')] }, P_KK] }),
        histRow('rank', { board: [{ v: { a: 1 }, s: 's' }] }),
        histRow('text', { players: [{ kind: 'hand', hand: 'AsKs' }, P_KK], odds: { 0: { equity: '80' }, 1: { equity: {} } } }),
        slimReplayRow('replay', { replay: replay({ board: [null] }) }),
        slimReplayRow('seat', { replay: replay({ setup: seats(null, null) }) }),
      ]) }),
    });
    renderApp();
    const drawer = await openDrawer();
    await waitFor(() => expect(within(drawer).getAllByRole('button', { name: 'Delete' })).toHaveLength(8));
    expect(within(drawer).getAllByText('80.0%')).toHaveLength(1);
  });

  it('counts replay actions from actionCount, falling back to the action array', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({
        first: page([
          slimReplayRow('r1', { replay: { slim: true, setup: REPLAY_HAND.setup, board: [], actionCount: 7 } }),
          slimReplayRow('r2', { replay: REPLAY_HAND }),
        ]),
      }),
    });
    renderApp();
    await openDrawer();
    await screen.findAllByText('Full hand');
    expect(screen.getByText(/7 actions · click to replay/)).toBeInTheDocument();
    expect(screen.getByText(/3 actions · click to replay/)).toBeInTheDocument();
    expect(screen.getAllByText('3-way')).toHaveLength(2);
  });

  it('shows cash blinds in currency and chips as whole numbers', async () => {
    const stakes = (id, setup) => slimReplayRow(id, { name: id, replay: { slim: true, board: [], actionCount: 1,
      setup: { seats: REPLAY_HAND.setup.seats, ...setup } } });
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({
        first: page([
          stakes('dollars', { sb: 25, bb: 50, cents: true }),
          stakes('euros', { sb: 100, bb: 200, cents: true, currency: '€' }),
          stakes('chips', { sb: 100, bb: 200, cents: false }),
          stakes('built', { sb: 0.5, bb: 1 }),
        ]),
      }),
    });
    renderApp();
    await openDrawer();
    await screen.findByText('dollars');
    const labels = [...document.querySelectorAll('.hist-row-stage')].map(el => el.lastChild.textContent);
    expect(labels).toEqual(['$0.25/$0.50', '€1.00/€2.00', '100/200', '0.5/1']);
  });

  it('counts only players who were dealt in', async () => {
    const [button, small, big] = REPLAY_HAND.setup.seats;
    const seats = [button, small, big, { name: 'away', stack: 9000, cards: null, sittingOut: true }, { name: 'empty', stack: 0, cards: null }];
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({ first: page([slimReplayRow('r1', { replay: { ...REPLAY_HAND, setup: { ...REPLAY_HAND.setup, seats } } })]) }),
    });
    renderApp();
    await openDrawer();
    await screen.findByText('Full hand');
    expect(screen.getByText('3-way')).toBeInTheDocument();
  });
});

describe('full library search', () => {
  it('shows the total and searches across page boundaries without offering a bulk delete on filtered results', async () => {
    window.history.replaceState(null, '', '/library');
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/billing/status': ok({ plan: 'pro', saveCap: 5000, saved: 2, billingEnabled: true }),
      '/api/searches': listApi({
        first: page([histRow('one', { name: 'first' })], 'cursor1'),
        byCursor: { cursor1: page([histRow('two', { name: 'older hand', playerNames: ['Hero', 'Morgan'] })]) },
      }),
    });
    renderApp();
    await screen.findByText('first');
    expect(screen.getByText('2 of 5,000 hands saved')).toBeInTheDocument();
    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'morgan' } });
    expect(await screen.findByText('older hand')).toBeInTheDocument();
    expect(listGets().at(-1)).toEqual({ cursor: 'cursor1', limit: '200' });
    expect(screen.queryByText('first')).toBeNull();
    expect(screen.queryByText('Clear all')).toBeNull();
    fireEvent.change(search, { target: { value: 'AsAh' } });
    expect(screen.getByText('first')).toBeInTheDocument();
    fireEvent.change(search, { target: { value: 'no such name' } });
    expect(screen.getByText('No matching hands.')).toBeInTheDocument();
  });
});

describe('deleting a hand', () => {
  const remove = async (status) => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({
        first: page([histRow('a', { name: 'one' }), histRow('b', { name: 'two' })]),
        write: () => fail(status),
      }),
    });
    renderApp();
    await openDrawer();
    fireEvent.click(within((await screen.findByText('one')).closest('.hist-row')).getByLabelText('Delete'));
    fireEvent.click(screen.getByText('Delete hand'));
    await act(async () => {});
  };

  it('that is already gone removes it without an error', async () => {
    await remove(404);
    expect(rowNames()).toEqual(['two']);
    expect(toastText()).toBeUndefined();
  });

  it('that the server could not delete puts it back', async () => {
    await remove(500);
    expect(rowNames()).toEqual(['one', 'two']);
    expect(toastText()).toBe('Could not delete hand.');
  });
});

describe('changes while the list is loading', () => {
  const deleteRow = (name) => {
    fireEvent.click(within(screen.getByText(name).closest('.hist-row')).getByLabelText('Delete'));
    fireEvent.click(screen.getByText('Delete hand'));
  };
  const three = () => [histRow('a', { name: 'one' }), histRow('b', { name: 'two' }), histRow('c', { name: 'three' })];

  it('a failed delete puts back only its own row', async () => {
    const slow = deferred();
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches/a': () => slow.promise,
      '/api/searches': listApi({ first: page(three()) }),
    });
    renderApp();
    await openDrawer();
    await screen.findByText('one');
    deleteRow('one');
    deleteRow('two');
    await act(async () => {});
    expect(rowNames()).toEqual(['three']);
    await act(async () => { slow.resolve(fail(500)); });
    expect(toastText()).toBe('Could not delete hand.');
    expect(rowNames()).toEqual(['one', 'three']);
  });

  it.each([
    ['a deleted hand', () => deleteRow('two'), ['one', 'three']],
    ['a cleared history', () => {
      fireEvent.click(screen.getByText('Clear all'));
      fireEvent.change(screen.getByRole('textbox', { name: /Type CLEAR/ }), { target: { value: 'CLEAR' } });
      fireEvent.click(screen.getByText('Clear'));
    }, []],
  ])('a list requested earlier does not bring back %s', async (_, change, left) => {
    let rows = three();
    const early = deferred();
    let n = 0;
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({
        // the second list is read before the change and answered after it
        first: () => { const now = ok(page(rows)); return ++n === 2 ? early.promise.then(() => now) : now; },
        write: (u) => { rows = u.endsWith('/b') ? rows.filter(r => r.id !== 'b') : []; return ok({}); },
      }),
    });
    renderApp();
    await findChip();
    await waitFor(() => expect(listGets()).toHaveLength(1));
    await openDrawer();
    await screen.findByText('two');
    await waitFor(() => expect(listGets()).toHaveLength(2));
    change();
    await act(async () => {});
    expect(rowNames()).toEqual(left);
    await act(async () => { early.resolve(); });
    expect(rowNames()).toEqual(left);
    expect(listGets().length).toBeGreaterThan(2); // asked again
  });

  it('a list requested earlier does not undo a new star', async () => {
    let rows = three();
    const early = deferred();
    let n = 0;
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({
        first: () => { const now = ok(page(rows)); return ++n === 2 ? early.promise.then(() => now) : now; },
        write: () => { rows = rows.map(r => (r.id === 'b' ? { ...r, favorite: true } : r)); return ok({}); },
      }),
    });
    renderApp();
    await openDrawer();
    await waitFor(() => expect(listGets()).toHaveLength(2));
    const star = (name) => within(screen.getByText(name).closest('.hist-row')).getByLabelText(/avorite$/);
    fireEvent.click(star('two'));
    await act(async () => { early.resolve(); });
    await waitFor(() => expect(listGets()).toHaveLength(3));
    await act(async () => {});
    expect(star('two')).toHaveAccessibleName('Unfavorite');
  });

  it('archiving a session is not undone by a list requested earlier', async () => {
    let rows = three();
    const early = deferred();
    let n = 0;
    window.history.replaceState(null, '', '/library');
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/sessions': (u, o) => {
        if (verb(o) === 'POST') { rows = rows.slice(0, 1); return ok({ success: true }); }
        return ok({ sessions: [{ id: 's1', label: 'Friday', hands: 3, replays: 2, favorites: 0, observations: 0, complete: true, legacy: false }] });
      },
      '/api/searches': listApi({
        first: () => { const now = ok(page(rows)); return ++n === 2 ? early.promise.then(() => now) : now; },
      }),
    });
    renderApp();
    await screen.findByText('two');
    fireEvent.click(screen.getByRole('button', { name: 'Solver' }));
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    await waitFor(() => expect(listGets()).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: 'Sessions' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Archive replays for Friday' }));
    fireEvent.click(screen.getByRole('button', { name: 'Archive 2 replays' }));
    await screen.findByText('Replays archived.');
    await act(async () => { early.resolve(); });
    fireEvent.click(tabFor('All'));
    expect(rowNames()).toEqual(['one']);
  });

  it('a list opened during an auto-save waits for the saved hand', async () => {
    const rows = [histRow('a', { name: 'one' })];
    const saving = deferred();
    window.history.replaceState(null, '', '/calculator#s=' + scenarioEnc());
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({
        first: () => ok(page([...rows])),
        write: () => saving.promise.then(() => { rows.unshift(histRow('b', { name: 'just saved' })); return ok({ search: { id: 'b' } }); }),
      }),
    });
    renderApp();
    await findChip();
    await waitFor(() => expect(FakeWorker.instances.length).toBeGreaterThan(0));
    // an edit makes the shared hand a new one
    fireEvent.change(screen.getAllByPlaceholderText('0')[0], { target: { value: '120' } });
    const w = FakeWorker.instances.at(-1);
    await act(async () => { w.onmessage({ data: { jobId: w.posted[0].jobId, type: 'batch', deltaValid: 100, deltaWins: { 0: 80, 1: 20 }, deltaTies: { 0: 0, 1: 0 }, deltaTieShares: { 0: 0, 1: 0 } } }); });
    fireEvent.click(screen.getByText('Clear all'));
    expect(callsTo('/api/searches', 'POST')).toHaveLength(1);
    await openDrawer();
    await act(async () => { saving.resolve(); });
    expect(await screen.findByText('just saved')).toBeInTheDocument();
  });

  it('archiving a session does not bring back a hand that is still being deleted', async () => {
    const removal = deferred();
    let rows = [histRow('a', { name: 'one' }), histRow('b', { name: 'two' }), histRow('c', { name: 'game hand' })];
    window.history.replaceState(null, '', '/library');
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/sessions': (u, o) => {
        if (verb(o) === 'POST') { rows = rows.slice(0, 2); return ok({ success: true }); }
        return ok({ sessions: [{ id: 's1', label: 'Friday', hands: 3, replays: 1, favorites: 0, observations: 0, complete: true, legacy: false }] });
      },
      '/api/searches/a': () => removal.promise.then(() => { rows = rows.filter(r => r.id !== 'a'); return ok({}); }),
      '/api/searches': listApi({ first: () => ok(page(rows)) }),
    });
    renderApp();
    fireEvent.click(within((await screen.findByText('one')).closest('.hist-row')).getByLabelText('Delete'));
    fireEvent.click(screen.getByText('Delete hand'));
    fireEvent.click(screen.getByRole('button', { name: 'Sessions' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Archive replays for Friday' }));
    fireEvent.click(screen.getByRole('button', { name: 'Archive 1 replay' }));
    await screen.findByText('Replays archived.');
    fireEvent.click(tabFor('All'));
    await act(async () => {});
    expect(rowNames()).not.toContain('one');
    await act(async () => { removal.resolve(); });
    await waitFor(() => expect(rowNames()).toEqual(['two']));
  });
});

describe('quick clicks on the star', () => {
  const start = async (favorite) => {
    const answers = [];
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches': listApi({
        first: page([histRow('a', { name: 'one', favorite })]),
        write: () => { const d = deferred(); answers.push(d); return d.promise; },
      }),
    });
    renderApp();
    await openDrawer();
    const row = (await screen.findByText('one')).closest('.hist-row');
    const answer = (res) => act(async () => { answers.shift().resolve(res); });
    return { star: () => within(row).getByLabelText(/avorite$/), answer, answers };
  };
  const sent = () => callsTo('/api/searches/a', 'PATCH').map(([, o]) => JSON.parse(o.body).favorite);

  it('are sent one after the other, so the last one counts', async () => {
    const { star, answer } = await start(true);
    fireEvent.click(star());
    fireEvent.click(star());
    expect(sent()).toEqual([false]);
    await answer(ok({}));
    expect(sent()).toEqual([false, true]);
    await answer(ok({}));
    expect(star()).toHaveAccessibleName('Unfavorite');
  });

  it('send nothing more when the first request already stored the last choice', async () => {
    const { star, answer } = await start(false);
    fireEvent.click(star());
    fireEvent.click(star());
    fireEvent.click(star());
    await answer(ok({}));
    expect(sent()).toEqual([true]);
    expect(star()).toHaveAccessibleName('Unfavorite');
  });

  it('go back to the stored value when saving fails', async () => {
    const { star, answer, answers } = await start(true);
    fireEvent.click(star());
    fireEvent.click(star());
    while (answers.length) await answer(fail(500));
    expect(star()).toHaveAccessibleName('Unfavorite');
    expect(toastText()).toBe('Could not update favorite.');
  });
});

describe('opening another hand while one loads', () => {
  const named = (name) => ({ ...REPLAY_HAND, setup: { ...REPLAY_HAND.setup, seats: REPLAY_HAND.setup.seats.map((s, i) => (i ? s : { ...s, name })) } });
  const full = (id, name) => ok({ search: { ...slimReplayRow(id), replay: named(name) } });
  const start = async (slow) => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches/r1': (u, o) => (verb(o) === 'GET' ? slow.promise : ok({})),
      '/api/searches/r2': full('r2', 'bravo'),
      '/api/searches': listApi({ first: page([slimReplayRow('r1', { name: 'first' }), slimReplayRow('r2', { name: 'second' })]) }),
    });
    window.history.replaceState(null, '', '/library');
    renderApp();
    fireEvent.click(await screen.findByText('first'));
  };

  it('keeps the hand chosen last', async () => {
    const slow = deferred();
    await start(slow);
    fireEvent.click(screen.getByText('second'));
    expect(await screen.findByText('bravo')).toBeInTheDocument();
    await act(async () => { slow.resolve(full('r1', 'alpha')); });
    expect(screen.getByText('bravo')).toBeInTheDocument();
    expect(screen.queryByText('alpha')).toBeNull();
  });

  it('stays on the page the user went to', async () => {
    const slow = deferred();
    await start(slow);
    fireEvent.click(screen.getByRole('button', { name: 'Solver' }));
    await act(async () => { slow.resolve(full('r1', 'alpha')); });
    expect(window.location.pathname).toBe('/solver');
    expect(toastText()).toBeUndefined();
  });

  it('keeps a link that was pasted meanwhile', async () => {
    const slow = deferred();
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/searches/r1': (u, o) => (verb(o) === 'GET' ? slow.promise : ok({})),
      '/api/searches': listApi({ first: page([slimReplayRow('r1', { name: 'first' })]) }),
    });
    renderApp();
    await openDrawer();
    fireEvent.click(await screen.findByText('first'));
    expect(toastText()).toBe('Opening hand…');
    const opened = new Promise(resolve => window.addEventListener('hashchange', resolve, { once: true }));
    await act(async () => { window.location.hash = '#s=' + scenarioEnc(); await opened; });
    await act(async () => { slow.resolve(full('r1', 'alpha')); });
    expect(window.location.pathname).toBe('/calculator');
    expect(screen.getAllByText('Hero').length).toBeGreaterThan(0);
  });

  it('forgets the hand when the account signs out in another tab', async () => {
    const slow = deferred();
    let user = USER;
    mockFetch({
      '/api/auth/session': () => ok({ user }),
      '/api/searches/r1': (u, o) => (verb(o) === 'GET' ? slow.promise : ok({})),
      '/api/searches': listApi({ first: page([slimReplayRow('r1', { name: 'first' })]) }),
    });
    window.history.replaceState(null, '', '/');
    renderApp();
    await openDrawer();
    fireEvent.click(await screen.findByText('first'));
    expect(toastText()).toBe('Opening hand…');
    user = null;
    const other = new BroadcastChannel('pokerlab:account');
    other.postMessage('changed');
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    other.close();
    expect(toastText()).toBeUndefined();
    await act(async () => { slow.resolve(full('r1', 'alpha')); });
    expect(window.location.pathname).toBe('/');
    expect(toastText()).toBeUndefined();
  });

  it('opens on the first answer when the same hand is clicked twice', async () => {
    const slow = deferred();
    await start(slow);
    fireEvent.click(screen.getByText('first'));
    await act(async () => { slow.resolve(full('r1', 'alpha')); });
    expect(screen.getByText('alpha')).toBeInTheDocument();
  });
});
