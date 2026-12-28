// Dev fixture for the same report and optional replay lifecycle as Postgres.
import { Buffer } from 'node:buffer';
import { assertUnique, decodePart, encodePart, uploadStep } from '../../backend/src/lib/sessionUpload.ts';
import { validSession } from '../../backend/src/lib/bankroll.ts';
import {
  archiveConflict, checkSeat, ledgerConflict, progress, publicMeasurement, publicSession, receipt, replaySession,
  sessionGroup, sessionIndex, sessionRequest, SessionError, SESSION_BYTES, SESSION_PAGE, validDeal,
} from '../../backend/src/lib/sessionData.ts';

export const imported = h => h.isReplay && h.replay && (h.handId || h.replay.session);
export const reviewSession = h => /^[a-zA-Z0-9_-]{1,100}$/.test(h.replay.session?.id ?? '')
  ? h.replay.session.id : 'day:' + h.createdAt.slice(0, 10);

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
  for (const { sessionId: id } of db.measurements || []) counts.set(id, (counts.get(id) || 0) + 1);
  const ledgers = (db.ledgers || []).filter(l => l.sessionId).map(l => ({
    id: l.sessionId, label: l.label, ledger: true, playedAt: l.start, importedAt: l.createdAt,
  }));
  return sessionIndex([...replays.values(), ...ledgers, ...tables.values()],
    (db.reports || []).map(s => ({ ...s, hands: counts.get(s.id) || 0 })));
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
  for (const { sessionId, ...item } of rows.slice(0, SESSION_PAGE)) {
    const row = { ...(exporting ? publicMeasurement(item) : item), session: summaries.get(sessionId), replayId: ids.get(item.handId) || null };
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
  for (const row of prior) checkSeat(incoming.get(row.handId), row.stats.hero);
  for (const row of replays) checkSeat(incoming.get(row.handId), row.replay.hero ?? row.replay.stats?.hero);
  const matches = [...prior.map(r => r.sessionId), ...replays.map(reviewSession)];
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
  for (const { handId, stats, name, insight, playedAt, observationKey } of batch.items) {
    db.measurements.push({ handId, stats, name, insight, playedAt: dates.get(handId) ?? playedAt ?? null,
      observationKey, sessionId: id });
  }
  for (const row of db.hands.filter(imported)) {
    const match = incoming.get(row.handId);
    if (!match && !group.has(reviewSession(row))) continue;
    row.replay.session = replaySession(saved);
    if (match) {
      row.playedAt ??= match.playedAt;
      row.replay.playedAt ??= match.playedAt;
      row.replay.observationKey ??= match.observationKey;
    }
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
      ({ id, handId, reviewFlags: replay?.reviewFlags, flaggedAt: replay?.flaggedAt }));
    return { existing: stored.map(row => row.handId), stored };
  }
  if (edit.op === 'save') return upload(db, edit);
  const { id } = edit;
  const report = db.reports?.find(r => r.id === id);
  const belongs = h => imported(h) && reviewSession(h) === id;
  const replays = db.hands.filter(belongs);
  const ledger = db.ledgers?.find(l => l.sessionId === id);
  const table = db.observations?.some(o => owners(o).includes(id));
  if (edit.op === 'archive') {
    const saved = new Set((db.measurements || []).filter(r => r.sessionId === id).map(r => r.handId));
    if (!report?.complete || replays.some(h => !saved.has(h.handId))) throw new SessionError(archiveConflict);
    db.hands = db.hands.filter(h => !belongs(h) || (edit.keepFavorites !== false && h.favorite));
  } else if (!report && !replays.length && !ledger && !(table && edit.op === 'delete')) {
    throw new SessionError('Session not found.', 404);
  } else if (edit.op === 'rename') {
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
