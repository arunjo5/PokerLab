import { useEffect } from 'react';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { recoveryRequest } from './Account.jsx';
import { apiCall, resetAccountData } from './api.js';
import { AuthProvider, useAuth } from './AuthContext.jsx';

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

function Probe() {
  const { user, loading, signIn, signOut } = useAuth();
  return (
    <div>
      <div data-testid="state">{loading ? 'loading' : user ? (user.name || user.email) : 'none'}</div>
      <button onClick={signIn}>open-modal</button>
      <button onClick={signOut}>do-signout</button>
    </div>
  );
}

const renderAuth = () => render(<AuthProvider><Probe /></AuthProvider>);
const state = () => screen.getByTestId('state').textContent;

function openModal() {
  fireEvent.click(screen.getByText('open-modal'));
}

function fillAndSubmit({ username = 'user_test01', password = 'hunter22' } = {}) {
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: username } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
}

beforeEach(() => {
  localStorage.clear();
  mockFetch();
});

describe('AuthContext session bootstrap', () => {
  it('sets user from GET /api/auth/session on mount', async () => {
    mockFetch({ '/api/auth/session': ok({ user: { name: 'user_test01', email: 'a@b.c' } }) });
    renderAuth();
    await waitFor(() => expect(state()).toBe('user_test01'));
  });

  it('non-ok session leaves user null with loading done', async () => {
    mockFetch({ '/api/auth/session': fail(500) });
    renderAuth();
    await waitFor(() => expect(state()).toBe('none'));
  });

  it('session fetch rejection leaves user null with loading done', async () => {
    mockFetch({ '/api/auth/session': () => { throw new Error('net'); } });
    renderAuth();
    await waitFor(() => expect(state()).toBe('none'));
  });
});

