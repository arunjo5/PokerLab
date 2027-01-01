import { useState } from 'react';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import App from './App.jsx';
import { apiCall } from './api.js';
import { DEFAULT_LIMITS, AuthProvider, useAuth } from './AuthContext.jsx';
import { keepPractice } from './navigation.js';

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

const bodyOf = (substr, method = 'POST', i = 0) => JSON.parse(callsTo(substr, method)[i][1].body);

const USER = { name: 'user_test01', email: 'a@b.c' };
const INTENT_KEY = 'pokerlab_checkout_intent';
const CHECKOUT_URL = 'https://stripe.test/c/session';
const PORTAL_URL = 'https://stripe.test/p/session';

const status = (over = {}) => ok({ plan: 'free', saveCap: 25, saved: 0, billingEnabled: true, ...over });

// jsdom won't navigate; swap in a plain location so assign() is observable
let realLocation;
function stubLocation(over = {}) {
  const loc = { toString() { return this.origin + this.pathname; }, origin: 'http://localhost', pathname: '/calculator', search: '', hash: '', assign: vi.fn(), ...over };
  Object.defineProperty(window, 'location', { configurable: true, value: loc });
  return loc;
}

const renderApp = () => render(<AuthProvider><App /></AuthProvider>);
const findChip = () => screen.findByRole('button', { name: /user_test01/ });
const openChipMenu = async () => { fireEvent.click(await findChip()); return document.querySelector('.user-menu'); };
const menuPlan = () => document.querySelector('.user-menu-plan').textContent;
const pricing = () => screen.getByRole('button', { name: 'Pricing' });
const toast = () => document.querySelector('.shared-toast');
const onPlansPage = () => screen.queryByRole('heading', { name: 'Plans & pricing' });

// ── AuthContext probe ──
function Probe() {
  const { user, plan, signIn, refreshPlan, startCheckout, openPortal } = useAuth();
  const [last, setLast] = useState('');
  const run = (fn) => async () => setLast(JSON.stringify(await fn()));
  return (
    <div>
      <div data-testid="user">{user ? user.name : 'none'}</div>
      <div data-testid="plan">{JSON.stringify(plan)}</div>
      <div data-testid="last">{last}</div>
      <button onClick={() => signIn()}>sign-in</button>
      <button onClick={run(() => refreshPlan())}>refresh-plan</button>
      <button onClick={run(() => startCheckout())}>checkout-default</button>
      <button onClick={run(() => startCheckout('month'))}>checkout-month</button>
      <button onClick={run(() => openPortal())}>portal</button>
    </div>
  );
}
const renderAuth = () => render(<AuthProvider><Probe /></AuthProvider>);
const planOf = () => JSON.parse(screen.getByTestId('plan').textContent);
const lastOf = () => screen.getByTestId('last').textContent;
const who = () => screen.getByTestId('user').textContent;
const click = async (label) => { await act(async () => { fireEvent.click(screen.getByText(label)); }); };
const EMPTY_PLAN = { plan: 'free', interval: null, expiresAt: null, saveCap: 500, saved: 0, hasCustomer: false, billingEnabled: false, limits: DEFAULT_LIMITS };

function fillAndSubmit({ username = 'tim', password = 'test' } = {}) {
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: username } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
}

// PokerNow import fixtures (mirrors App.test.jsx)
const pnPlayer = (seat, id, name) => ({ seat, id, name, stack: 10000 });
const pnLog = () => ({
  playerId: 'p_alice',
  hands: [{
    number: '1', gameType: 'th', dealerSeat: 0, smallBlind: 50, bigBlind: 100,
    players: [pnPlayer(0, 'p_alice', 'alice'), pnPlayer(1, 'p_bob', 'bob')],
    events: [{ payload: { type: 10, seat: 0, value: 150 } }],
  }],
});

beforeEach(() => {
  window.history.replaceState(null, '', '/calculator');
  localStorage.clear();
  sessionStorage.clear();
  realLocation = window.location;
  FakeWorker.instances = [];
  vi.stubGlobal('Worker', FakeWorker);
  mockFetch();
});

afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
});

