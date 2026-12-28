// Only mounted by dev/vite.pro.js. All /api requests terminate here, including
// unknown paths. No backend connection, credentials or Stripe client.
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { Buffer } from 'node:buffer';
import { env } from 'node:process';
import { STATS_VERSION } from '../src/sessionStats.js';
import {
  checkSeats, directoryResponse, editDirectory, forgetReplayIdentity, hiddenSeats, identityPlan, observationBudget,
  observationFull, observationInputs, PAGE_HANDS, resetPlan, seatAssignments, validRef,
} from '../../backend/src/lib/players.ts';
import { isDataReset } from '../../backend/src/lib/pokerData.ts';
import { namedHand, previewHero, profileNames, publicHand } from '../../backend/src/lib/handStorage.ts';
import { seedAccount } from './seedAccount.js';
import { changeSessions, imported, localSessions, reviewSession } from './localSessions.js';
import { checkSeat, replaySession, SESSION_BYTES, staleReview } from '../../backend/src/lib/sessionData.ts';
import {
  conflict, LEDGER_BYTES, LEDGER_PAGE, olderLedger, superseded, validDelete, validKey, validSave, validSession,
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

function fail(status, message, code, limit) {
  throw Object.assign(new Error(message), { status, code, limit });
}

async function readBody(req, maxBytes = 1024 * 1024) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > maxBytes) fail(413, 'Batch too large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString();
  if (!text) return {};
  if (req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(text));
  }
  try { return JSON.parse(text); } catch { fail(400, 'Invalid JSON'); }
}

function resolveNames(db, rows) {
  const names = profileNames(db.profiles || []);
  return rows.map(row => namedHand(row, names));
}

function page(rows, params, key, size) {
  const cursor = params.get('cursor');
  const start = cursor ? rows.findIndex(h => h.id === cursor) + 1 : 0;
  const count = Math.min(size === 100 ? 500 : 200, Math.max(1, Math.floor(Number(params.get('limit')) || size)));
  const items = rows.slice(start, start + count);
  return { [key]: items, nextCursor: start + count < rows.length ? items.at(-1).id : null };
}

function saveHands(db, items, preserveExisting = false) {
  if (typeof preserveExisting !== 'boolean' || !Array.isArray(items) || !items.length ||
      items.length > (preserveExisting ? 100 : 25)) fail(400, 'Invalid batch');
  const seen = new Map(db.hands.map(h => [h.handId, h.id]));
  const measured = new Map((db.measurements || []).map(h => [h.handId, h]));
  const cap = limits.pro.saveCap;
  const limit = used => ({ plan: 'pro', cap, used, atCap: used >= cap });
  const added = [];
  const stored = new Map();
  for (const item of items) {
    const handId = item?.handId;
    if (preserveExisting && (typeof handId !== 'string' || !handId.trim() || handId.length > 100 ||
        handId.includes('\0') || stored.has(handId))) fail(400, 'Each item needs a unique handId');
    if (handId && seen.has(handId)) {
      const original = db.hands.find(h => h.id === seen.get(handId));
      const saved = original?.replay, incoming = item.replay;
      if (preserveExisting && original?.isReplay && item.isReplay && saved && Array.isArray(incoming?.actions)
        && saved.setup?.bb === incoming.setup?.bb && saved.setup?.seats?.length === incoming.setup?.seats?.length
        && JSON.stringify(saved.actions) === JSON.stringify(incoming.actions)
        && JSON.stringify(saved.board) === JSON.stringify(incoming.board)) {
        if (!original.playedAt && incoming.playedAt) original.playedAt = saved.playedAt = incoming.playedAt;
        if (!saved.refs && Array.isArray(incoming.refs)) {
          saved.refs = incoming.refs;
          saved.observationKey = incoming.observationKey;
        }
      }
      stored.set(handId, { handId, id: seen.get(handId), duplicate: true });
      continue;
    }
    if (preserveExisting && item.isReplay && item.replay && measured.has(handId)) {
      const match = measured.get(handId);
      checkSeat(match, item.replay.hero ?? item.replay.stats?.hero);
      item.replay.session = replaySession(db.reports.find(r => r.id === match.sessionId));
    }
    const createdAt = new Date(Date.now() - items.length + added.length).toISOString();
    const id = randomUUID();
    added.push({ ...item, id, createdAt, importedAt: createdAt, playedAt: item.replay?.playedAt || null, lastAccessedAt: createdAt });
    if (handId) {
      seen.set(handId, id);
      stored.set(handId, { handId, id, duplicate: false });
    }
  }
  const duplicates = items.length - added.length;
  if (preserveExisting && db.hands.length + added.length > cap) {
    const used = db.hands.length;
    if (used > cap) fail(409, 'History exceeds your plan. Make space before saving.', 'over_cap', limit(used));
    fail(409, 'Select fewer hands or make space before saving.', 'history_full', limit(used));
  }
  db.hands.unshift(...added.reverse());
  if (preserveExisting) {
    return { saved: added.length, duplicates, dropped: 0, stored: [...stored.values()], limit: limit(db.hands.length) };
  }
  if (db.hands.length > cap) {
    const keep = new Set([...db.hands].sort((a, b) =>
      Number(!!b.favorite) - Number(!!a.favorite) || b.lastAccessedAt.localeCompare(a.lastAccessedAt)
    ).slice(0, cap));
    db.hands = db.hands.filter(row => keep.has(row));
  }
  const saved = added.filter(row => db.hands.includes(row)).length;
  return { search: added[0], saved, duplicates, dropped: added.length - saved, limit: limit(db.hands.length) };
}

