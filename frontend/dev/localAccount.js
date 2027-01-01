// Only mounted by dev/vite.pro.js. All /api requests terminate here, including
// unknown paths. No backend connection, credentials or Stripe client.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { Buffer } from 'node:buffer';
import { env } from 'node:process';
import { isDeepStrictEqual } from 'node:util';
import { STATS_VERSION } from '../src/sessionStats.js';
import {
  checkSeats, directoryResponse, editDirectory, forgetReplayIdentity, hiddenSeats, identityPlan, observationBudget,
  observationFull, observationInputs, resetPlan, seatAssignments, validRef,
} from '../../backend/src/lib/players.ts';
import { isDataReset } from '../../backend/src/lib/pokerData.ts';
import {
  checkedReplay, invalidHand, namedHand, newerReading, pageCursor, previewHero, profileNames, publicHand,
  readCursor as handCursor, ROW_ID, slimRow,
} from '../../backend/src/lib/handStorage.ts';
import { normalizeName, normalizeRangeKeys, validSolveConfig, validSummary } from '../../backend/src/lib/library.ts';
import { isShareKind, MAX_LINK_NAME, newCode, validPayload } from '../../backend/src/lib/shareLinks.ts';
import { validStats } from '../../backend/src/lib/statsValidation.ts';
import { cleanName, storable } from '../../backend/src/lib/text.ts';
import { seedAccount } from './seedAccount.js';
import { changeSessions, hasSession, imported, localSessions, reviewSession } from './localSessions.js';
import { checkSeat, deletedSession, READ_ROWS, replaySession, SESSION_BYTES, staleReview } from '../../backend/src/lib/sessionData.ts';
import {
  bankrollFull, conflict, instant, LEDGER_BYTES, LEDGER_MAX, LEDGER_PAGE, olderLedger, superseded, validDelete, validKey, validSave, validSession,
} from '../../backend/src/lib/bankroll.ts';
import {
  BANK_PAGE, MAX_TRAINING_BODY, TRAINING_PAGE, nextCursor, readCursor, sameReservation, validOperation,
} from '../../backend/src/lib/training.ts';

const user = { id: 'local-pro', email: 'local@pokerlab.test', name: 'Alex', isFixture: true };
const limits = {
  free: { saveCap: 500, shareLinks: 0, ranges: 10, solves: 10 },
  pro: { saveCap: 10000, shareLinks: 500, ranges: 200, solves: 200 },
};
const resourceMap = new Map([
  ['ranges', ['ranges', 'range', limits.pro.ranges]],
  ['solves', ['solves', 'solve', limits.pro.solves]],
  ['share', ['links', 'link', limits.pro.shareLinks]],
  ['searches', ['hands', 'search']],
]);

// Largest request body of each API route. The others take 1 MB.
const KB = 1024;
const bodyBytes = {
  'POST /searches': 100 * KB, 'POST /searches/import': KB * KB, 'PATCH /searches': 8 * KB,
  'POST /ranges': 8 * KB, 'PATCH /ranges': 8 * KB, 'POST /solves': 16 * KB, 'PATCH /solves': 4 * KB,
  'POST /share': 64 * KB, 'PATCH /share': 4 * KB, 'POST /stats/backfill': 192 * KB, 'PATCH /stats/review': KB,
  'POST /sessions': SESSION_BYTES, 'POST /training': MAX_TRAINING_BODY, 'POST /account/data': 4 * KB,
  'POST /bankroll': LEDGER_BYTES, 'DELETE /bankroll': 512,
};

function fail(status, message, code, limit) {
  throw Object.assign(new Error(message), { status, code, limit });
}

async function readBody(req, maxBytes = KB * KB) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > maxBytes) fail(413, 'Payload too large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString();
  if (!text) return {};
  if (req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(text));
  }
  let data;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return data !== undefined && storable(data) ? data : fail(400, 'Invalid JSON');
}

function resolveNames(db, rows) {
  const names = profileNames(db.profiles || []);
  return rows.map(row => namedHand(row, names));
}

function page(rows, params, key, size) {
  const cursor = params.get('cursor'), limit = Number(params.get('limit'));
  const start = cursor ? rows.findIndex(h => h.id === cursor) + 1 : 0;
  if (cursor && !start) fail(409, staleReview);
  const count = size === 100 ? (limit === 500 ? 500 : 100) : limit >= 1 ? Math.min(200, Math.floor(limit)) : size;
  const items = rows.slice(start, start + count);
  return { [key]: items, nextCursor: start + count < rows.length ? items.at(-1).id : null };
}