describe('refreshPlan', () => {
  it('merges the status response over the defaults and runs on mount', async () => {
    mockFetch({ '/api/billing/status': status({ plan: 'pro', interval: 'month', saved: 99, hasCustomer: true }) });
    renderAuth();
    await waitFor(() => expect(planOf().plan).toBe('pro'));
    expect(planOf()).toEqual({
      plan: 'pro', interval: 'month', expiresAt: null,
      saveCap: 25, saved: 99, hasCustomer: true, billingEnabled: true, limits: DEFAULT_LIMITS });
    expect(callsTo('/api/billing/status')).toHaveLength(1);
  });

  it('falls back to the default plan on a non-ok status', async () => {
    mockFetch({ '/api/billing/status': fail(503) });
    renderAuth();
    await waitFor(() => expect(callsTo('/api/billing/status')).toHaveLength(1));
    expect(planOf()).toEqual(EMPTY_PLAN);
  });

  it('falls back to the default plan when the request rejects', async () => {
    mockFetch({ '/api/billing/status': () => { throw new Error('net'); } });
    renderAuth();
    await click('refresh-plan');
    expect(planOf()).toEqual(EMPTY_PLAN);
    expect(lastOf()).toBe(JSON.stringify(EMPTY_PLAN));
  });

  it('re-runs when the signed-in user changes', async () => {
    let authed = false;
    mockFetch({
      '/api/auth/callback/credentials': () => { authed = true; return ok({}); },
      '/api/auth/session': () => ok({ user: authed ? USER : null }),
      '/api/billing/status': () => status({ plan: authed ? 'pro' : 'free' }),
    });
    renderAuth();
    await waitFor(() => expect(callsTo('/api/billing/status')).toHaveLength(1));
    await click('checkout-default'); // opens the sign-in modal
    fillAndSubmit();
    await waitFor(() => expect(who()).toBe('user_test01'));
    await waitFor(() => expect(planOf().plan).toBe('pro'));
    expect(callsTo('/api/billing/status').length).toBeGreaterThanOrEqual(2);
  });

  it('asks again when the same user signs in after the session ended', async () => {
    vi.useFakeTimers(); // no retry, so only the sign-in can bring the new plan
    let authed = true, saved = 40;
    mockFetch({
      '/api/auth/callback/credentials': () => { authed = true; saved = 41; return ok({ url: 'http://localhost' }); },
      '/api/auth/session': () => ok({ user: authed ? USER : null }),
      '/api/billing/status': () => status(authed ? { plan: 'pro', saved } : { signedIn: false }),
      '/api/ranges': () => fail(401),
    });
    renderAuth();
    await act(async () => {});
    authed = false;
    await act(async () => { await apiCall('/api/ranges'); });
    await click('refresh-plan'); // as after a refused save
    expect(planOf()).toMatchObject({ plan: 'pro', saved: 40 });
    await click('Sign in again');
    await act(async () => { fillAndSubmit(); });
    expect(planOf()).toMatchObject({ plan: 'pro', saved: 41 });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    ['an error status', () => fail(500)],
    ['a rejected request', () => { throw new Error('net'); }],
  ])('keeps the plan on screen after %s and asks again', async (_, broken) => {
    vi.useFakeTimers();
    const paid = { plan: 'pro', interval: 'year', saved: 1200, hasCustomer: true };
    let answer = () => status(paid);
    mockFetch({ '/api/auth/session': ok({ user: USER }), '/api/billing/status': () => answer() });
    renderAuth();
    await act(async () => {});
    answer = broken;
    await click('refresh-plan');
    expect(planOf()).toMatchObject(paid);
    expect(JSON.parse(lastOf())).toMatchObject(paid);
    answer = () => status({ ...paid, saved: 1201 });
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(planOf().saved).toBe(1201);
  });

  it('keeps the plan of the account on screen after its session has ended and asks again', async () => {
    vi.useFakeTimers();
    let answer = { plan: 'pro', interval: 'year', saved: 40 };
    mockFetch({ '/api/auth/session': ok({ user: USER }), '/api/billing/status': () => status(answer) });
    renderAuth();
    await act(async () => {});
    expect(planOf().plan).toBe('pro');
    answer = { signedIn: false };
    await click('refresh-plan');
    expect(planOf()).toMatchObject({ plan: 'pro', saved: 40 });
    expect(JSON.parse(localStorage.getItem('pokerlab_plan_v2')).plan).toBe('pro');
    answer = { plan: 'pro', interval: 'year', saved: 41 };
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(planOf().saved).toBe(41);
  });

  it('shows a visitor the anonymous plan instead of the last one stored here', async () => {
    localStorage.setItem('pokerlab_plan_v2', JSON.stringify({ plan: 'pro' }));
    mockFetch({ '/api/billing/status': status({ signedIn: false }) });
    renderAuth();
    await waitFor(() => expect(planOf().plan).toBe('free'));
  });

  it('recovers when the request after a sign-in fails', async () => {
    vi.useFakeTimers();
    let authed = false, failures = 0;
    mockFetch({
      '/api/auth/callback/credentials': () => { authed = true; failures = 2; return ok({}); },
      '/api/auth/session': () => ok({ user: authed ? USER : null }),
      '/api/billing/status': () => (failures-- > 0 ? fail(500) : status({ plan: authed ? 'pro' : 'free' })),
    });
    renderAuth();
    await act(async () => {});
    fireEvent.click(screen.getByText('sign-in'));
    await act(async () => { fillAndSubmit(); });
    expect(who()).toBe('user_test01');
    await act(async () => { vi.advanceTimersByTime(1000); });
    await act(async () => { vi.advanceTimersByTime(4000); });
    expect(planOf().plan).toBe('pro');
  });

  it('does not keep the plan of the previous account', async () => {
    let next = USER, broken = false;
    mockFetch({
      '/api/auth/callback/credentials': () => { next = { name: 'Bea', email: 'b@b.c' }; return ok({}); },
      '/api/auth/session': () => ok({ user: next }),
      '/api/billing/status': () => (broken ? fail(500) : status({ plan: 'pro', saved: 1200, hasCustomer: true })),
    });
    renderAuth();
    await waitFor(() => expect(planOf().saved).toBe(1200));
    await waitFor(() => expect(who()).toBe('user_test01'));
    broken = true;
    fireEvent.click(screen.getByText('sign-in'));
    fillAndSubmit();
    await waitFor(() => expect(who()).toBe('Bea'));
    expect(planOf()).toEqual(EMPTY_PLAN);
  });

  it('stops asking after five failures', async () => {
    vi.useFakeTimers();
    mockFetch({ '/api/billing/status': fail(500) });
    renderAuth();
    for (let i = 0; i < 10; i++) await act(async () => { vi.advanceTimersByTime(64000); });
    expect(callsTo('/api/billing/status')).toHaveLength(5);
  });

  it('ignores a signed-out answer that arrives after the signed-in one', async () => {
    const answers = [];
    let authed = false;
    mockFetch({
      '/api/auth/callback/credentials': () => { authed = true; return ok({}); },
      '/api/auth/session': () => ok({ user: authed ? USER : null }),
      '/api/billing/status': () => new Promise(resolve => answers.push(resolve)),
    });
    renderAuth();
    await waitFor(() => expect(answers).toHaveLength(1));
    fireEvent.click(screen.getByText('sign-in'));
    fillAndSubmit();
    await waitFor(() => expect(answers).toHaveLength(2));
    await act(async () => answers[1](status({ plan: 'pro' })));
    await act(async () => answers[0](status()));
    expect(planOf().plan).toBe('pro');
    expect(JSON.parse(localStorage.getItem('pokerlab_plan_v2')).plan).toBe('pro');
  });
});

