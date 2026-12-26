import { useCallback, useEffect, useRef, useState } from 'react';
import { sessionLabel } from './sessionStats.js';
import { apiCall, jsonBody } from './api.js';
import { directoryRequest } from './playerDirectory.js';
import { playedTime } from './historyDates.js';
import { invalidateStatsHands } from './statsHands.js';
import { saveSession } from './saveSession.js';

// The file lives only in this tab's React tree. Keep it above the routes so a
// replay or solver round trip doesn't discard selections, flags or progress.
export function useSessionImport(plan, onSaved) {
  const [current, setCurrent] = useState(null);
  const request = useRef(null);
  const syncing = useRef(null);
  const cancel = () => {
    request.current?.abort();
    syncing.current?.abort();
    request.current = syncing.current = null;
  };
  const close = useCallback(() => {
    cancel();
    setCurrent(null);
  }, []);
  useEffect(() => cancel, []);

  function start(scan) {
    close();
    const playedAt = scan.rows.reduce((at, row) => {
      const time = playedTime(row);
      return time && (!at || time < at) ? time : at;
    }, null) || scan.ledger?.start || null;
    const session = {
      id: 's' + Date.now().toString(36),
      label: sessionLabel(scan.fileName),
      at: playedAt, playedAt, importedAt: new Date().toISOString(),
    };
    setCurrent({ scan, session, stored: new Map(), flags: new Map(), flaggedAt: new Map() });
    return session.id;
  }

  const update = change => setCurrent(prev => prev?.session === current.session
    ? { ...prev, ...change(prev) } : prev);
  const setFlags = (change, row, active) => {
    const now = new Date().toISOString();
    update(prev => {
      const flaggedAt = new Map(prev.flaggedAt);
      const times = { ...flaggedAt.get(row.id) };
      if (active) times[row.hero] = now;
      else delete times[row.hero];
      if (Object.keys(times).length) flaggedAt.set(row.id, times);
      else flaggedAt.delete(row.id);
      return { flags: change(prev.flags), flaggedAt };
    });
  };

  async function savePlayers() {
    if (!current || syncing.current) return;
    const { scan, session } = current;
    const controller = new AbortController();
    const { signal } = controller;
    syncing.current = controller;
    let added = 0, duplicates = 0, skipped = 0;
    update(() => ({ sync: { done: 0 } }));
    try {
      const { observationFor } = await import('./opponentProfiles.js');
      const directory = await directoryRequest({ op: 'identify', players: scan.people, sameHand: scan.sameHand }, signal);
      for (let i = 0; i < scan.table.length; i += 250) {
        signal.throwIfAborted();
        const hands = [];
        for (const row of scan.table.slice(i, i + 250)) {
          const item = observationFor(row, session.id);
          if (item) hands.push(item);
          else skipped++;
        }
        if (hands.length) {
          const response = await apiCall('/api/observations', { method: 'POST', ...jsonBody({ hands }), signal });
          if (!response.ok) throw new Error(response.error || 'Could not save table observations.');
          added += response.added;
          duplicates += response.duplicates;
        }
        update(() => ({ sync: { done: added + duplicates + skipped } }));
      }
      invalidateStatsHands();
      update(() => ({ sync: { added, duplicates, skipped }, directory }));
    } catch (e) {
      if (!signal.aborted) update(() => ({ sync: { error: e.message, added } }));
    } finally {
      if (syncing.current === controller) syncing.current = null;
    }
  }

  // A user can delete a saved hand in Library and then return to this tab.
  function forget(removed) {
    update(prev => ({
      stored: new Map([...prev.stored].filter(([, entry]) => !removed(entry.id))),
    }));
  }

  async function save(selection) {
    if (!current || request.current || !selection.length) return;
    const rows = selection.filter(row => !current.stored.has(row.id)).map(row => {
      const flags = current.flags.get(row.id);
      return flags ? { ...row, replay: { ...row.replay, reviewFlags: flags, flaggedAt: current.flaggedAt.get(row.id) || {} } } : row;
    });
    if (!rows.length) return;
    const controller = new AbortController();
    request.current = controller;
    update(() => ({ failure: null, progress: { done: 0, total: rows.length } }));
    const result = await saveSession(rows, current.session, {
      signal: controller.signal,
      onProgress: (done, total) => update(() => ({ progress: { done, total } })),
    });
    if (controller.signal.aborted) return;
    request.current = null;
    update(prev => ({
      stored: new Map([...prev.stored, ...result.stored]),
      progress: null, failure: result.error ? result : null,
      // The save response is authoritative while the account counter refreshes.
      limit: result.limit, planAtSave: plan,
    }));
    onSaved(result);
  }

  const limit = current?.planAtSave === plan ? current.limit : null;
  const remaining = Math.max(0, limit ? limit.cap - limit.used : plan.saveCap - plan.saved);
  return { start, close, temporary: current && { ...current, save, savePlayers, setFlags, remaining, close, forget } };
}
