import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, Calculator, ChartNoAxesCombined, CirclePlay, FileUp, Menu, X, BookOpen, PanelsTopLeft } from 'lucide-react';
import { EmptyCardSlot, PlayingCard } from './Cards.jsx';
import { SeatEquity, SeatHolding } from './Seat.jsx';
import { sampleHand, sampleEquity } from './sampleHand.js';
import { coachingViews, pathFor } from './navigation.js';
import { ErrorBoundary } from './ErrorBoundary.jsx';

const Playground = lazy(() => import('./Playground.jsx'));

export function Brand({ onClick, label = "PokerLab" }) {
  return <button className="wordmark" onClick={onClick} aria-label={label}>
    <svg width="30" height="32" viewBox="4 3 32 34" aria-hidden="true">
      <path fill="currentColor" d="M20 4C15 11 5 14 5 23a8 8 0 0 0 13.4 5.9Q18 33 14 35h12q-4-2-4.4-6.1A8 8 0 0 0 35 23C35 14 25 11 20 4Z"/>
      <path fill="none" stroke="var(--bg)" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" d="m12 24 5-5 4 3 6-7"/>
    </svg>
    <span>PokerLab</span>
  </button>;
}

export function RouteLink({ to, navigate, children, ...rest }) {
  return <a href={pathFor(to)} {...rest} onClick={e => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    navigate(to);
  }}>{children}</a>;
}

const tabs = { calc: 'Calculator', replayer: 'Replayer', solver: 'Solver', training: 'Training', stats: 'Analytics', library: 'Library' };
const analytics = { stats: 'Overview', review: 'Review', leaks: 'Leaks', performance: 'Performance', opponents: 'Opponents', bankroll: 'Bankroll' };
export function AnalyticsNav({ view, navigate }) {
  const nav = useRef(null);
  useEffect(() => {
    const el = nav.current;
    const link = el.querySelector('[aria-current]');
    if (link && el.scrollWidth > el.clientWidth) el.scrollLeft = link.offsetLeft - (el.clientWidth - link.offsetWidth) / 2;
  }, [view]);
  return <nav className="analytics-nav" ref={nav} aria-label="Analytics sections">
    {Object.entries(analytics).map(([key, label]) => <RouteLink key={key} to={key} navigate={navigate}
      aria-current={view === key ? 'page' : undefined}>{label}</RouteLink>)}
  </nav>;
}

export function SiteHeader({ view, navigate, themeToggle, userMenu, user, isPro, onImport, onBack }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    // the menu comes before its button in the page, so the next Tab would miss it
    ref.current.querySelector('.nav-list button').focus();
    const outside = e => {
      if (e.key !== 'Escape' && ref.current?.contains(e.target)) return;
      setOpen(false);
      if (e.key === 'Escape') ref.current?.querySelector('.nav-hamburger').focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', outside);
    };
  }, [open]);
  const go = to => { setOpen(false); navigate(to); };
  return <header className="site-header" ref={ref}>
    <div className="nav-inner">
      <div className="nav-start">
        {onBack && <button className={'nav-back ' + (view === 'replayer' ? 'replayer-back' : 'sv-back')} onClick={onBack} aria-label="Back"><ArrowLeft size={17}/></button>}
        <Brand onClick={() => go('home')} />
      </div>
      <nav className={'nav-list' + (open ? ' open' : '')} aria-label="Primary">
        {Object.entries(tabs).map(([key,label]) => <button key={key} onClick={() => go(key)}
          aria-current={view === key || (key === 'stats' && (view === 'review' || coachingViews.includes(view))) ? 'page' : undefined}>{label}</button>)}
        <button onClick={() => go('plans')} className={isPro ? '' : 'btn-pro'} aria-current={view === 'plans' ? 'page' : undefined}>Pricing</button>
        {!isPro && <button className="mobile-extra" onClick={() => go('demo')}>Try Pro</button>}
        <button className="mobile-extra" onClick={() => go('help')}>Help center</button>
      </nav>
      <div className="nav-end">
        {user && onImport && <button className="nav-import" onClick={onImport} aria-label="Import hands"><FileUp size={16}/> Import</button>}
        {themeToggle}
        {userMenu}
        <button className="nav-hamburger" aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <X size={21}/> : <Menu size={21}/>}
        </button>
      </div>
    </div>
  </header>;
}

export function DemoPanel({ tab = 'exploit' }) {
  return <ErrorBoundary text="The sample hands didn’t load.">
    <Suspense fallback={<div className="demo-loader" role="status">Loading sample hands…</div>}>
      <Playground initialTab={tab}/>
    </Suspense>
  </ErrorBoundary>;
}

// Keep the illustration free of controls. The calculator uses the same
// card faces and seat contents with full-size editing controls.
const tableSeats = [
  [50, 16], [71.5, 20], [91, 38], [83, 70], [61, 84],
  [39, 84], [17, 70], [9, 38], [28.5, 20],
];

