import { useCallback, useEffect, useState } from 'react';

const pages = {
  home: ['/', 'PokerLab — Poker analysis, hand by hand'],
  calc: ['/calculator', 'Equity calculator'],
  solver: ['/solver', 'GTO river solver'],
  replayer: ['/replayer', 'Hand replayer'],
  training: ['/training', 'Training'],
  stats: ['/analytics', 'Session analytics'],
  review: ['/analytics/review', 'Session review'],
  leaks: ['/analytics/leaks', 'Leak detection'],
  performance: ['/analytics/performance', 'Performance'],
  opponents: ['/analytics/opponents', 'Opponent profiles'],
  bankroll: ['/analytics/bankroll', 'Bankroll'],
  library: ['/library', 'Hand library'],
  plans: ['/pricing', 'Plans & pricing'],
  demo: ['/demo', 'Sample hands'],
  help: ['/help', 'Help center'],
  contact: ['/contact', 'Contact'],
  about: ['/about', 'About PokerLab'],
  privacy: ['/privacy', 'Privacy'],
  terms: ['/terms', 'Terms of use'],
  updates: ['/updates', 'What’s new'],
  account: ['/account', 'Account settings'],
};

export const pathFor = view => pages[view]?.[0] || '/';
export const coachingViews = ['leaks', 'performance', 'opponents', 'bankroll'];

function currentPage() {
  const { pathname = '/', hash = '', search = '' } = window.location;
  if (hash.startsWith('#r=')) return 'replayer';
  if (hash.startsWith('#s=') || pathname.startsWith('/s/')) return 'calc';
  if (new URLSearchParams(search).has('billing')) return 'plans';
  const path = pathname.replace(/\/+$/, '') || '/';
  return Object.keys(pages).find(k => pathFor(k) === path) || 'missing';
}

export function useNavigation() {
  const [view, update] = useState(currentPage);
  const navigate = useCallback((next, { replace = false } = {}) => {
    const path = pathFor(next);
    if (window.location.pathname !== path) {
      window.history[replace ? 'replaceState' : 'pushState'](null, '', path);
    }
    update(next);
  }, []);
  useEffect(() => {
    const pop = () => update(currentPage());
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);
  useEffect(() => {
    const title = pages[view]?.[1] || 'Page not found';
    document.title = view === 'home' ? title : title + ' · PokerLab';
    document.documentElement.scrollTop = 0;
  }, [view]);
  return [view, navigate];
}

// Keep only this tab's unsaved input during OAuth and Stripe redirects.
// No hand data or account identifiers go in callback URLs.
const key = 'pokerlab_redirect_v1';
export function keepWorkspace(draft) {
  try { sessionStorage.setItem(key, JSON.stringify({ ...draft, at: Date.now() })); } catch { /* storage blocked */ }
}
export function pendingWorkspace() {
  try {
    const draft = JSON.parse(sessionStorage.getItem(key));
    if (draft && Date.now() - draft.at < 3600000 && Object.hasOwn(pages, draft.view)) return draft;
  } catch { /* no draft */ }
  return null;
}
export function clearWorkspace() {
  try { sessionStorage.removeItem(key); } catch { /* storage blocked */ }
}

// A practice set continues after this tab reloads. Unsaved hands stay in memory only.
const practiceKey = 'pokerlab_practice_v1';
export function keepPractice(account, { run, starting } = {}) {
  const set = run || starting;
  try {
    if (!set || set.entries.some(entry => entry.local)) sessionStorage.removeItem(practiceKey);
    else sessionStorage.setItem(practiceKey, JSON.stringify({ account, run, starting }));
  } catch { /* storage blocked or full */ }
}
export function keptPractice(account) {
  try {
    const { run, ...kept } = JSON.parse(sessionStorage.getItem(practiceKey));
    return kept.account !== account ? null : run ? { page: 'play', run: { ...run, restored: true } } : { starting: kept.starting };
  } catch { return null; }
}
