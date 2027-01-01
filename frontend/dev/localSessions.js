// Dev fixture for the same report and optional replay lifecycle as Postgres.
import { Buffer } from 'node:buffer';
import { assertUnique, decodePart, encodePart, uploadStep } from '../../backend/src/lib/sessionUpload.ts';
import { validSession } from '../../backend/src/lib/bankroll.ts';
import {
  archiveConflict, checkPlayer, countSeats, keepCards, ledgerConflict, progress, publicMeasurement, publicSession, receipt, replaySession,
  sessionGroup, sessionIndex, sessionRequest, SessionError, READ_ROWS, SESSION_BYTES, validDeal,
} from '../../backend/src/lib/sessionData.ts';

export const imported = h => h.isReplay && h.replay && (h.handId || h.replay.session);
export const reviewSession = h => /^[a-zA-Z0-9_-]{1,100}$/.test(h.replay.session?.id ?? '')
  ? h.replay.session.id : 'day:' + h.createdAt.slice(0, 10);
// Imports from older releases have replays but no report.
export const hasSession = (db, id) => !!db.reports?.some(r => r.id === id) ||
  db.hands.some(h => imported(h) && reviewSession(h) === id);

const owners = o => [o.sessionId, ...o.memberships || []];
function reassign(db, transform) {
  db.observations = (db.observations || []).filter(o => {
    const [sessionId, ...memberships] = new Set(transform(owners(o)));
    if (!sessionId) return false;
    Object.assign(o, { sessionId, memberships });
    return true;
  });
}

function list(db) {
  const replays = new Map(), tables = new Map(), counts = new Map();
  for (const row of db.hands.filter(imported)) {
    const id = reviewSession(row);
    const s = replays.get(id) || { id, label: row.replay.session?.label, favorites: 0, replays: 0 };
    if (row.playedAt && (!s.playedAt || row.playedAt < s.playedAt)) s.playedAt = row.playedAt;
    if (!s.importedAt || row.createdAt > s.importedAt) s.importedAt = row.createdAt;
    s.replays++;
    if (row.favorite) s.favorites++;
    replays.set(id, s);
  }
  for (const hand of db.observations || []) {
    for (const id of owners(hand)) {
      const s = tables.get(id) || { id, observations: 0 };
      if (hand.playedAt && (!s.playedAt || hand.playedAt < s.playedAt)) s.playedAt = hand.playedAt;
      s.observations++;
      tables.set(id, s);
    }
  }
  const versions = new Map();
  for (const { sessionId: id, importVersion = 0 } of db.measurements || []) {
    counts.set(id, (counts.get(id) || 0) + 1);
    versions.set(id, importVersion);
  }
  const ledgers = (db.ledgers || []).filter(l => l.sessionId).map(l => ({
    id: l.sessionId, label: l.label, ledger: true, playedAt: l.start, importedAt: l.createdAt,
  }));
  return sessionIndex([...replays.values(), ...ledgers, ...tables.values()],
    (db.reports || []).map(s => ({ ...s, hands: counts.get(s.id) || 0, importVersion: versions.get(s.id) })));
}

export function localSessions(db, params, exporting = false) {
  const id = params.get('session'), cursor = params.get('cursor');
  if ((id != null && !validSession(id)) || (cursor != null && !validDeal(cursor))) {
    throw new SessionError('Invalid session filter.', 400);
  }
  if (!exporting && params.get('list') === '1') return list(db);
  const summaries = new Map((db.reports || []).map(s => [s.id, publicSession(s)]));
  const ids = new Map(db.hands.filter(imported).map(r => [r.handId, r.id]));
  const rows = (db.measurements || []).filter(r => (!id || r.sessionId === id) && (!cursor || r.handId > cursor))
    .sort((a, b) => a.handId < b.handId ? -1 : 1);
  const items = [];
  let bytes = 0;
  for (const { sessionId, ...item } of rows.slice(0, READ_ROWS)) {
    const row = { importVersion: 0, ...(exporting ? publicMeasurement(item) : item), session: summaries.get(sessionId), replayId: ids.get(item.handId) || null };
    bytes += Buffer.byteLength(JSON.stringify(row));
    if (bytes > SESSION_BYTES) break;
    items.push(row);
  }
  return { items, nextCursor: items.length < rows.length ? rows[items.length - 1].handId : null };
}