// The columns the API stores. It ignores anything else in a request.
function handRow({ handId, name, players, board, odds, playerNames, scenario, isReplay, replay, favorite }) {
  return {
    handId: handId || null, name: name == null ? null : cleanName(name), players, board, odds,
    playerNames: playerNames ?? null, scenario: scenario ?? null, isReplay: !!isReplay, replay: checkedReplay(replay),
    favorite: !!favorite, playedAt: instant(replay?.playedAt) ? replay.playedAt : null,
  };
}

// Two IDs that sat in one hand belong to different players.
function checkReplaySeats(replay, owners) {
  if (Array.isArray(replay?.refs)) checkSeats(replay.refs.filter((ref, i) =>
    owners.has(ref) && !replay.setup?.seats?.[i]?.sittingOut && replay.setup?.seats?.[i]?.stack !== 0), owners);
}
function refuseSharedSeats(db, items) {
  const owners = seatAssignments(db.profiles || []);
  try { for (const { replay } of items) checkReplaySeats(replay, owners); }
  catch (error) { fail(error.status, error.message, 'session_conflict'); }
}

const usage = used => ({ plan: 'pro', cap: limits.pro.saveCap, used, atCap: used >= limits.pro.saveCap });

function saveHands(db, items, preserveExisting = false, reported = false) {
  if (typeof preserveExisting !== 'boolean' || !Array.isArray(items) || !items.length ||
      items.length > (preserveExisting ? 100 : 25)) fail(400, 'Invalid batch');
  for (const item of items) {
    const problem = invalidHand(item);
    if (problem) fail(400, problem);
  }
  const seen = new Map(db.hands.map(h => [h.handId, h.id]));
  const measured = new Map((db.measurements || []).map(h => [h.handId, h]));
  const cap = limits.pro.saveCap;
  const added = [];
  const stored = new Map();
  for (const item of items) {
    const handId = item?.handId;
    if (preserveExisting && (typeof handId !== 'string' || !handId.trim() || handId.length > 100 ||
        handId.includes('\0') || stored.has(handId))) fail(400, 'Each item needs a unique handId');
    if (handId && seen.has(handId)) {
      const original = db.hands.find(h => h.id === seen.get(handId));
      const saved = original?.replay, incoming = checkedReplay(item.replay);
      const reading = preserveExisting && original?.isReplay && item.isReplay && newerReading(saved, incoming);
      if (reading) {
        delete saved.heroAbsent;
        Object.assign(saved, reading);
        Object.assign(original, { players: item.players, board: item.board });
      }
      if (preserveExisting && original?.isReplay && item.isReplay && saved && Array.isArray(incoming?.actions)
        && saved.setup?.bb === incoming.setup?.bb && saved.setup?.seats?.length === incoming.setup?.seats?.length
        && JSON.stringify(saved.actions) === JSON.stringify(incoming.actions)
        && JSON.stringify(saved.board) === JSON.stringify(incoming.board)) {
        if (!original.playedAt && incoming.playedAt) original.playedAt = saved.playedAt = incoming.playedAt;
        if (!saved.refs && Array.isArray(incoming.refs)) {
          saved.refs = incoming.refs;
          saved.observationKey = incoming.observationKey;
        }
        if (!Number.isInteger(saved.hero) && Number.isInteger(incoming.hero)) {
          saved.setup.seats[incoming.hero].cards = incoming.setup.seats[incoming.hero].cards;
          Object.assign(saved, { hero: incoming.hero, heroAbsent: false, stats: incoming.stats });
        }
      }
      stored.set(handId, { handId, id: seen.get(handId), duplicate: true });
      continue;
    }
    if (preserveExisting && item.isReplay && item.replay && measured.has(handId)) {
      const match = measured.get(handId);
      try { checkSeat(match, item.replay.hero); }
      catch (error) { fail(error.status, error.message, 'session_conflict'); }
      item.replay.session = replaySession(db.reports.find(r => r.id === match.sessionId));
    } else if (preserveExisting && reported && item.isReplay && item.replay) fail(409, deletedSession, 'session_conflict');
    const createdAt = new Date(Date.now() - items.length + added.length).toISOString();
    const id = randomUUID().replaceAll('-', '');
    added.push({ ...handRow(item), id, createdAt, lastAccessedAt: createdAt });
    if (handId) {
      seen.set(handId, id);
      stored.set(handId, { handId, id, duplicate: false });
    }
  }
  const duplicates = items.length - added.length;
  if (preserveExisting) refuseSharedSeats(db, items);
  if (preserveExisting && db.hands.length + added.length > cap) {
    const used = db.hands.length;
    if (used > cap) fail(409, 'History exceeds your plan. Make space before saving.', 'over_cap', usage(used));
    fail(409, 'Select fewer hands or make space before saving.', 'history_full', usage(used));
  }
  db.hands.unshift(...added.reverse());
  if (preserveExisting) {
    return { saved: added.length, duplicates, dropped: 0, stored: [...stored.values()], limit: usage(db.hands.length) };
  }
  if (db.hands.length > cap) {
    // Only unstarred calculator hands make room. New hands that still don't fit are dropped.
    const excess = db.hands.length - cap;
    const gone = new Set(db.hands.filter(h => !h.favorite && !h.isReplay)
      .sort((a, b) => a.lastAccessedAt.localeCompare(b.lastAccessedAt)).slice(0, excess));
    for (const row of [...added].reverse()) if (gone.size < excess) gone.add(row);
    db.hands = db.hands.filter(row => !gone.has(row));
  }
  const saved = added.filter(row => db.hands.includes(row)).length;
  return { search: added[0], saved, duplicates, dropped: added.length - saved, limit: usage(db.hands.length) };
}

