import React, { useState } from 'react';
import { ArrowRight, Check, ChevronDown, CirclePlay, Layers, Spade } from 'lucide-react';
import { proEnd } from './Account.jsx';
import { DEFAULT_LIMITS } from './AuthContext.jsx';
import { RouteLink, SiteHeader } from './Site.jsx';
import { Info } from './Info.jsx';

const fmt = n => n.toLocaleString('en-US');
const caps = l => fmt(l.saveCap) + ' saved hands';
export const freeFeatures = (limits = DEFAULT_LIMITS) => [
  'Equity calculator', 'Pot odds & MDF', 'Hand replayer & imports', 'GTO river solver', caps(limits.free),
];
export const proFeatures = (limits = DEFAULT_LIMITS) => [
  'Everything in Free', 'Exploit solver', 'Session analytics', caps(limits.pro), 'Permanent short links',
];
export const PRO_FEATURES = proFeatures();

export function FeatureList({ items }) {
  return <ul className="plan-feats">{items.map(text => (
    <li key={text}><Check size={16} aria-hidden="true"/><span>{text}</span>
      {text === 'Exploit solver' && <Info label="Exploit solver" text="Model an opponent’s river tendencies using imported hands or custom frequencies. Compare your response with GTO."/>}
    </li>
  ))}</ul>;
}

function Comparison({ limits: { free, pro } }) {
  const rows = [
    ['Equity calculator, pot odds & MDF', 'Included', 'Included'],
    ['Replayer & GTO river solver', 'Included', 'Included'],
    ['Exploit solver', '—', 'Included'],
    ['Session analytics', 'VPIP, PFR & 3-bet', 'Full'],
    ['Session screening', 'Unlimited', 'Unlimited'],
    ['Session review', 'Top 5 hands', 'All flagged hands'],
    ['Session scoring', 'Overall score', 'By street & decision'],
    ['PokerNow ledgers, results & hourly rates', 'Included', 'Included'],
    ['Calendar & drawdowns', '—', 'Included'],
    ['Leak detection', 'Top 2 findings', 'All findings'],
    ['Performance breakdowns', 'Preview', 'Full'],
    ['Opponent profiles', '3 players', 'Unlimited'],
    ['Opponent comparisons & river EV', '—', 'Included'],
    ['Training exercises', '20 per day', 'Unlimited'],
    ['Daily practice plans', 'Within daily limit', 'Unlimited'],
    ['Practice your sessions', 'Top 5 hands', 'All key hands'],
    ['Preflop trainer', 'Basic', 'Full'],
    ['Equity & pot odds training', 'Included', 'Included'],
    ['River practice', 'Preview', 'Full'],
    ['Range, sizing, texture & exploit practice', '—', 'Included'],
    ['Custom sessions & solver feedback', '—', 'Included'],
    ['Mistake bank', '25 spots', 'Unlimited'],
    ['Training history', 'Last 5 sessions', 'Full history'],
    ['Weekly reports & practice goals', '—', 'Included'],
    ['Saved hands', fmt(free.saveCap), fmt(pro.saveCap)],
    ['Saved ranges', fmt(free.ranges), fmt(pro.ranges)],
    ['Saved solves', fmt(free.solves), fmt(pro.solves)],
    ['Standard share links', 'Included', 'Included'],
    ['Permanent short links', fmt(free.shareLinks), fmt(pro.shareLinks)],
  ];
  return <details className="comparison"><summary>Compare all features <ChevronDown size={18}/></summary>
    <table><thead><tr><th>Feature</th><th>Free</th><th>Pro</th></tr></thead>
      <tbody>{rows.map(([feature, a, b]) => <tr key={feature}><th scope="row">{feature}</th><td>{a}</td><td>{b}</td></tr>)}</tbody>
    </table>
  </details>;
}

