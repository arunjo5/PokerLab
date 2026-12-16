import React, { useRef, useState } from 'react';
import { Download, KeyRound, Settings, ChevronDown } from 'lucide-react';
import { RouteLink } from './Site.jsx';

export async function recoveryRequest(fields) {
  const res = await fetch('/api/recovery', {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Please check your details and try again.');
  return data;
}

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
      const { code } = await recoveryRequest({ action: 'issue', password });
      if (!dismissed.current) setKey(code);
    } catch (e) { if (!dismissed.current) setError(e.message); }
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

export function ExportHands() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function download() {
    setBusy(true);
    setError(false);
    try {
      const exportRows = [];
      let cursor = null;
      do {
        const res = await fetch('/api/export' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''), { credentials: 'include', cache: 'no-store' });
        if (!res.ok) throw new Error();
        const data = await res.json();
        exportRows.push(...data.hands);
        cursor = data.nextCursor;
      } while (cursor);
      const url = URL.createObjectURL(new Blob([JSON.stringify({ hands: exportRows })], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'pokerlab-hands.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch { setError(true); }
    finally { setBusy(false); }
  }
  return <div><button className="btn" onClick={download} disabled={busy}><Download size={15}/>{busy ? 'Preparing export…' : 'Export hands'}</button>
    {error && <p role="alert">Export failed. Please try again.</p>}
  </div>;
}

export function Account({ user, plan, navigate, manage, signOut, toggle, theme }) {
  const pro = plan.plan === 'pro';
  return <main className="reading account">
    <h1>Account settings</h1>
    <p>{user.name} · {user.email}</p>
    <div className="account-row"><div><h2>{user.isFixture ? 'Local Pro account' : pro ? 'PokerLab Pro' : 'Free plan'}</h2>
      <p>{user.isFixture ? 'Sample data on this machine. Billing is disabled.' : pro ? (plan.interval === 'year' ? 'Annual subscription' : 'Monthly subscription') : 'See what’s included in each plan.'}</p>
    </div>
    {!user.isFixture && (pro && plan.hasCustomer ? <button className="btn" onClick={manage}><Settings size={16}/>Manage subscription</button> :
      <RouteLink className="btn" to="plans" navigate={navigate}>Compare plans</RouteLink>)}</div>
    <div className="account-row"><div><h2>Hand history</h2><p>{plan.saved?.toLocaleString()} of {plan.saveCap?.toLocaleString()} hands saved. Download a JSON copy including names and known cards.</p></div><ExportHands/></div>
    <div className="account-row"><div><h2>Appearance</h2><p>Using the {theme} theme on this device.</p></div><button className="btn" onClick={toggle}>Use {theme === 'dark' ? 'light' : 'dark'} theme</button></div>
    {!user.isFixture && user.email && !user.email.includes('@') && <RecoveryKey/>}
    <button className="btn btn-danger" onClick={signOut}>Sign out</button>
  </main>;
}