const reviewId = /^[a-zA-Z0-9_-]{1,100}$/;
const uploaded = (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id);

function reviewPage(db, params) {
  const session = params.get('session'), cursor = params.get('cursor');
  if ((cursor && !reviewId.test(cursor)) || (session && !reviewId.test(session) && !/^day:\d{4}-\d\d-\d\d$/.test(session))) {
    fail(400, 'Invalid review filter');
  }
  const rows = db.hands.filter(imported).sort(uploaded);
  if (params.get('sessions') === '1') {
    const index = new Map();
    for (const row of rows) {
      const id = reviewSession(row);
      const { label } = row.replay.session || {};
      const at = row.playedAt || row.replay.playedAt || null;
      if (!index.has(id)) index.set(id, { id, label: label ?? null, at, playedAt: at, importedAt: row.createdAt, hands: 0 });
      const session = index.get(id);
      if (at && (!session.at || at < session.at)) session.at = session.playedAt = at;
      if (row.createdAt > session.importedAt) session.importedAt = row.createdAt;
      session.hands++;
    }
    return { sessionHistory: true, sessions: [...index.values()].sort((a, b) => (b.at || "").localeCompare(a.at || "")), previewLimit: null };
  }
  const filtered = session ? rows.filter(row => reviewSession(row) === session) : rows;
  if (cursor && !filtered.some(h => h.id === cursor)) fail(409, staleReview);
  const result = page(filtered, params, 'hands', 100);
  result.hands = resolveNames(db, result.hands).map(({ id, handId, name, createdAt, playedAt, favorite, replay: { stats: _stats, opp: _opp, ...replay } }) =>
    ({ id, handId, name, createdAt, importedAt: createdAt, playedAt: playedAt || null, favorite: !!favorite, replay }));
  return { ...result, previewLimit: null, sessionHistory: true };
}

const trainingStatus = { plan: 'pro', remaining: null };

function trainingPage(db, params) {
  const cursor = readCursor(params.get('cursor'));
  if (!cursor) fail(400, 'Invalid training request.', 'invalid_training');
  const { sessions = [], bank = [] } = db.training || {};
  const history = sessions.filter(s => s.summary).sort((a, b) =>
    b.finishedAt.localeCompare(a.finishedAt) || b.id.localeCompare(a.id));
  const due = [...bank].sort((a, b) => Date.parse(a.due) - Date.parse(b.due) || a.key.localeCompare(b.key));
  function part(rows, field, position, size) {
    if (position === null) return [];
    const start = position ? rows.findIndex(row => row[field] === position[1]) + 1 : 0;
    if (position && !start) return [];
    return rows.slice(start, start + size + 1);
  }
  const completed = part(history, 'id', cursor.history, TRAINING_PAGE);
  const items = part(due, 'key', cursor.bank, BANK_PAGE);
  return {
    ...trainingStatus,
    resetIn: 86400000 - Date.now() % 86400000,
    history: completed.slice(0, TRAINING_PAGE).map(session => session.summary),
    ...(cursor.history === undefined && { months: [] }),
    bank: items.slice(0, BANK_PAGE), saved: bank.length,
    nextCursor: nextCursor(
      completed.length > TRAINING_PAGE ? [completed[TRAINING_PAGE - 1].finishedAt, completed[TRAINING_PAGE - 1].id] : null,
      items.length > BANK_PAGE ? [new Date(items[BANK_PAGE - 1].due).toISOString(), items[BANK_PAGE - 1].key] : null,
    ),
  };
}