describe('startCheckout signed out', () => {
  it('opens the sign-in modal with the checkout copy and posts nothing', async () => {
    renderAuth();
    await waitFor(() => expect(who()).toBe('none'));
    await click('checkout-default');
    expect(screen.getByRole('dialog', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByText('Sign in to continue')).toBeInTheDocument();
    expect(screen.getByText('Pro is tied to your account. Sign in and we’ll take you straight to checkout.')).toBeInTheDocument();
    expect(lastOf()).toBe(JSON.stringify({ ok: false, pending: true }));
    expect(callsTo('/api/billing/checkout', 'POST')).toHaveLength(0);
  });

  it('starts checkout with the pending interval once credentials sign-in succeeds', async () => {
    let authed = false;
    const loc = stubLocation();
    mockFetch({
      '/api/auth/callback/credentials': () => { authed = true; return ok({}); },
      '/api/auth/session': () => ok({ user: authed ? USER : null }),
      '/api/billing/checkout': ok({ url: CHECKOUT_URL }),
      '/api/billing/status': status(),
    });
    renderAuth();
    await waitFor(() => expect(who()).toBe('none'));
    await click('checkout-month');
    fillAndSubmit();
    await waitFor(() => expect(callsTo('/api/billing/checkout', 'POST')).toHaveLength(1));
    expect(bodyOf('/api/billing/checkout')).toEqual({ interval: 'month' });
    expect(loc.assign).toHaveBeenCalledWith(CHECKOUT_URL);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('abandoning the modal drops the intent, so a plain sign-in skips checkout', async () => {
    let authed = false;
    stubLocation();
    mockFetch({
      '/api/auth/callback/credentials': () => { authed = true; return ok({}); },
      '/api/auth/session': () => ok({ user: authed ? USER : null }),
      '/api/billing/checkout': ok({ url: CHECKOUT_URL }),
    });
    renderAuth();
    await waitFor(() => expect(who()).toBe('none'));
    await click('checkout-default');
    fireEvent.click(screen.getByLabelText('Close'));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByText('sign-in'));
    expect(screen.getByText('Welcome back.')).toBeInTheDocument(); // plain sign-in copy, no checkout hand-off
    fillAndSubmit();
    await waitFor(() => expect(who()).toBe('user_test01'));
    expect(callsTo('/api/billing/checkout', 'POST')).toHaveLength(0);
  });

  it('a failed sign-in keeps the modal open and starts no checkout', async () => {
    mockFetch({ '/api/auth/callback/credentials': ok({ url: 'http://localhost/api/auth/signin?error=CredentialsSignin' }) });
    renderAuth();
    await waitFor(() => expect(who()).toBe('none'));
    await click('checkout-default');
    fillAndSubmit();
    expect(await screen.findByText('Invalid username or password')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Sign in' })).toBeInTheDocument();
    expect(callsTo('/api/billing/checkout', 'POST')).toHaveLength(0);
  });
});

describe('startCheckout signed in', () => {
  it('POSTs the interval and navigates to the returned url', async () => {
    const loc = stubLocation();
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/billing/checkout': ok({ url: CHECKOUT_URL }),
      '/api/billing/status': status(),
    });
    renderAuth();
    await waitFor(() => expect(who()).toBe('user_test01'));
    await click('checkout-month');
    const [, opts] = callsTo('/api/billing/checkout', 'POST')[0];
    expect(opts.credentials).toBe('include');
    expect(opts.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(opts.body)).toEqual({ interval: 'month' });
    expect(loc.assign).toHaveBeenCalledWith(CHECKOUT_URL);
    expect(lastOf()).toBe(JSON.stringify({ ok: true }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('defaults to the annual interval', async () => {
    stubLocation();
    mockFetch({ '/api/auth/session': ok({ user: USER }), '/api/billing/checkout': ok({ url: CHECKOUT_URL }) });
    renderAuth();
    await waitFor(() => expect(who()).toBe('user_test01'));
    await click('checkout-default');
    expect(bodyOf('/api/billing/checkout')).toEqual({ interval: 'year' });
  });

  it('reports an error result instead of navigating', async () => {
    const loc = stubLocation();
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/billing/checkout': { ok: false, status: 402, json: async () => ({ error: 'No such price' }) },
    });
    renderAuth();
    await waitFor(() => expect(who()).toBe('user_test01'));
    await click('checkout-default');
    expect(lastOf()).toBe(JSON.stringify({ ok: false, error: 'No such price' }));
    expect(loc.assign).not.toHaveBeenCalled();
  });

  it('an ok response without a url is still an error', async () => {
    stubLocation();
    mockFetch({ '/api/auth/session': ok({ user: USER }), '/api/billing/checkout': ok({}) });
    renderAuth();
    await waitFor(() => expect(who()).toBe('user_test01'));
    await click('checkout-default');
    expect(lastOf()).toBe(JSON.stringify({ ok: false, error: 'Checkout failed (200)' }));
  });
});

it('shows the account that signed in elsewhere, with its plan, when checkout refuses the old one', async () => {
  let user = { id: 'ann', name: 'Ann' };
  mockFetch({
    '/api/auth/session': () => ok({ user }),
    '/api/billing/status': () => status(user.id === 'bob' ? { plan: 'pro', interval: 'year', saved: 40 } : { saved: 7 }),
    '/api/billing/checkout': (_, { headers }) => (headers['X-PokerLab-Account'] === user.id ? ok({ url: CHECKOUT_URL }) :
      { ok: false, status: 409, json: async () => ({ error: 'Your account changed. Refresh the page and try again.' }) }),
  });
  renderAuth();
  await waitFor(() => expect(who()).toBe('Ann'));
  user = { id: 'bob', name: 'Bob' };
  await click('checkout-default');
  await waitFor(() => expect(who()).toBe('Bob'));
  await waitFor(() => expect(planOf()).toMatchObject({ plan: 'pro', saved: 40 }));
});

describe('startCheckout before the session is known', () => {
  let answer, loc;
  beforeEach(async () => {
    loc = stubLocation();
    mockFetch({
      '/api/auth/session': () => new Promise(resolve => { answer = user => resolve(ok({ user })); }),
      '/api/billing/checkout': ok({ url: CHECKOUT_URL }),
    });
    renderAuth();
    await click('checkout-month');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('goes to checkout when someone is signed in', async () => {
    await act(async () => answer(USER));
    expect(callsTo('/api/billing/checkout', 'POST')).toHaveLength(1);
    expect(bodyOf('/api/billing/checkout')).toEqual({ interval: 'month' });
    expect(loc.assign).toHaveBeenCalledWith(CHECKOUT_URL);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks for the sign-in when nobody is', async () => {
    await act(async () => answer(null));
    expect(screen.getByText('Sign in to continue')).toBeInTheDocument();
    expect(callsTo('/api/billing/checkout', 'POST')).toHaveLength(0);
  });
});

it('waits for a repeated session check before it asks for a sign-in', async () => {
  vi.useFakeTimers();
  localStorage.setItem('pokerlab_signed_in_v1', '1');
  stubLocation();
  const answers = [fail(500)];
  mockFetch({ '/api/auth/session': () => answers.shift() ?? ok({ user: USER }), '/api/billing/checkout': ok({ url: CHECKOUT_URL }) });
  renderAuth();
  await click('checkout-month');
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(callsTo('/api/billing/checkout', 'POST')).toHaveLength(1);
});

describe('openPortal', () => {
  it('POSTs and navigates to the portal url', async () => {
    const loc = stubLocation();
    mockFetch({ '/api/auth/session': ok({ user: USER }), '/api/billing/portal': ok({ url: PORTAL_URL }) });
    renderAuth();
    await waitFor(() => expect(who()).toBe('user_test01'));
    await click('portal');
    expect(callsTo('/api/billing/portal', 'POST')).toHaveLength(1);
    expect(loc.assign).toHaveBeenCalledWith(PORTAL_URL);
    expect(lastOf()).toBe(JSON.stringify({ ok: true }));
  });

  it('surfaces a status-coded error when the portal call fails', async () => {
    const loc = stubLocation();
    mockFetch({ '/api/auth/session': ok({ user: USER }), '/api/billing/portal': fail(500) });
    renderAuth();
    await waitFor(() => expect(who()).toBe('user_test01'));
    await click('portal');
    expect(lastOf()).toBe(JSON.stringify({ ok: false, error: 'Could not open billing (500)' }));
    expect(loc.assign).not.toHaveBeenCalled();
  });
});

describe('checkout intent across an oauth redirect', () => {
  it('resumes checkout from sessionStorage once a user is present, then clears the key', async () => {
    const loc = stubLocation();
    sessionStorage.setItem(INTENT_KEY, 'month');
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/billing/checkout': ok({ url: CHECKOUT_URL }),
      '/api/billing/status': status(),
    });
    renderAuth();
    await waitFor(() => expect(callsTo('/api/billing/checkout', 'POST')).toHaveLength(1));
    expect(bodyOf('/api/billing/checkout')).toEqual({ interval: 'month' });
    expect(loc.assign).toHaveBeenCalledWith(CHECKOUT_URL);
    expect(sessionStorage.getItem(INTENT_KEY)).toBeNull();
  });

  it('leaves the key alone while signed out', async () => {
    sessionStorage.setItem(INTENT_KEY, 'year');
    renderAuth();
    await waitFor(() => expect(who()).toBe('none'));
    expect(callsTo('/api/billing/checkout', 'POST')).toHaveLength(0);
    expect(sessionStorage.getItem(INTENT_KEY)).toBe('year');
  });

  it('starts no checkout when the account comes from a sign-in in another tab', async () => {
    let user = null;
    sessionStorage.setItem(INTENT_KEY, 'year');
    mockFetch({ '/api/auth/session': () => ok({ user }), '/api/billing/checkout': ok({ url: CHECKOUT_URL }) });
    renderAuth();
    await waitFor(() => expect(callsTo('/api/auth/session')).toHaveLength(1));
    user = USER;
    const other = new BroadcastChannel('pokerlab:account');
    other.postMessage('changed');
    await waitFor(() => expect(who()).toBe('user_test01'));
    other.close();
    expect(callsTo('/api/billing/checkout', 'POST')).toHaveLength(0);
    expect(sessionStorage.getItem(INTENT_KEY)).toBeNull();
  });

  it('ignores a junk intent value', async () => {
    mockFetch({ '/api/auth/session': ok({ user: USER }) });
    renderAuth();
    sessionStorage.setItem(INTENT_KEY, 'forever');
    await waitFor(() => expect(who()).toBe('user_test01'));
    expect(callsTo('/api/billing/checkout', 'POST')).toHaveLength(0);
  });

  it('parks the intent in sessionStorage before handing off to google', async () => {
    const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {});
    mockFetch({ '/api/auth/providers': ok({ google: {}, credentials: {} }) });
    renderAuth();
    await waitFor(() => expect(who()).toBe('none'));
    await click('checkout-month');
    await act(async () => { fireEvent.click(screen.getByText('Continue with Google')); });
    expect(sessionStorage.getItem(INTENT_KEY)).toBe('month');
    expect(submit.mock.instances[0].action).toContain('/api/auth/signin/google');
    submit.mockRestore();
  });

  it('writes nothing for a plain google sign-in with no checkout waiting', async () => {
    const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {});
    mockFetch({ '/api/auth/providers': ok({ google: {}, credentials: {} }) });
    renderAuth();
    await waitFor(() => expect(who()).toBe('none'));
    fireEvent.click(screen.getByText('sign-in'));
    expect(screen.getByText('Welcome back.')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByText('Continue with Google')); });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(INTENT_KEY)).toBeNull();
    submit.mockRestore();
  });

  describe('after google was opened from checkout and given up', () => {
    let submit;
    beforeEach(async () => {
      let authed = false;
      stubLocation();
      submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {});
      mockFetch({
        '/api/auth/providers': ok({ google: {}, credentials: {} }),
        '/api/auth/callback/credentials': () => { authed = true; return ok({}); },
        '/api/auth/session': () => ok({ user: authed ? USER : null }),
        '/api/billing/checkout': ok({ url: CHECKOUT_URL }),
      });
      renderAuth();
      await waitFor(() => expect(who()).toBe('none'));
      await click('checkout-month');
      await click('Continue with Google');
    });
    afterEach(() => submit.mockRestore());

    it('a plain password sign-in skips checkout', async () => {
      fireEvent.click(screen.getByLabelText('Close'));
      await click('sign-in');
      fillAndSubmit();
      await waitFor(() => expect(who()).toBe('user_test01'));
      expect(callsTo('/api/billing/checkout', 'POST')).toHaveLength(0);
      expect(sessionStorage.getItem(INTENT_KEY)).toBeNull();
    });

    it('a plain google sign-in takes no intent along', async () => {
      fireEvent.click(screen.getByLabelText('Close'));
      await click('sign-in');
      await click('Continue with Google');
      expect(submit).toHaveBeenCalledTimes(2);
      expect(sessionStorage.getItem(INTENT_KEY)).toBeNull();
    });

    it('a password in the same dialog starts one checkout', async () => {
      fillAndSubmit();
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(callsTo('/api/billing/checkout', 'POST')).toHaveLength(1);
      expect(bodyOf('/api/billing/checkout')).toEqual({ interval: 'month' });
    });
  });
});

