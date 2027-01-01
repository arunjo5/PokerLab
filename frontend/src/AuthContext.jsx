import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react';

import { recoveryRequest } from './Account.jsx';
import { Backdrop } from './Backdrop.jsx';
import { PickerDialog } from './Pickers.jsx';
import { fetchBatch, setApiAccount } from './api.js';

const AuthContext = createContext(null);

// mirrors PLAN_LIMITS on the backend until /api/billing/status answers
export const DEFAULT_LIMITS = {
  free: { saveCap: 500, shareLinks: 0, ranges: 10, solves: 10 },
  pro: { saveCap: 10000, shareLinks: 500, ranges: 200, solves: 200 },
};
// production assumes billing is on so the menu's upgrade entry paints before the status call
// returns; the response still hides it if stripe isn't configured. the pricing page stays
const EMPTY_PLAN = { plan: 'free', interval: null, expiresAt: null, saveCap: 500, saved: 0, hasCustomer: false, billingEnabled: !import.meta.env.DEV, limits: DEFAULT_LIMITS };
// last known plan per device, so a returning pro user isn't shown upgrade prompts during the fetch
const PLAN_CACHE_KEY = 'pokerlab_plan_v2';
function readPlanCache() {
  try {
    const raw = localStorage.getItem(PLAN_CACHE_KEY);
    const p = raw ? JSON.parse(raw) : null;
    return p && typeof p === 'object' ? { ...EMPTY_PLAN, ...p } : null;
  } catch { return null; }
}
function writePlanCache(p) {
  try {
    localStorage.setItem(PLAN_CACHE_KEY, JSON.stringify(p));
  } catch { /* storage blocked */ }
}
// set while this device has a signed-in session, so the next load can hold the
// account slot instead of showing "Sign in" until the session call returns
const SIGNED_IN_KEY = 'pokerlab_signed_in_v1';
function readSignedIn() {
  try { return localStorage.getItem(SIGNED_IN_KEY) === '1'; } catch { return false; }
}
function writeSignedIn(on) {
  try {
    if (on) localStorage.setItem(SIGNED_IN_KEY, '1');
    else localStorage.removeItem(SIGNED_IN_KEY);
  } catch { /* storage blocked */ }
}
// survives the full-page google redirect so checkout resumes after sign-in
const CHECKOUT_KEY = 'pokerlab_checkout_intent';
function storeIntent(interval) {
  try {
    if (interval) sessionStorage.setItem(CHECKOUT_KEY, interval);
    else sessionStorage.removeItem(CHECKOUT_KEY);
  } catch { /* storage blocked */ }
}

async function getCsrfToken() {
  const r = await fetch('/api/auth/csrf', { credentials: 'include' });
  const { csrfToken } = await r.json();
  return csrfToken;
}