function updateTraining(db, body) {
  if (!validOperation(body)) fail(400, 'Invalid training request.', 'invalid_training');
  const data = db.training ??= { sessions: [], bank: [] };
  const prior = data.sessions.find(session => session.id === body.id);
  if (body.op === 'start') {
    if (prior && !sameReservation(prior, body)) fail(409, 'Training session ID already used.', 'session_conflict');
    if (!prior) data.sessions.push(body);
  } else if (body.op === 'remove') {
    data.bank = data.bank.filter(item => item.key !== body.key);
  } else {
    if (!prior) fail(404, 'Start this training session first.', 'session_not_found');
    if (prior.mode !== body.summary.mode || prior.count < body.summary.count) {
      fail(400, 'Invalid training request.', 'invalid_training');
    }
    if (prior.summary) return trainingStatus;
    const bank = new Map(data.bank.map(item => [item.key, item]));
    for (const { key, item } of body.changes) {
      const gone = item?.ref.handId && !db.hands.some(h => h.id === item.ref.handId && h.isReplay);
      if (item) bank.set(key, gone ? { ...item, archived: true } : item);
      else bank.delete(key);
    }
    prior.summary = body.summary;
    prior.finishedAt = new Date().toISOString();
    data.bank = [...bank.values()];
  }
  return trainingStatus;
}

function ledgerRequest(db, params, method, body) {
  const items = db.ledgers || [];
  if (method === 'GET') {
    const key = params.get('key'), cursor = params.get('cursor'), session = params.get('session');
    if ((key !== null && !validKey(key)) || (cursor !== null && !validKey(cursor)) ||
        (session !== null && !validSession(session)) || [key, cursor, session].filter(Boolean).length > 1) fail(400, 'Invalid bankroll request.');
    const rows = items.filter(r => (!session || r.sessionId === session) && (!key || r.key === key) && (!cursor || r.key > cursor))
      .sort((a, b) => a.key.localeCompare(b.key));
    const records = rows.slice(0, LEDGER_PAGE);
    return { plan: 'pro', records, nextCursor: records.length < rows.length ? records.at(-1).key : null };
  }
  if (method === 'DELETE') {
    if (!validDelete(body)) fail(400, 'Invalid bankroll request.');
    if (!items.some(r => r.key === body.key)) return { deleted: true };
    db.ledgers = items.filter(r => r.key !== body.key || r.updatedAt !== body.version);
    if (db.ledgers.length === items.length) fail(409, conflict);
    return { deleted: true };
  }
  if (!validSave(body)) fail(400, 'Invalid bankroll request.');
  const { record, version } = body;
  const prior = items.find(r => r.key === record.key);
  if (prior && !record.opponents.length) record.opponents = prior.opponents;
  const { createdAt: _created, updatedAt: _updated, ...saved } = prior ?? {};
  if (isDeepStrictEqual(saved, record)) return { saved: true };
  if (record.sessionId && record.sessionId !== prior?.sessionId && !hasSession(db, record.sessionId)) {
    fail(409, 'This session is no longer in your library.');
  }
  if (!prior && items.length >= LEDGER_MAX) fail(409, bankrollFull);
  if (prior && olderLedger(prior, record)) fail(409, superseded);
  if ((prior?.updatedAt ?? null) !== version ||
      (record.sessionId && items.some(r => r !== prior && r.sessionId === record.sessionId))) fail(409, conflict);
  const updatedAt = new Date(Math.max(Date.now(), prior ? Date.parse(prior.updatedAt) + 1 : 0)).toISOString();
  db.ledgers = [...items.filter(r => r !== prior), { ...record, createdAt: prior?.createdAt || updatedAt, updatedAt }];
  return { saved: true };
}

// Keep anonymous self seats in position for historical "against you" reads.
const maskedSeats = (hand, reset) => hand.seats.map(s =>
  reset.refs.has(s.ref) ? { ref: null, stats: [], self: true } : s);

function resetAccount(db, body) {
  if (isDataReset(body)) {
    // Persist an empty workspace. Removing the file would reseed demo data on restart.
    return { hands: [], ranges: [], solves: [], links: [] };
  }
  if (body?.op !== 'unlinkSelf' && body?.op !== 'resetIdentity') fail(400, 'Invalid data reset request.');
  const reset = identityPlan(db.profiles || [], body);
  return {
    ...db, profiles: reset.kept,
    hands: db.hands.map(row => forgetReplayIdentity(row, reset)),
    observations: (db.observations || []).map(hand => ({ ...hand, seats: maskedSeats(hand, reset) })),
  };
}