describe('Pro entry points', () => {
  it('highlights Pricing for signed-out and free accounts', async () => {
    mockFetch({ '/api/billing/status': status() });
    const { unmount } = renderApp();
    await screen.findByRole('button', { name: /sign in/i });
    expect(pricing()).toHaveClass('btn-pro');
    unmount();
    mockFetch({ '/api/auth/session': ok({ user: USER }), '/api/billing/status': status() });
    renderApp();
    await findChip();
    expect(pricing()).toHaveClass('btn-pro');
  });

  it('keeps Pricing accessible without an upsell for Pro subscribers', async () => {
    mockFetch({ '/api/auth/session': ok({ user: USER }), '/api/billing/status': status({ plan: 'pro', interval: 'year' }) });
    renderApp();
    await findChip();
    await waitFor(() => expect(pricing()).not.toHaveClass('btn-pro'));
    fireEvent.click(pricing());
    expect(screen.getByRole('button', { name: 'Manage subscription' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Get Pro' })).toBeNull();
  });

  it('Pricing opens the plans page and Calculator comes back', async () => {
    renderApp();
    await screen.findByRole('button', { name: /sign in/i });
    fireEvent.click(pricing());
    expect(onPlansPage()).toBeInTheDocument();
    expect(window.location.pathname).toBe('/pricing');
    expect(pricing()).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Get Pro' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Calculator' }));
    expect(onPlansPage()).toBeNull();
    expect(window.location.pathname).toBe('/calculator');
    expect(screen.getByText('Equity Breakdown')).toBeInTheDocument();
  });

  it('the plans brand mark opens the homepage with a link back to the calculator', async () => {
    renderApp();
    await screen.findByRole('button', { name: /sign in/i });
    fireEvent.click(pricing());
    fireEvent.click(within(screen.getByRole('banner')).getByRole('button', { name: 'PokerLab' }));
    expect(onPlansPage()).toBeNull();
    expect(window.location.pathname).toBe('/');
    expect(screen.getByRole('link', { name: 'Open calculator' })).toHaveAttribute('href', '/calculator');
  });

  it('navigates from plans straight into the replayer and the solver', async () => {
    renderApp();
    await screen.findByRole('button', { name: /sign in/i });
    fireEvent.click(pricing());
    fireEvent.click(screen.getByRole('button', { name: 'Replayer' }));
    expect(window.location.pathname).toBe('/replayer');
    expect(screen.getByRole('heading', { name: 'New hand' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(pricing());
    fireEvent.click(screen.getByRole('button', { name: 'Solver' }));
    expect(window.location.pathname).toBe('/solver');
    expect(screen.getByText('Spot configuration')).toBeInTheDocument();
  });

  it('preserves the selected billing interval while checking another tool and sends it to Stripe', async () => {
    const loc = stubLocation();
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/billing/status': status(),
      '/api/billing/checkout': ok({ url: CHECKOUT_URL }),
    });
    renderApp();
    await findChip();
    fireEvent.click(pricing());
    fireEvent.click(screen.getByRole('tab', { name: 'Monthly' }));
    fireEvent.click(screen.getByRole('button', { name: 'Calculator' }));
    fireEvent.click(pricing());
    expect(screen.getByRole('tab', { name: 'Monthly' })).toHaveAttribute('aria-selected', 'true');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Get Pro' })); });
    expect(bodyOf('/api/billing/checkout')).toEqual({ interval: 'month' });
    expect(loc.assign).toHaveBeenCalledWith(CHECKOUT_URL);
  });

  it('the plans page checkout error lands in the plans alert', async () => {
    stubLocation();
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/billing/status': status(),
      '/api/billing/checkout': { ok: false, status: 500, json: async () => ({ error: 'Stripe is down' }) },
    });
    renderApp();
    await findChip();
    fireEvent.click(pricing());
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Get Pro' })); });
    expect(screen.getByRole('alert')).toHaveTextContent('Stripe is down');
    expect(bodyOf('/api/billing/checkout')).toEqual({ interval: 'year' });
  });

  it('shows Pro when checkout answers that the account already has it', async () => {
    let pro = false;
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/billing/status': () => status(pro ? { plan: 'pro', interval: 'year' } : {}),
      '/api/billing/checkout': () => { pro = true; return { ok: false, status: 409, json: async () => ({ error: 'Already on Pro' }) }; },
    });
    renderApp();
    await findChip();
    fireEvent.click(pricing());
    fireEvent.click(await screen.findByRole('button', { name: 'Get Pro' }));
    expect(await screen.findByRole('button', { name: 'Manage subscription' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Get Pro' })).toBeNull();
  });

  it('signed out, Get Pro opens the sign-in modal instead of checking out', async () => {
    renderApp();
    await screen.findByRole('button', { name: /sign in/i });
    fireEvent.click(pricing());
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Get Pro' })); });
    expect(screen.getByText('Sign in to continue')).toBeInTheDocument();
    expect(callsTo('/api/billing/checkout', 'POST')).toHaveLength(0);
    expect(screen.queryByRole('alert')).toBeNull(); // a pending result is not an error
  });

  it('the free card create-account CTA opens the signup modal', async () => {
    renderApp();
    await screen.findByRole('button', { name: /sign in/i });
    fireEvent.click(pricing());
    fireEvent.click(screen.getByRole('button', { name: 'Create a free account' }));
    expect(screen.getByRole('dialog', { name: 'Create account' })).toBeInTheDocument();
  });
});

