import { useCallback, useEffect, useRef, useState } from 'react';
import { sessionLabel } from './sessionStats.js';
import { saveSession } from './saveSession.js';

// The file lives only in this tab's React tree. Keep it above the routes so a
// replay or solver round trip doesn't discard selections, flags or progress.
export function useSessionImport(plan, onSaved) {
  const [current, setCurrent] = useState(null);
  const request = useRef(null);
  const close = useCallback(() => {
    request.current?.abort();
    request.current = null;
    setCurrent(null);
  }, []);
  useEffect(() => () => request.current?.abort(), []);

  function start(scan) {
    close();
    const session = {
      id: 's' + Date.now().toString(36),
      label: sessionLabel(scan.fileName),
      at: scan.ledger?.start || new Date().toISOString(),
    };
    setCurrent({ scan, session, stored: new Map(), flags: new Map() });
    return session.id;
  }

  const update = change => setCurrent(prev => prev?.session === current.session
    ? { ...prev, ...change(prev) } : prev);
  const setFlags = change => update(prev => ({ flags: change(prev.flags) }));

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
      return flags ? { ...row, replay: { ...row.replay, reviewFlags: flags } } : row;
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
  return { start, close, temporary: current && { ...current, save, setFlags, remaining, close, forget } };
}