export function AuthProvider({ children }) {
  // `ended`: the session ended while this page was open. Signing out here would
  // discard unsaved work, so the account stays and the page asks for the sign-in.
  const [{ user, ended }, setSession] = useState({ user: null, ended: false });
  const [loading, setLoading] = useState(true);
  const [wasSignedIn] = useState(readSignedIn);
  const [modalOpen, setModalOpen] = useState(false);
  const [modalBusy, setModalBusy] = useState(false);
  const [modalError, setModalError] = useState(null);
  const [oauth, setOauth] = useState(); // configured OAuth provider ids (e.g. ['google']) once known
  const [modalMode, setModalMode] = useState('signin');
  const [plan, setPlan] = useState(() => readPlanCache() || EMPTY_PLAN);
  // 'month' | 'year' while the sign-in modal is a step on the way to checkout
  const [checkoutIntent, setCheckoutIntent] = useState(null);
  const [checkoutError, setCheckoutError] = useState(null);
  const [signOutFailed, setSignOutFailed] = useState(false);
  // bumps when something deep in the tree wants the plans page
  const [plansNonce, setPlansNonce] = useState(0);
  const openPlans = useCallback(() => setPlansNonce(n => n + 1), []);

  const checks = useRef(0);
  const mayClear = useRef(false); // a check without keep still waits for its answer
  const [failedChecks, setFailedChecks] = useState(0); // in a row

  // The user, null when nobody is signed in, undefined when the check failed.
  // With keep, finding nobody leaves the account on screen.
  const refresh = useCallback(async (keep = false) => {
    const check = ++checks.current;
    if (!keep) mayClear.current = true;
    let u;
    try {
      const r = await fetch('/api/auth/session', { credentials: 'include' });
      if (r.ok) u = (await r.json())?.user ?? null;
    } catch { /* no answer */ }
    if (check !== checks.current) return u; // a newer check decides
    if (u === undefined) {
      setFailedChecks(n => n + 1);
      return u;
    }
    const stay = !u && !mayClear.current;
    mayClear.current = false;
    setSession(old => {
      if (stay) return { ...old, ended: !!old.user };
      // a new object makes the page load its lists again
      if (u?.id && u.id === old.user?.id && !old.ended) return old;
      return { user: u, ended: false };
    });
    writeSignedIn(!!u);
    if (!u) setSignOutFailed(false);
    setFailedChecks(0);
    setLoading(false);
    return u;
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  // A failed check is not a sign-out. Ask again until there is an answer, and
  // hold the account slot for the first tries if this device was signed in.
  useEffect(() => {
    if (!failedChecks) return;
    if (failedChecks > 2 || !wasSignedIn) setLoading(false);
    const timer = setTimeout(refresh, Math.min(500 * 2 ** failedChecks, 30000), true);
    return () => clearTimeout(timer);
  }, [failedChecks, wasSignedIn, refresh]);

  // a refused request can mean that the session ended or another account signed in
  useEffect(() => {
    const check = async () => { if (await refresh(true) && ended) setModalOpen(false); };
    const back = () => { if (ended && document.visibilityState === 'visible') check(); };
    window.addEventListener('pokerlab:refused', check);
    document.addEventListener('visibilitychange', back);
    return () => {
      window.removeEventListener('pokerlab:refused', check);
      document.removeEventListener('visibilitychange', back);
    };
  }, [ended, refresh]);

  // all tabs share one session: name the account in each request, and follow a
  // sign-in or sign-out in another tab
  useLayoutEffect(() => setApiAccount(user?.id), [user]);
  const tabs = useRef(null);
  useEffect(() => {
    try {
      tabs.current = new BroadcastChannel('pokerlab:account');
      tabs.current.onmessage = async () => {
        storeIntent(null); // a checkout that waited here was given up
        if (await refresh()) setModalOpen(false);
      };
    } catch { /* missing, or refused while storage is blocked */ }
    return () => { tabs.current?.close(); tabs.current = null; };
  }, [refresh]);

  // plan requests are numbered: the last one sent and the last one shown
  const planSent = useRef(0), planShown = useRef(0), planRetry = useRef(), planOwner = useRef('');
  const refreshPlan = useCallback(async (tries = 0) => {
    clearTimeout(planRetry.current);
    const id = ++planSent.current;
    try {
      const r = await fetch('/api/billing/status', { credentials: 'include' });
      if (r.ok) {
        const next = { ...EMPTY_PLAN, ...(await r.json()) };
        // a visitor's plan is not the plan of the account on screen, whose session has ended
        if (next.signedIn !== false || !planOwner.current) {
          // an older answer can arrive after a newer one
          if (id > planShown.current) { planShown.current = id; writePlanCache(next); setPlan(next); }
          return next;
        }
      }
    } catch { /* offline */ }
    // keep the plan on screen and ask again
    if (id === planSent.current && tries < 4) planRetry.current = setTimeout(refreshPlan, 1000 * 4 ** tries, tries + 1);
    return readPlanCache() || EMPTY_PLAN;
  }, []);
  useEffect(() => () => { planSent.current++; clearTimeout(planRetry.current); }, []);

  const userKey = user ? (user.id || user.email || 'user') : '';
  useEffect(() => {
    // never keep the plan of an account that left
    if (planOwner.current && planOwner.current !== userKey) { planShown.current = planSent.current; setPlan(EMPTY_PLAN); }
    planOwner.current = userKey;
    // nobody is signed in while `ended`, so ask again once the session is back
    if (!ended) refreshPlan();
  }, [userKey, ended, refreshPlan]);

  const beginCheckout = useCallback(async (interval) => {
    setCheckoutError(null);
    try {
      const r = await fetchBatch('/api/billing/checkout', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ interval }),
      });
      const data = await r.json().catch(() => ({}));
      if (r.status === 409) refreshPlan(); // already on Pro, so the plan shown here is old
      if (!r.ok || !data.url) return { ok: false, error: data.error || `Checkout failed (${r.status})` };
      window.dispatchEvent(new Event('pokerlab:redirect'));
      window.location.assign(data.url);
      return { ok: true };
    } catch {
      return { ok: false, error: 'Network error' };
    }
  }, [refreshPlan]);

  // while the page loads, Get Pro waits to hear whether someone is signed in
  const waiting = useRef([]);
  useEffect(() => {
    if (!loading) waiting.current.splice(0).forEach(answer => answer(user));
  }, [loading, user]);

  // checkout needs an account: signed out, the modal opens first and checkout resumes after
  const startCheckout = useCallback(async (interval = 'year') => {
    const known = user || (loading && await new Promise(answer => waiting.current.push(answer)));
    if (!known) {
      setModalError(null);
      setModalMode('signin');
      setCheckoutIntent(interval);
      setModalOpen(true);
      return { ok: false, pending: true };
    }
    return beginCheckout(interval);
  }, [user, loading, beginCheckout]);

  const resumeCheckout = useCallback(async interval => {
    const result = await beginCheckout(interval);
    if (!result.ok) setCheckoutError(result.error);
  }, [beginCheckout]);

  // back from google with a checkout waiting
  useEffect(() => {
    if (!user) return;
    let intent = null;
    try {
      intent = sessionStorage.getItem(CHECKOUT_KEY);
      if (intent) sessionStorage.removeItem(CHECKOUT_KEY);
    } catch { /* storage blocked */ }
    if (intent === 'month' || intent === 'year') resumeCheckout(intent);
  }, [userKey, user, resumeCheckout]);

  const openPortal = useCallback(async () => {
    try {
      const r = await fetchBatch('/api/billing/portal', { method: 'POST', credentials: 'include' });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || !data.url) return { ok: false, error: data.error || `Could not open billing (${r.status})` };
      window.dispatchEvent(new Event('pokerlab:redirect'));
      window.location.assign(data.url);
      return { ok: true };
    } catch {
      return { ok: false, error: 'Network error' };
    }
  }, []);

  // Discover which OAuth providers the backend has configured (Google appears
  // only once its env vars are set), so the button shows only when usable.
  // If that fails, ask again when the dialog opens.
  useEffect(() => {
    if (oauth) return;
    fetch('/api/auth/providers', { credentials: 'include' })
      .then(r => (r.ok ? r.json() : Promise.reject()))
      .then(p => setOauth(Object.keys(p || {}).filter(id => id !== 'credentials')))
      .catch(() => {});
  }, [oauth, modalOpen]);

  // a cancelled or failed Google sign-in comes back with ?error=
  const [googleFailed, setGoogleFailed] = useState(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.has('error')) return;
    params.delete('error');
    const q = params.toString();
    window.history.replaceState(null, '', window.location.pathname + (q ? '?' + q : '') + window.location.hash);
    setGoogleFailed(true);
  }, []);
  // someone may still be signed in from before, so wait for the session check
  useEffect(() => {
    if (!googleFailed || loading) return;
    setGoogleFailed(false);
    if (user) return;
    setModalError('Google sign-in was not completed. Please try again.');
    setModalOpen(true);
  }, [googleFailed, loading, user]);

  function signIn(opts) {
    setModalError(null);
    setModalMode(opts && opts.mode === 'signup' ? 'signup' : 'signin');
    setCheckoutIntent(null);
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setCheckoutIntent(null);
  }

  // OAuth: a full-page POST so the browser follows the provider redirect chain
  // and the session cookie lands on this (frontend) origin via the /api proxy.
  async function oauthSignIn(provider) {
    setModalError(null);
    let csrf;
    try { csrf = await getCsrfToken(); } catch { /* report the failed request below */ }
    if (!csrf) {
      setModalError('Could not start sign-in. Please try again.');
      return;
    }
    if (provider !== 'local') storeIntent(checkoutIntent);
    const form = document.createElement('form');
    form.method = 'POST';
    form.action = `/api/auth/signin/${provider}`;
    const field = (name, value) => {
      const i = document.createElement('input');
      i.type = 'hidden'; i.name = name; i.value = value;
      form.appendChild(i);
    };
    field('csrfToken', csrf);
    field('callbackUrl', window.location.origin);
    document.body.appendChild(form);
    if (provider !== 'local') window.dispatchEvent(new Event('pokerlab:redirect'));
    form.submit();
  }

  // true once the account exists, even if signing in to it failed
  async function submitCredentials({ username, password, name, mode }) {
    let created = false, taken = false;
    storeIntent(null); // left by a google trip that was given up
    setModalBusy(true);
    setModalError(null);
    try {
      if (mode === 'signup') {
        const r = await fetch('/api/auth/signup', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password, name }),
        });
        if (!r.ok) {
          const e = await r.json().catch(() => ({}));
          // This form may have created the account a moment ago and lost the answer. Signing in tells.
          taken = e.error === 'Username is already taken';
          if (!taken) throw new Error(e.error || `Sign up failed (${r.status})`);
        }
        created = !taken;
      }
      const csrf = await getCsrfToken();
      const body = new URLSearchParams({
        csrfToken: csrf,
        username,
        password,
        callbackUrl: window.location.origin,
        redirect: 'false',
      });
      // With X-Auth-Return-Redirect NextAuth answers { url } instead of a 302.
      // The url has an error parameter when the sign-in failed.
      // redirect: 'manual' — a 302 can point at another origin, and letting
      // fetch follow it there throws "Failed to fetch".
      const resp = await fetch('/api/auth/callback/credentials', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Auth-Return-Redirect': '1' },
        body,
        redirect: 'manual',
      });
      if (resp.status === 429) {
        throw new Error('Too many sign-in attempts. Try again in a few minutes.');
      }
      const { url } = await resp.json().catch(() => ({}));
      const failure = url && new URL(url, window.location.origin).searchParams.get('error');
      if (failure === 'CredentialsSignin') throw new Error('Invalid username or password');
      if (failure || resp.status >= 400 || await refresh(true) === null) {
        throw new Error('Could not sign you in right now. Please try again.');
      }
      tabs.current?.postMessage('changed');
      setModalOpen(false);
      if (checkoutIntent) {
        setCheckoutIntent(null);
        resumeCheckout(checkoutIntent);
      }
    } catch (e) {
      // fetch and JSON errors only carry the browser's own wording
      // (by name: Safari's JSON error is a DOMException, not a SyntaxError)
      const offline = ['TypeError', 'SyntaxError'].includes(e.name);
      const message = offline ? 'Could not reach the server. Please try again.' : e.message || 'Something went wrong';
      setModalError(taken ? 'Username is already taken' : (created ? 'Your account was created. ' : '') + message);
    } finally {
      setModalBusy(false);
    }
    return created;
  }

  async function signOut() {
    setCheckoutError(null);
    setSignOutFailed(false);
    try {
      const csrf = await getCsrfToken();
      const body = new URLSearchParams({
        csrfToken: csrf,
        callbackUrl: window.location.origin,
      });
      // redirect: 'manual' for the same reason as sign-in. The session cookie
      // is cleared on this response regardless.
      await fetch('/api/auth/signout', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        redirect: 'manual',
      });
    } catch { /* the session check below decides */ }
    tabs.current?.postMessage('changed'); // the other tabs ask the server themselves
    // Only the server can delete the cookie, so stay signed in here until it has.
    if (await refresh() !== null) setSignOutFailed(true);
  }

  return (
    <AuthContext.Provider value={{ user, loading, wasSignedIn, modalOpen, signIn, signOut, refresh, plan, refreshPlan, startCheckout, openPortal, openPlans, plansNonce }}>
      {children}
      {ended && !modalOpen && <div className="import-report" role="alert">
        <span>Your session ended. Unsaved work stays on this page.</span>
        <button className="link-btn" onClick={signIn}>Sign in again</button>
      </div>}
      {user && checkoutError && <div className="import-report" role="alert">
        <span>Could not open checkout. {checkoutError}</span>
        <button className="link-btn" onClick={() => { setCheckoutError(null); openPlans(); }}>View pricing</button>
        <button className="modal-x" aria-label="Dismiss" onClick={() => setCheckoutError(null)}>×</button>
      </div>}
      {user && signOutFailed && <div className="import-report" role="alert">
        <span>Could not sign out. You may still be signed in on this device.</span>
        <button className="link-btn" onClick={signOut}>Try again</button>
        <button className="modal-x" aria-label="Dismiss" onClick={() => setSignOutFailed(false)}>×</button>
      </div>}
      <AuthModal
        open={modalOpen}
        busy={modalBusy}
        error={modalError}
        onError={setModalError}
        oauth={oauth}
        initialMode={modalMode}
        intent={checkoutIntent}
        ended={ended}
        onOauth={oauthSignIn}
        onClose={closeModal}
        onSubmit={submitCredentials}
      />
    </AuthContext.Provider>
  );
}

function GoogleIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true">
      <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z" />
      <path fill="#FBBC05" d="M3.97 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33z" />
      <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z" />
    </svg>
  );
}

function AuthModal({ open, busy, error, onError, oauth = [], initialMode = 'signin', intent = null, ended, onOauth, onClose, onSubmit }) {
  const [mode, setMode] = useState(initialMode);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [recovery, setRecovery] = useState('');
  const [resetBusy, setResetBusy] = useState(false);
  const [changed, setChanged] = useState(false);
  function changeMode(next) {
    onError(null);
    setChanged(false);
    if (mode === 'reset' || next === 'reset') {
      setPassword('');
      setRecovery('');
    }
    setMode(next);
  }
  async function resetPassword(e) {
    e.preventDefault();
    setResetBusy(true);
    onError(null);
    try {
      await recoveryRequest({ action: 'reset', username, code: recovery, password },
        'We could not confirm the change. Your new password may already work, so try signing in with it first.');
      changeMode('signin');
      setChanged(true);
    } catch (err) { onError(err.message); }
    finally { setResetBusy(false); }
  }
  const close = () => { if (!busy && !resetBusy) onClose(); };
  const form = useRef(null);
  useEffect(() => { if (open) form.current.querySelector('input').focus(); }, [open, mode]);

  useEffect(() => {
    if (open) {
      setMode(initialMode); setChanged(false); setRecovery('');
      setUsername('');
      setPassword('');
      setName('');
    }
  }, [open, initialMode]);

  if (!open) return null;
  if (mode === 'reset') return <div className="picker-overlay">
    <PickerDialog className="share-modal" label="Reset password" onClose={close}>
      <div className="share-head"><div><div className="auth-title">Reset password</div>
        <div className="auth-sub">Enter the one-time code you generated in Account settings. For a Google account, sign in through Google.</div></div>
        <button className="modal-x" disabled={resetBusy} onClick={onClose} aria-label="Close">×</button></div>
      <form ref={form} className="share-body" onSubmit={resetPassword}>
        <input className="share-link" required placeholder="Username" aria-label="Username" autoComplete="username" value={username} onChange={e => setUsername(e.target.value)}/>
        <input className="share-link" required placeholder="Recovery code" aria-label="Recovery code" autoComplete="one-time-code" value={recovery} onChange={e => setRecovery(e.target.value)}/>
        <input className="share-link" type="password" required minLength={8} autoComplete="new-password" placeholder="New password (8+ characters)" aria-label="New password" value={password} onChange={e => setPassword(e.target.value)}/>
        {error && <p role="alert">{error}</p>}
        <button className="btn btn-primary" disabled={resetBusy}>Reset password</button>
        <button className="btn btn-ghost" type="button" disabled={resetBusy} onClick={() => changeMode('signin')}>Back to sign in</button>
      </form>
    </PickerDialog>
  </div>;

  return (
    <Backdrop onClose={close}>
      <PickerDialog className="share-modal" label={mode === 'signup' ? 'Create account' : 'Sign in'} onClose={close}>
        <div className="share-head">
          <div>
            <div className="auth-title">
              {mode === 'signup' ? 'Create account' : intent ? 'Sign in to continue' : 'Sign in'}
            </div>
            <div className="auth-sub">
              {intent
                ? 'Pro is tied to your account. Sign in and we’ll take you straight to checkout.'
                : mode === 'signup'
                  ? 'Save and revisit hands across devices.'
                  : 'Welcome back.'}
            </div>
          </div>
          <button className="modal-x" onClick={onClose} disabled={busy} aria-label="Close">×</button>
        </div>
        <form
          ref={form}
          className="share-body"
          onSubmit={async (e) => {
            e.preventDefault();
            setChanged(false);
            const created = await onSubmit({ username: username.trim().toLowerCase(), password, name: name.trim(), mode });
            if (created) setMode('signin'); // another press must not sign up again
          }}
          style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
        >
          {changed && <div role="status">Password changed. Sign in with your new password.</div>}
          {import.meta.env.DEV && oauth.includes('local') && <button type="button" className="btn btn-primary" onClick={() => onOauth('local')}>Continue as Local Pro</button>}
          {oauth.includes('google') && (
            <>
              {/* leaving the page for Google would discard an unsaved import */}
              {ended ? <a className="btn auth-oauth-btn" href="/" target="_blank" rel="noreferrer"><GoogleIcon /> Use Google in a new tab</a> :
              <button type="button" className="btn auth-oauth-btn" onClick={() => onOauth('google')} disabled={busy}>
                <GoogleIcon />
                Continue with Google
              </button>}
              <div className="auth-divider"><span>or</span></div>
            </>
          )}
          {mode === 'signup' && (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Display name</span>
              <input
                className="share-link"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="(optional)"
                autoComplete="name"
              />
            </label>
          )}
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 11, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Username</span>
            <input
              className="share-link"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
              autoComplete="username"
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 11, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Password</span>
            <input
              className="share-link"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={mode === 'signup' ? 8 : undefined}
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
            />
          </label>
          {mode === 'signin' && <button className="link-btn forgot" type="button" disabled={busy} onClick={() => changeMode('reset')}>Forgot password?</button>}
          {mode === 'signup' && <div className="auth-sub">Use at least 8 characters. After signing in, create a recovery code in Account settings.</div>}
          {error && (
            <div role="alert" style={{ color: 'var(--red, #d8463e)', fontSize: 12, padding: '4px 0' }}>{error}</div>
          )}
          <button type="submit" className="btn btn-primary" disabled={busy} style={{ marginTop: 4 }}>
            {busy ? '…' : mode === 'signup' ? 'Create account' : 'Sign in'}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => changeMode(mode === 'signup' ? 'signin' : 'signup')}
            disabled={busy}
            style={{ fontSize: 12 }}
          >
            {mode === 'signup' ? 'Have an account? Sign in' : 'Need an account? Create one'}
          </button>
          <div className="auth-policy"><a href="/privacy" target="_blank" rel="noreferrer">Privacy</a> · <a href="/terms" target="_blank" rel="noreferrer">Terms of use</a></div>
        </form>
      </PickerDialog>
    </Backdrop>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