describe('a session check without an answer', () => {
  const later = ms => act(() => vi.advanceTimersByTimeAsync(ms));
  const broken = { 'an error status': () => fail(500), 'no connection': () => { throw new TypeError('Failed to fetch'); } };
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it.each(Object.keys(broken))('is repeated after %s before a returning user looks signed out', async kind => {
    localStorage.setItem('pokerlab_signed_in_v1', '1');
    let asked = 0;
    mockFetch({ '/api/auth/session': () => (++asked < 3 ? broken[kind]() : ok({ user: { name: 'user_test01' } })) });
    renderAuth();
    await later(0);
    await later(1000);
    expect(asked).toBe(2);
    expect(state()).toBe('loading');
    await later(2000);
    expect(state()).toBe('user_test01');
    await later(120000);
    expect(asked).toBe(3);
  });

  it('shows the signed-out state after three failures and still recovers', async () => {
    localStorage.setItem('pokerlab_signed_in_v1', '1');
    let down = true;
    mockFetch({ '/api/auth/session': () => (down ? fail(503) : ok({ user: { name: 'user_test01' } })) });
    renderAuth();
    for (const wait of [0, 1000, 2000]) await later(wait);
    expect(state()).toBe('none');
    down = false;
    await later(4000);
    expect(state()).toBe('user_test01');
  });

  it('cannot undo a sign-in when an older check answers last', async () => {
    let answer, asked = 0;
    mockFetch({
      '/api/auth/callback/credentials': ok({ url: 'http://localhost' }),
      '/api/auth/session': () => (++asked === 1 ? new Promise(resolve => { answer = resolve; }) : ok({ user: { name: 'user_test01' } })),
    });
    renderAuth();
    openModal();
    fillAndSubmit();
    await later(10);
    expect(state()).toBe('user_test01');
    answer(ok({ user: null }));
    await later(10);
    expect(state()).toBe('user_test01');
  });

  it('keeps the page when the session has ended and the first check fails', async () => {
    const answers = [ok({ user: { name: 'user_test01' } }), fail(500)];
    mockFetch({ '/api/auth/session': () => answers.shift() ?? ok(null), '/api/ranges': fail(401) });
    renderAuth();
    await later(0);
    await act(async () => { await apiCall('/api/ranges'); });
    await later(1000);
    expect(callsTo('/api/auth/session')).toHaveLength(3);
    expect(state()).toBe('user_test01');
    expect(screen.getByRole('alert')).toHaveTextContent('Your session ended.');
  });

  it('finishes a sign-out whose confirmation was lost and leaves no alert for the next sign-in', async () => {
    let signedIn = true, lost = false;
    mockFetch({
      '/api/auth/signout': () => { signedIn = false; lost = true; return ok({}); },
      '/api/auth/callback/credentials': () => { signedIn = true; return ok({ url: 'http://localhost' }); },
      '/api/auth/session': () => {
        if (lost) { lost = false; return fail(500); }
        return ok({ user: signedIn ? { name: 'user_test01' } : null });
      },
    });
    renderAuth();
    await later(0);
    fireEvent.click(screen.getByText('do-signout'));
    await later(0);
    expect(screen.getByRole('alert')).toHaveTextContent('Could not sign out.');
    await later(1000);
    expect(state()).toBe('none');
    openModal();
    fillAndSubmit();
    await later(0);
    expect(state()).toBe('user_test01');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('signed-in hint', () => {
  const KEY = 'pokerlab_signed_in_v1';
  function Was() {
    const { wasSignedIn } = useAuth();
    return <div data-testid="was">{String(wasSignedIn)}</div>;
  }

  it('is stored once the session comes back with a user', async () => {
    mockFetch({ '/api/auth/session': ok({ user: { name: 'user_test01' } }) });
    renderAuth();
    await waitFor(() => expect(state()).toBe('user_test01'));
    expect(localStorage.getItem(KEY)).toBe('1');
  });

  it('is dropped when the session comes back signed out', async () => {
    localStorage.setItem(KEY, '1');
    renderAuth();
    await waitFor(() => expect(state()).toBe('none'));
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('is left alone when the session call fails', async () => {
    localStorage.setItem(KEY, '1');
    mockFetch({ '/api/auth/session': fail(500) });
    renderAuth();
    await waitFor(() => expect(callsTo('/api/auth/session')).toHaveLength(1));
    expect(state()).toBe('loading'); // the slot is held while it asks again
    expect(localStorage.getItem(KEY)).toBe('1');
  });

  it('is dropped on sign out', async () => {
    let authed = true;
    mockFetch({
      '/api/auth/signout': () => { authed = false; return ok({}); },
      '/api/auth/session': () => ok({ user: authed ? { name: 'user_test01' } : null }),
    });
    renderAuth();
    await waitFor(() => expect(localStorage.getItem(KEY)).toBe('1'));
    fireEvent.click(screen.getByText('do-signout'));
    await waitFor(() => expect(state()).toBe('none'));
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('wasSignedIn is the hint as it stood when the page loaded', async () => {
    localStorage.setItem(KEY, '1');
    const { unmount } = render(<AuthProvider><Probe /><Was /></AuthProvider>);
    expect(screen.getByTestId('was').textContent).toBe('true');
    await waitFor(() => expect(state()).toBe('none')); // the default session is signed out, which clears it
    expect(screen.getByTestId('was').textContent).toBe('true');
    unmount();
    render(<AuthProvider><Probe /><Was /></AuthProvider>);
    expect(screen.getByTestId('was').textContent).toBe('false');
  });
});

describe('a session that ends while the page is open', () => {
  let session;
  beforeEach(async () => {
    session = ok({ user: { id: 'ann', name: 'Ann' } });
    mockFetch({ '/api/auth/session': () => session, '/api/auth/providers': ok({ google: {} }),
      '/api/auth/callback/credentials': async () => ok({ url: (await session.json())?.user ? 'http://localhost' : 'http://localhost/?error=CredentialsSignin' }),
      '/api/ranges': () => fail(401), '/api/account/data': () => fail(401), '/api/recovery': () => fail(401) });
    renderAuth();
    await waitFor(() => expect(state()).toBe('Ann'));
  });

  it('keeps the account on screen and offers a sign-in, also after a wrong password', async () => {
    session = ok(null);
    expect((await apiCall('/api/ranges')).error).toBe('Your session ended. Sign in again, then retry.');
    expect(await screen.findByRole('alert')).toHaveTextContent('Your session ended. Unsaved work stays on this page.');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }));
    expect(screen.getByRole('link', { name: /Google/ })).toHaveAttribute('target', '_blank');
    fillAndSubmit();
    expect(await screen.findByText('Invalid username or password')).toBeInTheDocument();
    expect(state()).toBe('Ann');
    session = ok({ user: { id: 'ann', name: 'Ann' } });
    fillAndSubmit();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(state()).toBe('Ann');
  });

  it.each([
    ['a data reset', () => resetAccountData('ann', { op: 'resetData' }), 'Your session ended. Sign in again, then retry.'],
    ['a recovery code', () => recoveryRequest({ action: 'issue', password: 'hunter22' }), 'Please check your details'],
  ])('also asks after %s is refused', async (_, request, message) => {
    session = ok(null);
    await expect(request()).rejects.toThrow(message);
    expect(await screen.findByRole('button', { name: 'Sign in again' })).toBeVisible();
  });

  it.each([['is still valid', () => session], ['cannot be checked', () => fail(500)]])('does not ask when the session %s', async (_, answer) => {
    session = answer();
    await act(async () => { await apiCall('/api/ranges'); });
    expect(callsTo('/api/auth/session')).toHaveLength(2);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(state()).toBe('Ann');
  });
});

it('does not load the lists again when a refused request finds the same account', async () => {
  function Lists() {
    const { user } = useAuth();
    useEffect(() => { if (user) apiCall('/api/ranges'); }, [user]);
    return null;
  }
  mockFetch({ '/api/auth/session': ok({ user: { id: 'ann', name: 'Ann' } }), '/api/ranges': fail(401) });
  render(<AuthProvider><Probe /><Lists /></AuthProvider>);
  await waitFor(() => expect(callsTo('/api/auth/session')).toHaveLength(2));
  await act(async () => {});
  await act(async () => {});
  expect(callsTo('/api/ranges')).toHaveLength(1);
});

it('loads where the browser refuses a channel because storage is blocked', async () => {
  vi.stubGlobal('BroadcastChannel', class { constructor() { throw new DOMException('The operation is insecure.', 'SecurityError'); } });
  try {
    renderAuth();
    await waitFor(() => expect(state()).toBe('none'));
    fireEvent.click(screen.getByText('do-signout'));
    await waitFor(() => expect(callsTo('/api/auth/signout')).toHaveLength(1));
  } finally { vi.unstubAllGlobals(); }
});

describe('account changes in another tab', () => {
  const ANN = { id: 'ann', name: 'Ann' }, BOB = { id: 'bob', name: 'Bob' };
  const account = () => callsTo('/api/ranges').at(-1)[1].headers?.['X-PokerLab-Account'];
  let session;
  beforeEach(async () => {
    session = ok({ user: ANN });
    mockFetch({
      '/api/auth/session': () => session,
      '/api/ranges': (_, { headers }) => headers['X-PokerLab-Account'] === 'ann' && session.ok ? fail(409) : ok({}),
    });
    renderAuth();
    await waitFor(() => expect(state()).toBe('Ann'));
  });

  it('names the account on screen in each request and follows the session after a 409', async () => {
    session = ok({ user: BOB });
    expect((await apiCall('/api/ranges')).status).toBe(409);
    expect(account()).toBe('ann');
    await waitFor(() => expect(state()).toBe('Bob'));
    await apiCall('/api/ranges');
    expect(account()).toBe('bob');
  });

  it.each([['fails', fail(500)], ['finds no session', ok(null)]])('stays on the page when that check %s', async (_, answer) => {
    global.fetch.mockImplementationOnce(async () => fail(409));
    session = answer;
    await act(async () => { await apiCall('/api/ranges'); });
    expect(callsTo('/api/auth/session')).toHaveLength(2);
    expect(state()).toBe('Ann');
  });

  it('signs out and in with the other tabs', async () => {
    const other = new BroadcastChannel('pokerlab:account');
    session = ok(null);
    other.postMessage('changed');
    await waitFor(() => expect(state()).toBe('none'));
    openModal();
    session = ok({ user: ANN });
    other.postMessage('changed');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(state()).toBe('Ann');
    const told = vi.fn();
    other.onmessage = told;
    fireEvent.click(screen.getByText('do-signout'));
    await waitFor(() => expect(told).toHaveBeenCalledTimes(1));
    other.close();
  });
});

describe('AuthModal providers', () => {
  it('shows Google button when providers include google (credentials filtered)', async () => {
    mockFetch({ '/api/auth/providers': ok({ google: {}, credentials: {} }) });
    renderAuth();
    openModal();
    expect(await screen.findByText('Continue with Google')).toBeInTheDocument();
    expect(screen.getByText('or')).toBeInTheDocument();
  });

  it.each([
    ['an error status', () => fail(500)],
    ['a lost connection', () => { throw new TypeError('Failed to fetch'); }],
  ])('asks again when the dialog opens after %s', async (_, broken) => {
    let asked = 0;
    mockFetch({ '/api/auth/providers': () => (++asked === 1 ? broken() : ok({ google: {}, credentials: {} })) });
    renderAuth();
    await waitFor(() => expect(state()).toBe('none'));
    expect(asked).toBe(1);
    openModal();
    expect(await screen.findByText('Continue with Google')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    openModal();
    expect(screen.getByText('Continue with Google')).toBeInTheDocument();
    expect(asked).toBe(2);
  });

  it('omits the Google button and divider without a google provider', async () => {
    mockFetch({ '/api/auth/providers': ok({ credentials: {} }) });
    renderAuth();
    openModal();
    await screen.findByRole('dialog', { name: 'Sign in' });
    expect(screen.queryByText('Continue with Google')).toBeNull();
    expect(screen.queryByText('or')).toBeNull();
  });
});

describe('return from a Google sign-in that did not finish', () => {
  const comeBack = search => {
    window.history.replaceState(null, '', '/' + search);
    renderAuth();
  };

  it('explains it in the sign-in dialog and cleans the address', async () => {
    comeBack('?error=OAuthCallbackError&x=1');
    expect(await screen.findByRole('dialog', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Google sign-in was not completed. Please try again.');
    expect(window.location.search).toBe('?x=1');
  });

  it('does not ask a signed-in user to sign in', async () => {
    mockFetch({ '/api/auth/session': ok({ user: { name: 'user_test01' } }) });
    comeBack('?error=OAuthCallbackError');
    await waitFor(() => expect(state()).toBe('user_test01'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(window.location.search).toBe('');
  });
});

describe('submitCredentials (signin)', () => {
  it('fetches csrf then POSTs the urlencoded callback with manual redirect', async () => {
    let authed = false;
    mockFetch({
      '/api/auth/callback/credentials': () => { authed = true; return ok({}); },
      '/api/auth/session': () => ok({ user: authed ? { name: 'user_test01' } : null }),
    });
    renderAuth();
    openModal();
    fillAndSubmit({ username: '  User_test01 ' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const urls = global.fetch.mock.calls.map(([u]) => String(u));
    expect(urls.indexOf('/api/auth/csrf')).toBeGreaterThan(-1);
    expect(urls.indexOf('/api/auth/csrf')).toBeLessThan(urls.indexOf('/api/auth/callback/credentials'));

    const [, opts] = callsTo('/api/auth/callback/credentials', 'POST')[0];
    expect(opts.redirect).toBe('manual');
    expect(opts.credentials).toBe('include');
    expect(opts.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(opts.headers['X-Auth-Return-Redirect']).toBe('1');
    expect(opts.body.get('csrfToken')).toBe('tok');
    expect(opts.body.get('username')).toBe('user_test01'); // trimmed + lowercased
    expect(opts.body.get('password')).toBe('hunter22');
    expect(opts.body.get('redirect')).toBe('false');
    await waitFor(() => expect(state()).toBe('user_test01'));
  });

  it('surfaces the rate-limit message on a 429 and keeps the modal open', async () => {
    mockFetch({ '/api/auth/callback/credentials': fail(429) });
    renderAuth();
    openModal();
    fillAndSubmit();
    expect(await screen.findByText('Too many sign-in attempts. Try again in a few minutes.')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Sign in' })).toBeInTheDocument();
  });

  // the answers NextAuth gives when a sign-in fails
  const failed = error => ok({ url: `http://localhost/api/auth/signin?error=${error}` });

  it('refuses a wrong password even when another account is signed in to this browser', async () => {
    let elsewhere = false;
    mockFetch({
      '/api/auth/callback/credentials': failed('CredentialsSignin&code=credentials'),
      '/api/auth/session': () => ok({ user: elsewhere ? { id: 'a', name: 'Alice' } : null }),
    });
    renderAuth();
    await waitFor(() => expect(state()).toBe('none'));
    elsewhere = true; // Alice signs in from another tab
    openModal();
    fillAndSubmit();
    expect(await screen.findByText('Invalid username or password')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Sign in' })).toBeInTheDocument();
    expect(state()).toBe('none');
  });

  it.each([
    ['the server reports a fault', () => failed('Configuration'), 'Could not sign you in right now. Please try again.'],
    ['the server answers with an error page', () => ({ ok: false, status: 504, json: async () => JSON.parse('<html>') }), 'Could not sign you in right now. Please try again.'],
    ['the connection drops', () => { throw new TypeError('Failed to fetch'); }, 'Could not reach the server. Please try again.'],
  ])('does not blame the password when %s', async (_, answer, message) => {
    mockFetch({ '/api/auth/callback/credentials': answer });
    renderAuth();
    openModal();
    fillAndSubmit();
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByText('Invalid username or password')).toBeNull();
  });

  it('explains an error page in place of the CSRF token, also in Safari', async () => {
    mockFetch({ '/api/auth/csrf': { ok: false, status: 504, json: async () => { throw new DOMException('The string did not match the expected pattern.', 'SyntaxError'); } } });
    renderAuth();
    openModal();
    fillAndSubmit();
    expect(await screen.findByText('Could not reach the server. Please try again.')).toBeInTheDocument();
    expect(callsTo('/api/auth/callback/credentials')).toHaveLength(0);
  });
});

it('keeps the focus inside the sign-in dialog and moves it with each form', async () => {
  renderAuth();
  openModal();
  const dialog = () => within(screen.getByRole('dialog'));
  expect(dialog().getByLabelText('Username')).toHaveFocus();
  const last = dialog().getByRole('link', { name: 'Terms of use' });
  last.focus();
  fireEvent.keyDown(last, { key: 'Tab' });
  expect(dialog().getByRole('button', { name: 'Close' })).toHaveFocus();
  fireEvent.click(dialog().getByRole('button', { name: 'Need an account? Create one' }));
  expect(dialog().getByLabelText('Display name')).toHaveFocus();
  fireEvent.click(dialog().getByRole('button', { name: 'Have an account? Sign in' }));
  fireEvent.click(dialog().getByRole('button', { name: 'Forgot password?' }));
  expect(dialog().getByLabelText('Username')).toHaveFocus();
  fireEvent.keyDown(document.activeElement, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
});

describe('submitCredentials (signup)', () => {
  it('a failing signup surfaces the server error and skips the credentials callback', async () => {
    mockFetch({
      '/api/auth/signup': { ok: false, status: 409, json: async () => ({ error: 'taken' }) },
    });
    renderAuth();
    openModal();
    fireEvent.click(screen.getByText('Need an account? Create one'));
    await screen.findByRole('dialog', { name: 'Create account' });
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'newbie' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'longenough1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByText('taken')).toBeInTheDocument();
    expect(callsTo('/api/auth/signup', 'POST')).toHaveLength(1);
    expect(callsTo('/api/auth/callback/credentials')).toHaveLength(0);
  });

  // The browser repeats a sign-up whose answer was lost, and only the second answer arrives.
  it.each([
    ['signs in when the taken name is the account just created', { name: 'Newbie', email: 'newbie' }, '/'],
    ['keeps the message when the password does not fit', null, '/api/auth/signin?error=CredentialsSignin'],
    ['keeps the message when another account is signed in here', { name: 'Alice', email: 'alice' }, '/api/auth/signin?error=CredentialsSignin'],
  ])('%s', async (_, session, url) => {
    let submitted = false;
    mockFetch({
      '/api/auth/signup': { ok: false, status: 400, json: async () => ({ error: 'Username is already taken' }) },
      '/api/auth/callback/credentials': () => { submitted = true; return ok({ url: 'http://localhost' + url }); },
      '/api/auth/session': () => ok({ user: submitted ? session : null }),
    });
    renderAuth();
    openModal();
    fireEvent.click(screen.getByText('Need an account? Create one'));
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'Newbie' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'longenough1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    await waitFor(() => expect(callsTo('/api/auth/callback/credentials', 'POST')).toHaveLength(1));
    if (session?.email === 'newbie') {
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(state()).toBe('Newbie');
    } else {
      expect(await screen.findByRole('alert')).toHaveTextContent('Username is already taken');
      // The user still has to choose another name.
      expect(screen.getByRole('button', { name: 'Create account' })).toBeInTheDocument();
    }
  });

  it('only signs in on the next press when the account exists but signing in failed', async () => {
    let limited = true, authed = false;
    mockFetch({
      '/api/auth/signup': () => ok({ user: { id: 'n' } }),
      '/api/auth/callback/credentials': () => {
        if (limited) return fail(429);
        authed = true;
        return ok({ url: 'http://localhost' });
      },
      '/api/auth/session': () => ok({ user: authed ? { name: 'Newbie' } : null }),
    });
    renderAuth();
    openModal();
    fireEvent.click(screen.getByText('Need an account? Create one'));
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'newbie' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'longenough1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    await screen.findByRole('dialog', { name: 'Sign in' });
    expect(screen.getByRole('alert')).toHaveTextContent('Your account was created. Too many sign-in attempts.');
    expect(screen.getByLabelText('Username')).toHaveValue('newbie');
    expect(screen.getByLabelText('Password')).toHaveValue('longenough1');
    limited = false;
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(state()).toBe('Newbie'));
    expect(callsTo('/api/auth/signup')).toHaveLength(1);
  });
});

describe('signOut', () => {
  it('clears the user even when the signout POST rejects, then re-syncs the session', async () => {
    let signedIn = true;
    mockFetch({
      '/api/auth/signout': () => { signedIn = false; throw new Error('net'); },
      '/api/auth/session': () => ok({ user: signedIn ? { name: 'user_test01' } : null }),
    });
    renderAuth();
    await waitFor(() => expect(state()).toBe('user_test01'));
    fireEvent.click(screen.getByText('do-signout'));
    await waitFor(() => expect(state()).toBe('none'));
    expect(callsTo('/api/auth/signout', 'POST')).toHaveLength(1);
    expect(callsTo('/api/auth/session').length).toBeGreaterThanOrEqual(2); // refresh re-called
  });

  it('clears the page even when a request is refused at the same moment', async () => {
    let signedIn = true, answer;
    mockFetch({
      '/api/auth/signout': () => { signedIn = false; return ok({}); },
      '/api/auth/session': () => {
        if (signedIn) return ok({ user: { name: 'user_test01' } });
        return answer ? ok(null) : new Promise(resolve => { answer = resolve; });
      },
      '/api/ranges': fail(401),
    });
    renderAuth();
    await waitFor(() => expect(state()).toBe('user_test01'));
    fireEvent.click(screen.getByText('do-signout'));
    await waitFor(() => expect(answer).toBeDefined());
    await act(async () => { await apiCall('/api/ranges'); });
    await act(async () => { answer(ok(null)); });
    expect(state()).toBe('none');
  });

  const offline = () => { throw new TypeError('Failed to fetch'); };
  it.each([
    ['fails on the server', { '/api/auth/signout': fail(500) }],
    ['cannot be sent', { '/api/auth/csrf': offline, '/api/auth/session': offline }],
  ])('stays signed in and says so when the request %s', async (_, broken) => {
    let signedIn = true;
    const routes = {
      '/api/auth/signout': () => { signedIn = false; return ok({}); },
      '/api/auth/session': () => ok({ user: signedIn ? { name: 'user_test01' } : null }),
      '/api/auth/csrf': ok({ csrfToken: 'tok' }),
    };
    const working = { ...routes };
    mockFetch(routes);
    renderAuth();
    await waitFor(() => expect(state()).toBe('user_test01'));
    Object.assign(routes, broken);
    fireEvent.click(screen.getByText('do-signout'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not sign out. You may still be signed in on this device.');
    expect(state()).toBe('user_test01');
    expect(localStorage.getItem('pokerlab_signed_in_v1')).toBe('1');
    Object.assign(routes, working);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(state()).toBe('none'));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('useAuth guard', () => {
  it('throws outside AuthProvider', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<Probe />)).toThrow('useAuth must be used inside AuthProvider');
    spy.mockRestore();
  });
});
