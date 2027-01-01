import React, { useRef, useState } from 'react';
import { Download, KeyRound, Settings, ChevronDown } from 'lucide-react';
import { fetchBatch } from './api.js';
import { RouteLink } from './Site.jsx';
import { DataPrivacy } from './DataPrivacy.jsx';

// `lost` is the message when no readable answer came back. The change may have been made.
export async function recoveryRequest(fields, lost) {
  let res, data;
  try {
    res = await fetchBatch('/api/recovery', {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(fields),
    });
    data = await res.json();
  } catch { throw new Error(lost); }
  if (!res.ok) throw new Error(data.error || 'Please check your details and try again.');
  return data;
}

const NOT_SHOWN = 'Your new code could not be shown, and any earlier code may no longer work. Please generate another one.';

function RecoveryKey() {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dismissed = useRef(false);
  function onToggle(e) {
    if (e.currentTarget.open) return;
    // Closing and reopening the panel must not reveal an in-flight response.
    dismissed.current = true;
    e.currentTarget.querySelector('form')?.reset();
    setKey('');
    setError('');
  }
  async function issue(e) {
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget;
    const password = form.elements.password.value;
    form.reset();
    dismissed.current = false;
    setBusy(true);
    setError('');
    try {
      const { code } = await recoveryRequest({ action: 'issue', password }, NOT_SHOWN);
      if (dismissed.current) setError(NOT_SHOWN);
      else setKey(code);
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  return <details className="account-recovery" onToggle={onToggle}>
    <summary><KeyRound size={19}/> Password recovery <ChevronDown size={17}/></summary>
    {key ? <>
      <p>Store this one-time code in your password manager. It won’t be shown again.</p>
      <code>{key}</code>
      <button className="btn" onClick={() => setKey('')}>I saved my code</button></> :
      <form onSubmit={issue}>
        <p>Create a one-time recovery code in case you forget your password. It lasts one year and replaces your previous code.</p>
        <input className="share-link" type="password" aria-label="Current password" name="password" required autoComplete="current-password" placeholder="Current password"/>
        <button className="btn" disabled={busy}>Generate recovery code</button>
      </form>}
    {error && <p role="alert">{error}</p>}
  </details>;
}

export function ExportHands({ onBusyChange } = {}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const active = useRef();
  React.useEffect(() => () => active.current?.abort(), []);
  async function download() {
    active.current = new AbortController();
    const { signal } = active.current;
    const options = { credentials: 'include', cache: 'no-store', retryLimit: 2, signal };
    setBusy(true);
    onBusyChange?.(true);
    setError(false);
    try {
      const exportRows = [], reports = [], seen = new Set();
      let history = false;
      let cursor = null;
      do {
        const params = [history && 'limit=500', cursor && 'cursor=' + encodeURIComponent(cursor)].filter(Boolean).join('&');
        const res = await fetchBatch('/api/export' + (params ? '?' + params : ''), options);
        if (!res.ok) throw new Error();
        const data = await res.json();
        history ||= !!data.sessionHistory;
        exportRows.push(...data.hands);
        cursor = data.nextCursor;
        if (cursor && seen.has(cursor)) throw new Error();
        seen.add(cursor);
      } while (cursor);
      if (history) {
        seen.clear();
        do {
          const res = await fetchBatch('/api/export?reports=1' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), options);
          if (!res.ok) throw new Error();
          const page = await res.json();
          reports.push(...page.items);
          cursor = page.nextCursor;
          if (cursor && seen.has(cursor)) throw new Error();
          seen.add(cursor);
        } while (cursor);
      }
      signal.throwIfAborted();
      const url = URL.createObjectURL(new Blob([JSON.stringify({ hands: exportRows, ...(history && { reports }) })], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'pokerlab-hands.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch { setError(true); }
    finally { setBusy(false); onBusyChange?.(false); }
  }
  return <div><button className="btn" onClick={download} disabled={busy}><Download size={15}/>{busy ? 'Preparing export…' : 'Export hands'}</button>
    {error && <p role="alert">Export failed. Please try again.</p>}
  </div>;
}

// no interval means nothing renews: cancelled, or given without a subscription
export const proEnd = plan => !plan.interval && plan.expiresAt &&
  new Date(plan.expiresAt).toLocaleDateString('en-US', { dateStyle: 'medium' });

export function Account({ user, plan, navigate, manage, signOut, toggle, theme, saving, onReset }) {
  const [exporting, setExporting] = useState(false);
  const pro = plan.plan === 'pro';
  return <main className="reading account">
    <h1>Account settings</h1>
    <p>{[...new Set([user.name, user.email])].filter(Boolean).join(' · ')}</p>
    <div className="account-row"><div><h2>{user.isFixture ? 'Local Pro account' : pro ? 'PokerLab Pro' : 'Free plan'}</h2>
      <p>{user.isFixture ? 'Sample data on this machine. Billing is disabled.' : pro ? { month: 'Monthly subscription', year: 'Annual subscription' }[plan.interval] ||
        (proEnd(plan) ? 'Pro until ' + proEnd(plan) + '. It won’t renew.' : 'Pro without a subscription') : 'See what’s included in each plan.'}</p>
    </div>
    {!user.isFixture && (pro && plan.hasCustomer ? <button className="btn" onClick={manage}><Settings size={16}/>Manage subscription</button> :
      <RouteLink className="btn" to="plans" navigate={navigate}>Compare plans</RouteLink>)}</div>
    {!user.isFixture && !pro && plan.hasCustomer && <div className="account-row"><div><h2>Billing</h2><p>Invoices, payment details and cancellation are on Stripe.</p></div>
      <button className="btn" onClick={manage}><Settings size={16}/>Manage subscription</button></div>}
    <div className="account-row"><div><h2>Hand history</h2><p>{plan.saved?.toLocaleString()} of {plan.saveCap?.toLocaleString()} hands saved. Download a JSON copy including session statistics, names and known cards.</p></div><ExportHands onBusyChange={setExporting}/></div>
    <div className="account-row"><div><h2>Appearance</h2><p>Using the {theme} theme on this device.</p></div><button className="btn" onClick={toggle}>Use {theme === 'dark' ? 'light' : 'dark'} theme</button></div>
    {!user.isFixture && user.email && !user.email.includes('@') && <RecoveryKey/>}
    {user.id && <DataPrivacy key={user.id} saving={saving || exporting} onReset={onReset}/>}
    <button className="btn btn-danger" onClick={signOut}>Sign out</button>
  </main>;
}
