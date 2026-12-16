import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { aggregate, aggregateOpponents } from '../src/sessionStats.js';
import { localAccount } from './localAccount.js';

const host = '127.0.0.1:5174';
let directory, file, api;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'pokerlab-test-'));
  file = join(directory, 'account.json');
  api = localAccount(file);
});
afterEach(() => rmSync(directory, { force: true, recursive: true }));

// Connect strips /api before passing the request to the development middleware.
async function request(url, method = 'GET', body = {}, headers = {}) {
  const form = body instanceof URLSearchParams;
  const req = Readable.from([Buffer.from(form ? body.toString() : JSON.stringify(body))]);
  const response = {};
  req.method = method;
  req.url = url;
  req.socket = { remoteAddress: '127.0.0.1', localPort: 5174 };
  req.headers = { host, origin: 'http://' + host,
    'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json', ...headers };
  await api(req, {
    writeHead(status, headers) { Object.assign(response, { status, headers }); },
    end(data) { if (data) response.data = JSON.parse(data); },
  });
  return response;
}

describe('private development account', () => {
  it('uses real replay, stats, opponent and saved solve data', async () => {
    expect((await request('/auth/session')).data.user.isFixture).toBe(true);
    const plan = (await request('/billing/status')).data;
    expect(plan).toMatchObject({ plan: 'pro', hasCustomer: false, saveCap: 5000 });
    const page = (await request('/stats/hands')).data;
    expect(page.nextCursor).toBeTruthy();
    const rest = (await request('/stats/hands?cursor=' + page.nextCursor)).data;
    const hands = page.hands.concat(rest.hands);
    expect(hands).toHaveLength(plan.saved);
    expect(aggregate(hands).sessions).toHaveLength(3);
    const opponents = aggregateOpponents(hands);
    expect(opponents.length).toBeGreaterThan(1);
    const { solves } = (await request('/solves')).data;
    expect(solves.some(s => !s.config.exploit)).toBe(true);
    const read = solves.find(s => s.config.exploit);
    expect(opponents).toContainEqual(read.config.exploit.source.obs);
    expect(read.summary.villain.gain).toBeGreaterThan(0);
    const starred = (await request('/searches?starred=1')).data.searches;
    expect(starred.every(h => h.favorite)).toBe(true);
    const { search } = (await request('/searches/' + starred[0].id)).data;
    expect(search.replay.actions.length).toBeGreaterThan(0);
  });

  it('has no billing or signup flow and rejects non-local API access', async () => {
    for (const path of ['/billing/portal', '/billing/checkout', '/auth/signup', '/recovery']) {
      expect((await request(path, 'POST')).status).toBe(403);
    }
    expect((await request('/unknown')).status).toBe(404);
    expect((await request('/export', 'GET', {}, { host: 'example.com' })).status).toBe(403);
    expect((await request('/export', 'GET', {}, { origin: 'https://example.com' })).status).toBe(403);
    expect((await request('/searches', 'DELETE', {}, { origin: undefined })).status).toBe(403);
  });

  it('signs out, blocks access and signs back into only this fixture', async () => {
    const form = new URLSearchParams((await request('/auth/csrf')).data);
    expect((await request('/auth/signout', 'POST', form)).status).toBe(200);
    expect((await request('/billing/status')).data.plan).toBe('free');
    expect((await request('/searches')).status).toBe(401);
    expect((await request('/auth/signin/local', 'POST', {})).status).toBe(403);
    const login = await request('/auth/signin/local', 'POST', form);
    expect(login.headers.Location).toBe('/calculator');
    expect((await request('/billing/status')).data.plan).toBe('pro');
  });

  it('deduplicates imports, exports all pages, and persists only successful edits', async () => {
    const first = (await request('/export')).data;
    const last = (await request('/export?cursor=' + first.nextCursor)).data;
    const hands = [...first.hands, ...last.hands];
    expect(hands).toHaveLength((await request('/billing/status')).data.saved);
    const row = { ...hands[0], handId: 'new', favorite: false };
    const batch = await request('/searches/import', 'POST', { items: [row, row] });
    expect(batch.data).toMatchObject({ saved: 1, duplicates: 1, dropped: 0 });
    const { searches } = (await request('/searches?limit=1')).data;
    const path = '/searches/' + searches[0].id;
    await request(path, 'PATCH', { favorite: true });
    api = localAccount(file);
    expect((await request('/billing/status')).data.saved).toBe(hands.length + 1);
    await request('/searches', 'DELETE');
    expect((await request(path)).data.search.favorite).toBe(true);
    await request(path, 'DELETE');
    expect((await request(path)).status).toBe(404);
  });

  it('supports library edits and local short links across restarts', async () => {
    for (const [list, key] of [['ranges', 'range'], ['solves', 'solve']]) {
      const row = (await request('/' + list)).data[list][0];
      const created = (await request('/' + list, 'POST', row)).data[key];
      expect(created.id).not.toBe(row.id);
      const path = '/' + list + '/' + created.id;
      await request(path, 'PATCH', { name: 'Renamed' });
      expect((await request(path)).data[key].name).toBe('Renamed');
      await request(path, 'DELETE');
      expect((await request(path)).status).toBe(404);
    }
    const data = { kind: 'replay', payload: 'sample' };
    const { link } = (await request('/share', 'POST', data)).data;
    expect((await request('/share', 'POST', data)).data.existing).toBe(true);
    api = localAccount(file);
    const path = '/share/' + link.code;
    expect((await request(path)).data).toMatchObject(data);
    await request(path, 'DELETE');
    expect((await request(path)).status).toBe(404);
  });
});