describe('leaving for Stripe with unsaved work', () => {
  const lost = () => screen.queryByRole('dialog', { name: 'Continue to Stripe?' });
  async function importLog(routes, log = pnLog()) {
    mockFetch({ '/api/auth/session': ok({ user: USER }), '/api/billing/status': status(), '/api/players': ok({ profiles: [] }),
      '/api/searches': ok({ searches: [] }), ...routes });
    renderApp();
    fireEvent.click(await findChip());
    fireEvent.click(screen.getByRole('button', { name: 'Import hand history' }));
    const dialog = screen.getByRole('dialog', { name: 'Import hand history' });
    const file = new File([JSON.stringify(log)], 'log.json', { type: 'application/json' });
    fireEvent.change(dialog.querySelector('input[type="file"]'), { target: { files: [file] } });
    fireEvent.click((await screen.findByText('alice')).closest('button'));
    await screen.findByRole('button', { name: 'Close session' });
  }

  it('asks before checkout and keeps the review when the user cancels', async () => {
    await importLog({ '/api/billing/checkout': ok({ url: CHECKOUT_URL }) });
    fireEvent.click(pricing());
    fireEvent.click(screen.getByRole('button', { name: 'Get Pro' }));
    expect(lost()).toHaveTextContent('You will lose your unsaved review and its flags.');
    await act(async () => { fireEvent.click(within(lost()).getByRole('button', { name: 'Cancel' })); });
    expect(lost()).toBeNull();
    expect(callsTo('/api/billing/checkout')).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Get Pro' })).toBeEnabled();
    window.history.back();
    expect(await screen.findByRole('button', { name: 'Close session' })).toBeEnabled();
  });

  it('drops the question when another account signs in, and lets that account upgrade', async () => {
    let user = USER;
    await importLog({
      '/api/auth/session': () => ok({ user }),
      '/api/searches': (url, { method } = {}) => ok(method === 'POST' ? { search: { id: 'x' }, limit: { plan: 'free', atCap: true } } : { searches: [] }),
      '/api/billing/checkout': { ok: false, status: 500, json: async () => ({ error: 'Stripe is down' }) },
    });
    async function upgrade() {
      fireEvent.click(screen.getByRole('button', { name: 'Calculator' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Try sample hand' }));
      fireEvent.click(screen.getByRole('button', { name: 'Favorite' }));
      fireEvent.click(within(await screen.findByRole('dialog', { name: 'Save hand' })).getByRole('button', { name: 'Favorite' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Upgrade to Pro' }));
    }
    await upgrade();
    expect(lost()).toBeVisible();
    user = { name: 'Bea', email: 'bea@b.c' };
    const other = new BroadcastChannel('pokerlab:account');
    other.postMessage('changed');
    expect(await screen.findByRole('button', { name: 'Bea' })).toBeInTheDocument();
    other.close();
    expect(lost()).toBeNull();
    await upgrade();
    expect(await screen.findByText('Stripe is down')).toBeInTheDocument();
    expect(callsTo('/api/billing/checkout')).toHaveLength(1);
  });

  it('opens checkout once the user agrees to lose the review', async () => {
    await importLog({ '/api/billing/checkout': { ok: false, status: 500, json: async () => ({ error: 'Stripe is down' }) } });
    fireEvent.click(pricing());
    fireEvent.click(screen.getByRole('button', { name: 'Get Pro' }));
    await act(async () => { fireEvent.click(within(lost()).getByRole('button', { name: 'Continue without saving' })); });
    expect(lost()).toBeNull();
    expect(bodyOf('/api/billing/checkout')).toEqual({ interval: 'year' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Stripe is down');
  });

  it('asks before the billing portal too', async () => {
    await importLog({ '/api/billing/status': status({ plan: 'pro', interval: 'year', hasCustomer: true }), '/api/billing/portal': ok({ url: PORTAL_URL }) });
    fireEvent.click(await findChip());
    fireEvent.click(screen.getByRole('button', { name: 'Manage subscription' }));
    expect(lost()).toBeVisible();
    await act(async () => { fireEvent.click(within(lost()).getByRole('button', { name: 'Cancel' })); });
    // The same button on the account page.
    fireEvent.click(await findChip());
    fireEvent.click(screen.getByRole('button', { name: 'Account settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Manage subscription' }));
    expect(lost()).toBeVisible();
    expect(callsTo('/api/billing/portal')).toHaveLength(0);
  });

  // Alice opens, faces a 3-bet and folds: a decision that can be practiced.
  function playedLog() {
    const log = pnLog();
    log.hands[0].players[0].hand = ['As', 'Jd'];
    log.hands[0].events = [[8, 0, 250], [8, 1, 1200], [11, 0], [10, 1, 500]].map(([type, seat, value]) => ({ payload: { type, seat, value } }));
    return log;
  }

  it('names what the last save left out', async () => {
    const refused = { ok: false, status: 400, json: async () => ({ error: 'Offline' }) };
    await importLog({ '/api/billing/checkout': ok({ url: CHECKOUT_URL }),
      '/api/players': (url, { method } = {}) => method === 'POST' ? refused : ok({ profiles: [] }),
      '/api/sessions': (url, { body } = {}) => ok(JSON.parse(body).op === 'check' ? { existing: [] } : { id: 's1', label: 'Friday', complete: true }),
      '/api/searches': (url, { body } = {}) => ok(!body ? { searches: [] } : { saved: 1, duplicates: 0, dropped: 0, limit: { plan: 'free', cap: 25, used: 1, atCap: false },
        stored: JSON.parse(body).items.map(({ handId }) => ({ id: 'db-1', handId, duplicate: false })) }) }, playedLog());
    fireEvent.click(screen.getByRole('button', { name: 'Save session' }));
    await screen.findByLabelText(/All my hands/);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save session' }));
    await screen.findByText(/Report saved. Player statistics incomplete/);
    fireEvent.click(pricing());
    fireEvent.click(screen.getByRole('button', { name: 'Get Pro' }));
    expect(lost()).toHaveTextContent('You will lose what is not saved yet (Player statistics).');
  });

  const training = (url, { body } = {}) => ok({ plan: 'free', remaining: 20, ...(!body && { history: [], bank: [], nextCursor: null }) });

  it('names a practice set with unsaved hands', async () => {
    await importLog({ '/api/billing/checkout': ok({ url: CHECKOUT_URL }), '/api/training': training }, playedLog());
    fireEvent.click(screen.getByRole('button', { name: 'Practice session' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Start practice' }));
    await screen.findByRole('button', { name: 'Submit answer' });
    fireEvent.click(pricing());
    fireEvent.click(screen.getByRole('button', { name: 'Get Pro' }));
    expect(lost()).toHaveTextContent('You will lose your unsaved review and its flags, your practice set.');
  });

  it('does not ask about a practice set that this tab keeps', async () => {
    keepPractice('a@b.c', { run: { id: 'set', mode: 'odds', index: 0, phase: 'question', entries: [{ key: 'odds' }], records: [] } });
    const loc = stubLocation({ pathname: '/pricing' });
    mockFetch({ '/api/auth/session': ok({ user: USER }), '/api/billing/status': status(), '/api/billing/checkout': ok({ url: CHECKOUT_URL }) });
    renderApp();
    await findChip();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Get Pro' })); });
    expect(lost()).toBeNull();
    expect(loc.assign).toHaveBeenCalledWith(CHECKOUT_URL);
    expect(sessionStorage.getItem('pokerlab_practice_v1')).toContain('"id":"set"');
  });
});

describe('account menu plan states', () => {
  it('a free account shows the saved-hand count and plan cap', async () => {
    mockFetch({ '/api/auth/session': ok({ user: USER }), '/api/billing/status': status({ saved: 3 }) });
    renderApp();
    await openChipMenu();
    await waitFor(() => expect(menuPlan()).toBe('Free plan · 3 of 25 hands saved'));
    expect(document.querySelector('.pro-badge')).toBeNull();
  });

  it('shows the full archive after downgrade and offers export while saving is paused', async () => {
    mockFetch({ '/api/auth/session': ok({ user: USER }), '/api/billing/status': status({ saved: 40, hasCustomer: true }) });
    renderApp();
    await openChipMenu();
    await waitFor(() => expect(menuPlan()).toBe('Free plan · 40 of 25 hands saved'));
    fireEvent.mouseDown(document.body);
    expect(screen.getByRole('button', { name: 'Favorite' })).toBeDisabled();
    expect(screen.getByText(/Saving paused/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View storage' }));
    expect(screen.getByRole('heading', { name: 'Account settings' })).toBeInTheDocument();
    expect(screen.getByText(/40 of 25 hands saved/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export hands' })).toBeEnabled();
    expect(callsTo('/api/searches', 'POST')).toHaveLength(0);
  });

  it('a pro account shows the badge, the interval, and Manage instead of Upgrade', async () => {
    mockFetch({ '/api/auth/session': ok({ user: USER }), '/api/billing/status': status({ plan: 'pro', interval: 'year' }) });
    renderApp();
    const menu = await openChipMenu();
    await waitFor(() => expect(menuPlan()).toBe('Pro plan · annual'));
    expect(within(menu).getByText('PRO')).toHaveClass('pro-badge');
    expect(within(menu).getByText('Manage subscription')).toBeInTheDocument();
    expect(within(menu).queryByText('Upgrade to Pro')).toBeNull();
    for (const name of ['Import hand history', 'Hand history', 'Session stats', 'Share', 'Account settings', 'Sign out']) {
      expect(within(menu).getByRole('button', { name })).toBeEnabled();
    }
  });

  it('a monthly pro account reads monthly', async () => {
    mockFetch({ '/api/auth/session': ok({ user: USER }), '/api/billing/status': status({ plan: 'pro', interval: 'month' }) });
    renderApp();
    await openChipMenu();
    await waitFor(() => expect(menuPlan()).toBe('Pro plan · monthly'));
  });

  it.each([
    [null, 'Pro plan'],
    ['2027-01-20T12:00:00.000Z', 'Pro plan · until Jan 20, 2027'],
  ])('a pro account that won’t renew (%s) reads %s', async (expiresAt, text) => {
    mockFetch({ '/api/auth/session': ok({ user: USER }), '/api/billing/status': status({ plan: 'pro', interval: null, expiresAt }) });
    renderApp();
    await openChipMenu();
    await waitFor(() => expect(menuPlan()).toBe(text));
  });

  it('without Stripe the menu has no billing entries and Get Pro says why it fails', async () => {
    vi.stubEnv('DEV', false);
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/billing/status': status({ billingEnabled: false }),
      '/api/billing/checkout': { ok: false, status: 503, json: async () => ({ error: 'Billing is not configured' }) },
    });
    renderApp();
    const menu = within(await openChipMenu());
    await waitFor(() => expect(menu.queryByText('Upgrade to Pro')).toBeNull());
    fireEvent.click(pricing());
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Get Pro' })); });
    expect(screen.getByRole('alert')).toHaveTextContent('Billing is not configured');
  });

  it('Upgrade to Pro closes the menu and opens the plans page', async () => {
    mockFetch({ '/api/auth/session': ok({ user: USER }), '/api/billing/status': status() });
    renderApp();
    const menu = await openChipMenu();
    expect(menu.querySelector('.user-menu-item.pro').textContent).toContain('Upgrade to Pro');
    fireEvent.click(within(menu).getByText('Upgrade to Pro'));
    expect(document.querySelector('.user-menu')).toBeNull();
    expect(onPlansPage()).toBeInTheDocument();
  });

  it('Manage subscription opens the billing portal', async () => {
    const loc = stubLocation();
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/billing/status': status({ plan: 'pro', interval: 'year' }),
      '/api/billing/portal': ok({ url: PORTAL_URL }),
    });
    renderApp();
    await findChip();
    await waitFor(async () => expect(within(await openChipMenu()).queryByText('Manage subscription')).not.toBeNull());
    await act(async () => { fireEvent.click(screen.getByText('Manage subscription')); });
    expect(callsTo('/api/billing/portal', 'POST')).toHaveLength(1);
    expect(loc.assign).toHaveBeenCalledWith(PORTAL_URL);
  });

  it('a free account with a Stripe customer can still open the billing portal', async () => {
    const loc = stubLocation();
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/billing/status': status({ hasCustomer: true }),
      '/api/billing/portal': ok({ url: PORTAL_URL }),
    });
    renderApp();
    const menu = within(await openChipMenu());
    fireEvent.click(await menu.findByText('Manage subscription'));
    await waitFor(() => expect(loc.assign).toHaveBeenCalledWith(PORTAL_URL));
  });

  it('a failing portal call toasts the error', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/billing/status': status({ plan: 'pro', interval: 'year' }),
      '/api/billing/portal': fail(500),
    });
    renderApp();
    await findChip();
    await waitFor(async () => expect(within(await openChipMenu()).queryByText('Manage subscription')).not.toBeNull());
    await act(async () => { fireEvent.click(screen.getByText('Manage subscription')); });
    expect(toast()).toHaveTextContent('Could not open billing (500)');
    expect(toast().querySelector('.lucide-circle-alert')).not.toBeNull();
  });

  it.each([
    ['free', 'Upgrade to Pro', 'Manage subscription'],
    ['pro', 'Manage subscription', 'Upgrade to Pro'],
  ])('the solver menu offers the same billing controls for a %s account', async (plan, action, excluded) => {
    mockFetch({ '/api/auth/session': ok({ user: USER }), '/api/billing/status': status({ plan, interval: plan === 'pro' ? 'year' : null }) });
    renderApp();
    await findChip();
    fireEvent.click(screen.getByRole('button', { name: 'Solver' }));
    const menu = within(await openChipMenu());
    expect(await menu.findByRole('button', { name: action })).toBeEnabled();
    expect(menu.queryByRole('button', { name: excluded })).toBeNull();
    expect(menu.getByRole('button', { name: 'Account settings' })).toBeEnabled();
    expect(menu.queryByRole('button', { name: 'Share' })).toBeNull();
  });

  it('keeps the Stripe portal out of the local Pro account', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: { ...USER, isFixture: true } }),
      '/api/billing/status': status({ plan: 'pro', interval: 'year' }),
    });
    renderApp();
    const menu = within(await openChipMenu());
    expect(await menu.findByText('PRO')).toBeInTheDocument();
    expect(menu.queryByText('Manage subscription')).toBeNull();
    expect(menu.queryByText('Upgrade to Pro')).toBeNull();
    fireEvent.click(menu.getByRole('button', { name: 'Account settings' }));
    expect(screen.getByRole('heading', { name: 'Local Pro account' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Manage subscription' })).toBeNull();
    expect(callsTo('/api/billing/portal')).toHaveLength(0);
  });
});

describe('save-limit prompt', () => {
  const AT_CAP = { search: { id: 'x' }, limit: { plan: 'free', atCap: true } };

  async function saveFavorite() {
    const sample = screen.queryByRole('button', { name: 'Try sample hand' });
    if (sample) fireEvent.click(sample);
    else if (screen.queryByRole('button', { name: 'Favorited' })) {
      fireEvent.change(document.getElementById('pot-size'), { target: { value: '120' } });
    }
    fireEvent.click(screen.getByRole('button', { name: 'Favorite' }));
    const dlg = await screen.findByRole('dialog', { name: 'Save hand' });
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Favorite' })); });
  }
  const prompt = () => screen.queryByRole('dialog', { name: 'Your hand history is full' });

  async function signedIn(searchResponse, planOver = {}) {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/billing/status': status(planOver),
      '/api/searches': searchResponse,
      '/api/billing/checkout': ok({ url: CHECKOUT_URL }),
    });
    const utils = renderApp();
    await findChip();
    return utils;
  }

  it('opens once when a free save comes back at the cap', async () => {
    await signedIn(ok(AT_CAP));
    await saveFavorite();
    expect(prompt()).toBeInTheDocument();
    expect(within(prompt()).getByText(/keep up to 25 hands/)).toHaveTextContent(/Replays and favorites stay/);
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(prompt()).toBeNull();
    await saveFavorite();
    expect(prompt()).toBeNull(); // once per session
  });

  it('keeps the save dialog open and shows the server message when no favorite was retained', async () => {
    const error = 'History is full. Remove a favorite to make space.';
    await signedIn({ ok: false, status: 409, json: async () => ({ code: 'history_full', error }) }, { saved: 25 });
    await saveFavorite();
    expect(screen.getByRole('dialog', { name: 'Save hand' })).toHaveTextContent(error);
    expect(screen.queryByText('Hand saved to favorites')).toBeNull();
    expect(prompt()).toBeNull();
  });

  it('stays away for a pro account and for a free account under the cap', async () => {
    const { unmount } = await signedIn(ok({ search: { id: 'x' }, limit: { plan: 'pro', atCap: true } }), { plan: 'pro', interval: 'year' });
    await saveFavorite();
    expect(prompt()).toBeNull();
    unmount();
    await signedIn(ok({ search: { id: 'x' }, limit: { plan: 'free', atCap: false } }));
    await saveFavorite();
    expect(prompt()).toBeNull();
  });

  it('Compare plans swaps the prompt for the plans page', async () => {
    await signedIn(ok(AT_CAP));
    await saveFavorite();
    fireEvent.click(screen.getByRole('button', { name: 'Compare plans' }));
    expect(prompt()).toBeNull();
    expect(onPlansPage()).toBeInTheDocument();
  });

  it('Upgrade to Pro checks out on the annual plan and closes the prompt', async () => {
    const loc = stubLocation();
    await signedIn(ok(AT_CAP));
    await saveFavorite();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Upgrade to Pro' })); });
    expect(bodyOf('/api/billing/checkout')).toEqual({ interval: 'year' });
    expect(loc.assign).toHaveBeenCalledWith(CHECKOUT_URL);
    expect(prompt()).toBeNull();
  });

  it('a failed upgrade keeps the prompt up and toasts the error', async () => {
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/billing/status': status(),
      '/api/searches': ok(AT_CAP),
      '/api/billing/checkout': { ok: false, status: 500, json: async () => ({ error: 'Stripe is down' }) },
    });
    renderApp();
    await findChip();
    await saveFavorite();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Upgrade to Pro' })); });
    expect(prompt()).toBeInTheDocument();
    expect(toast()).toHaveTextContent('Stripe is down');
  });

  it('prompts only after explicitly saving the last available PokerNow hand', async () => {
    let saved = 24;
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/billing/status': () => status({ saved }),
      '/api/searches/import': (url, options) => {
        const { items } = JSON.parse(options.body);
        saved += items.length;
        return ok({ saved: 1, duplicates: 0, dropped: 0, limit: { ...AT_CAP.limit, used: saved, cap: 25 },
          stored: [{ handId: items[0].handId, id: 'new', duplicate: false }] });
      },
      '/api/searches': ok({ searches: [] }),
    });
    renderApp();
    fireEvent.click(await findChip());
    fireEvent.click(screen.getByRole('button', { name: 'Import hand history' }));
    const dialog = screen.getByRole('dialog', { name: 'Import hand history' });
    const file = new File([JSON.stringify(pnLog())], 'log.json', { type: 'application/json' });
    fireEvent.change(dialog.querySelector('input[type="file"]'), { target: { files: [file] } });
    fireEvent.click((await screen.findByText('alice')).closest('button'));
    const picker = await screen.findByRole('button', { name: 'Save hands' });
    expect(callsTo('/api/searches/import')).toHaveLength(0);
    expect(prompt()).toBeNull();
    fireEvent.click(picker);
    expect(screen.getByText('0 / 1')).toBeInTheDocument();
    const numbers = screen.getByPlaceholderText(/Type a hand number/);
    fireEvent.change(numbers, { target: { value: '1' } });
    fireEvent.keyDown(numbers, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'Save 1 hand' }));
    expect(await screen.findByRole('dialog', { name: 'Your hand history is full' })).toBeInTheDocument();
    expect(bodyOf('/api/searches/import').items).toHaveLength(1);
  });

  it('a save refreshes the plan so the menu counter keeps up', async () => {
    let saved = 24;
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/billing/status': () => status({ saved }),
      '/api/searches': (u, o) => {
        if (((o && o.method) || 'GET') !== 'POST') return ok({ searches: [] }); // the prefetch
        saved++;
        return ok({ search: { id: 'x' } });
      },
    });
    renderApp();
    await findChip();
    await openChipMenu();
    await waitFor(() => expect(menuPlan()).toBe('Free plan · 24 of 25 hands saved'));
    fireEvent.mouseDown(document.body); // close the menu before saving
    await saveFavorite();
    await openChipMenu();
    await waitFor(() => expect(menuPlan()).toBe('Free plan · 25 of 25 hands saved'));
  });
});