const reviewId = /^[a-zA-Z0-9_-]{1,100}$/;
function recent(a, b) {
  return (b.playedAt || '').localeCompare(a.playedAt || '') ||
    b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id);
}

function reviewPage(db, params) {
  const session = params.get('session'), cursor = params.get('cursor');
  if ((cursor && !reviewId.test(cursor)) || (session && !reviewId.test(session) && !/^day:\d{4}-\d\d-\d\d$/.test(session))) {
    fail(400, 'Invalid review filter');
  }
  const rows = db.hands.filter(imported).sort(recent);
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
    const start = position ? rows.findIndex(row => row[field] === position) + 1 : 0;
    if (position && !start) return [];
    return rows.slice(start, start + size + 1);
  }
  const completed = part(history, 'id', cursor.history, TRAINING_PAGE);
  const items = part(due, 'key', cursor.bank, BANK_PAGE);
  return {
    ...trainingStatus,
    history: completed.slice(0, TRAINING_PAGE).map(session => session.summary),
    bank: items.slice(0, BANK_PAGE),
    nextCursor: nextCursor(
      completed.length > TRAINING_PAGE ? completed[TRAINING_PAGE - 1].id : null,
      items.length > BANK_PAGE ? items[BANK_PAGE - 1].key : null,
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
      if (item?.ref.handId && !db.hands.some(h => h.id === item.ref.handId && h.isReplay)) {
        fail(400, 'A saved hand is no longer available.', 'hand_unavailable');
      }
      if (item) bank.set(key, item);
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
    db.ledgers = items.filter(r => r.key !== body.key || r.updatedAt !== body.version);
    if (db.ledgers.length === items.length) fail(409, conflict);
    return { deleted: true };
  }
  if (!validSave(body)) fail(400, 'Invalid bankroll request.');
  const { record, version } = body;
  const prior = items.find(r => r.key === record.key);
  if (prior && olderLedger(prior, record)) fail(409, superseded);
  if ((prior?.updatedAt ?? null) !== version ||
      (record.sessionId && items.some(r => r !== prior && r.sessionId === record.sessionId))) fail(409, conflict);
  const updatedAt = new Date(Math.max(Date.now(), prior ? Date.parse(prior.updatedAt) + 1 : 0)).toISOString();
  db.ledgers = [...items.filter(r => r !== prior), { ...record, createdAt: prior?.createdAt || updatedAt, updatedAt }];
  return { saved: true };
}

