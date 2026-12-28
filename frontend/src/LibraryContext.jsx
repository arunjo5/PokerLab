import React, { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from './AuthContext.jsx';
import * as api from './library.js';

// without a provider (unit tests) everything reads as signed out
const STUB = {
  available: false, plan: 'free', limits: null, userKey: '',
  ranges: [], rangesLoaded: false, refreshRanges: async () => {},
  saveRange: async () => ({ ok: false, error: 'Sign in to save ranges' }),
  updateRange: async () => ({ ok: false }), deleteRange: async () => ({ ok: false }),
  solves: [], solvesLoaded: false, refreshSolves: async () => {},
  saveSolve: async () => ({ ok: false, error: 'Sign in to save solves' }),
  renameSolve: async () => ({ ok: false }), deleteSolve: async () => ({ ok: false }),
  openPlans: () => {}, clearLibrary: () => {},
};

const LibraryContext = createContext(STUB);

export function LibraryProvider({ children }) {
  const { user, plan, openPlans } = useAuth();
  const [ranges, setRanges] = useState([]);
  const [rangesLoaded, setRangesLoaded] = useState(false);
  const [solves, setSolves] = useState([]);
  const [solvesLoaded, setSolvesLoaded] = useState(false);
  const userKey = user ? (user.id || user.email || 'user') : '';

  // Discard outstanding requests too. A late response must never repopulate
  // a cleared library or a different user's lists.
  const inflight = useRef({});
  const clearLibrary = useCallback(() => {
    inflight.current = {};
    setRanges([]); setRangesLoaded(false);
    setSolves([]); setSolvesLoaded(false);
  }, []);
  useLayoutEffect(clearLibrary, [userKey, clearLibrary]);

  // one in-flight list request at a time; callers during a fetch share it
  const refreshRanges = useCallback(async () => {
    if (!userKey) return;
    const active = inflight.current;
    if (!active.ranges) {
      active.ranges = api.listRanges().then(res => {
        if (active !== inflight.current) return;
        if (res.ok) setRanges(res.ranges || []);
        setRangesLoaded(true);
      }).finally(() => { active.ranges = null; });
    }
    return active.ranges;
  }, [userKey]);

  const refreshSolves = useCallback(async () => {
    if (!userKey) return;
    const active = inflight.current;
    if (!active.solves) {
      active.solves = api.listSolves().then(res => {
        if (active !== inflight.current) return;
        if (res.ok) setSolves(res.solves || []);
        setSolvesLoaded(true);
      }).finally(() => { active.solves = null; });
    }
    return active.solves;
  }, [userKey]);

  const saveRange = useCallback(async (name, keys) => {
    const active = inflight.current;
    const res = await api.createRange({ name, keys });
    if (res.ok && active === inflight.current) setRanges(prev => [res.range, ...prev]);
    return res;
  }, []);

  const updateRange = useCallback(async (id, fields) => {
    setRanges(prev => prev.map(r => (r.id === id ? { ...r, ...fields } : r)));
    const res = await api.updateRange(id, fields);
    if (!res.ok) refreshRanges();
    return res;
  }, [refreshRanges]);

  const deleteRange = useCallback(async (id) => {
    setRanges(prev => prev.filter(r => r.id !== id));
    const res = await api.deleteRange(id);
    if (!res.ok) refreshRanges();
    return res;
  }, [refreshRanges]);

  const saveSolve = useCallback(async (name, config, summary) => {
    const active = inflight.current;
    const res = await api.createSolve({ name, config, summary });
    if (res.ok && active === inflight.current) setSolves(prev => [res.solve, ...prev]);
    return res;
  }, []);

  const renameSolve = useCallback(async (id, name) => {
    setSolves(prev => prev.map(s => (s.id === id ? { ...s, name } : s)));
    const res = await api.renameSolve(id, name);
    if (!res.ok) refreshSolves();
    return res;
  }, [refreshSolves]);

  const deleteSolve = useCallback(async (id) => {
    setSolves(prev => prev.filter(s => s.id !== id));
    const res = await api.deleteSolve(id);
    if (!res.ok) refreshSolves();
    return res;
  }, [refreshSolves]);

  const value = useMemo(() => ({
    available: !!user,
    userKey,
    plan: plan.plan,
    limits: plan.limits ? plan.limits[plan.plan] : null,
    ranges, rangesLoaded, refreshRanges, saveRange, updateRange, deleteRange,
    solves, solvesLoaded, refreshSolves, saveSolve, renameSolve, deleteSolve,
    openPlans, clearLibrary,
  }), [user, userKey, plan, ranges, rangesLoaded, refreshRanges, saveRange, updateRange, deleteRange,
    solves, solvesLoaded, refreshSolves, saveSolve, renameSolve, deleteSolve, openPlans, clearLibrary]);

  return <LibraryContext.Provider value={value}>{children}</LibraryContext.Provider>;
}

export function useLibrary() {
  return useContext(LibraryContext);
}