const need = (value, what) => value || fail(400, 'Invalid ' + what);
function linkName(name) {
  if (typeof name !== 'string' || name.length > MAX_LINK_NAME) fail(400, 'Invalid name');
  return cleanName(name).trim() || null;
}
const linkRow = ({ code, kind, name, views, createdAt }) => ({ code, kind, name: name ?? null, views: views || 0, createdAt });

// A new row and an edit hold only what passed the checks of the API.
const newRow = {
  ranges: b => ({ name: need(normalizeName(b?.name), 'name'), keys: need(normalizeRangeKeys(b?.keys), 'range') }),
  solves: b => ({ name: need(normalizeName(b?.name), 'name'), config: need(validSolveConfig(b?.config) && b.config, 'solve'),
    summary: need(validSummary(b?.summary) && b.summary, 'summary') }),
  links: b => ({ kind: need(isShareKind(b?.kind) && b.kind, 'kind'),
    payload: need(validPayload(b.kind, b.payload) && b.payload, 'payload'), name: linkName(b.name ?? ''), views: 0 }),
};
const edits = {
  hands: b => ({
    ...(typeof b?.favorite === 'boolean' && { favorite: b.favorite }),
    ...(typeof b?.name === 'string' && b.name.length <= 200 && { name: cleanName(b.name) }),
    ...(b?.touch === true && { lastAccessedAt: new Date().toISOString() }),
  }),
  ranges: b => ({
    ...(b?.name !== undefined && { name: need(normalizeName(b.name), 'name') }),
    ...(b?.keys !== undefined && { keys: need(normalizeRangeKeys(b.keys), 'range') }),
  }),
  solves: b => ({ name: need(normalizeName(b?.name), 'name') }),
  links: b => ({ name: linkName(b?.name) }),
};

