import { useCallback, useEffect, useRef, useState } from 'react';
import { observationFor } from './opponentProfiles.js';
import { checkExisting, saveReport, writeSession } from './sessionArchive.js';
import { dropLedgers, findLedgers, ledgerPayload, ledgerWrite, sameField, sameOpponents } from './ledgerData.js';
import { cleanSessionLabel, fitLabel, sessionLabel } from './sessionStats.js';
import { apiCall, jsonBody } from './api.js';
import { directoryRequest, resetImportedOpponents } from './playerDirectory.js';
import { playedTime } from './historyDates.js';
import { invalidateStatsHands } from './statsHands.js';
import { IMPORT_VERSION, saveSession } from './saveSession.js';
import { inCurrency } from './sessionScreen.js';
import { saveReviewFlag } from './reviewSession.js';

const DAY = { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' };
function datedName(label, at) {
  const date = ' · ' + new Date(at).toLocaleDateString('en-US', DAY) + ' UTC';
  return label.slice(0, 100 - date.length).replace(/[\uD800-\uDBFF]$/, '') + date;
}

// The file lives only in this tab's React tree. Keep it above the routes so a
// replay or solver round trip doesn't discard selections, flags or progress.
export function useSessionImport(plan, onSaved) {
  const [current, setCurrent] = useState(null);
  const request = useRef(null);
  const syncing = useRef(null);
  const saving = useRef(null);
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
    // Saving falls back to this if a deploy removes the report worker meanwhile.
    import('./reportData.js').catch(() => {});
    const playedAt = [...scan.rows, ...scan.extras || []].reduce((at, row) => {
      const time = playedTime(row);
      return time && (!at || time < at) ? time : at;
    }, null) || scan.ledger?.start || null;
    // A table without a personal report has nothing to supply an ID. A stable
    // private key keeps retries in one Library entry and lets deleting
    // that entry close the matching review without touching a report.
    const firstKey = !scan.report?.hands.length && !scan.extras?.length && scan.table?.[0]?.replay?.observationKey;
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

  const onWait = seconds => update(({ progress, sync }) => {
    const resumeAt = Date.now() + seconds * 1000;
    return progress ? { progress: { ...progress, resumeAt } } : sync?.done != null ? { sync: { ...sync, resumeAt } } : {};
  });

  // A saved report is the user's own, so its player is the user. The links are
  // stored once. A retry must not undo changes made in Manage players since.
  const identify = async ({ people, sameHand, seat }, signal, own, linkSelf) => {
    if (current.identified === !!own) return directoryRequest(null, signal, onWait);
    const players = own ? people.map(p => (p.profileId || p.group) === seat ? { ...p, isSelf: true } : p) : people;
    const directory = await directoryRequest({ op: 'identify', players, sameHand, ...(linkSelf && { linkSelf }) }, signal, onWait);
    update(() => ({ identified: !!own }));
    return directory;
  };

  async function savePlayers(target, { linkSelf, currency } = {}, identified) {
    if (!current || syncing.current) return;
    const { session } = current, scan = inCurrency(current.scan, currency);
    const controller = new AbortController();
    const { signal } = controller;
    syncing.current = controller;
    let added = 0, duplicates = 0, skipped = 0;
    // Bomb pots that an older release may have stored as ordinary hands go with the first request.
    let uncounted = scan.sides || [];
    async function send(hands) {
      const response = await apiCall('/api/observations' + (target ? '?reported=1' : ''), { method: 'POST', signal, retryLimit: 2, onWait,
        ...jsonBody({ hands, ...(uncounted.length && { uncounted: uncounted.slice(0, 5000) }) }) });
      if (!response.ok) throw new Error(response.error || 'Could not save table observations.');
      uncounted = uncounted.slice(5000);
      added += response.added;
      duplicates += response.duplicates;
    }
    update(() => ({ sync: { done: 0 }, ...(target && { progress: { label: 'Tracking players', done: 0, total: scan.table.length } }) }));
    try {
      const directory = identified || await identify(scan, signal, target, linkSelf);
      for (let i = 0; i < scan.table.length; i += 250) {
        signal.throwIfAborted();
        const hands = [];
        for (const row of scan.table.slice(i, i + 250)) {
          const item = observationFor(row, target?.id || session.id);
          // Nobody chose a currency for a log that was only watched.
          if (item && !target && item.unit === '$') item.unit = null;
          if (item) hands.push(item);
          else skipped++;
        }
        if (hands.length) await send(hands);
        if (target) update(() => ({ progress: { label: 'Tracking players', done: added + duplicates + skipped, total: scan.table.length } }));
        update(() => ({ sync: { done: added + duplicates + skipped } }));
      }
      while (uncounted.length) await send([]);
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

  // A running save works on its own copy of the receipt. The new name also
  // replaces one that was typed in the save dialog and is still to be sent.
  function rename(label) {
    const change = receipt => ({ ...receipt, session: { ...receipt.session, label }, rename: null });
    if (saving.current?.session) Object.assign(saving.current, change(saving.current));
    update(prev => prev.receipt?.session ? { receipt: change(prev.receipt) } : {});
  }

  function selectedRows(selection) {
    return selection.filter(row => !current.stored.has(row.id)).map(row => {
      const flags = current.flags.get(row.id);
      return flags ? { ...row, replay: { ...row.replay, reviewFlags: flags, flaggedAt: current.flaggedAt.get(row.id) || {} } } : row;
    });
  }

  // A hand already in the library keeps its stored replay, so new flags on it
  // need their own write. A flag that is off here may only be unknown to this tab.
  async function saveFlags(hands, signal) {
    for (const [key, { id, reviewFlags }] of hands) {
      for (const [seat, on] of Object.entries(current.flags.get(key) || {})) {
        if (!id || !on || reviewFlags?.[seat]) continue;
        update(() => ({ progress: { label: 'Saving flags' } }));
        const result = await saveReviewFlag(id, Number(seat), true, { signal, retryLimit: 2, onWait });
        signal.throwIfAborted();
        // 404: the hand was deleted in the meantime.
        if (!result.ok && result.status !== 404) throw new Error('Could not save your flags. Please try again.');
      }
    }
  }

  // Commit the complete personal sample first. Each later step is independently
  // retryable. A full replay library never prevents saving the report.
  async function persist(options) {
    if (!current || request.current || syncing.current) return;
    const { label, renamed, selection, prior, spare = [], currency, uploadId = crypto.randomUUID() } = options;
    const { session } = current, scan = inCurrency(current.scan, currency);
    let { known } = options, left = selection;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const progress = (label, done, total) => update(() => ({ progress: { label, done, total } }));
    const receipt = saving.current = { ...current.receipt };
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
      options: { ...options, selection: left, uploadId },
    } }));
    // On a retry, some of these hands may have been deleted in Library.
    let checked = !options.uploadId || !known?.size;
    const checkKnown = async () => {
      if (checked) return;
      const { existing } = await checkExisting(scan.report.hands, signal, onWait);
      known = new Map(scan.report.hands.filter(h => existing.has(h.handId)).map(h => [h.id, existing.get(h.handId)]));
      checked = true;
    };
    let limit, directory;
    update(() => ({ saveIssue: null, failure: null, progress: { label: 'Preparing session' } }));
    try {
      if (!receipt.session) {
        await checkKnown();
        // Store nothing for a seat that belongs to someone else.
        if (scan.people?.length && scan.profiles?.some(p => p.isSelf)) {
          directory = await identify(scan, signal, true, options.linkSelf).catch(error => {
            if (signal.aborted || error.code === 'seat_conflict') throw error;
          });
        }
        // Every sitting is its own session. A retry goes on after the last one stored.
        const parts = scan.sittings || [{ id: scan.gameKey || session.id, hands: scan.report.hands, extras: scan.extras }];
        const sessions = [...receipt.sessions || []], measured = receipt.measured || new Map();
        // Two sittings can join the same saved session, so keep its latest size.
        const sizes = new Map(receipt.sizes);
        // The currency chosen for the ledger also counts for saved hands of this game that the file lacks.
        const unit = scan.ledger?.unit !== 'chips' && scan.ledger?.unit;
        for (let i = sessions.length; i < parts.length; i++) {
          const { id, at, hands, extras } = parts[i];
          // An older import has its name only on its replays. Keep it.
          const kept = cleanSessionLabel(hands.map(h => known?.get(h.id)?.label).find(Boolean));
          const target = { ...session, id, label, ...(at && { at, playedAt: at, label: kept ? fitLabel(kept) : datedName(label, at) }) };
          const step = !at ? progress : (text, ...counts) => progress(`Session ${i + 1} of ${parts.length} · ${text}`, ...counts);
          const { hands: size, ...saved } = await saveReport({ ...target, replaces: options.replaces || known?.size > 0, ...(unit && { currency: unit }) }, hands, signal, step,
            items => items.forEach((item, key) => measured.set(key, item)), at ? uploadId + '-' + i : uploadId, onWait, extras);
          sessions.push(saved);
          sizes.set(saved.id, size);
          record({ sessions: [...sessions], sizes, measured });
        }
        update(prev => ({ measurements: measured, scan: inCurrency(prev.scan, currency) }));
        // A game saved before keeps its name, so a name the user typed needs its own request.
        record({ session: sessions[0], hands: [...sizes.values()].reduce((sum, n) => sum + n, 0) || undefined,
          rename: !scan.sittings && renamed && sessions[0].label !== label ? label : null });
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
      // A game of nothing but bomb pots has no table hands, but its seat still needs the link.
      if (scan.people?.length && !receipt.players) {
        await attempt('Player statistics', async () => {
          await savePlayers(target, options, directory);
          signal.throwIfAborted();
          record({ players: true });
        });
      }
      if (scan.ledger && !receipt.ledger) {
        await attempt('Bankroll', async () => {
          progress('Linking ledger');
          const { prior: existing, spare: others, pro } = await findLedgers(scan.ledger, signal, onWait);
          // Saving the report can move the ledger to this session and rename it. That alone is not a conflict.
          const content = row => row && JSON.stringify({ ...row, label: null, sessionId: null, updatedAt: null });
          const changed = 'Ledger changed. Reopen Save session to confirm the latest entry.';
          // The dialog named every entry that this one replaces. Another tab can have added one since.
          const confirmed = [prior, ...spare].map(content);
          if (!others.every(row => confirmed.includes(content(row)))) throw new Error(changed);
          // An entry keeps the name the user gave it, unless a new one was typed here or in Library meanwhile.
          const own = existing && existing.label !== scan.ledger.label &&
            (renamed ? receipt.rename : receipt.session.label === target.label);
          const payload = ledgerPayload({ ...scan.ledger, label: own ? existing.label : receipt.session.label }, target.id, pro, existing);
          const unchanged = existing && Object.entries(payload.record).every(([key, value]) =>
            key === 'opponents' ? sameOpponents(value, existing.opponents) : sameField(key, existing[key], value));
          if (!unchanged) {
            const moved = existing?.sessionId === target.id && content(existing) === content(prior);
            if (existing?.updatedAt !== prior?.updatedAt && !moved) throw new Error(changed);
            const result = await ledgerWrite('POST', payload, signal, onWait);
            if (!result.ok || !result.saved) throw new Error(result.error || 'Could not link the ledger.');
          }
          await dropLedgers(others, signal, onWait);
          record({ ledger: true });
        });
      }
      const rows = selectedRows(selection), existing = [...known || []];
      // Saved replays from an older importer, or without a seat, take the reading of
      // this file. They use no space, but an account over its limit cannot save anything.
      const outdated = h => {
        const saved = known?.get(h.id);
        return saved?.hero === null || saved?.importVersion < IMPORT_VERSION;
      };
      const older = plan.saved <= plan.saveCap ? scan.report.hands.filter(outdated) : [];
      if (rows.length || older.length) {
        await attempt('Replays', async () => {
          if (older.length) await checkKnown();
          rows.push(...older.filter(outdated));
          if (!rows.length) return;
          progress('Saving replays', 0, rows.length);
          const result = await saveSession(rows, target, { signal, retryLimit: 2, onWait, reported: true,
            onProgress: (done, total) => progress('Saving replays', done, total) });
          signal.throwIfAborted();
          limit = result.limit;
          // A retry must not bring back a stored hand that the user has deleted since.
          left = selection.filter(row => !result.stored.has(row.id));
          update(prev => ({ stored: new Map([...prev.stored, ...result.stored]), limit, planAtSave: plan }));
          existing.push(...[...result.stored].filter(([key, row]) => row.duplicate && !known?.has(key)));
          if (result.error) throw new Error(result.error);
        });
      }
      await attempt('Flags', () => saveFlags(existing, signal));
      // Last, because a rename also changes the linked ledger that the bankroll step compares.
      if (receipt.rename) await attempt('Session name', async () => {
        const name = receipt.rename;
        await writeSession({ op: 'rename', id: target.id, label: name }, signal, onWait);
        if (receipt.rename) record({ session: { ...target, label: name }, rename: null });
      });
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
      reported: !!current.receipt?.session,
      signal: controller.signal,
      onProgress: (done, total) => update(() => ({ progress: { done, total } })),
    });
    const existing = [...result.stored].filter(([, row]) => row.duplicate);
    try { await saveFlags(existing, controller.signal); }
    catch (error) {
      // Leave these hands unsaved in this tab, so a retry sends their flags again.
      existing.forEach(([key]) => result.stored.delete(key));
      result.failed = rows.filter(row => !result.stored.has(row.id));
      result.error ||= error.message;
    }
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
  // What the last save left out. Closing or replacing the review would lose it.
  const missing = current?.saveIssue?.stage || (current?.sync?.error && 'Player statistics');
  return { start, close, temporary: current && { ...current, save, savePlayers, persist: (current.scan.report?.hands.length || current.scan.extras?.length) && !current.scan.observe ? persist : null, setFlags, remaining, missing, close, forget, rename, resetOpponents } };
}