describe('return from stripe checkout', () => {
  it('strips ?billing=success, toasts while activating, then confirms Pro', async () => {
    vi.useFakeTimers();
    let pro = false;
    mockFetch({
      '/api/auth/session': ok({ user: USER }),
      '/api/billing/status': () => status(pro ? { plan: 'pro', interval: 'year' } : {}),
    });
    window.history.replaceState(null, '', '/?billing=success');
    renderApp();
    await act(async () => {});
    expect(window.location.search).toBe('');
    expect(toast()).toHaveTextContent('Activating Pro…');
    await act(async () => { vi.advanceTimersByTime(1500); });
    expect(toast()).toHaveTextContent('Activating Pro…'); // still free
    pro = true;
    await act(async () => { vi.advanceTimersByTime(1500); });
    expect(toast()).toHaveTextContent('You’re on Pro');
    expect(toast().querySelector('.lucide-circle-alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try Pro' })).toBeNull();
    await act(async () => { vi.advanceTimersByTime(3600); });
    expect(toast()).toBeNull();
  });

  it('has the server ask Stripe, so Pro does not wait for the webhook', async () => {
    let pro = false;
    mockFetch({
      '/api/auth/session': ok({ user: { ...USER, id: 'u1' } }),
      '/api/billing/sync': () => { pro = true; return ok({ ok: true }); },
      '/api/billing/status': () => status(pro ? { plan: 'pro', interval: 'year' } : {}),
    });
    window.history.replaceState(null, '', '/?billing=success');
    renderApp();
    await waitFor(() => expect(toast()).toHaveTextContent('You’re on Pro'));
    expect(callsTo('/api/billing/sync', 'POST')).toHaveLength(1);
    expect(callsTo('/api/billing/sync', 'POST')[0][1].headers).toEqual({ 'X-PokerLab-Account': 'u1' });
  });

  it('gives up after 12 polls with a reassuring toast', async () => {
    vi.useFakeTimers();
    mockFetch({ '/api/auth/session': ok({ user: USER }), '/api/billing/status': () => status() });
    window.history.replaceState(null, '', '/?billing=success');
    renderApp();
    await act(async () => {});
    for (let i = 0; i < 12; i++) await act(async () => { vi.advanceTimersByTime(1500); });
    expect(toast()).toHaveTextContent('Payment received. Pro switches on in a moment.');
    expect(callsTo('/api/billing/status').length).toBeGreaterThanOrEqual(12);
  });

  it('keeps other query params while dropping the billing marker', async () => {
    mockFetch({ '/api/auth/session': ok({ user: USER }), '/api/billing/status': status() });
    window.history.replaceState(null, '', '/?ref=twitter&billing=cancel');
    renderApp();
    await findChip();
    expect(window.location.search).toBe('?ref=twitter');
    expect(toast()).toBeNull();
  });

  it('?billing=cancel leaves no toast behind', async () => {
    mockFetch({ '/api/auth/session': ok({ user: USER }), '/api/billing/status': status() });
    window.history.replaceState(null, '', '/?billing=cancel');
    renderApp();
    await findChip();
    expect(window.location.search).toBe('');
    expect(toast()).toBeNull();
  });

  it('signed out, a success return never starts polling', async () => {
    mockFetch({ '/api/billing/status': status() });
    window.history.replaceState(null, '', '/?billing=success');
    renderApp();
    await screen.findByRole('button', { name: /sign in/i });
    expect(window.location.search).toBe('');
    expect(toast()).toBeNull();
  });
});