function accountRequest(db, { pathname, searchParams }, method, body) {
  const route = method + ' ' + pathname;
  switch (route) {
    case 'GET /players': return directoryResponse(db.profiles || [], true);
    case 'POST /players': {
      const reset = resetPlan(db.profiles || [], body);
      db.profiles = reset?.kept ?? editDirectory(db.profiles || [], body, true);
      const refs = seatAssignments(db.profiles);
      if (reset?.all) db.observations = [];
      for (const hand of db.observations || []) {
        // A profile that stays keeps its seats. They still show who sat together.
        if (reset) hand.seats = hand.seats.map(s => reset.refs.has(s.ref) ? { ref: refs.has(s.ref) ? s.ref : null, stats: [] } : s);
        checkSeats(hand.seats.map(s => s.ref).filter(Boolean), refs);
      }
      for (const hand of db.hands) {
        if (reset && hand.isReplay && hand.replay) {
          const mask = hiddenSeats(hand.replay, reset);
          if (mask) {
            hand.replay.hiddenOpponents = mask.hidden;
            const opp = hand.replay.stats?.opp;
            if (opp && reset.all) hand.replay.stats.opp = {};
            else if (opp) for (const name of mask.labels) delete opp[name];
          }
        }
        checkReplaySeats(hand.replay, refs);
      }
      return directoryResponse(db.profiles, true);
    }
    case 'POST /observations': {
      const hands = observationInputs(body);
      if (searchParams.get('reported') === '1' && hands.some(h => !db.reports?.some(r => r.id === h.sessionId))) {
        fail(409, deletedSession, 'session_conflict');
      }
      const dropped = new Set(body.uncounted);
      const rows = db.observations = (db.observations || []).filter(h => !dropped.has(h.handKey));
      const seen = new Map(rows.map(h => [h.handKey, h]));
      const refs = seatAssignments(db.profiles || []);
      const version = seats => seats.find(s => s.stats.length)?.stats[0] ?? 0;
      let added = 0;
      for (const h of hands) {
        checkSeats(h.seats.map(s => s.ref), refs);
        if (seen.has(h.handKey)) {
          const prior = seen.get(h.handKey);
          prior.playedAt ??= h.playedAt;
          if (version(prior.seats) <= version(h.seats)) {
            if ([...prior.seats, ...h.seats].every(s => s.stats.length)) Object.assign(prior, { seats: h.seats, format: h.format });
            prior.unit = h.unit ?? prior.unit;
          }
          if (h.sessionId !== prior.sessionId && !prior.memberships?.includes(h.sessionId)) {
            (prior.memberships ??= []).push(h.sessionId);
          }
          continue;
        }
        seen.set(h.handKey, h);
        rows.push(h);
        added++;
      }
      const cap = observationBudget(env.POKERLAB_MAX_OBSERVATIONS);
      if (added && cap !== null && rows.length > cap) observationFull(cap);
      return { added, duplicates: hands.length - added };
    }
    case 'GET /observations': {
      const cursor = searchParams.get('cursor'), sessionId = searchParams.get('sessionId');
      if ((cursor !== null && !validRef(cursor)) || (sessionId !== null && !validSession(sessionId))) {
        fail(400, 'Invalid observation filter.');
      }
      const rows = (db.observations || []).filter(h => (!cursor || h.handKey > cursor) &&
        (!sessionId || h.sessionId === sessionId || h.memberships?.includes(sessionId)))
        .sort((a, b) => a.handKey.localeCompare(b.handKey));
      const hands = rows.slice(0, READ_ROWS).map(({ memberships: _memberships, ...hand }) =>
        ({ ...hand, seats: hand.seats.map(s => s.stats.length || s.self ? s : { ref: null, stats: [] }) }));
      return { hands, nextCursor: rows.length > READ_ROWS ? hands.at(-1).handKey : null };
    }
    case 'GET /bankroll':
    case 'POST /bankroll':
    case 'DELETE /bankroll': return ledgerRequest(db, searchParams, method, body);
    case 'GET /training': return trainingPage(db, searchParams);
    case 'POST /training': return updateTraining(db, body);
    case 'GET /sessions': return localSessions(db, searchParams);
    case 'POST /sessions': return changeSessions(db, body);
    case 'GET /export':
      if (searchParams.get('reports') === '1') return localSessions(db, searchParams, true);
      return { sessionHistory: true, ...page(db.hands.map(publicHand).sort((a, b) => a.id.localeCompare(b.id)), searchParams, 'hands', 100) };
    case 'GET /searches': {
      const shown = row => row.playedAt || row.createdAt;
      const order = (a, b) => shown(b).localeCompare(shown(a)) || uploaded(a, b);
      const cursor = searchParams.get('cursor'), last = cursor && JSON.parse(JSON.stringify(handCursor(cursor)));
      if (cursor && !last) fail(409, staleReview);
      const rows = db.hands.filter(h => (searchParams.get('starred') !== '1' || h.favorite) && (!last || order(last, h) < 0)).sort(order);
      const limit = Number(searchParams.get('limit')), count = limit >= 1 ? Math.min(200, Math.floor(limit)) : 60, end = rows[count - 1];
      return {
        searches: resolveNames(db, rows.slice(0, count)).map(({ handId: _handId, ...row }) =>
          slimRow({ ...row, importedAt: row.createdAt })),
        nextCursor: rows.length > count ? pageCursor({
          id: end.id, createdAt: new Date(end.createdAt), playedAt: end.playedAt && new Date(end.playedAt),
        }) : null,
      };
    }
    case 'POST /searches': {
      const { id, scenario, isReplay, favorite } = body ?? {};
      if (scenario != null && (typeof scenario !== 'string' || scenario.length > 16384)) fail(400, 'Invalid scenario');
      const row = id != null && db.hands.find(h => h.id === id);
      if (id != null && !row && (typeof id !== 'string' || !ROW_ID.test(id))) fail(400, 'Invalid id');
      const item = { ...body, handId: null }, problem = invalidHand(item);
      if (problem) fail(400, problem);
      refuseSharedSeats(db, [item]);
      // The same hand again updates its row. An autosave leaves a starred row alone and adds a new one.
      if (row && !row.isReplay === !isReplay && (favorite || !row.favorite)) {
        const { handId: _handId, name, playedAt, ...fields } = handRow(item);
        Object.assign(row, fields, name && { name }, playedAt && { playedAt }, { lastAccessedAt: new Date().toISOString() });
        return { search: row, limit: usage(db.hands.length) };
      }
      // Only an unstarred calculator hand may make room for another.
      if (db.hands.length >= limits.pro.saveCap) {
        const [oldest] = db.hands.filter(h => !h.favorite && !h.isReplay).sort((a, b) => a.lastAccessedAt.localeCompare(b.lastAccessedAt));
        if (!oldest) fail(409, 'Your library is full. Delete hands or archive a session to make space.', 'history_full');
        db.hands.splice(db.hands.indexOf(oldest), 1);
      }
      const { search, limit } = saveHands(db, [item]);
      if (id && !row) search.id = id;
      return { search, limit };
    }
    case 'POST /searches/import': {
      const { search: _search, ...result } = saveHands(db, body?.items, body?.preserveExisting, body?.reported === true);
      return result;
    }
    case 'DELETE /searches': {
      const count = db.hands.length;
      db.hands = db.hands.filter(row => row.favorite);
      return { deleted: count - db.hands.length };
    }
    case 'GET /stats/review': return reviewPage(db, searchParams);
    case 'PATCH /stats/review': {
      const { id, hero, flagged } = body ?? {};
      if (typeof id !== 'string' || !reviewId.test(id) || !Number.isInteger(hero) ||
          hero < 0 || hero > 9 || typeof flagged !== 'boolean') fail(400, 'Invalid review flag');
      const row = db.hands.find(h => h.id === id && imported(h));
      const seats = row?.replay.setup?.seats;
      if (!Array.isArray(seats) || !seats[hero]) fail(404, 'Hand or seat not found');
      const flags = row.replay.reviewFlags || {};
      if (flagged) flags[hero] = true;
      else delete flags[hero];
      row.replay.reviewFlags = flags;
      const stamps = row.replay.flaggedAt ??= {};
      if (flagged) stamps[hero] = new Date().toISOString();
      else delete stamps[hero];
      return { id, hero, flagged };
    }
    case 'GET /stats/hands': {
      const rows = db.hands.filter(h => h.isReplay && h.replay && (h.handId || !h.name?.startsWith('Replay'))).sort(uploaded);
      const cursor = searchParams.get('cursor');
      if (cursor && !rows.some(h => h.id === cursor)) fail(409, staleReview);
      const { hands, nextCursor } = page(rows, searchParams, 'hands', 100);
      return {
        hands: resolveNames(db, hands).map(({ id, handId, createdAt, playedAt, name, replay }, i) => {
          const unknown = previewHero(replay).hero === null;
          return {
            id, handId, createdAt, importedAt: createdAt, playedAt: playedAt || null, name, session: replay.session ?? null,
            ...(validRef(replay.observationKey) && { observationKey: replay.observationKey }),
            stats: unknown ? null : replay.stats ?? null,
            // The new counters are stored by seat name, so send the saved names.
            replay: unknown || replay.stats?.v >= STATS_VERSION ? undefined : hands[i].replay,
          };
        }), nextCursor, sessionHistory: true,
      };
    }
    case 'POST /stats/backfill': {
      const items = body?.items;
      if (!Array.isArray(items) || !items.length || items.length > 100 ||
          !items.every(it => typeof it?.id === 'string' && validStats(it.stats))) fail(400, 'Invalid items');
      const rows = new Map(db.hands.filter(h => h.isReplay && h.replay).map(h => [h.id, h.replay]));
      const found = items.filter(it => rows.has(it.id));
      for (const { id, stats } of found) rows.get(id).stats = stats;
      return { updated: found.length };
    }
    default: break;
  }

  const [, resource, id, tail] = pathname.split('/');
  if (!resourceMap.has(resource) || tail != null) fail(404, 'Unavailable in Local Pro');
  const [list, item, cap] = resourceMap.get(resource);
  const rows = db[list];
  if (!id && method === 'GET') return { [list]: list === 'links' ? rows.map(linkRow) : rows };
  if (!id && method === 'POST') {
    const fields = newRow[list](body);
    const same = list === 'links' ? ['kind', 'payload'] : Object.keys(fields);
    // A repeated save returns the row that it already stored.
    const saved = rows.find(r => same.every(k => isDeepStrictEqual(r[k], fields[k])));
    if (saved) return list === 'links' ? { link: linkRow(saved), existing: true } : { [item]: saved };
    if (rows.length >= cap) {
      if (list === 'links') fail(409, 'Link limit reached. Delete some old links first.');
      throw Object.assign(new Error(`Saved ${item} limit reached (${cap} on Pro)`), { status: 409, code: 'limit_reached', plan: 'pro', cap });
    }
    const createdAt = new Date().toISOString();
    const row = { ...(list === 'links' ? { code: newCode() } : { id: randomUUID() }), ...fields, createdAt };
    if (list === 'ranges') row.updatedAt = createdAt;
    rows.unshift(row);
    return { [item]: list === 'links' ? linkRow(row) : row };
  }
  const index = rows.findIndex(row => (row.code || row.id) === id);
  if (!id || index === -1) fail(404, 'Item not found');
  const row = rows[index];
  if (method === 'DELETE') {
    rows.splice(index, 1);
    return list === 'hands' ? { message: 'Search deleted successfully' } : { ok: true };
  }
  if (method === 'PATCH') {
    const fields = edits[list](body);
    if (!Object.keys(fields).length) fail(400, 'No valid fields to update');
    Object.assign(row, fields);
    if (list === 'ranges') { // last changed first
      row.updatedAt = new Date().toISOString();
      rows.unshift(...rows.splice(index, 1));
    }
    if (list !== 'hands') return { ok: true };
  } else if (method !== 'GET' || list === 'ranges' || list === 'solves') fail(405, 'Unsupported method');
  // The only account owns every link, and its own visits don't count as views.
  if (list === 'links') return { kind: row.kind, payload: row.payload };
  const { importedAt: _importedAt, ...search } = resolveNames(db, [row])[0];
  return { search };
}

