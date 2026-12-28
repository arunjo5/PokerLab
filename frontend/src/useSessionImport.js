import { useCallback, useEffect, useRef, useState } from 'react';
import { observationFor } from './opponentProfiles.js';
import { saveReport } from './sessionArchive.js';
import { readLedgers, ledgerPayload, ledgerWrite } from './ledgerData.js';
import { sessionLabel } from './sessionStats.js';
import { apiCall, jsonBody } from './api.js';
import { directoryRequest, resetImportedOpponents } from './playerDirectory.js';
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
    // An observer-only table has no report to supply an ID. A stable
    // private key keeps retries in one Library entry and lets deleting
    // that entry close the matching review without touching a report.
    const firstKey = scan.observe && scan.table?.[0]?.replay?.observationKey;
    const session = {
      id: firstKey ? 'table-' + firstKey : 's' + Date.now().toString(36),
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

  const onWait = seconds => update(prev => prev.progress ?
    { progress: { ...prev.progress, resumeAt: Date.now() + seconds * 1000 } } : {});

  async function savePlayers(target) {
    if (!current || syncing.current) return;
    const { scan, session } = current;
    const controller = new AbortController();
    const { signal } = controller;
    syncing.current = controller;
    let added = 0, duplicates = 0, skipped = 0;
    update(() => ({ sync: { done: 0 } }));
    try {
      const directory = await directoryRequest({ op: 'identify', players: scan.people, sameHand: scan.sameHand }, signal);
      for (let i = 0; i < scan.table.length; i += 250) {
        signal.throwIfAborted();
        const hands = [];
        for (const row of scan.table.slice(i, i + 250)) {
          const item = observationFor(row, target?.id || session.id);
          if (item) hands.push(item);
          else skipped++;
        }
        if (hands.length) {
          const response = await apiCall('/api/observations', { method: 'POST', ...jsonBody({ hands }), signal, retryLimit: 2, onWait });
          if (!response.ok) throw new Error(response.error || 'Could not save table observations.');
          added += response.added;
          duplicates += response.duplicates;
        }
        if (target) update(() => ({ progress: { label: 'Tracking players', done: added + duplicates + skipped, total: scan.table.length } }));
        update(() => ({ sync: { done: added + duplicates + skipped } }));
      }
      if (!target) invalidateStatsHands();
      update(() => ({ sync: { added, duplicates, skipped }, directory }));
    } catch (e) {
      if (!signal.aborted) update(() => ({ sync: { error: e.message, added } }));
      if (target) throw e;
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

  function rename(label) {
    update(prev => prev.receipt?.session ? {
      receipt: { ...prev.receipt, session: { ...prev.receipt.session, label } },
    } : {});
  }

  function selectedRows(selection) {
    return selection.filter(row => !current.stored.has(row.id)).map(row => {
      const flags = current.flags.get(row.id);
      return flags ? { ...row, replay: { ...row.replay, reviewFlags: flags, flaggedAt: current.flaggedAt.get(row.id) || {} } } : row;
    });
  }

  // Commit the complete personal sample first. Each later step is independently
  // retryable. A full replay library never prevents saving the report.
  async function persist(options) {
    if (!current || request.current || syncing.current) return;
    const { scan, session } = current;
    const { label, selection, prior, known, uploadId = crypto.randomUUID() } = options;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const progress = (label, done, total) => update(() => ({ progress: { label, done, total } }));
    const receipt = { ...current.receipt };
    const record = fields => {
      Object.assign(receipt, fields);
      update(() => ({ receipt: { ...receipt } }));
    };
    const failed = [];
    const attempt = async (stage, task) => {
      signal.throwIfAborted();
      try { await task(); }
      catch (error) {
        signal.throwIfAborted();
        failed.push({ stage, message: error.message });
      }
    };
    const showErrors = issues => update(() => ({ saveIssue: {
      stage: issues.map(e => e.stage).join(', '),
      message: [...new Set(issues.map(e => e.message))].join(' '),
      options: { ...options, uploadId },
    } }));
    let limit;
    update(() => ({ saveIssue: null, failure: null, progress: { label: 'Preparing session' } }));
    try {
      if (!receipt.session) {
        const target = { ...session, id: scan.gameKey || session.id, label };
        const saved = await saveReport(target, scan.report.hands, signal, progress,
          measurements => update(() => ({ measurements })), uploadId, onWait);
        record({ session: saved });
        if (known?.size) update(prev => {
          const stored = new Map(prev.stored), flags = new Map(prev.flags), flaggedAt = new Map(prev.flaggedAt);
          for (const [key, row] of known) {
            if (!row.id) continue;
            stored.set(key, row);
            if (row.reviewFlags && !flags.has(key)) flags.set(key, row.reviewFlags);
            if (row.flaggedAt && !flaggedAt.has(key)) flaggedAt.set(key, row.flaggedAt);
          }
          return { stored, flags, flaggedAt };
        });
      }
      const target = receipt.session;
      if (scan.people?.length && scan.table?.length && !receipt.players) {
        await attempt('Player statistics', async () => {
          await savePlayers(target);
          signal.throwIfAborted();
          record({ players: true });
        });
      }
      if (scan.ledger && !receipt.ledger) {
        await attempt('Bankroll', async () => {
          progress('Linking ledger');
          const { records, pro } = await readLedgers('?key=' + scan.ledger.key, signal);
          const existing = records[0];
          const payload = ledgerPayload({ ...scan.ledger, label: target.label }, target.id, pro && plan.plan === 'pro', existing);
          const unchanged = existing && Object.entries(payload.record).every(([key, value]) =>
            key === 'opponents' || existing[key] === value);
          if (!unchanged) {
            if (existing?.updatedAt !== prior?.updatedAt) throw new Error('Ledger changed. Reopen Save session to confirm the latest entry.');
            const result = await ledgerWrite('POST', payload, signal);
            if (!result.ok || !result.saved) throw new Error(result.error || 'Could not link the ledger.');
          }
          record({ ledger: true });
        });
      }
      const rows = selectedRows(selection);
      if (rows.length) {
        await attempt('Replays', async () => {
          progress('Saving replays', 0, rows.length);
          const result = await saveSession(rows, target, { signal, retryLimit: 2, onWait,
            onProgress: (done, total) => progress('Saving replays', done, total) });
          signal.throwIfAborted();
          limit = result.limit;
          update(prev => ({ stored: new Map([...prev.stored, ...result.stored]), limit, planAtSave: plan }));
          if (result.error) throw new Error(result.error);
        });
      }
      if (failed.length) showErrors(failed);
      else record({ complete: true });
    } catch (error) {
      if (!signal.aborted) showErrors([{ stage: 'Session report', message: error.message }]);
    } finally {
      if (request.current === controller) request.current = null;
      if (!signal.aborted) {
        update(() => ({ progress: null }));
        onSaved({ report: true, limit });
      }
    }
  }

  async function save(selection) {
    if (!current || request.current || !selection.length) return;
    const rows = selectedRows(selection);
    if (!rows.length) return;
    const controller = new AbortController();
    request.current = controller;
    update(() => ({ failure: null, progress: { done: 0, total: rows.length } }));
    const result = await saveSession(rows, current.receipt?.session || current.session, { retryLimit: 2, onWait,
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
  const resetOpponents = (affected, directory) => update(prev => resetImportedOpponents(prev, affected, directory));
  const remaining = Math.max(0, limit ? limit.cap - limit.used : plan.saveCap - plan.saved);
  return { start, close, temporary: current && { ...current, save, savePlayers, persist: current.scan.report?.hands.length && !current.scan.observe ? persist : null, setFlags, remaining, close, forget, rename, resetOpponents } };
}
