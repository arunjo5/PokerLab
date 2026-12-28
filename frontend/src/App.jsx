import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { Bookmark, CircleAlert, RotateCcw, Settings, Share2 } from 'lucide-react';
import { Home, DemoPage, Footer, SiteHeader, AccessPage } from './Site.jsx';
import { Account } from './Account.jsx';
import { Information } from './Information.jsx';
import { clearWorkspace, coachingViews, keepWorkspace, pendingWorkspace, useNavigation } from './navigation.js';
import { invalidateStatsHands } from './statsHands.js';
import { clearStudyGoal } from './trainingProgress.js';
import { PlayingCard, EmptyCardSlot, SUIT_GLYPH, BoardStrip, ThemeIcon, Chevron } from './Cards.jsx';
import { CardGrid, CardPicker, PickerDialog, RangePicker } from './Pickers.jsx';
import { PlayerSeat } from './Seat.jsx';
import { sampleHand } from './sampleHand.js';
import { useAuth } from './AuthContext.jsx';
import { useLibrary } from './LibraryContext.jsx';
import { resetAccountData } from './api.js';
import { useFlash } from './hooks.js';
import { historyHero } from './handFormat.js';
import { ConfirmDialog } from './ConfirmDialog.jsx';
import { SessionsLibrary } from './SessionsLibrary.jsx';
import { HistoryDrawer } from './HistoryDrawer.jsx';
import { ShareModal } from './ShareModal.jsx';
import { UploadModal } from './UploadModal.jsx';
import { ReplayerView, readReplayFromUrl } from './Replayer.jsx';
import { decodeReplay } from './replayShare.js';
import { readShareCodeFromUrl, shortLinkUrl, createShareLink, fetchShareLink, listShareLinks, deleteShareLink, renameShareLink } from './shareLinks.js';
import { useSessionImport } from './useSessionImport.js';
import { SolverView } from './SolverView.jsx';
import { PlansView } from './PlansView.jsx';
import { UpgradePrompt } from './UpgradePrompt.jsx';
import { StatsView } from './StatsView.jsx';
import './review.css';
import {
  encodeScenario,
  decodeScenario,
  readScenarioFromUrl,
  buildShareUrl,
} from './scenario.js';

const NAMES_KEY = 'holdem_player_names_v1';
const THEME_KEY = 'holdem_theme_v1';

const safeJson = async (r) => { try { return await r.json(); } catch { return null; } };

// hands go up in batches, each body well under the server's cap
const TrainingView = React.lazy(() => import('./TrainingView.jsx'));
const ReviewView = React.lazy(() => import('./ReviewView.jsx'));
const CoachingView = React.lazy(() => import('./CoachingView.jsx'));
const BankrollView = React.lazy(() => import('./BankrollView.jsx'));
const safeFetchJson = async (url) => { try { const r = await fetch(url, { credentials: 'include' }); return r.ok ? await safeJson(r) : null; } catch { return null; } };
const HISTORY_PAGE = 60;

// 9 seats arranged around the felt with EQUAL ARC LENGTH between neighbours
// (not equal angle) — keeps them evenly spaced even on an elongated felt.
// Player 1 sits at the top.
function computeSeatPositions(rx_pct, ry_pct, STAGE_W, STAGE_H) {
  const N = 9;
  const cx_pct = 50, cy_pct = 50;
  const rxPx = (rx_pct / 100) * STAGE_W;
  const ryPx = (ry_pct / 100) * STAGE_H;

  const SAMPLES = 4000;
  const dtheta = (2 * Math.PI) / SAMPLES;
  const startAngle = -Math.PI / 2;
  const cumLen = [0];
  let total = 0;
  for (let i = 1; i <= SAMPLES; i++) {
    const theta = startAngle + i * dtheta;
    const dx = -rxPx * Math.sin(theta);
    const dy = ryPx * Math.cos(theta);
    total += Math.sqrt(dx * dx + dy * dy) * dtheta;
    cumLen.push(total);
  }
  function thetaAtArc(targetS) {
    let lo = 0, hi = SAMPLES;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cumLen[mid] < targetS) lo = mid + 1;
      else hi = mid;
    }
    return startAngle + lo * dtheta;
  }
  const positions = [];
  for (let k = 0; k < N; k++) {
    const theta = thetaAtArc((k / N) * total);
    positions.push({
      x: cx_pct + rx_pct * Math.cos(theta),
      y: cy_pct + ry_pct * Math.sin(theta),
    });
  }
  return positions;
}

// desktop landscape stage vs near-portrait stage for phones
const CALC_STAGE = { w: 1080, h: 600 };
const CALC_STAGE_COMPACT = { w: 500, h: 708 };
// board dead-center on the felt; compact plates are slimmed (see styles) so
// the full 9-seat ring fits
const COMPACT_BOARD_Y = 50;
const SEAT_POSITIONS = computeSeatPositions(44, 35, CALC_STAGE.w, CALC_STAGE.h);
const SEAT_POSITIONS_COMPACT = (() => {
  const pos = computeSeatPositions(36.5, 41.5, CALC_STAGE_COMPACT.w, CALC_STAGE_COMPACT.h);
  // the arc parks the mid-side seats just above center, on the centered board's
  // row — lift them (and the lower sides a touch) clear of it
  // Full plates need room for both equity rows when all nine seats are active.
  [1, 8].forEach((i) => { pos[i] = { ...pos[i], y: pos[i].y - 4.3 }; });
  [2, 7].forEach((i) => { pos[i] = { ...pos[i], y: pos[i].y - 8.2 }; });
  [3, 6].forEach((i) => { pos[i] = { ...pos[i], y: pos[i].y - 1.0 }; });
  return pos;
})();

