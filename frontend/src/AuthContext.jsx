import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';

import { recoveryRequest } from './Account.jsx';

const AuthContext = createContext(null);

// mirrors PLAN_LIMITS on the backend until /api/billing/status answers
export const DEFAULT_LIMITS = {
  free: { saveCap: 500, shareLinks: 0, ranges: 10, solves: 10 },
  pro: { saveCap: 10000, shareLinks: 500, ranges: 200, solves: 200 },
};
// production assumes billing is on so the Pro button paints before the status call returns;
// the response still hides it if stripe isn't configured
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
    localStorage.setItem(PLAN_CACHE_KEY, JSON.stringify({ plan: p.plan, interval: p.interval, billingEnabled: p.billingEnabled, saveCap: p.saveCap, limits: p.limits }));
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

async function getCsrfToken() {
  const r = await fetch('/api/auth/csrf', { credentials: 'include' });
  const { csrfToken } = await r.json();
  return csrfToken;
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [wasSignedIn] = useState(readSignedIn);
  const [modalOpen, setModalOpen] = useState(false);
  const [modalBusy, setModalBusy] = useState(false);
  const [modalError, setModalError] = useState(null);
  const [oauth, setOauth] = useState([]); // configured OAuth provider ids (e.g. ['google'])
  const [modalMode, setModalMode] = useState('signin');
  const [plan, setPlan] = useState(() => readPlanCache() || EMPTY_PLAN);
  // 'month' | 'year' while the sign-in modal is a step on the way to checkout
  const [checkoutIntent, setCheckoutIntent] = useState(null);
  const [checkoutError, setCheckoutError] = useState(null);
  // bumps when something deep in the tree wants the plans page
  const [plansNonce, setPlansNonce] = useState(0);
  const openPlans = useCallback(() => setPlansNonce(n => n + 1), []);

  const refresh = useCallback(async () => {
    try {
      const r = await fetch('/api/auth/session', { credentials: 'include' });
      if (!r.ok) { setUser(null); return null; }
      const data = await r.json();
      const u = data?.user ?? null;
      setUser(u);
      writeSignedIn(!!u);
      return u;
    } catch {
      setUser(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  const refreshPlan = useCallback(async () => {
    try {
      const r = await fetch('/api/billing/status', { credentials: 'include' });
      if (!r.ok) { const p = readPlanCache() || EMPTY_PLAN; setPlan(p); return p; }
      const next = { ...EMPTY_PLAN, ...(await r.json()) };
      writePlanCache(next);
      setPlan(next);
      return next;
    } catch {
      const p = readPlanCache() || EMPTY_PLAN;
      setPlan(p);
      return p;
    }
  }, []);

  const userKey = user ? (user.id || user.email || 'user') : '';
  useEffect(() => { refreshPlan(); }, [userKey, refreshPlan]);

  const beginCheckout = useCallback(async (interval) => {
    setCheckoutError(null);
    try {
      const r = await fetch('/api/billing/checkout', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ interval }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || !data.url) return { ok: false, error: data.error || `Checkout failed (${r.status})` };
      window.dispatchEvent(new Event('pokerlab:redirect'));
      window.location.assign(data.url);
      return { ok: true };
    } catch {
      return { ok: false, error: 'Network error' };
    }
  }, []);

  // checkout needs an account: signed out, the modal opens first and checkout resumes after
  const startCheckout = useCallback(async (interval = 'year') => {
    if (!user) {
      setModalError(null);
      setModalMode('signin');
      setCheckoutIntent(interval);
      setModalOpen(true);
      return { ok: false, pending: true };
    }
    return beginCheckout(interval);
  }, [user, beginCheckout]);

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
      const r = await fetch('/api/billing/portal', { method: 'POST', credentials: 'include' });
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
  useEffect(() => {
    fetch('/api/auth/providers', { credentials: 'include' })
      .then(r => (r.ok ? r.json() : {}))
      .then(p => setOauth(Object.keys(p || {}).filter(id => id !== 'credentials')))
      .catch(() => {});
  }, []);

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
    if (provider !== 'local' && checkoutIntent) {
      try { sessionStorage.setItem(CHECKOUT_KEY, checkoutIntent); } catch { /* storage blocked */ }
    }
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

  async function submitCredentials({ username, password, name, mode }) {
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
          throw new Error(e.error || `Sign up failed (${r.status})`);
        }
      }
      const csrf = await getCsrfToken();
      const body = new URLSearchParams({
        csrfToken: csrf,
        username,
        password,
        callbackUrl: window.location.origin,
        redirect: 'false',
      });
      // redirect: 'manual' — NextAuth answers with a 302 whose Location is on
      // the backend origin; letting fetch follow it cross-origin throws
      // "Failed to fetch". We don't need the target: the session cookie is
      // already set on this response, so we just read it back via refresh().
      const resp = await fetch('/api/auth/callback/credentials', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        redirect: 'manual',
      });
      if (resp.status === 429) {
        throw new Error('Too many sign-in attempts. Try again in a few minutes.');
      }
      const u = await refresh();
      if (!u) throw new Error('Invalid username or password');
      setModalOpen(false);
      if (checkoutIntent) {
        setCheckoutIntent(null);
        resumeCheckout(checkoutIntent);
      }
    } catch (e) {
      setModalError(e.message || 'Something went wrong');
    } finally {
      setModalBusy(false);
    }
  }

  async function signOut() {
    setCheckoutError(null);
    try {
      const csrf = await getCsrfToken();
      const body = new URLSearchParams({
        csrfToken: csrf,
        callbackUrl: window.location.origin,
      });
      // redirect: 'manual' for the same reason as sign-in — NextAuth's 302
      // points at the backend origin and following it cross-origin throws.
      // The session cookie is cleared on this response regardless.
      await fetch('/api/auth/signout', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        redirect: 'manual',
      });
    } catch {
      // ignore network/redirect errors — we still clear local state below
    } finally {
      // Always drop the local user, then re-sync from the server so the UI
      // reflects the (now signed-out) session even if the cookie lingered.
      setUser(null);
      writeSignedIn(false);
      refresh();
    }
  }

  return (
    <AuthContext.Provider value={{ user, loading, wasSignedIn, modalOpen, signIn, signOut, refresh, plan, refreshPlan, startCheckout, openPortal, openPlans, plansNonce }}>
      {children}
      {user && checkoutError && <div className="import-report" role="alert">
        <span>Could not open checkout. {checkoutError}</span>
        <button className="link-btn" onClick={() => { setCheckoutError(null); openPlans(); }}>View pricing</button>
        <button className="modal-x" aria-label="Dismiss" onClick={() => setCheckoutError(null)}>×</button>
      </div>}
      <AuthModal
        open={modalOpen}
        busy={modalBusy}
        error={modalError}
        onError={setModalError}
        oauth={oauth}
        initialMode={modalMode}
        intent={checkoutIntent}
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

function AuthModal({ open, busy, error, onError, oauth = [], initialMode = 'signin', intent = null, onOauth, onClose, onSubmit }) {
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
      await recoveryRequest({ action: 'reset', username, code: recovery, password });
      changeMode('signin');
      setChanged(true);
    } catch (err) { onError(err.message); }
    finally { setResetBusy(false); }
  }
  useEffect(() => {
    if (!open || busy || resetBusy) return;
    const close = e => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [open, busy, onClose, resetBusy]);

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
    <div className="share-modal" role="dialog" aria-label="Reset password" aria-modal="true">
      <div className="share-head"><div><div className="auth-title">Reset password</div>
        <div className="auth-sub">Enter the one-time code you generated in Account settings. For a Google account, sign in through Google.</div></div>
        <button className="modal-x" disabled={resetBusy} onClick={onClose} aria-label="Close">×</button></div>
      <form className="share-body" onSubmit={resetPassword}>
        <input className="share-link" required placeholder="Username" aria-label="Username" autoComplete="username" value={username} onChange={e => setUsername(e.target.value)}/>
        <input className="share-link" required placeholder="Recovery code" aria-label="Recovery code" autoComplete="one-time-code" value={recovery} onChange={e => setRecovery(e.target.value)}/>
        <input className="share-link" type="password" required minLength={8} autoComplete="new-password" placeholder="New password (8+ characters)" aria-label="New password" value={password} onChange={e => setPassword(e.target.value)}/>
        {error && <p role="alert">{error}</p>}
        <button className="btn btn-primary" disabled={resetBusy}>Reset password</button>
        <button className="btn btn-ghost" type="button" disabled={resetBusy} onClick={() => changeMode('signin')}>Back to sign in</button>
      </form>
    </div>
  </div>;

  return (
    <div className="picker-overlay" onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="share-modal" role="dialog" aria-modal="true" aria-label={mode === 'signup' ? 'Create account' : 'Sign in'}>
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
          className="share-body"
          onSubmit={(e) => {
            e.preventDefault();
            setChanged(false);
            onSubmit({ username: username.trim().toLowerCase(), password, name: name.trim(), mode });
          }}
          style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
        >
          {changed && <div role="status">Password changed. Sign in with your new password.</div>}
          {import.meta.env.DEV && oauth.includes('local') && <button type="button" className="btn btn-primary" onClick={() => onOauth('local')}>Continue as Local Pro</button>}
          {oauth.includes('google') && (
            <>
              <button type="button" className="btn auth-oauth-btn" onClick={() => onOauth('google')} disabled={busy}>
                <GoogleIcon />
                Continue with Google
              </button>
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
                autoFocus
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
              autoFocus={mode === 'signin'}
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
      </div>
    </div>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