// Keep anonymous self seats in position for historical "against you" reads.
const maskedSeats = (hand, reset, self = false) => hand.seats.map(s =>
  reset.refs.has(s.ref) ? { ref: null, stats: [], ...(self && { self: true }) } : s);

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
    observations: (db.observations || []).map(hand => ({ ...hand, seats: maskedSeats(hand, reset, true) })),
  };
}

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
        if (reset) hand.seats = maskedSeats(hand, reset);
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
        if (Array.isArray(hand.replay?.refs)) checkSeats(hand.replay.refs.filter((ref, i) =>
          refs.has(ref) && !hand.replay.setup?.seats?.[i]?.sittingOut && hand.replay.setup?.seats?.[i]?.stack !== 0), refs);
      }
      return directoryResponse(db.profiles, true);
    }
    case 'POST /observations': {
      const hands = observationInputs(body);
      const rows = db.observations ??= [];
      const seen = new Map(rows.map(h => [h.handKey, h]));
      const refs = seatAssignments(db.profiles || []);
      let added = 0;
      for (const h of hands) {
        checkSeats(h.seats.map(s => s.ref), refs);
        if (seen.has(h.handKey)) {
          const prior = seen.get(h.handKey);
          prior.playedAt ??= h.playedAt;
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
      const hands = rows.slice(0, PAGE_HANDS).map(({ memberships: _memberships, ...hand }) => hand);
      return { hands, nextCursor: rows.length > PAGE_HANDS ? hands.at(-1).handKey : null };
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
      const rows = searchParams.get('starred') === '1' ? db.hands.filter(h => h.favorite) : db.hands;
      const result = page([...rows].sort(recent), searchParams, 'searches', 60);
      result.searches = resolveNames(db, result.searches).map(row => {
        if (!row.replay) return row;
        const { setup, board, actions } = row.replay;
        return { ...row, replay: { setup, board, ...previewHero(row.replay), slim: true, actionCount: actions?.length ?? 0 } };
      });
      return result;
    }
    case 'POST /searches': {
      const result = saveHands(db, [body]);
      if (!result.saved) fail(409, 'History is full. Remove a favorite to make space.', 'history_full');
      return result;
    }
    case 'POST /searches/import': return saveHands(db, body?.items, body?.preserveExisting);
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
      const rows = db.hands.filter(h => h.isReplay && h.replay).sort(recent);
      const cursor = searchParams.get('cursor');
      if (cursor && !rows.some(h => h.id === cursor)) fail(409, staleReview);
      const result = page(rows, searchParams, 'hands', 100);
      result.hands = resolveNames(db, result.hands).map(({ id, handId, createdAt, playedAt, name, replay }) => ({
        id, handId, createdAt, importedAt: createdAt, playedAt: playedAt || null, name, stats: replay.stats, session: replay.session,
        ...(validRef(replay.observationKey) && { observationKey: replay.observationKey }),
        replay: replay.stats?.v >= STATS_VERSION ? undefined : replay,
      }));
      return { ...result, sessionHistory: true };
    }
    case 'POST /stats/backfill':
      for (const { id, stats } of body.items) {
        const row = db.hands.find(h => h.id === id);
        if (row?.replay) row.replay.stats = stats;
      }
      return { ok: true };
    default: break;
  }

  const [, resource, id, tail] = pathname.split('/');
  if (!resourceMap.has(resource) || tail != null) fail(404, 'Unavailable in Local Pro');
  const [list, item, cap] = resourceMap.get(resource);
  const rows = db[list];
  if (!id && method === 'GET') return { [list]: rows };
  if (!id && method === 'POST') {
    if (list === 'links') {
      const link = rows.find(l => l.kind === body.kind && l.payload === body.payload);
      if (link) return { link, existing: true };
    }
    if (rows.length >= cap) fail(409, 'Library limit reached', 'limit_reached');
    const identifier = list === 'links' ? { code: randomBytes(6).toString('hex') } : { id: randomUUID() };
    const row = { ...body, ...identifier, createdAt: new Date().toISOString() };
    rows.unshift(row);
    return { [item]: row };
  }
  const index = rows.findIndex(row => (row.code || row.id) === id);
  if (!id || index === -1) fail(404, 'Item not found');
  const row = rows[index];
  if (method === 'DELETE') {
    rows.splice(index, 1);
    return { ok: true };
  }
  if (method === 'PATCH') {
    if ('name' in body) row.name = body.name;
    if (list === 'ranges' && body.keys) row.keys = body.keys;
    if (list === 'hands' && typeof body.favorite === 'boolean') row.favorite = body.favorite;
    if (list === 'hands' && body.touch) row.lastAccessedAt = new Date().toISOString();
  } else if (method !== 'GET') fail(405, 'Unsupported method');
  return list === 'links' ? row : { [item]: list === 'hands' ? resolveNames(db, [row])[0] : row };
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
        return json({ plan, interval: null, expiresAt: null, saved: signedIn ? db.hands.length : 0,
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
      if (!signedIn) fail(401, 'Please sign in to Local Pro');
      if (req.method === 'GET') return json(accountRequest(db, url, req.method));
      const resetting = route === 'POST /account/data';
      if (resetting) {
        const site = req.headers['sec-fetch-site'];
        if (site && site !== 'same-origin') fail(403, 'Forbidden');
        if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') fail(415, 'Expected JSON.');
        if (req.headers['x-pokerlab-account'] !== user.id) fail(409, 'Your account changed. Refresh the page and try again.');
      }
      const body = await readBody(req, resetting ? 4096 : route === 'POST /sessions' ? SESSION_BYTES : route === 'POST /training' ? MAX_TRAINING_BODY :
        url.pathname === '/bankroll' ? (req.method === 'DELETE' ? 512 : LEDGER_BYTES) : undefined);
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
      return json({ error: message, code: error.code, limit: error.limit, cap: error.cap }, error.status || 500);
    }
  };
}