export default function App() {
  const [players, setPlayers] = useState(() => Array(9).fill(null));
  const [board, setBoard] = useState([]);
  const [playerNames, setPlayerNames] = useState(() => {
    try { return JSON.parse(localStorage.getItem(NAMES_KEY) || 'null') || Array(9).fill(null); }
    catch { return Array(9).fill(null); }
  });
  const [picker, setPicker] = useState(null);
  const [boardDeal, setBoardDeal] = useState(null);
  const [theme, setTheme] = useState(() => {
    try { return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark'; } catch { return 'dark'; }
  });
  const [pot, setPot] = useState('');
  const [callAmt, setCallAmt] = useState('');
  const [oddsMode, setOddsMode] = useState('potOdds');
  const [results, setResults] = useState({ perPlayer: {}, sims: 0 });
  const [calculating, setCalculating] = useState(false);
  const calcVersion = useRef(0);
  const inFlightWorkersRef = useRef([]);
  const { user, loading: authLoading, wasSignedIn, modalOpen, signIn, signOut, plan, refreshPlan, startCheckout, openPortal, plansNonce } = useAuth();
  const [saving, setSaving] = useState(false);
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const lastSavedScenarioRef = useRef(null);
  const pendingFavorite = useRef(null);
  const [favorite, setFavorite] = useState(null);
  // Latest committable hand state, kept fresh without saving. Auto-save
  // commits this ONCE at a hand boundary (clear, new deal, load, page exit)
  // — not on every intermediate edit — so building one 5-way spot is 1 row.
  const currentSnapshotRef = useRef(null);

  // ── History / share / shared-link state ──
  const [showHistory, setShowHistory] = useState(false);
  const [history, setHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState(null);
  const [historyCursor, setHistoryCursor] = useState(null);
  const [historyLoadingMore, setHistoryLoadingMore] = useState(false);
  const historyLoadedRef = useRef(false);
  const historyInflightRef = useRef(null);
  const starredLoadedRef = useRef(false);

  const [view, setView] = useNavigation();
  const [interval, setIntervalChoice] = useState(null);
  const lastTool = useRef(null);
  const solverDraft = useRef(null);
  const replayDraft = useRef(null);
  // Reviewing a decision must leave the regular solver and hand builder intact.
  const reviewTool = useRef(null);
  const returnView = useRef('review');
  const [training, setTraining] = useState({});
  const [coaching, setCoaching] = useState({});
  const [ledgerDraft, setLedgerDraft] = useState(null);
  const savedImports = useRef(null);
  const playerCache = useRef(null);
  const practiceImport = useRef(false);
  const [reviewOrigin, setReviewOrigin] = useState(null);
  const [reviewSelection, setReviewSelection] = useState(() => {
    const session = window.history.state?.reportId;
    return session && view === 'review' ? { session, saved: true, section: 'report' } : {};
  });
  const [replayHand, setReplayHand] = useState(null);
  function loadReplay(hand) {
    setReviewOrigin(null);
    replayDraft.current = null;
    setReplayHand(hand);
  }
  const [importAfterLogin, setImportAfterLogin] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const [shareUrl, setShareUrl] = useState('');
  const [sharedToast, flashShared] = useFlash(3600, false);
  const [replaceReview, setReplaceReview] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [importToast, flashImport, setImportToast] = useFlash(3200);

  // ── Billing: plan gate, upgrade prompt, return from checkout ──
  // Only offer account billing actions when Stripe is available.
  const billingOn = plan.billingEnabled || import.meta.env.DEV;
  const isPro = plan.plan === 'pro';
  const [limitPrompt, setLimitPrompt] = useState(false);
  const [upgradeBusy, setUpgradeBusy] = useState(false);
  const limitShownRef = useRef(false);
  const [noticeToast, flashNotice, setNoticeToast] = useFlash(3600);
  const [activating, setActivating] = useState(() => {
    try { return new URLSearchParams(window.location.search).get('billing') === 'success'; } catch { return false; }
  });

  const accountId = user?.id || user?.email;
  const overCap = user && plan.saved > plan.saveCap;
  const previousOwner = useRef(null);
  const { start: startReview, close: closeReview, temporary } = useSessionImport(plan, onSaved);
  // Keep only a saved report reference in this tab's history entry. Never
  // write a temporary log, the player's name or the ledger into the URL.
  useEffect(() => {
    if (view !== 'review') return;
    const reportId = reviewSelection.saved ? reviewSelection.session :
      reviewSelection.session === temporary?.session.id ? temporary?.receipt?.session?.id : null;
    if ((window.history.state?.reportId || null) !== (reportId || null)) {
      window.history.replaceState({ ...window.history.state, reportId: reportId || null }, '');
    }
  }, [view, reviewSelection, temporary?.receipt?.session?.id, temporary?.session.id]);
  // Discard reads from an older session or a superseded history refresh.
  const historyVersion = useRef(0);
  const linksVersion = useRef(0);
  const resumed = useRef(false);
  useEffect(() => {
    if (authLoading || resumed.current) return;
    resumed.current = true;
    const draft = pendingWorkspace();
    clearWorkspace();
    if (!draft || (draft.accountId && draft.accountId !== accountId) || !['home', 'plans'].includes(view)) return;
    solverDraft.current = draft.solver;
    replayDraft.current = draft.replay;
    if (draft.scenario) {
      const sc = decodeScenario(draft.scenario);
      if (sc) {
        setPlayers(sc.players); setBoard(sc.board); setPlayerNames(sc.playerNames);
        setPot(sc.pot); setCallAmt(sc.callAmt);
        lastSavedScenarioRef.current = draft.committed ? draft.scenario : null;
      }
    }
    setIntervalChoice(draft.interval || null);
    setImportAfterLogin(Boolean(draft.importing && user));
    lastTool.current = draft.lastTool || null;
    setView(activating && draft.view === 'plans' && draft.lastTool ? draft.lastTool : draft.view, { replace: true });
  }, [authLoading, accountId, user, view, setView, activating]);

  useEffect(() => {
    const save = () => {
      const scenario = encodeScenario({ players, board, playerNames, pot, callAmt });
      keepWorkspace({
        view, accountId, interval, lastTool: lastTool.current, importing: importAfterLogin,
        solver: solverDraft.current, replay: replayDraft.current, scenario,
        committed: scenario === lastSavedScenarioRef.current ||
          !!(accountId && !overCap && currentSnapshotRef.current?.scenario === scenario),
      });
    };
    window.addEventListener('pokerlab:redirect', save);
    return () => window.removeEventListener('pokerlab:redirect', save);
  }, [view, accountId, interval, importAfterLogin, overCap, players, board, playerNames, pot, callAmt]);

  // Discard open imports as well as cached rows. A retry from an old review
  // could otherwise rebuild a profile the user just removed.
  const clearAccountState = useCallback((keepCalculator = false) => {
    clearWorkspace();
    historyVersion.current++;
    linksVersion.current++;
    setHistoryLoading(false); setHistoryLoadingMore(false); setLinksLoading(false);
    closeReview(); setImportToast(null); setNoticeToast(null);
    setSaveModalOpen(false); setLimitPrompt(false); setShareUrl('');
    solverDraft.current = replayDraft.current = null;
    reviewTool.current = null;
    setReviewOrigin(null); setReviewSelection({});
    setTraining({}); setCoaching({}); setLedgerDraft(null); practiceImport.current = false;
    savedImports.current = playerCache.current = null;
    invalidateStatsHands();
    setReplayHand(null); setHistory([]); setHistoryCursor(null); setLinks(null);
    setShowHistory(false); setReplaceReview(false); setUploadOpen(false); setShowShare(false);
    historyLoadedRef.current = starredLoadedRef.current = limitShownRef.current = false;
    historyInflightRef.current = null;
    if (!keepCalculator) {
      setFavorite(null); pendingFavorite.current = null;
      currentSnapshotRef.current = lastSavedScenarioRef.current = null;
      setPlayers(Array(9).fill(null)); setBoard([]); setPlayerNames(Array(9).fill(null));
      setPot(''); setCallAmt(''); setIntervalChoice(null);
    }
  }, [setImportToast, setNoticeToast, closeReview]);
  // Clear the previous account's workspace before painting the signed-out page.
  React.useLayoutEffect(() => {
    if (authLoading) return;
    if (previousOwner.current && previousOwner.current !== accountId) {
      clearAccountState();
      setView('home');
    }
    previousOwner.current = accountId;
  }, [accountId, authLoading, setView, clearAccountState]);

  const resetChannel = useRef(null);
  const resetting = useRef(false);
  const { clearLibrary } = useLibrary();
  const [accountRevision, setAccountRevision] = useState(0);
  const onReset = useCallback((op, remote = false) => {
    if (!accountId || previousOwner.current !== accountId) return;
    clearAccountState(op !== 'resetData');
    if (op === 'resetData') {
      clearLibrary();
      clearStudyGoal(accountId);
      refreshPlan();
    }
    if (remote) {
      setAccountRevision(n => n + 1);
      setView('account');
      flashNotice('Your poker data changed in another tab.');
    } else resetChannel.current?.postMessage(op);
  }, [accountId, clearAccountState, clearLibrary, refreshPlan, setView, flashNotice]);

  async function submitReset(body) {
    resetting.current = true;
    try {
      await resetAccountData(accountId, body);
      onReset(body.op);
    } finally { resetting.current = false; }
  }
  useEffect(() => {
    if (!accountId || !window.BroadcastChannel) return;
    const channel = new BroadcastChannel('pokerlab:data:' + accountId);
    resetChannel.current = channel;
    channel.onmessage = ({ data }) => {
      if (['resetData', 'resetIdentity', 'unlinkSelf'].includes(data)) onReset(data, true);
    };
    return () => { resetChannel.current = null; channel.close(); };
  }, [accountId, onReset]);
  useEffect(() => {
    if (importAfterLogin && !modalOpen) {
      if (user) setUploadOpen(true);
      setImportAfterLogin(false);
    }
  }, [user, importAfterLogin, modalOpen]);
  useEffect(() => {
    if (['calc', 'solver', 'replayer', 'stats', 'review', 'training', 'library', ...coachingViews].includes(view)) lastTool.current = view;
    if (reviewOrigin && view !== reviewOrigin) {
      reviewTool.current = null;
      setReviewOrigin(null);
    }
    setShowHistory(false); setBoardDeal(null); setPicker(null); setShowShare(false);
  }, [view, reviewOrigin]);
  // the save response says when a free account is full; prompt once per session
  function noteLimit(data) {
    const lim = data && data.limit;
    if (!lim || lim.plan !== 'free' || !lim.atCap || limitShownRef.current) return;
    limitShownRef.current = true;
    setLimitPrompt(true);
  }

  async function upgradeNow() {
    setUpgradeBusy(true);
    const res = await startCheckout('year');
    setUpgradeBusy(false);
    if (res && res.error) flashNotice(res.error);
    else setLimitPrompt(false);
  }

  // something deep in the tree (range picker, solver) asked for the plans page
  useEffect(() => {
    if (!plansNonce) return;
    setPicker(null);
    setView('plans');
  }, [plansNonce, setView]);

  // back from stripe: drop the marker from the url
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.has('billing')) return;
    params.delete('billing');
    const q = params.toString();
    const path = window.location.pathname === '/' ? '/pricing' : window.location.pathname;
    window.history.replaceState(null, '', path + (q ? '?' + q : '') + window.location.hash);
  }, []);

  // the webhook flips the plan; poll until it shows up
  useEffect(() => {
    if (!activating) return;
    if (!authLoading && !user) { setActivating(false); return; }
    if (!user) return;
    let cancelled = false;
    let timer;
    let tries = 0;
    setNoticeToast('Activating Pro…');
    const tick = async () => {
      const p = await refreshPlan();
      if (cancelled) return;
      if (p.plan === 'pro') { setActivating(false); flashNotice('You’re on Pro'); return; }
      if (++tries >= 12) { setActivating(false); flashNotice('Payment received. Pro switches on in a moment.'); return; }
      timer = setTimeout(tick, 1500);
    };
    tick();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [activating, authLoading, user, refreshPlan, flashNotice, setNoticeToast]);

  // load a shared scenario; mark it saved so only edits persist
  function applySharedScenario(sc) {
    setPlayers(sc.players);
    setBoard(sc.board);
    setPlayerNames(sc.playerNames);
    setPot(sc.pot);
    setCallAmt(sc.callAmt);
    lastSavedScenarioRef.current = encodeScenario({
      players: sc.players, board: sc.board, playerNames: sc.playerNames,
      pot: sc.pot, callAmt: sc.callAmt,
    });
    setView('calc');
    setShowHistory(false);
    flashShared(true);
  }

  // resolve a /s/<code> link and load it
  async function loadShareCode(code, fromLibrary = false) {
    const res = await fetchShareLink(code);
    if (fromLibrary && previousOwner.current !== accountId) return false;
    if (!res.ok) {
      flashNotice(res.status === 404 ? 'This link no longer exists' : res.error);
      return false;
    }
    if (res.kind === 'replay') {
      const rep = decodeReplay(res.payload);
      if (!rep) { flashNotice('This link is broken'); return false; }
      loadReplay(rep);
      setShowHistory(false);
      setView('replayer');
      return true;
    }
    const sc = decodeScenario(res.payload);
    if (!sc) { flashNotice('This link is broken'); return false; }
    if (fromLibrary) commitToHistory();
    applySharedScenario(sc);
    return true;
  }

  // ── Auto-load from the URL on first mount (/s/<code>, #r=, #s=) ──
  useEffect(() => {
    const code = readShareCodeFromUrl();
    if (code) {
      // strip the path so a refresh doesn't re-load
      window.history.replaceState(null, '', '/calculator' + window.location.search);
      loadShareCode(code);
      return;
    }
    const rep = readReplayFromUrl();
    if (rep) {
      loadReplay(rep);
      setView('replayer');
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      return;
    }
    const sc = readScenarioFromUrl();
    if (!sc) return;
    // strip hash so refreshes don't re-load
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    applySharedScenario(sc);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Persist custom player names locally ──
  useEffect(() => {
    try {
      if (playerNames.some(Boolean)) localStorage.setItem(NAMES_KEY, JSON.stringify(playerNames));
      else localStorage.removeItem(NAMES_KEY);
    } catch {}
  }, [playerNames]);

  // ── History API ──
  const fetchHistoryPage = useCallback(async (params) => {
    const q = new URLSearchParams({ limit: String(HISTORY_PAGE), ...params });
    const r = await fetch(`/api/searches?${q}`, { credentials: 'include' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    return { items: (data.searches || []).map(toHistoryItem), nextCursor: data.nextCursor || null };
  }, []);

  // first page. the spinner only shows when nothing is loaded yet; otherwise the
  // list stays up while it refreshes underneath
  const refreshHistory = useCallback(async () => {
    if (!user) { setHistory([]); setHistoryCursor(null); historyLoadedRef.current = false; return; }
    if (historyInflightRef.current) return historyInflightRef.current;
    const version = ++historyVersion.current;
    setHistoryLoadingMore(false);
    if (!historyLoadedRef.current) setHistoryLoading(true);
    setHistoryError(null);
    const run = (async () => {
      try {
        const { items, nextCursor } = await fetchHistoryPage({});
        if (version !== historyVersion.current) return;
        setHistory(items);
        setHistoryCursor(nextCursor);
        historyLoadedRef.current = true;
        starredLoadedRef.current = false;
      } catch (e) {
        if (version === historyVersion.current) setHistoryError(e.message || 'Network error');
      } finally {
        if (version === historyVersion.current) {
          setHistoryLoading(false);
          historyInflightRef.current = null;
        }
      }
    })();
    historyInflightRef.current = run;
    return run;
  }, [user, fetchHistoryPage]);

  // warm the list (and the database) right after sign-in so the drawer opens instantly
  useEffect(() => {
    if (user && !historyLoadedRef.current) refreshHistory();
  }, [user, refreshHistory]);

  const mergeHistory = (items) => setHistory(prev => {
    const seen = new Set(prev.map(h => h.id));
    return [...prev, ...items.filter(i => !seen.has(i.id))].sort((a, b) => b.ts - a.ts);
  });

  async function loadMoreHistory(searching = false) {
    const version = historyVersion.current;
    if (!historyCursor || historyLoadingMore) return;
    setHistoryLoadingMore(true);
    try {
      const { items, nextCursor } = await fetchHistoryPage({ cursor: historyCursor, ...(searching ? { limit: '200' } : {}) });
      if (version !== historyVersion.current) return;
      if (nextCursor === historyCursor) throw new Error('Could not load more');
      mergeHistory(items);
      setHistoryCursor(nextCursor);
    } catch (e) {
      if (version !== historyVersion.current) return;
      flashNotice(e.message || 'Could not load more');
      return false;
    } finally {
      if (version === historyVersion.current) setHistoryLoadingMore(false);
    }
  }

  // favorites beyond the loaded pages, fetched once the Starred tab opens
  async function loadStarredHistory() {
    if (starredLoadedRef.current || !historyCursor) return;
    const version = historyVersion.current;
    starredLoadedRef.current = true;
    try {
      let cursor;
      do {
        const page = await fetchHistoryPage({ starred: '1', limit: '200', ...(cursor ? { cursor } : {}) });
        if (version !== historyVersion.current) return;
        mergeHistory(page.items);
        if (cursor === page.nextCursor) break;
        cursor = page.nextCursor;
      } while (cursor);
    } catch {
      if (version === historyVersion.current) {
        starredLoadedRef.current = false;
        flashNotice('Could not load favorites. Please try again.');
      }
    }
  }

  // ── Pro short links ──
  const [links, setLinks] = useState(null); // null = not loaded yet
  const [linksLoading, setLinksLoading] = useState(false);
  const refreshLinks = useCallback(async () => {
    if (!user) { setLinks(null); return; }
    const version = ++linksVersion.current;
    setLinksLoading(true);
    const res = await listShareLinks();
    if (version !== linksVersion.current || accountId !== previousOwner.current) return;
    setLinks(res.ok ? res.links || [] : []);
    setLinksLoading(false);
  }, [user, accountId]);
  useEffect(() => { if (!user) setLinks(null); }, [user]);

  async function deleteLink(code) {
    setLinks(prev => (prev || []).filter(l => l.code !== code));
    const res = await deleteShareLink(code);
    if (!res.ok) { flashNotice(res.error); refreshLinks(); }
  }
  async function renameLink(code, name) {
    setLinks(prev => (prev || []).map(l => (l.code === code ? { ...l, name: name || null } : l)));
    const res = await renameShareLink(code, name);
    if (!res.ok) { flashNotice(res.error); refreshLinks(); }
  }
  function openLink(code) {
    setShowHistory(false);
    loadShareCode(code, true);
  }

  // a replay by row id (the stats page's biggest-pot lists)
  async function openSavedHand(id) {
    const res = await safeFetchJson(`/api/searches/${id}`);
    if (accountId !== previousOwner.current) return;
    const replay = res && res.search && res.search.replay;
    if (!replay) { flashNotice('Could not load that hand'); return; }
    commitToHistory();
    loadReplay({ ...replay, fromStats: true, savedId: id, favorited: !!res.search.favorite });
    setView('replayer');
  }

  // for both share modals; kind/payload come from the long url
  const shareShort = billingOn ? {
    pro: isPro,
    signedIn: !!user,
    onUpgrade: () => { setShowShare(false); setView('plans'); },
    create: async (kind, payload) => {
      const res = await createShareLink({ kind, payload });
      if (!res.ok) {
        if (res.code === 'pro_required') refreshPlan();
        return { ok: false, error: res.error };
      }
      if (links !== null) refreshLinks();
      return { ok: true, url: shortLinkUrl(res.link.code) };
    },
  } : null;

  function openHistory() {
    setShowHistory(view !== 'library');
    refreshHistory();
    if (billingOn) refreshLinks();
  }

  async function toggleFavorite(id, favorite) {
    setHistory(prev => prev.map(h => h.id === id ? { ...h, starred: favorite } : h));
    try {
      const r = await fetch(`/api/searches/${id}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ favorite }),
      });
      if (!r.ok) throw new Error('save failed');
      if (!favorite) setFavorite(saved => saved?.id === id ? null : saved);
      return true;
    } catch {
      if (view !== 'replayer' || showHistory) flashNotice('Could not update favorite.');
      setHistory(prev => prev.map(h => h.id === id ? { ...h, starred: !favorite } : h));
      return false;
    }
  }

  async function deleteHistoryItem(id) {
    const prev = history;
    setHistory(h => h.filter(x => x.id !== id));
    try {
      const r = await fetch(`/api/searches/${id}`, { method: 'DELETE', credentials: 'include' });
      if (!r.ok) throw new Error('delete failed');
      temporary?.forget(savedId => savedId === id);
      setFavorite(saved => saved?.id === id ? null : saved);
      invalidateStatsHands(); refreshPlan();
    } catch {
      if (accountId !== previousOwner.current) return;
      setHistory(prev); flashNotice('Could not delete hand.');
    }
  }

  async function clearAllUnfavorited() {
    setHistory(h => h.filter(x => x.starred));
    setHistoryCursor(null);
    try {
      const r = await fetch('/api/searches', { method: 'DELETE', credentials: 'include' });
      if (!r.ok) throw new Error();
      if (temporary?.stored.size) {
        const favorites = new Set(history.filter(h => h.starred).map(h => h.id));
        temporary.forget(id => !favorites.has(id));
      }
      invalidateStatsHands(); refreshPlan();
    } catch {
      flashNotice('Could not clear history');
      refreshHistory();
    }
  }

  function touchHistoryItem(id) {
    // LRU: mark this hand as recently used so it survives the cap
    if (!user || !id) return;
    fetch(`/api/searches/${id}`, {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ touch: true }),
    }).catch(() => {});
  }

  async function loadHistoryItem(item) {
    touchHistoryItem(item.id);
    // Replays reopen in the replayer instead of loading into the calculator.
    if (item.isReplay && item.replay) {
      let replay = item.replay;
      if (replay.slim) {
        // the list only carries a preview; pull the full hand now
        const res = await safeFetchJson(`/api/searches/${item.id}`);
        if (accountId !== previousOwner.current) return;
        if (!res || !res.search || !res.search.replay) { flashNotice('Could not load that hand'); return; }
        replay = res.search.replay;
      }
      commitToHistory();
      loadReplay({ ...replay, fromLibrary: view === 'library', savedId: item.id, favorited: !!item.starred });
      setView('replayer');
      setShowHistory(false);
      return;
    }
    const sc = decodeScenario(item.scenario);
    if (!sc) return;
    commitToHistory(); // save whatever hand was in progress before replacing it
    setView('calc'); // a calculator scenario opens in the calculator, even from the replayer
    setPlayers(sc.players);
    setBoard(sc.board);
    setPlayerNames(sc.playerNames);
    setPot(sc.pot);
    setCallAmt(sc.callAmt);
    if (item.starred) setFavorite({ id: item.id, scenario: item.scenario });
    // Don't re-save the item we just loaded unless the user changes it.
    lastSavedScenarioRef.current = encodeScenario({
      players: sc.players, board: sc.board, playerNames: sc.playerNames,
      pot: sc.pot, callAmt: sc.callAmt,
    });
    setShowHistory(false);
  }

  function openShare() {
    setShareUrl(buildShareUrl({ players, board, playerNames, pot, callAmt }));
    setShowShare(true);
  }

  function navigate(next, unit) {
    if (next === 'leaks' && unit) setCoaching({ unit });
    if (next === 'replayer' && view === 'calc') commitToHistory();
    setView(next);
  }

  function openReview(session) {
    setShowHistory(false);
    setReviewSelection(old => !session && temporary && old.session === temporary.session.id
      ? old : { session: session || temporary?.session.id });
    setView('review');
  }
  function reviewInTool(tool, draft) {
    returnView.current = view;
    reviewTool.current = draft;
    setReviewOrigin(tool);
    setView(tool);
  }
  function replayDecision(row, frame) {
    const local = temporary && reviewSelection.session === temporary.session.id;
    const savedId = local ? temporary.stored.get(row.id)?.id : row.id;
    const hand = { ...row.replay, hero: row.hero, savedId, temporary: !savedId, favorited: !!row.favorite };
    reviewInTool('replayer', { hand, idx: frame, savedId, favorited: hand.favorited });
  }

  // Persist a replay to history (DB-backed, like a normal saved hand but with
  // isReplay + the full replay payload). hand = { setup, actions, board }.
  async function saveReplayToHistory(hand, summary) {
    if (!user) { signIn(); return null; }
    const seats = (hand.setup && hand.setup.seats) || [];
    const playersForRow = seats.map(s =>
      s.cards && s.cards.length === 2 ? { kind: 'hand', hand: s.cards } : null
    );
    try {
      const r = await fetch('/api/searches', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: summary && summary.blindsLabel ? `Replay · ${summary.blindsLabel}` : 'Replay',
          players: playersForRow,
          board: hand.board || [],
          odds: {},
          isReplay: true,
          replay: hand,
          favorite: true,
        }),
      });
      if (r.ok) {
        const data = await safeJson(r);
        noteLimit(data);
        refreshPlan();
        if (data?.limit?.atCap) invalidateStatsHands();
        if (showHistory || view === 'library') refreshHistory();
        return data && data.search ? data.search.id : null;
      }
    } catch {
      /* swallow — replayer shows its own optimistic toast */
    }
    return null;
  }

  function openUpload() {
    if (!user) { setImportAfterLogin(true); signIn(); return; }
    if (temporary?.progress || temporary?.sync?.done != null) {
      openReview(temporary.session.id);
      return;
    }
    if (temporary && !temporary.receipt?.complete && temporary.stored.size < temporary.scan.rows.length &&
        !(temporary.scan.observe && temporary.directory)) setReplaceReview(true);
    else setUploadOpen(true);
  }

  function startPractice(source) {
    setTraining(prev => prev.run ? prev : { ...prev, page: 'personal', source });
    setView('training');
  }

  function showPractice(focus = null, page = 'practice') {
    setTraining(prev => prev.run ? prev : { ...prev, page, focus, source: null, report: null });
    setView('training');
  }

  function discardTemporaryPractice() {
    setTraining(prev => prev.source?.temporary || prev.run?.entries.some(item => item.local) ||
      prev.report?.records.some(record => record.entry.local)
      ? {} : { ...prev, localBank: [] });
  }

  function onScreen(scan) {
    setUploadOpen(false);
    if (scan.ledgerOnly) {
      practiceImport.current = false;
      setLedgerDraft(scan.ledger);
      setView('bankroll');
      return;
    }
    discardTemporaryPractice();
    const session = startReview(scan);
    if (scan.observe) {
      practiceImport.current = false;
      openReview(session);
    } else if (practiceImport.current) {
      practiceImport.current = false;
      setReviewSelection({ session });
      startPractice({ temporary: true });
    } else if (scan.ledger) {
      setReviewSelection({ session, section: 'report' });
      setView('review');
    } else openReview(session);
  }

  function onSaved(result) {
    invalidateStatsHands();
    refreshHistory();
    refreshPlan();
    if (result.report) {
      playerCache.current = null;
      savedImports.current = null;
      if (result.limit) noteLimit(result);
      return;
    }
    if (result.error) return;
    const duplicates = [...result.stored.values()].filter(row => row.duplicate).length;
    const saved = result.stored.size - duplicates;
    const added = saved + (saved === 1 ? ' hand' : ' hands');
    if (!saved) flashImport('Already in your history');
    else if (duplicates) flashImport(added + ' added, ' + duplicates + ' already imported');
    else flashImport(added + ' added to history');
    noteLimit(result);
  }

  useEffect(() => {
    document.documentElement.classList.toggle('light', theme === 'light');
    try { localStorage.setItem(THEME_KEY, theme); } catch {}
  }, [theme]);

  const usedCards = useMemo(() => {
    const out = [];
    players.forEach(p => { if (p && p.kind === 'hand') out.push(...p.hand); });
    out.push(...board);
    return out;
  }, [players, board]);

  // Only preflop (0), flop (3), turn (4), river (5) are valid streets.
  const validBoard = board.length === 0 || board.length === 3 || board.length === 4 || board.length === 5;
  // Clear all only matters once something is on the table.
  const hasEntry = players.some(Boolean) || board.length > 0 || playerNames.some(Boolean) || pot || callAmt;

  useEffect(() => {
    const myVer = ++calcVersion.current;
    const active = players.filter(p => p && ((p.kind === 'hand' && p.hand.length === 2) || (p.kind === 'range' && p.range.length > 0))).length >= 2;
    if (!active || !validBoard) { setResults({ perPlayer: {}, sims: 0 }); setCalculating(false); return; }
    setCalculating(true);

    inFlightWorkersRef.current.forEach(w => w.terminate());
    inFlightWorkersRef.current = [];

    const t = setTimeout(() => {
      if (myVer !== calcVersion.current) return;

      const N = Math.max(1, Math.min(navigator.hardwareConcurrency || 4, 8));
      const MAX_SIMS_TOTAL = 1_000_000;
      const BATCH_SIZE = 5000;
      const SE_THRESHOLD = 0.0005;
      const MIN_SIMS_FOR_CHECK = 10_000;
      const maxPerWorker = Math.ceil(MAX_SIMS_TOTAL / N);

      const workers = [];
      const aggWins = {}, aggTies = {}, aggTieShares = {};
      let aggValid = 0;
      let stopped = false;
      let doneCount = 0;

      function buildPerPlayer() {
        const perPlayer = {};
        for (const idx of Object.keys(aggWins)) {
          perPlayer[idx] = {
            win: aggValid ? (aggWins[idx] / aggValid) * 100 : 0,
            tie: aggValid ? (aggTies[idx] / aggValid) * 100 : 0,
            equity: aggValid ? ((aggWins[idx] + aggTieShares[idx]) / aggValid) * 100 : 0,
          };
        }
        return perPlayer;
      }

      function finalize() {
        if (myVer !== calcVersion.current) return;
        workers.forEach(w => w.terminate());
        setResults({ perPlayer: buildPerPlayer(), sims: aggValid });
        setCalculating(false);
      }

      function checkConvergence() {
        if (stopped || aggValid < MIN_SIMS_FOR_CHECK) return;
        let maxSE = 0;
        for (const idx of Object.keys(aggWins)) {
          const p = (aggWins[idx] + aggTieShares[idx]) / aggValid;
          const se = Math.sqrt(p * (1 - p) / aggValid);
          if (se > maxSE) maxSE = se;
        }
        if (maxSE < SE_THRESHOLD) {
          stopped = true;
          finalize();
        }
      }

      for (let i = 0; i < N; i++) {
        const worker = new Worker(new URL('./equityWorker.js', import.meta.url), { type: 'module' });
        workers.push(worker);
        worker.onmessage = (e) => {
          if (e.data.jobId !== myVer || stopped) return;
          if (e.data.type === 'batch') {
            aggValid += e.data.deltaValid;
            for (const idx of Object.keys(e.data.deltaWins)) {
              aggWins[idx] = (aggWins[idx] || 0) + e.data.deltaWins[idx];
              aggTies[idx] = (aggTies[idx] || 0) + e.data.deltaTies[idx];
              aggTieShares[idx] = (aggTieShares[idx] || 0) + e.data.deltaTieShares[idx];
            }
            setResults({ perPlayer: buildPerPlayer(), sims: aggValid });
            checkConvergence();
          } else if (e.data.type === 'done') {
            doneCount++;
            if (doneCount === N) finalize();
          }
        };
        worker.postMessage({
          jobId: myVer,
          players,
          board,
          maxSims: maxPerWorker,
          batchSize: BATCH_SIZE,
        });
      }
      inFlightWorkersRef.current = workers;
    }, 30);

    return () => {
      clearTimeout(t);
      inFlightWorkersRef.current.forEach(w => w.terminate());
      inFlightWorkersRef.current = [];
    };
  }, [players, board, validBoard]);

  function openPicker(seatIdx) {
    const existing = players[seatIdx];
    setPicker({
      seat: seatIdx,
      mode: existing && existing.kind === 'range' ? 'range' : 'hand',
      selectedCards: existing && existing.kind === 'hand' ? existing.hand : [],
      initialRange: existing && existing.kind === 'range' ? existing.range : [],
    });
  }
  function closePicker() { setPicker(null); }
  function commitHand(seatIdx, cards) {
    setPlayers(prev => {
      const n = [...prev];
      n[seatIdx] = { kind: 'hand', hand: cards };
      return n;
    });
    setPicker(null);
  }
  function commitRange(seatIdx, keys) {
    setPlayers(prev => {
      const n = [...prev];
      n[seatIdx] = { kind: 'range', range: keys };
      return n;
    });
    setPicker(null);
  }
  function removePlayer(seatIdx) {
    setPlayers(prev => { const n = [...prev]; n[seatIdx] = null; return n; });
  }

  function renamePlayer(seatIdx, newName) {
    setPlayerNames(prev => {
      const n = [...prev];
      n[seatIdx] = newName;
      return n;
    });
  }

  // Board entry by street: flop deals 3 at once, turn/river 1 each.
  function onDealBoard(street) {
    const at = street === 'flop' ? 0 : street === 'turn' ? 3 : 4;
    setBoardDeal({ street, at, need: street === 'flop' ? 3 : 1, selectedCards: [] });
  }
  function onClearBoardFrom(idx) {
    setBoard(prev => prev.slice(0, idx));
  }
  function pickBoardDealCard(c) {
    setBoardDeal(d => {
      const sel = [...d.selectedCards];
      const ix = sel.findIndex(x => x.v === c.v && x.s === c.s);
      if (ix >= 0) sel.splice(ix, 1);
      else if (sel.length < d.need) sel.push(c);
      return { ...d, selectedCards: sel };
    });
  }
  function confirmBoardDeal() {
    if (!boardDeal || boardDeal.selectedCards.length !== boardDeal.need) return;
    setBoard(prev => [...prev.filter(Boolean).slice(0, boardDeal.at), ...boardDeal.selectedCards]);
    setBoardDeal(null);
  }

  const potNum = parseFloat(pot) || 0;
  const callNum = parseFloat(callAmt) || 0;
  const potOddsEntered = potNum > 0 && callNum > 0;
  // pot = pot BEFORE opponent's bet, callAmt = opponent's bet (= what we'd call).
  const potOddsPct = potOddsEntered ? (callNum / (potNum + 2 * callNum)) * 100 : null;
  const mdfPct = potOddsEntered ? (potNum / (potNum + callNum)) * 100 : null;

  function clearAll() {
    commitToHistory();
    setPot(''); setCallAmt('');
    setPlayers(Array(9).fill(null));
    setBoard([]);
    setPlayerNames(Array(9).fill(null));
  }

  const alreadyFavorite = favorite && favorite.scenario === encodeScenario({ players, board, playerNames, pot, callAmt });
  const canFavorite = validBoard && players.filter(Boolean).length >= 2 && !overCap && !saving && !alreadyFavorite;
  function saveHand() {
    if (!user) { signIn(); return; }
    setSaveError(null);
    setSaveModalOpen(true);
  }

  async function doSave(name) {
    if (!canFavorite || pendingFavorite.current) return;
    setSaving(true);
    setSaveError(null);
    const scenario = encodeScenario({ players, board, playerNames, pot, callAmt });
    pendingFavorite.current = scenario;
    try {
      const r = await fetch('/api/searches', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name || null,
          players,
          board,
          playerNames,
          scenario,
          odds: results.perPlayer || {},
          favorite: true,
        }),
      });
      const response = await safeJson(r);
      if (accountId !== previousOwner.current) return;
      if (!r.ok) { setSaveError(response?.error || 'Could not save. Try again.'); return; }
      noteLimit(response);
      if (response?.limit?.atCap) invalidateStatsHands();
      setFavorite({ scenario, id: response?.search?.id });
      flashNotice('Hand saved to favorites');
      refreshPlan();
      // Mark as already-committed so the boundary auto-save won't duplicate it.
      lastSavedScenarioRef.current = scenario;
      setSaveModalOpen(false);
    } catch {
      setSaveError('Could not save. Try again.');
    } finally {
      pendingFavorite.current = null;
      setSaving(false);
    }
  }

  // ── Keep the current committable hand snapshot fresh (no network) ──
  useEffect(() => {
    const hasActive = players.some(p => p && (
      (p.kind === 'hand' && p.hand.length === 2) ||
      (p.kind === 'range' && p.range.length > 0)
    ));
    if (!hasActive || !validBoard || !results.sims) {
      currentSnapshotRef.current = null;
      return;
    }
    currentSnapshotRef.current = {
      players,
      board,
      playerNames,
      pot,
      callAmt,
      odds: results.perPlayer || {},
      scenario: encodeScenario({ players, board, playerNames, pot, callAmt }),
    };
  }, [results, players, board, playerNames, pot, callAmt, validBoard]);

  // ── Commit the current hand to history (once per distinct hand) ──
  // Called at hand boundaries; deduped so the same spot isn't saved twice.
  const commitToHistory = useCallback((useBeacon = false) => {
    if (!user || overCap || resetting.current || accountId !== previousOwner.current) return;
    const snap = currentSnapshotRef.current;
    if (!snap || snap.scenario === pendingFavorite.current || snap.scenario === lastSavedScenarioRef.current) return;
    lastSavedScenarioRef.current = snap.scenario;
    const body = JSON.stringify({
      name: null,
      players: snap.players,
      board: snap.board,
      playerNames: snap.playerNames,
      scenario: snap.scenario,
      odds: snap.odds,
    });
    if (useBeacon && navigator.sendBeacon?.('/api/searches', new Blob([body], { type: 'application/json' }))) return;
    fetch('/api/searches', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
    }).then(async r => {
      const data = await safeJson(r);
      if (accountId !== previousOwner.current) return;
      if (!r.ok) throw new Error(data?.error);
      if (data?.limit?.atCap) invalidateStatsHands();
      noteLimit(data);
      refreshPlan();
    }).catch(e => {
      if (accountId !== previousOwner.current) return;
      if (lastSavedScenarioRef.current === snap.scenario) lastSavedScenarioRef.current = null;
      flashNotice(e.message || 'Could not save hand.');
    });
  }, [user, overCap, accountId, refreshPlan, flashNotice]);

  // ── Commit on page exit (tab close / navigate away / backgrounded) ──
  useEffect(() => {
    if (!user) return;
    const onHide = () => commitToHistory(true);
    const onVis = () => { if (document.visibilityState === 'hidden') commitToHistory(true); };
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [user, commitToHistory]);

  function sampleSpot() {
    if (hasEntry) return;
    setPlayers(sampleHand.players);
    setBoard(sampleHand.board);
    setPot(sampleHand.pot);
    setCallAmt(sampleHand.callAmt);
    lastSavedScenarioRef.current = encodeScenario({ ...sampleHand, playerNames });
    setView('calc');
  }

  // profile menu + history drawer, shared across views; menu items are page-aware
  const signInEl = (
    <button className="btn btn-signin" onClick={signIn}>
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" /><path d="M10 17l5-5-5-5" /><path d="M15 12H3" />
      </svg>
      Sign in
    </button>
  );
  // a returning account holds its slot while the session loads, so "Sign in" doesn't flash first
  const accountPending = authLoading && wasSignedIn;
  const accountMenuFor = (ctx) => user ? (
    <UserChip
      user={user}
      plan={billingOn ? plan : null}
      onSignOut={signOut}
      onOpenHistory={openHistory}
      onSettings={() => setView('account')}
      onOpenShare={ctx === 'calc' ? openShare : undefined}
      onOpenUpload={openUpload}
      onUpgrade={billingOn ? () => setView('plans') : undefined}
      onOpenStats={() => { setShowHistory(false); setView('stats'); }}
      onManage={billingOn && !user.isFixture ? async () => { const res = await openPortal(); if (res && res.error) flashNotice(res.error); } : undefined}
    />
  ) : accountPending ? <span className="user-chip-pending" aria-hidden="true" /> : signInEl;
  const themeToggleEl = (
    <button className="icon-btn" onClick={() => setTheme(t => t === 'dark' ? 'light' : 'dark')} aria-label="Toggle theme" title="Toggle theme">
      <ThemeIcon theme={theme} />
    </button>
  );
  const backFromTool = () => {
    if (reviewOrigin === view) setView(returnView.current);
    else if (view === 'replayer' && replayHand?.fromStats) setView('stats');
    else if (view === 'replayer' && replayHand?.fromLibrary) setView('library');
    else setView('calc');
  };
  const header = <SiteHeader view={view} navigate={navigate} themeToggle={themeToggleEl}
    userMenu={accountMenuFor(view)} user={user} isPro={isPro} onImport={openUpload}
    onBack={['solver','replayer'].includes(view) ? backFromTool : undefined}/>;

  useEffect(() => {
    if (view === 'library' && user) { refreshHistory(); refreshLinks(); }
  }, [view, user, refreshHistory, refreshLinks]);
  const historyPanel = (inline = false) => (
    <HistoryDrawer
      open={inline || showHistory}
      inline={inline}
      sessions={inline && <SessionsLibrary key={accountId} onImport={openUpload} onReview={session => {
        setReviewSelection({ session, saved: true, section: 'report' });
        setView('review');
      }} onChange={change => {
        if (previousOwner.current !== accountId) return;
        if (temporary?.receipt?.session?.id === change.id || temporary?.session.id === change.id) {
          if (change.op === 'rename') temporary.rename(change.label);
          else {
            discardTemporaryPractice();
            closeReview();
          }
        }
        playerCache.current = savedImports.current = null;
        invalidateStatsHands();
        refreshHistory();
        refreshPlan();
      }}/>}
      onImport={openUpload}
      onClose={() => setShowHistory(false)}
      history={history}
      loading={historyLoading}
      error={historyError}
      onLoad={loadHistoryItem}
      onToggleFavorite={toggleFavorite}
      onDelete={deleteHistoryItem}
      onClear={clearAllUnfavorited}
      user={user}
      cap={plan.saveCap}
      saved={plan.saved}
      hasMore={!!historyCursor}
      loadingMore={historyLoadingMore}
      onLoadMore={loadMoreHistory}
      onNeedStarred={loadStarredHistory}
      links={billingOn && (isPro || (links && links.length > 0)) ? links || [] : undefined}
      linksLoading={linksLoading}
      linkUrl={shortLinkUrl}
      onOpenLink={openLink}
      onDeleteLink={deleteLink}
      onRenameLink={renameLink}
    />
  );

  // overlays render in every view
  const sharedOverlays = (
    <>
      {showHistory && view !== 'library' && historyPanel()}
      {overCap && view !== 'account' && <div className="cap-alert">Saving paused. Your history exceeds this plan’s limit. <button className="link-btn" onClick={() => setView('account')}>View storage</button></div>}
      <ShareModal open={showShare} onClose={() => setShowShare(false)} url={shareUrl} short={shareShort} />
      {replaceReview && <ConfirmDialog title="Start a new import?" action="Continue to import"
        onCancel={() => { practiceImport.current = false; setReplaceReview(false); }}
        onConfirm={() => { setReplaceReview(false); setUploadOpen(true); }}>
        Opening another hand history will replace this review. Unsaved hands and flags will be lost.
      </ConfirmDialog>}
      {uploadOpen && <UploadModal open account={accountId} onClose={() => { practiceImport.current = false; setUploadOpen(false); }} onScreen={onScreen}
        replacing={temporary && temporary.stored.size < temporary.scan.rows.length} />}
      <UpgradePrompt
        open={limitPrompt}
        cap={plan.saveCap}
        limits={plan.limits}
        busy={upgradeBusy}
        onClose={() => setLimitPrompt(false)}
        onCompare={() => { setLimitPrompt(false); setView('plans'); }}
        onUpgrade={upgradeNow}
      />
      {(sharedToast || importToast || noticeToast) && (
        <div className="shared-toast" role="status">
          {noticeToast && !noticeToast.startsWith('Hand saved') ? <CircleAlert size={15}/> : <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 6L9 17l-5-5" />
          </svg>}
          {noticeToast || importToast || 'Loaded shared scenario'}
        </div>
      )}
    </>
  );

  if (view === 'replayer') return <>
    <ReplayerView header={header} draftRef={reviewOrigin === view ? reviewTool : replayDraft} onImport={openUpload}
      initialHand={reviewOrigin === view ? null : replayHand} onExit={backFromTool} onSaveToHistory={saveReplayToHistory}
      onSetFavorite={toggleFavorite} shareShort={shareShort}/>
    {sharedOverlays}
  </>;
  if (view === 'solver') return <>
    <SolverView header={header} draftRef={reviewOrigin === view ? reviewTool : solverDraft} onExit={backFromTool} theme={theme}/>
    {sharedOverlays}
  </>;
  if (view === 'stats' && user) return <>
    <StatsView header={header} user={user} plan={plan} onImport={openUpload} onUpgrade={() => setView('plans')} onOpenHand={openSavedHand}
      onNavigate={navigate} onReview={openReview}/>
    {sharedOverlays}
  </>;
  if (view === 'bankroll' && user) return <>
    <React.Suspense fallback={<>{header}<div className="demo-loader" role="status">Loading bankroll…</div></>}>
      <BankrollView key={accountId} header={header} pro={isPro} draft={ledgerDraft}
        clearDraft={() => setLedgerDraft(current => current === ledgerDraft ? null : current)}
        navigate={navigate} onImport={openUpload} temporary={temporary} onReview={session => {
          setReviewSelection({ session, section: 'report', saved: session !== temporary?.session.id });
          setView('review');
        }}/>
    </React.Suspense>
    {sharedOverlays}
  </>;
  if (coachingViews.includes(view) && user) return <>
    <React.Suspense fallback={<>{header}<div className="demo-loader" role="status">Loading analytics…</div></>}>
      <CoachingView playerCache={playerCache} key={accountId} header={header} view={view} account={accountId} pro={isPro} temporary={temporary}
        selection={coaching} update={setCoaching} navigate={navigate} onImport={openUpload} savedImports={savedImports}
        onReplay={(row, frame) => reviewInTool('replayer', {
          hand: { ...row.replay, savedId: row.id, favorited: !!row.favorite }, idx: frame, savedId: row.id, favorited: !!row.favorite,
        })}
        onSolver={draft => reviewInTool('solver', draft)}
        onPractice={showPractice} trainingActive={!!training.run}/>
    </React.Suspense>
    {sharedOverlays}
  </>;
  if (view === 'training' && user) return <>
    <React.Suspense fallback={<>{header}<div className="demo-loader" role="status">Loading training…</div></>}>
      <TrainingView key={accountId} header={header} account={accountId} isPro={isPro} navigate={navigate}
        workspace={training} update={setTraining} temporary={temporary} savedImports={savedImports}
        onImport={() => { if (!temporary?.progress) practiceImport.current = true; openUpload(); }}
        onSolver={draft => reviewInTool('solver', draft)}/>
    </React.Suspense>
    {sharedOverlays}
  </>;
  if (view === 'review' && user) return <>
    <React.Suspense fallback={<>{header}<div className="demo-loader" role="status">Loading review…</div></>}>
      <ReviewView playerCache={playerCache} header={header} account={accountId} onPractice={startPractice} trainingActive={!!training.run}
        onTarget={showPractice}
        temporary={temporary && { ...temporary, close: () => { discardTemporaryPractice(); closeReview(); } }}
        isPro={isPro} selection={reviewSelection} select={setReviewSelection}
        onImport={openUpload} navigate={navigate} onReplay={replayDecision} onSolver={draft => reviewInTool('solver', draft)}/>
    </React.Suspense>
    {sharedOverlays}
  </>;
  if (view !== 'calc') {
    let page;
    if (view === 'home') page = <Home navigate={navigate} onSample={hasEntry ? null : sampleSpot}/>;
    else if (view === 'plans') page = <PlansView header={header} user={user} plan={plan} onNavigate={navigate}
      onGetPro={startCheckout} onCreateAccount={() => signIn({ mode: 'signup' })} onManage={openPortal}
      interval={interval || plan.interval || 'year'} onInterval={setIntervalChoice}/>;
    else if (view === 'demo') page = <DemoPage navigate={navigate}/>;
    else if (!user && ['stats','review','training','library','account', ...coachingViews].includes(view)) page = authLoading ? <div className="demo-loader">Loading…</div> : <AccessPage view={view} signIn={signIn} navigate={navigate}/>;
    else if (view === 'library') page = <main className="site-width library-page">{historyPanel(true)}</main>;
    else if (view === 'account') page = <Account key={accountRevision} user={user} plan={plan} navigate={navigate}
      onReset={submitReset} saving={saving || !!temporary?.progress || temporary?.sync?.done != null}
      manage={async () => { const r = await openPortal(); if (r?.error) flashNotice(r.error); }}
      signOut={signOut} theme={theme} toggle={() => setTheme(theme === 'dark' ? 'light' : 'dark')}/>;
    else page = <Information view={view} navigate={navigate}/>;
    return <>{view !== 'plans' && header}{page}<Footer navigate={navigate}/>{sharedOverlays}</>;
  }
  return (
    <div className="app calculator">
      {header}
      <div className="calc-tools">
        <h1>Equity calculator</h1>
        {calculating && <span className="status-bar">{results.sims.toLocaleString()} simulations</span>}
        <div className="calc-actions">
          {hasEntry ? <button className="btn btn-ghost" onClick={clearAll}><RotateCcw size={14}/>Clear all</button> :
            <button className="btn btn-ghost" onClick={sampleSpot}>Try sample hand</button>}
          {hasEntry && <button className="btn btn-ghost" aria-label="Share this hand" onClick={openShare}><Share2 size={15}/></button>}
          {user && <button className="btn" onClick={saveHand} disabled={!canFavorite} title={canFavorite || alreadyFavorite ? undefined : 'Deal two hands and complete the current street first'}><Bookmark size={15} fill={alreadyFavorite ? 'currentColor' : 'none'}/>{saving ? 'Saving…' : alreadyFavorite ? 'Favorited' : 'Favorite'}</button>}
        </div>
      </div>

      <div className="stage-wrap">
        <StageScaler>
          {(compact) => (
          <div className={'stage' + (compact ? ' compact' : '')} style={compact ? { width: CALC_STAGE_COMPACT.w, height: CALC_STAGE_COMPACT.h } : null}>
            <div className="felt-rim" />
            <div className="felt" />

            {/* Board */}
            <div
              className={"board-label" + (!validBoard ? ' board-label-warn' : '')}
              style={compact ? { top: `calc(${COMPACT_BOARD_Y}% + 48px)` } : null}
            >
              {board.length === 0 ? 'Pre-flop' :
               board.length === 1 ? 'Incomplete flop · need 2 more cards' :
               board.length === 2 ? 'Incomplete flop · need 1 more card' :
               board.length === 3 ? 'Flop' :
               board.length === 4 ? 'Turn' :
               'River'}
            </div>
            <div className="board" style={compact ? { top: COMPACT_BOARD_Y + '%' } : null}>
              <BoardStrip board={board} onDeal={onDealBoard} onClearFrom={onClearBoardFrom} size={compact ? 'md' : 'lg'} />
            </div>
            {/* Seats */}
            {(compact ? SEAT_POSITIONS_COMPACT : SEAT_POSITIONS).map((pos, i) => (
              <div key={i} className="seat-wrap" style={{ left: pos.x + '%', top: pos.y + '%' }}>
                <PlayerSeat
                  index={i}
                  player={players[i]}
                  active={picker && picker.seat === i}
                  onOpen={() => openPicker(i)}
                  onRemove={() => removePlayer(i)}
                  equity={results.perPlayer[i] || null}
                  name={playerNames[i]}
                  onRename={(nm) => renamePlayer(i, nm)}
                  compact={compact}
                />
              </div>
            ))}
          </div>
          )}
        </StageScaler>
      </div>

      <ResultsPanel
        players={players}
        playerNames={playerNames}
        results={results}
        boardLen={board.length}
        validBoard={validBoard}
        pot={pot} setPot={setPot}
        callAmt={callAmt} setCallAmt={setCallAmt}
        potOddsPct={potOddsPct}
        mdfPct={mdfPct}
        oddsMode={oddsMode} setOddsMode={setOddsMode}
      />

      {picker && (
        <SeatPickerModal
          picker={picker}
          setPicker={setPicker}
          usedCards={usedCards}
          existingPlayer={players[picker.seat]}
          onCancel={closePicker}
          onCommitHand={(cards) => commitHand(picker.seat, cards)}
          onCommitRange={(keys) => commitRange(picker.seat, keys)}
        />
      )}
      {boardDeal && (
        <div className="picker-overlay" onClick={(e) => { if (e.target === e.currentTarget) setBoardDeal(null); }}>
          <CardPicker
            title={'Deal ' + boardDeal.street}
            usedCards={usedCards}
            selected={boardDeal.selectedCards}
            maxCards={boardDeal.need}
            onPick={pickBoardDealCard}
            onConfirm={confirmBoardDeal}
            onClear={() => setBoardDeal(d => ({ ...d, selectedCards: [] }))}
            onClose={() => setBoardDeal(null)}
          />
        </div>
      )}

      <SaveModal
        open={saveModalOpen}
        busy={saving}
        error={saveError}
        onClose={() => setSaveModalOpen(false)}
        onSave={doSave}
      />
      {sharedOverlays}
    </div>
  );
}

// ─── SaveModal — name-and-save a hand (replaces window.prompt) ───
function SaveModal({ open, busy, error, onClose, onSave }) {
  const [name, setName] = useState('');
  const inputRef = useRef(null);

  useEffect(() => {
    if (open) {
      setName('');
      setTimeout(() => inputRef.current?.focus(), 60);
    }
  }, [open]);

  if (!open) return null;

  return (
    <div className="picker-overlay" onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="share-modal" role="dialog" aria-label="Save hand">
        <div className="share-head">
          <div>
            <div className="auth-title">Favorite hand</div>
            <div className="auth-sub">Star this spot to keep it in history. Name it, or leave blank.</div>
          </div>
          <button className="modal-x" onClick={onClose} disabled={busy} aria-label="Close">×</button>
        </div>
        <form
          className="share-body"
          onSubmit={(e) => { e.preventDefault(); onSave(name.trim()); }}
          style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
        >
          <input
            ref={inputRef}
            className="share-link"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name (optional)"
            maxLength={80}
          />
          {error && <div style={{ color: 'var(--red)', fontSize: 12 }}>{error}</div>}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Saving…' : 'Favorite'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ─── UserChip — avatar dropdown in the topbar ───
// omitted handlers hide their menu items
function UserChip({ user, plan, onSettings, onSignOut, onOpenHistory, onOpenShare, onOpenUpload, onOpenStats, onUpgrade, onManage }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    function onDoc(e) { if (ref.current && !ref.current.contains(e.target)) setOpen(false); }
    const onEscape = e => {
      if (e.key === 'Escape') {
        setOpen(false);
        ref.current?.querySelector('button')?.focus();
      }
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onEscape);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onEscape);
    };
  }, [open]);
  const initial = (user.name || user.email || '?')[0].toUpperCase();
  const isPro = !!plan && plan.plan === 'pro';
  const avatar = user.image
    ? <img src={user.image} alt="" className="user-avatar user-avatar-img" />
    : <span className="user-avatar">{initial}</span>;
  return (
    <div className="user-chip-wrap" ref={ref}>
      <button className="user-chip" aria-label={user.name || user.email || 'Account'} aria-expanded={open} onClick={() => setOpen(o => !o)}>
        {avatar}
        <span className="user-chip-name">{user.name || user.email}</span>
        <Chevron className="user-chip-caret" />
      </button>
      {open && (
        <div className="user-menu">
          <div className="user-menu-head">
            <div className="user-menu-name">
              <span>{user.name || 'Account'}</span>
              {isPro && <span className="pro-badge">PRO</span>}
            </div>
            <div className="user-menu-email">{user.email}</div>
            {plan && (
              <div className="user-menu-plan">
                {user.isFixture ? 'Local Pro · Billing disabled' : isPro
                  ? `Pro plan · ${plan.interval === 'year' ? 'annual' : 'monthly'}`
                  : `Free plan · ${plan.saved} of ${plan.saveCap} hands saved`}
              </div>
            )}
          </div>
          {onOpenUpload && (
            <button className="user-menu-item" onClick={() => { setOpen(false); onOpenUpload(); }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 16V4" /><path d="M7 9l5-5 5 5" /><path d="M5 16v2a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-2" />
              </svg>
              Import hand history
            </button>
          )}
          {onOpenHistory && (
            <button className="user-menu-item" onClick={() => { setOpen(false); onOpenHistory(); }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l3 2" />
              </svg>
              Hand history
            </button>
          )}
          {onOpenStats && (
            <button className="user-menu-item" onClick={() => { setOpen(false); onOpenStats(); }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 3v18h18" /><rect x="7" y="12" width="3" height="6" /><rect x="12" y="8" width="3" height="10" /><rect x="17" y="5" width="3" height="13" />
              </svg>
              Session stats
            </button>
          )}
          {onOpenShare && (
            <button className="user-menu-item" onClick={() => { setOpen(false); onOpenShare(); }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" />
                <path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4" />
              </svg>
              Share
            </button>
          )}
          {onUpgrade && !isPro && (
            <button className="user-menu-item pro" onClick={() => { setOpen(false); onUpgrade(); }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
              </svg>
              Upgrade to Pro
            </button>
          )}
          {onManage && isPro && (
            <button className="user-menu-item" onClick={() => { setOpen(false); onManage(); }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2" y="5" width="20" height="14" rx="2" /><path d="M2 10h20" />
              </svg>
              Manage subscription
            </button>
          )}
          <button className="user-menu-item" onClick={() => { setOpen(false); onSettings(); }}><Settings size={14}/> Account settings</button>
          <button className="user-menu-item danger" onClick={() => { setOpen(false); onSignOut(); }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="M16 17l5-5-5-5" /><path d="M21 12H9" />
            </svg>
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}

// ─── Map a Search row from /api/searches to a HistoryRow item ───
function toHistoryItem(s) {
  // Replay rows map straight from the stored replay payload (no equity recompute).
  if (s.isReplay && s.replay) {
    const rep = s.replay;
    const seats = (rep.setup && rep.setup.seats) || [];
    const repBoard = Array.isArray(rep.board) ? rep.board : [];
    const heroSeat = historyHero(rep);
    const nameOf = (i) => (seats[i] && (seats[i].name || seats[i].pos)) || `Player ${i + 1}`;
    return {
      id: s.id,
      playedAt: s.playedAt || rep.playedAt || null,
      importedAt: rep.session?.importedAt || s.importedAt || s.createdAt,
      ts: new Date(s.playedAt || rep.playedAt || s.createdAt || Date.now()).getTime(),
      name: s.name || null,
      isReplay: true,
      replay: rep,
      scenario: null,
      playerCount: seats.length,
      boardLen: repBoard.length,
      boardPreview: repBoard.slice(0, 5),
      heroCards: heroSeat >= 0 ? seats[heroSeat].cards : null,
      heroLabel: null,
      heroName: heroSeat >= 0 ? nameOf(heroSeat) : null,
      heroEquity: null,
      topName: null,
      topEquity: null,
      blindsLabel: rep.setup ? `${rep.setup.sb}/${rep.setup.bb}` : null,
      actionCount: rep.actionCount ?? (Array.isArray(rep.actions) ? rep.actions.length : 0),
      starred: !!s.favorite,
    };
  }

  const players = Array.isArray(s.players) ? s.players : [];
  const board = Array.isArray(s.board) ? s.board : [];
  const odds = s.odds || {};
  const playerNames = Array.isArray(s.playerNames) ? s.playerNames : [];

  const activeIdx = players.map((p, i) => p ? i : -1).filter(i => i >= 0);
  const heroIdx = activeIdx.find(i => players[i] && players[i].kind === 'hand') ?? activeIdx[0] ?? 0;
  const hero = players[heroIdx];
  const heroEq = odds[heroIdx];

  let topIdx = activeIdx[0] ?? 0;
  let topEq = -1;
  activeIdx.forEach(i => {
    const e = odds[i];
    if (e && e.equity > topEq) { topEq = e.equity; topIdx = i; }
  });

  const nameOf = (i) => playerNames[i] || `Player ${i + 1}`;
  const scenario = s.scenario || encodeScenario({
    players, board, playerNames,
    pot: s.pot || '', callAmt: s.callAmt || '',
  });

  return {
    id: s.id,
    ts: s.createdAt ? new Date(s.createdAt).getTime() : Date.now(),
    name: s.name || null,
    scenario,
    playerNames,
    playerCount: activeIdx.length,
    boardLen: board.length,
    boardPreview: board.slice(0, 5),
    heroCards: hero && hero.kind === 'hand' ? hero.hand : null,
    heroLabel: hero && hero.kind === 'range' ? `${hero.rangeCount ?? hero.range?.length ?? 0} combos` : null,
    heroName: nameOf(heroIdx),
    heroEquity: heroEq ? heroEq.equity : null,
    topName: nameOf(topIdx),
    topEquity: topEq >= 0 ? topEq : null,
    starred: !!s.favorite,
  };
}

// height left under the table for the top of the equity panel, and how far
// the table may shrink to make that room
const STAGE_PEEK = 150;
const STAGE_MIN_SCALE = 0.75;

function StageScaler({ children }) {
  const ref = useRef(null);
  const [scale, setScale] = useState(1);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    function update() {
      const el = ref.current;
      if (!el) return;
      const wrapW = el.parentElement.clientWidth - 8;
      const c = wrapW > 0 && wrapW < 600;
      const S = c ? CALC_STAGE_COMPACT : CALC_STAGE;
      let s = Math.min(wrapW / S.w, 1);
      // short laptop windows: shrink the table so the equity panel starts on screen
      if (!c) {
        const top = el.getBoundingClientRect().top + window.scrollY;
        // layout height: unlike innerHeight it holds still when a touch browser hides its toolbar
        const vh = document.documentElement.clientHeight || window.innerHeight;
        const fit = (vh - top - STAGE_PEEK) / S.h;
        s = Math.min(s, Math.max(fit, STAGE_MIN_SCALE));
      }
      setCompact(c);
      setScale(s > 0 ? s : 1);
    }
    update();
    const ro = new ResizeObserver(update);
    if (ref.current && ref.current.parentElement) ro.observe(ref.current.parentElement);
    window.addEventListener('resize', update);
    return () => { ro.disconnect(); window.removeEventListener('resize', update); };
  }, []);
  const S = compact ? CALC_STAGE_COMPACT : CALC_STAGE;
  return (
    <div ref={ref} className="stage-scaler" style={{
      width: Math.floor(S.w * scale),
      height: Math.floor(S.h * scale),
    }}>
      <div className="stage-inner" style={{
        width: S.w,
        height: S.h,
        transform: `scale(${scale})`,
      }}>
        {children(compact)}
      </div>
    </div>
  );
}

function SeatPickerModal({ picker, setPicker, usedCards, existingPlayer, onCancel, onCommitHand, onCommitRange }) {
  function setMode(m) { setPicker(p => ({ ...p, mode: m })); }
  function pickHandCard(c) {
    setPicker(p => {
      const sel = [...p.selectedCards];
      const ix = sel.findIndex(x => x.v === c.v && x.s === c.s);
      if (ix >= 0) sel.splice(ix, 1);
      else if (sel.length < 2) sel.push(c);
      return { ...p, selectedCards: sel };
    });
  }
  function clearHand() { setPicker(p => ({ ...p, selectedCards: [] })); }
  function confirmHand() {
    if (picker.selectedCards.length === 2) onCommitHand(picker.selectedCards);
  }

  const ownPrev = existingPlayer && existingPlayer.kind === 'hand' ? existingPlayer.hand : [];
  const ownSet = new Set(ownPrev.map(c => c.v + c.s));
  const usedForPicker = usedCards.filter(c => !ownSet.has(c.v + c.s));

  return (
    <div className="picker-overlay" onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <PickerDialog label={`Player ${picker.seat + 1}`} onClose={onCancel} style={{ width: 760 }}>
        <div className="picker-head">
          <div>
            <div className="picker-title">Player {picker.seat + 1}</div>
            <div className="picker-sub">
              {picker.mode === 'hand'
                ? `${picker.selectedCards.length} / 2 cards selected`
                : 'Drag to paint cells · click to toggle'}
            </div>
          </div>
          <div className="picker-mode">
            <button className={'picker-tab ' + (picker.mode === 'hand' ? 'active' : '')} onClick={() => setMode('hand')}>Hand</button>
            <button className={'picker-tab ' + (picker.mode === 'range' ? 'active' : '')} onClick={() => setMode('range')}>Range</button>
          </div>
        </div>

        {picker.mode === 'hand' ? (
          <>
            <div style={{ padding: '14px 20px 0', display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                {Array.from({ length: 2 }).map((_, i) => (
                  picker.selectedCards[i]
                    ? <PlayingCard key={i} card={picker.selectedCards[i]} size="sm" />
                    : <EmptyCardSlot key={i} size="sm" label="" />
                ))}
              </div>
            </div>
            <CardGrid
              usedCards={usedForPicker}
              selected={picker.selectedCards}
              onPick={pickHandCard}
            />
            <div className="picker-foot">
              <button className="btn btn-ghost" onClick={clearHand}>Clear</button>
              <div className="picker-foot-right">
                <button className="btn btn-ghost" onClick={onCancel}>Cancel</button>
                <button className="btn btn-primary" disabled={picker.selectedCards.length !== 2} onClick={confirmHand}>Confirm hand</button>
              </div>
            </div>
          </>
        ) : (
          <RangePicker
            initial={picker.initialRange}
            onCancel={onCancel}
            onSave={onCommitRange}
          />
        )}
      </PickerDialog>
    </div>
  );
}

function ResultsPanel({ players, playerNames, results, boardLen, validBoard, pot, setPot, callAmt, setCallAmt, potOddsPct, mdfPct, oddsMode, setOddsMode }) {
  const active = players.map((p, i) => ({ p, i })).filter(x => x.p);
  const nameOf = (i) => (playerNames && playerNames[i]) || `Player ${i + 1}`;
  const haveResults = Object.keys(results.perPlayer).length > 0;

  function describe(p) {
    if (!p) return null;
    if (p.kind === 'hand') return p.hand.map(c => (c.v === 'T' ? '10' : c.v) + SUIT_GLYPH[c.s]).join(' ');
    // phones drop the prefix so the row fits
    if (p.kind === 'range') return <><span className="holding-pre">Range · </span>{p.range.length} hands</>;
  }

  return (
    <div className="results">
      <div>
        <div className="results-head">
          <div className="results-title">Equity Breakdown</div>
          <div className="results-meta">
            {!validBoard
              ? `board needs 0, 3, 4, or 5 cards · currently ${boardLen}`
              : haveResults && oddsMode === 'potOdds' && potOddsPct != null
                ? `pot odds threshold: ${potOddsPct.toFixed(1)}%`
                : haveResults && oddsMode === 'mdf' && mdfPct != null
                  ? `min defense frequency: ${mdfPct.toFixed(1)}%`
                  : ''}
          </div>
        </div>
        {active.length < 2 ? (
          <div className="results-empty">
            {active.length === 1 ? 'Add an opponent to compare equity.' : 'Click any seat to deal cards or assign a range.'}
          </div>
        ) : (
          <table className="results-table">
            <thead>
              <tr>
                <th style={{ width: 130 }}>Player</th>
                <th style={{ width: 160 }}>Holding</th>
                <th className="num">Win</th>
                <th className="num">Tie</th>
                <th className="num">Equity</th>
                <th className="equity-cell">Vs. pot odds</th>
              </tr>
            </thead>
            <tbody>
              {active.map(({ p, i }) => {
                const eq = results.perPlayer[i];
                const equity = eq ? eq.equity : 0;
                const beatsPotOdds = potOddsPct != null && equity >= potOddsPct;
                const useColor = oddsMode === 'potOdds' && potOddsPct != null;
                const rowClass = !useColor ? 'eq-row-neutral' : (beatsPotOdds ? 'eq-row-pos' : 'eq-row-neg');
                return (
                  <tr key={i} className={rowClass}>
                    <td>
                      <div className="player-cell">
                        <span className="player-name">{nameOf(i)}</span>
                      </div>
                    </td>
                    <td style={{ color: 'var(--text-dim)' }}>{describe(p)}</td>
                    <td className="num">{eq ? eq.win.toFixed(1) + '%' : '-'}</td>
                    <td className="num">{eq ? eq.tie.toFixed(1) + '%' : '-'}</td>
                    <td className="num" style={{ fontWeight: 600 }}>{eq ? eq.equity.toFixed(1) + '%' : '-'}</td>
                    <td className="equity-cell">
                      <div className="eq-track"><div className="eq-track-fill" style={{ width: equity + '%' }} /></div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <div className={"pot-odds" + ((oddsMode === 'mdf' ? mdfPct : potOddsPct) == null ? ' pot-odds-empty' : '')}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <h4>{oddsMode === 'mdf' ? 'MDF' : 'Pot Odds'}</h4>
          <div className="odds-toggle" role="tablist">
            <button type="button" className={'odds-toggle-btn ' + (oddsMode === 'potOdds' ? 'active' : '')} onClick={() => setOddsMode('potOdds')}>Pot Odds</button>
            <button type="button" className={'odds-toggle-btn ' + (oddsMode === 'mdf' ? 'active' : '')} onClick={() => setOddsMode('mdf')}>MDF</button>
          </div>
        </div>
        <div className="pot-input-row">
          <div className="pot-input-wrap">
            <label htmlFor="pot-size">Pot (before bet)</label>
            <input id="pot-size" className="pot-input" type="number" min="0" placeholder="0" value={pot} onChange={e => setPot(e.target.value)} />
          </div>
          <div className="pot-input-wrap">
            <label htmlFor="call-size">{oddsMode === 'mdf' ? 'Bet' : 'To call'}</label>
            <input id="call-size" className="pot-input" type="number" min="0" placeholder="0" value={callAmt} onChange={e => setCallAmt(e.target.value)} />
          </div>
        </div>
        {oddsMode === 'mdf' ? (
          <>
            <div className="pot-result">
              <div className="pot-result-row">
                <span className="lbl">MDF</span>
                <span className="val">{mdfPct == null ? 'N/A' : mdfPct.toFixed(1) + '%'}</span>
              </div>
              <div className="pot-result-row">
                <span className="lbl">Bet : pot</span>
                <span className="val" style={{ fontSize: 13 }}>
                  {mdfPct == null
                    ? 'N/A'
                    : <>{callAmt}<span style={{ color: 'var(--text-dim)', margin: '0 4px' }}>into</span>{pot}</>}
                </span>
              </div>
            </div>
            <div style={{ fontSize: 10.5, color: 'var(--text-faint)', lineHeight: 1.5, letterSpacing: 0.01, marginTop: 4 }}>
              {mdfPct == null
                ? ''
                : 'Defend at least this share of your continuing range to remain unexploitable to bluffs.'}
            </div>
          </>
        ) : (
          <>
            <div className="pot-result">
              <div className="pot-result-row">
                <span className="lbl">Pot odds</span>
                <span className="val">{potOddsPct == null ? 'N/A' : potOddsPct.toFixed(1) + '%'}</span>
              </div>
              <div className="pot-result-row">
                <span className="lbl">Risk : reward</span>
                <span className="val" style={{ fontSize: 13 }}>
                  {potOddsPct == null
                    ? 'N/A'
                    : <>{callAmt}<span style={{ color: 'var(--text-dim)', margin: '0 4px' }}>to win</span>{(parseFloat(pot) || 0) + (parseFloat(callAmt) || 0)}</>}
                </span>
              </div>
            </div>
            <div style={{ fontSize: 10.5, color: 'var(--text-faint)', lineHeight: 1.5, letterSpacing: 0.01, marginTop: 4 }}>
              {potOddsPct == null
                ? ''
                : "A call is profitable when a player's equity exceeds the pot odds threshold."}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