function EquityPreview() {
  return <div className="sample-table" role="img"
    aria-label="Pocket aces have 66.2% equity against king-queen of clubs on an ace of clubs, jack of clubs and four of diamonds flop.">
    <div className="sample-felt"/>
    {tableSeats.map(([x, y], i) => (
      <div key={i} className="sample-seat" style={{ left: x + '%', top: y + '%' }}>
        <div className="sample-label"><span className="seat-num">0{i + 1}</span><span>Player {i + 1}</span></div>
        <SeatHolding player={sampleHand.players[i]} size="preview"/>
        {sampleEquity[i] != null && <SeatEquity equity={sampleEquity[i]}/>}
      </div>
    ))}
    <div className="sample-board">
      {sampleHand.board.map(card => <PlayingCard key={card.v} card={card} size="preview"/>)}
      <EmptyCardSlot size="preview"/><EmptyCardSlot size="preview"/>
      <span>Flop</span>
    </div>
  </div>;
}

export function Home({ navigate, onSample }) {
  return <main className="home-page">
    <section className="hero">
      <div className="site-width hero-inner">
        <div className="hero-copy">
          <h1>Poker analysis,<br/><em>hand by hand.</em></h1>
          <p>Calculate equity, replay your sessions, and study river decisions against the players you face.</p>
          <div className="action-row">
            <RouteLink to="calc" navigate={navigate} className="action primary">Open calculator <ArrowRight size={18}/></RouteLink>
            {onSample
              ? <button className="action" onClick={onSample}>Try sample hand</button>
              : <a className="action" href="#demo">Explore Pro</a>}
          </div>
        </div>
        <EquityPreview/>
      </div>
    </section>
    <section className="site-width product-demo" id="demo" aria-labelledby="sample-title">
      <div className="demo-title"><h2 id="sample-title">Explore PokerLab <em>Pro</em></h2></div>
      <DemoPanel />
      <div className="demo-after"><RouteLink to="plans" navigate={navigate}>See plans & pricing <ArrowRight size={16}/></RouteLink></div>
    </section>
    <section className="site-width workflow">
      <div><h2>Review your own hands</h2>
        <p>Import PokerNow, PokerStars, or GGPoker hand histories with a free account. You can also build any spot from scratch without signing in.</p>
        <RouteLink to="help" navigate={navigate}><BookOpen size={17}/> Read the import guide</RouteLink>
      </div>
      <div className="workflow-links">{[
        [Calculator, 'calc', 'Equity calculator', 'Compare hands and ranges for up to nine players.'],
        [CirclePlay, 'replayer', 'Hand replayer', 'Follow the action one street at a time.'],
        [ChartNoAxesCombined, 'solver', 'GTO river solver', 'Test different bet sizes in a heads-up pot.'],
      ].map(([Icon, key, title, text]) => <RouteLink key={key} to={key} navigate={navigate}>
        <Icon className="tool-icon" size={23}/><span><strong>{title}</strong>{text}</span><ArrowUpRight size={18}/>
      </RouteLink>)}</div>
    </section>
  </main>;
}

export function DemoPage({ navigate }) {
  return <main className="site-width demo-page">
    <div className="demo-title"><h1>Explore PokerLab <em>Pro</em></h1><RouteLink to="plans" navigate={navigate}>View pricing <ArrowRight size={16}/></RouteLink></div>
    <p>Try the tools with sample hands. Changes here stay separate from your account.</p>
    <DemoPanel/>
  </main>;
}

export function Footer({ navigate }) {
  const links = {
    Product: [['calc','Calculator'],['replayer','Hand replayer'],['solver','River solver'],['training','Training'],['demo','Try Pro'],['plans','Pricing']],
    Resources: [['help','Help center'],['updates','What’s new'],['contact','Contact']],
    PokerLab: [['about','About'],['privacy','Privacy'],['terms','Terms of use']],
  };
  return <footer className="site-footer">
    <div className="site-width footer-grid">
      <div><Brand label="PokerLab home" onClick={() => navigate('home')}/><p>Texas Hold’em analysis <br/>for off-table study.</p></div>
      {Object.entries(links).map(([title, group]) => <div key={title}><strong>{title}</strong>
        {group.map(([to,label]) => <RouteLink key={to} to={to} navigate={navigate}>{label}</RouteLink>)}
      </div>)}
    </div>
    <div className="site-width copyright">© {new Date().getFullYear()} PokerLab</div>
  </footer>;
}

export function AccessPage({ view, signIn, navigate }) {
  const library = view === 'library';
  const account = view === 'account';
  return <main className="access-page">
    <PanelsTopLeft size={34}/>
    <h1>{library ? 'Hand library' : account ? 'Account settings' : view === 'training' ? 'Training' : view === 'review' ? 'Session review' :
      coachingViews.includes(view) ? analytics[view] : 'Session analytics'}</h1>
    <p>{library ? 'Save hands, revisit replays, and manage your share links across devices.' :
      view === 'training' ? 'Practice decisions from your own sessions or start with 20 free exercises a day. Sign in to keep your results.' :
      account ? 'Sign in to manage your plan and account.' : 'Import a session to review key decisions and replay hands. Pro also tracks results by position and session.'}</p>
    <div className="action-row"><button className="action primary" onClick={signIn}>Sign in to continue</button>
      <RouteLink className="action" to="demo" navigate={navigate}>Try Pro</RouteLink>
    </div>
  </main>;
}
