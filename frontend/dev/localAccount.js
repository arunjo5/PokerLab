// Only mounted by dev/vite.pro.js. All /api requests terminate here, including
// unknown paths. No backend connection, credentials or Stripe client.
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { Buffer } from 'node:buffer';
import { STATS_VERSION } from '../src/sessionStats.js';
import { seedAccount } from './seedAccount.js';

const user = { id: 'local-pro', email: 'local@pokerlab.test', name: 'Alex', isFixture: true };
const limits = {
  free: { saveCap: 25, shareLinks: 0, ranges: 3, solves: 3 },
  pro: { saveCap: 5000, shareLinks: 500, ranges: 200, solves: 200 },
};
const resourceMap = new Map([
  ['ranges', ['ranges', 'range', limits.pro.ranges]],
  ['solves', ['solves', 'solve', limits.pro.solves]],
  ['share', ['links', 'link', limits.pro.shareLinks]],
  ['searches', ['hands', 'search']],
]);

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

async function readBody(req) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 1024 * 1024) fail(413, 'Batch too large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString();
  if (!text) return {};
  if (req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(text));
  }
  try { return JSON.parse(text); } catch { fail(400, 'Invalid JSON'); }
}

function page(rows, params, key, size) {
  const cursor = params.get('cursor');
  const start = cursor ? rows.findIndex(h => h.id === cursor) + 1 : 0;
  const count = Math.min(200, Math.max(1, Math.floor(Number(params.get('limit')) || size)));
  const items = rows.slice(start, start + count);
  return { [key]: items, nextCursor: start + count < rows.length ? items.at(-1).id : null };
}

function saveHands(db, items) {
  if (!Array.isArray(items) || !items.length || items.length > 25) fail(400, 'Invalid batch');
  const seen = new Set(db.hands.map(h => h.handId).filter(Boolean));
  const cap = limits.pro.saveCap;
  const added = [];
  for (const item of items) {
    if (item.handId && seen.has(item.handId)) continue;
    if (item.handId) seen.add(item.handId);
    const createdAt = new Date(Date.now() - items.length + added.length).toISOString();
    added.push({ ...item, id: randomUUID(), createdAt, lastAccessedAt: createdAt });
  }
  const duplicates = items.length - added.length;
  db.hands.unshift(...added.reverse());
  if (db.hands.length > cap) {
    const keep = new Set([...db.hands].sort((a, b) =>
      Number(!!b.favorite) - Number(!!a.favorite) || b.lastAccessedAt.localeCompare(a.lastAccessedAt)
    ).slice(0, cap));
    db.hands = db.hands.filter(row => keep.has(row));
  }
  const saved = added.filter(row => db.hands.includes(row)).length;
  const used = db.hands.length;
  return { search: added[0], saved, duplicates, dropped: added.length - saved,
    limit: { plan: 'pro', cap, used, atCap: used >= cap } };
}

function accountRequest(db, { pathname, searchParams }, method, body) {
  const route = method + ' ' + pathname;
  switch (route) {
    case 'GET /export':
      return page([...db.hands].sort((a, b) => a.id.localeCompare(b.id)), searchParams, 'hands', 100);
    case 'GET /searches': {
      const rows = searchParams.get('starred') === '1' ? db.hands.filter(h => h.favorite) : db.hands;
      const result = page(rows, searchParams, 'searches', 60);
      result.searches = result.searches.map(row => {
        if (!row.replay) return row;
        const { setup, board, actions, hero } = row.replay;
        return { ...row, replay: { setup, board, hero, slim: true, actionCount: actions.length } };
      });
      return result;
    }
    case 'POST /searches': {
      const result = saveHands(db, [body]);
      if (!result.saved) fail(409, 'History is full. Remove a favorite to make space.', 'history_full');
      return result;
    }
    case 'POST /searches/import': return saveHands(db, body.items);
    case 'DELETE /searches': {
      const count = db.hands.length;
      db.hands = db.hands.filter(row => row.favorite);
      return { deleted: count - db.hands.length };
    }
    case 'GET /stats/hands': {
      const result = page(db.hands.filter(h => h.isReplay && h.replay), searchParams, 'hands', 100);
      result.hands = result.hands.map(({ id, createdAt, name, replay }) => ({
        id, createdAt, name, stats: replay.stats, session: replay.session,
        replay: replay.stats?.v >= STATS_VERSION ? undefined : replay,
      }));
      return result;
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
  return list === 'links' ? row : { [item]: row };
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
      const body = await readBody(req);
      const next = structuredClone(db);
      const response = accountRequest(next, url, req.method, body);
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
      renameSync(file + '.tmp', file);
      db = next;
      return json(response);
    } catch (error) {
      const message = error.status ? error.message : 'Could not update Local Pro';
      return json({ error: message, code: error.code }, error.status || 500);
    }
  };
}
