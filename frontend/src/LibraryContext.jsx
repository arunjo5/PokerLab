import React, { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from './AuthContext.jsx';
import * as api from './library.js';

// without a provider (unit tests) everything reads as signed out
const STUB = {
  available: false, plan: 'free', limits: null, userKey: '',
  ranges: [], rangesLoaded: false, rangesError: null, refreshRanges: async () => {},
  saveRange: async () => ({ ok: false, error: 'Sign in to save ranges' }),
  updateRange: async () => ({ ok: false }), deleteRange: async () => ({ ok: false }),
  solves: [], solvesLoaded: false, solvesError: null, refreshSolves: async () => {},
  saveSolve: async () => ({ ok: false, error: 'Sign in to save solves' }),
  renameSolve: async () => ({ ok: false }), deleteSolve: async () => ({ ok: false }),
  openPlans: () => {}, clearLibrary: () => {},
};

const LibraryContext = createContext(STUB);

// Waits for running changes and reads the list again if another one starts meanwhile.
async function readList(active, changes, load) {
  for (;;) {
    const before = active[changes];
    await before;
    const res = await load();
    if (before === active[changes]) return res;
  }
}
function change(active, changes, request) {
  active[changes] = Promise.all([active[changes], request]);
  return request;
}

export function LibraryProvider({ children }) {
  const { user, plan, openPlans } = useAuth();
  const [ranges, setRanges] = useState([]);
  const [rangesLoaded, setRangesLoaded] = useState(false);
  const [rangesError, setRangesError] = useState(null);
  const [solves, setSolves] = useState([]);
  const [solvesLoaded, setSolvesLoaded] = useState(false);
  const [solvesError, setSolvesError] = useState(null);
  const userKey = user ? (user.id || user.email || 'user') : '';

  // Discard outstanding requests too. A late response must never repopulate
  // a cleared library or a different user's lists.
  const inflight = useRef({});
  const clearLibrary = useCallback(() => {
    inflight.current = {};
    setRanges([]); setRangesLoaded(false); setRangesError(null);
    setSolves([]); setSolvesLoaded(false); setSolvesError(null);
  }, []);
  useLayoutEffect(clearLibrary, [userKey, clearLibrary]);

  // one in-flight list request at a time; callers during a fetch share it
  const refreshRanges = useCallback(async () => {
    if (!userKey) return;
    const active = inflight.current;
    if (!active.ranges) {
      setRangesError(null);
      active.ranges = readList(active, 'rangeChanges', api.listRanges).then(res => {
        if (active !== inflight.current) return;
        if (res.ok) setRanges(res.ranges || []);
        setRangesLoaded(res.ok);
        setRangesError(res.ok ? null : res.error);
      }).finally(() => { active.ranges = null; });
    }
    return active.ranges;
  }, [userKey]);

  const refreshSolves = useCallback(async () => {
    if (!userKey) return;
    const active = inflight.current;
    if (!active.solves) {
      setSolvesError(null);
      active.solves = readList(active, 'solveChanges', api.listSolves).then(res => {
        if (active !== inflight.current) return;
        if (res.ok) setSolves(res.solves || []);
        setSolvesLoaded(res.ok);
        setSolvesError(res.ok ? null : res.error);
      }).finally(() => { active.solves = null; });
    }
    return active.solves;
  }, [userKey]);

  const saveRange = useCallback(async (name, keys) => {
    const active = inflight.current;
    const res = await change(active, 'rangeChanges', api.createRange({ name, keys }));
    if (res.ok && res.range && active === inflight.current) setRanges(prev => [res.range, ...prev.filter(r => r.id !== res.range.id)]);
    return res;
  }, []);

  const updateRange = useCallback(async (id, fields) => {
    setRanges(prev => prev.map(r => (r.id === id ? { ...r, ...fields } : r)));
    const res = await change(inflight.current, 'rangeChanges', api.updateRange(id, fields));
    if (!res.ok) refreshRanges();
    return res;
  }, [refreshRanges]);

  const deleteRange = useCallback(async (id) => {
    const res = await change(inflight.current, 'rangeChanges', api.deleteRange(id));
    // Not before: without a connection the list could not be read again either.
    if (res.ok) setRanges(prev => prev.filter(r => r.id !== id));
    else refreshRanges();
    return res;
  }, [refreshRanges]);

  const saveSolve = useCallback(async (name, config, summary) => {
    const active = inflight.current;
    const res = await change(active, 'solveChanges', api.createSolve({ name, config, summary }));
    if (res.ok && res.solve && active === inflight.current) setSolves(prev => [res.solve, ...prev.filter(s => s.id !== res.solve.id)]);
    return res;
  }, []);

  const renameSolve = useCallback(async (id, name) => {
    setSolves(prev => prev.map(s => (s.id === id ? { ...s, name } : s)));
    const res = await change(inflight.current, 'solveChanges', api.renameSolve(id, name));
    if (!res.ok) refreshSolves();
    return res;
  }, [refreshSolves]);

  const deleteSolve = useCallback(async (id) => {
    const res = await change(inflight.current, 'solveChanges', api.deleteSolve(id));
    if (res.ok) setSolves(prev => prev.filter(s => s.id !== id));
    else refreshSolves();
    return res;
  }, [refreshSolves]);

  const value = useMemo(() => ({
    available: !!user,
    userKey,
    plan: plan.plan,
    limits: plan.limits ? plan.limits[plan.plan] : null,
    ranges, rangesLoaded, rangesError, refreshRanges, saveRange, updateRange, deleteRange,
    solves, solvesLoaded, solvesError, refreshSolves, saveSolve, renameSolve, deleteSolve,
    openPlans, clearLibrary,
  }), [user, userKey, plan, ranges, rangesLoaded, rangesError, refreshRanges, saveRange, updateRange, deleteRange,
    solves, solvesLoaded, solvesError, refreshSolves, saveSolve, renameSolve, deleteSolve, openPlans, clearLibrary]);

  return <LibraryContext.Provider value={value}>{children}</LibraryContext.Provider>;
}

export function useLibrary() {
  return useContext(LibraryContext);
}