export function PlansView({ header, onExit, onNavigate, themeToggle, userMenu, user, plan, onGetPro, onCreateAccount, onManage, interval: selected, onInterval }) {
  const [local, setLocal] = useState(plan.interval || 'year');
  const interval = selected || local;
  const annual = interval === 'year';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const isPro = plan.plan === 'pro';
  const limits = plan.limits || DEFAULT_LIMITS;
  async function run(fn) {
    setBusy(true);
    setError(null);
    try {
      const res = await fn();
      if (res?.error) setError(res.error);
    } catch { setError('Could not open billing. Please try again.'); }
    finally { setBusy(false); }
  }
  const questions = [
    ['What can I try without an account?', 'Use the equity calculator, build a replay or solve a heads-up river. You can also try the Pro tools with sample hands.'],
    ['Which hand histories can I import?', 'Import PokerNow JSON or CSV logs and English PokerStars or GGPoker text histories. Sign in to save your imported hands.'],
    ['How does the exploit solver work?', 'It uses an opponent’s first river decisions to model their play. With fewer observations, estimates stay closer to GTO. You can also set your own frequencies and compare the upside with the risk if your opponent adjusts.'],
    ['What happens when I reach my hand limit?', 'You can still save complete session reports. Archive replays in Library → Sessions to free space. A new calculator hand can replace an older one. Replays and favorites stay.'],
    ['How do I cancel?', 'Open Account settings and choose Manage subscription to see your billing details and cancel through Stripe. Your account will return to Free when your paid access ends.'],
    ['Will I lose my hands if I downgrade?', 'If your history exceeds the Free limit after a downgrade, it stays available to view and export. New replays pause until you make space or upgrade. Session reports remain available.'],
  ];
  return <>
    {header || <SiteHeader view="plans" navigate={v => v === 'home' ? onExit() : onNavigate(v)} themeToggle={themeToggle} userMenu={userMenu} isPro={isPro} user={user}/>}
    <main className="plans">
      <h1>Plans & pricing</h1>
      <div className="plans-toggle" role="tablist" aria-label="Billing period">
        {['month', 'year'].map(value => <button key={value} role="tab" aria-selected={interval === value} disabled={busy}
          onClick={() => { (onInterval || setLocal)(value); setError(null); }}
          onKeyDown={e => {
            if (e.altKey || e.ctrlKey || e.metaKey) return;
            if (['ArrowLeft','ArrowRight'].includes(e.key)) {
              e.preventDefault();
              const tab = e.currentTarget.nextElementSibling || e.currentTarget.previousElementSibling;
              tab.focus(); tab.click();
            }
          }}>
          {value === 'month' ? 'Monthly' : <>Annual <span className="plans-save">Save 25%</span></>}
        </button>)}
      </div>
      <div className="plans-grid">
        <section className="plan-card" aria-label="Free plan">
          <h2><Layers size={21}/> Free</h2>
          <div className="plan-price"><span className="plan-amount">$0</span></div>
          <div className="plan-note">Free forever</div>
          <FeatureList items={freeFeatures(limits)}/>
          {!user ? <button className="action" onClick={onCreateAccount}>Create a free account</button> :
            <button className="action" disabled>{isPro ? 'Included in Pro' : 'Current plan'}</button>}
        </section>
        <section className="plan-card pro" aria-label="Pro plan">
          <h2><Spade size={22} fill="currentColor"/> Pro</h2>
          <div className="plan-price"><span className="plan-amount">{annual ? '$3' : '$4'}</span><span className="plan-unit">/ month</span></div>
          <div className="plan-note">{annual ? 'Billed $36 a year.' : 'Billed month to month.'}</div>
          <FeatureList items={proFeatures(limits)}/>
          {isPro ? <>
            <button className="action" disabled>{proEnd(plan) ? 'Pro until ' + proEnd(plan) :
              !plan.interval || plan.interval === interval ? 'Current plan' : annual ? 'You’re billed monthly' : 'You’re billed annually'}</button>
            {!user?.isFixture && <button className="manage-plan" onClick={() => run(onManage)} disabled={busy}>Manage subscription</button>}
          </> : <button className="action primary" disabled={busy} onClick={() => run(() => onGetPro(interval))}>
            {busy ? 'Opening checkout…' : <>Get Pro <ArrowRight size={17}/></>}
          </button>}
        </section>
      </div>
      {error && <div className="plans-error" role="alert">{error}</div>}
      <div className="plans-foot">{!user && <span>You’ll sign in first, then go straight to checkout.</span>} <span>Cancel anytime.</span></div>
      <Comparison limits={limits}/>
      <RouteLink className="demo-link" to="demo" navigate={onNavigate}>
        <CirclePlay size={28}/><span><strong>Try Pro with sample hands</strong>Explore session analytics and the exploit solver.</span><ArrowRight size={19}/>
      </RouteLink>
      <div className="questions">
        <h2>Frequently asked questions</h2>
        {questions.map(([title, body]) => <details key={title}><summary>{title}<ChevronDown size={18}/></summary><p>{body}</p></details>)}
      </div>
    </main>
  </>;
}