function save(db, batch) {
  const reports = db.reports ??= [];
  const rows = db.measurements ??= [];
  const incoming = new Map(batch.items.map(item => [item.handId, item]));
  const prior = rows.filter(r => incoming.has(r.handId));
  const replays = db.hands.filter(r => imported(r) && incoming.has(r.handId));
  const seats = { same: 0, moved: 0 };
  countSeats(seats, incoming, new Map([
    ...replays.map(({ handId, replay }) => [handId, { hero: replay.hero, players: replay.stats?.players ?? replay.setup?.seats?.length }]),
    ...prior.map(r => [r.handId, r.stats]),
  ]));
  checkPlayer(seats);
  for (const row of prior) incoming.set(row.handId, keepCards(incoming.get(row.handId), row));
  const keys = new Set(batch.items.map(item => item.observationKey));
  const tables = (db.observations || []).filter(o => keys.has(o.handKey)).flatMap(owners)
    .filter(id => !reports.some(r => r.id === id));
  const matches = [...prior.map(r => r.sessionId), ...replays.map(reviewSession), ...tables];
  const { id, others, existing } = sessionGroup(batch, matches, reports);
  const group = new Set([id, ...others]);
  const hands = rows.filter(row => group.has(row.sessionId)).length + incoming.size - prior.length;
  const saved = progress(batch, id, existing, hands);
  const ledgers = (db.ledgers || []).filter(l => group.has(l.sessionId));
  if (ledgers.length > 1) throw new SessionError(ledgerConflict);
  if (ledgers.length) ledgers[0].sessionId = id;
  if (others.length) reassign(db, ids => ids.map(key => group.has(key) ? id : key));
  const dates = new Map([...replays, ...prior].filter(r => r.playedAt).map(r => [r.handId, r.playedAt]));
  db.reports = [...reports.filter(r => !group.has(r.id)), saved];
  db.measurements = rows.filter(row => !incoming.has(row.handId));
  for (const row of db.measurements) if (group.has(row.sessionId)) row.sessionId = id;
  for (const { handId, stats, name, insight, playedAt, observationKey, importVersion = 0 } of incoming.values()) {
    db.measurements.push({ handId, stats, name, insight, playedAt: dates.get(handId) ?? playedAt ?? null,
      observationKey, importVersion, sessionId: id });
  }
  for (const row of db.hands.filter(imported)) {
    const match = incoming.get(row.handId);
    if (!match && !group.has(reviewSession(row))) continue;
    row.replay.session = replaySession(saved);
    if (match) {
      if (match.name && /^Hand #\S+$/.test(row.name)) row.name = match.name;
      row.playedAt ??= match.playedAt;
      row.replay.playedAt ??= match.playedAt;
      row.replay.observationKey ??= match.observationKey;
      // The user can choose another currency for a game. Its replays follow the report.
      const { setup, stats } = row.replay, { cents, currency } = match.stats;
      if (cents && setup?.cents) for (const part of [setup, stats]) if (part) part.currency = currency;
    }
  }
  const unit = batch.session.currency;
  if (unit) {
    const currency = unit === '$' ? undefined : unit;
    for (const row of db.measurements) if (row.sessionId === id && row.stats.cents) row.stats = { ...row.stats, currency };
    for (const { replay: { setup, stats } } of db.hands.filter(h => imported(h) && reviewSession(h) === id)) {
      if (setup?.cents) for (const part of [setup, stats]) if (part) part.currency = currency;
    }
    for (const row of db.observations || []) if (owners(row).includes(id) && row.unit !== 'chips') row.unit = unit;
  }
  return receipt(saved, hands, batch);
}

function upload(db, batch) {
  const now = Date.now();
  db.uploads = (db.uploads || []).filter(p => new Date(p.expiresAt).getTime() > now);
  if (!batch.uploadId) return save(db, batch);
  const parts = db.uploads.filter(p => p.uploadId === batch.uploadId).sort((a, b) => a.offset - b.offset);
  const discard = () => { db.uploads = db.uploads.filter(p => p.uploadId !== batch.uploadId); };
  const step = uploadStep(batch, parts);
  if (step.publishedId) {
    const saved = db.reports?.find(r => r.id === step.publishedId);
    if (!saved) throw new SessionError('This session changed. Reopen the file and retry.');
    return receipt(saved, db.measurements.filter(r => r.sessionId === saved.id).length, batch);
  }
  if (step.pending) {
    if (step.restart) discard();
    if (!step.duplicate) db.uploads.push({ ...step.header, payload: encodePart(batch.items).toString('base64') });
    return step.pending;
  }
  const items = parts.flatMap(p => decodePart(Buffer.from(p.payload, 'base64'))).concat(batch.items);
  assertUnique(items, new Set());
  if (items.length !== batch.expected) throw new SessionError('Incomplete upload. Please reimport the whole file.');
  const saved = save(db, { ...batch, items });
  discard();
  db.uploads.push({ ...step.header, publishedId: saved.id });
  return saved;
}

export function changeSessions(db, body) {
  const edit = sessionRequest(body);
  if (edit.op === 'check') {
    const keys = new Set(edit.handIds);
    const stored = db.hands.filter(h => keys.has(h.handId)).map(({ id, handId, replay }) =>
      ({ id, handId, hero: replay?.hero ?? null, label: replay?.session?.label, importVersion: replay?.importVersion ?? 0,
        reviewFlags: replay?.reviewFlags, flaggedAt: replay?.flaggedAt }));
    const reports = new Map((db.reports || []).map(r => [r.id, r])), sessions = new Map();
    const add = (id, label, handId, currency) => sessions.set(id, { id, label, legacy: !reports.has(id),
      handIds: [...new Set([...sessions.get(id)?.handIds || [], handId])], currency: sessions.get(id)?.currency ?? currency });
    for (const { handId, replay: { session } } of db.hands.filter(h => imported(h) && keys.has(h.handId))) {
      if (session?.id) add(session.id, session.label, handId);
    }
    // Another part of a saved game can share no deal with the file.
    const [first] = (db.measurements || []).filter(r => r.sessionId === edit.id).map(r => r.handId).sort();
    for (const r of db.measurements || []) if (keys.has(r.handId) || r.handId === first) add(r.sessionId, reports.get(r.sessionId)?.label, r.handId, r.stats.currency);
    const since = s => reports.get(s.id)?.importedAt ?? '~';
    return { existing: stored.map(row => row.handId), stored,
      sessions: [...sessions.values()].sort((a, b) => since(a) < since(b) ? -1 : since(a) > since(b) ? 1 : 0) };
  }
  if (edit.op === 'save') return upload(db, edit);
  const { id } = edit;
  const report = db.reports?.find(r => r.id === id);
  const belongs = h => imported(h) && reviewSession(h) === id;
  const replays = db.hands.filter(belongs);
  const ledger = db.ledgers?.find(l => l.sessionId === id);
  if (edit.op === 'archive') {
    if (!report?.complete) throw new SessionError(archiveConflict);
    const saved = new Set((db.measurements || []).filter(r => r.sessionId === id).map(r => r.handId));
    const chosen = h => belongs(h) && (edit.keepFavorites === false || !h.favorite);
    db.hands = db.hands.filter(h => !chosen(h) || (h.replay.hero !== null && !saved.has(h.handId)));
    const kept = db.hands.filter(chosen).length;
    if (kept) return { success: true, kept };
  } else if (edit.op === 'rename') {
    if (!report && !replays.length && !ledger) throw new SessionError('Session not found.', 404);
    if (report) report.label = edit.label;
    if (ledger) Object.assign(ledger, { label: edit.label, updatedAt: new Date().toISOString() });
    for (const row of replays) row.replay.session.label = edit.label;
  } else {
    db.uploads = (db.uploads || []).filter(p => p.publishedId && p.publishedId !== id);
    db.hands = db.hands.filter(h => !belongs(h));
    db.reports = (db.reports || []).filter(r => r.id !== id);
    db.measurements = (db.measurements || []).filter(r => r.sessionId !== id);
    db.ledgers = (db.ledgers || []).filter(l => l.sessionId !== id);
    reassign(db, ids => ids.filter(key => key !== id));
  }
  return { success: true };
}