export function localAccount(file) {
  // A single private developer workspace. Persist edits outside the web root,
  // atomically, and only publish them in memory once the write succeeds.
  let db = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : seedAccount();
  let signedIn = true;
  const csrfToken = randomUUID();
  return async (req, res) => {
    const json = (data, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    };
    try {
      const { host, origin } = req.headers;
      const local = 'http://' + host;
      if (req.socket.remoteAddress !== '127.0.0.1' || host !== '127.0.0.1:' + req.socket.localPort ||
          req.headers['sec-fetch-site'] === 'cross-site' || (origin && origin !== local) ||
          (req.method !== 'GET' && origin !== local)) {
        fail(403, 'Local access only');
      }
      const url = new URL(req.url, local);
      const route = req.method + ' ' + url.pathname;
      if (route === 'GET /auth/session') return json(signedIn ? { user } : {});
      if (route === 'GET /auth/providers') return json({ local: { id: 'local' } });
      if (route === 'GET /auth/csrf') return json({ csrfToken });
      if (route === 'GET /billing/status') {
        const plan = signedIn ? 'pro' : 'free';
        return json({ ...(!signedIn && { signedIn }), plan, interval: null, expiresAt: null, saved: signedIn ? db.hands.length : 0,
          saveCap: limits[plan].saveCap, hasCustomer: false, billingEnabled: true, limits });
      }
      if (route === 'POST /auth/signin/local' || route === 'POST /auth/signout') {
        if ((await readBody(req)).csrfToken !== csrfToken) fail(403, 'Please reload the page');
        signedIn = route.endsWith('/local');
        if (signedIn) {
          res.writeHead(303, { Location: '/calculator' });
          return res.end();
        }
        return json({});
      }
      if (url.pathname.startsWith('/billing/') || url.pathname.startsWith('/auth/') || url.pathname === '/recovery') {
        fail(403, 'Billing and real accounts are disabled in Local Pro.');
      }
      if (!signedIn && !/^GET \/share\/./.test(route)) fail(401, 'Please sign in to Local Pro');
      if (req.method === 'GET') return json(accountRequest(db, url, req.method));
      const resetting = route === 'POST /account/data';
      if (resetting) {
        const site = req.headers['sec-fetch-site'];
        if (site && site !== 'same-origin') fail(403, 'Forbidden');
        if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') fail(415, 'Expected JSON.');
        if (req.headers['x-pokerlab-account'] !== user.id) fail(409, 'Your account changed. Refresh the page and try again.');
      }
      const body = await readBody(req, bodyBytes[route] ?? bodyBytes[route.slice(0, route.lastIndexOf('/'))]);
      if (!signedIn) fail(401, 'Please sign in to Local Pro');
      if (route === 'POST /sessions' && body?.op === 'check') return json(changeSessions(db, body));
      const next = resetting ? resetAccount(db, body) : structuredClone(db);
      const response = resetting ? { ok: true } : accountRequest(next, url, req.method, body);
      if (next.training && (url.pathname.startsWith('/searches') || url.pathname === '/sessions')) {
        const hands = new Set(next.hands.map(row => row.id));
        for (const item of next.training.bank) if (item.ref.handId && !hands.has(item.ref.handId)) item.archived = true;
      }
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
      renameSync(file + '.tmp', file);
      db = next;
      return json(response);
    } catch (error) {
      const message = error.status ? error.message : 'Could not update Local Pro';
      return json({ error: message, code: error.code, limit: error.limit, cap: error.cap, plan: error.plan }, error.status || 500);
    }
  };
}
