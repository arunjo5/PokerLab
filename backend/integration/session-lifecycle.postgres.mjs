// Real PostgreSQL transactions against an isolated local database. Each
// case owns its accounts, including when two users import the same game.
import { GET as sessions, POST as edit } from '@/app/api/sessions/route'
import { GET as archive } from '@/app/api/export/route'
import { GET as training } from '@/app/api/training/route'
import { GET as stats } from '@/app/api/stats/hands/route'
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { POST as save } from '@/app/api/searches/import/route'
import { GET as review, PATCH as flag } from '@/app/api/stats/review/route'
import { DELETE as remove, PATCH as favorite } from '@/app/api/searches/[id]/route'
import { DELETE as clear } from '@/app/api/searches/route'
import { GET as bankroll, POST as ledger } from '@/app/api/bankroll/route'

const identity = vi.hoisted(() => ({ id: '' }))
vi.mock('@/auth', () => ({ auth: () => ({ user: { id: identity.id } }) }))
vi.mock('@/lib/rateLimit', () => ({ limit: () => ({ ok: true }) }))

const playedAt = '2026-04-15T08:00:00.000Z'
const record = {
  key: 'a'.repeat(64), sessionId: 'game', unit: '$', hero: 'Player', label: 'Friday',
  start: playedAt, end: '2026-04-15T10:00:00.000Z', minutes: 120,
  buyIn: 10000, buyOut: 16000, net: 6000, stack: 0, opponents: [],
}
const ids = []
let ready = false
beforeAll(async () => {
  const [db] = await prisma.$queryRaw`SELECT current_database() AS name`
  expect(db.name).toBe('pokerlab_phase5_test')
  ready = true
})
async function newPlayer() {
  const id = randomUUID()
  await prisma.user.create({ data: { id } })
  ids.push(id)
  identity.id = id
  return id
}
beforeEach(async () => { await newPlayer() })
afterEach(async () => {
  if (ready && ids.length) await prisma.user.deleteMany({ where: { id: { in: [...ids] } } })
  ids.length = 0
})
afterAll(async () => { await prisma.$disconnect() })

function request(method, body, query = '') {
  return new NextRequest('http://localhost/test' + query, {
    method, ...(body && { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
  })
}
async function read(promise) {
  const response = await promise
  const data = await response.json()
  expect(response.status, data.error).toBe(200)
  return data
}
function page(start, length, sessionId = 'game') {
  const items = Array.from({ length }, (_, i) => ({
    handId: 'game-' + (i + start), name: 'Hand #' + (i + start),
    players: [null, null], board: [], odds: {}, isReplay: true,
    replay: {
      setup: { bb: 100, sb: 50, seats: [{ name: 'Player', stack: 10000 }, { name: 'Other', stack: 10000 }] },
      actions: [{ street: 0, type: 'fold', seat: 0 }], hero: 0, playedAt, board: [],
      session: { id: sessionId, label: 'Friday' },
    },
  }))
  return save(request('POST', { preserveExisting: true, items }))
}
const erase = id => remove(request('DELETE'), { params: { id } })
const star = id => favorite(request('PATCH', { favorite: true }), { params: { id } })
const addLedger = () => ledger(request('POST', { version: null, record }))
const reports = () => read(review(request('GET', null, '?sessions=1')))
const saved = () => prisma.search.count({ where: { userId: identity.id } })

it('preserves flags and favorites when a 22-hand selection is extended to all 237 deals', async () => {
  const { stored } = await read(page(1, 22))
  const id = stored[0].id
  await read(star(id))
  await read(flag(request('PATCH', { id, hero: 0, flagged: true })))
  const all = Array.from({ length: 237 }, (_, i) => sample(i + 1))
  await read(upload(all, { session: { ...session, id: 'reimport' } }))
  const retry = await read(page(1, 100, 'reimport'))
  expect(retry).toMatchObject({ saved: 78, duplicates: 22 })
  await read(page(101, 100, 'reimport'))
  await read(page(201, 37, 'reimport'))
  expect(await saved()).toBe(237)
  expect(await index()).toMatchObject([{ id: 'reimport', hands: 237, replays: 237 }])
  const hand = await prisma.search.findUnique({ where: { id } })
  expect(hand).toMatchObject({ favorite: true, replay: { reviewFlags: { 0: true } } })
})

it('reads all 237 hands exactly once across tied playing dates and multiple pages', async () => {
  await read(page(1, 100))
  await read(page(101, 100))
  await read(page(201, 37))
  const seen = new Set()
  let cursor = null
  for (const length of [100, 100, 37]) {
    const query = '?session=game' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')
    const result = await read(review(request('GET', null, query)))
    expect(result.hands).toHaveLength(length)
    result.hands.forEach(h => seen.add(h.id))
    cursor = result.nextCursor
    if (length === 100) expect(cursor).toBeTruthy()
  }
  expect(seen.size).toBe(237)
  expect(cursor).toBeNull()
})

it('accepts duplicate-only retries at the Free cap and refuses a mixed batch without erasing a favorite', async () => {
  const first = await read(page(1, 100))
  const id = first.stored[0].id
  await read(star(id))
  for (const n of [101, 201, 301, 401]) await read(page(n, 100))
  expect(await read(page(1, 100))).toMatchObject({ saved: 0, duplicates: 100 })
  const response = await page(500, 2)
  expect(response.status).toBe(409)
  expect(await response.json()).toMatchObject({ code: 'history_full' })
  expect(await saved()).toBe(500)
  expect(await prisma.search.findUnique({ where: { id } })).toMatchObject({ favorite: true })
  expect(await prisma.search.count({ where: { userId: identity.id, handId: 'game-501' } })).toBe(0)
})

it('protects another account that imported the same hand and ledger', async () => {
  const owner = identity.id
  const { stored } = await read(page(1, 1))
  await read(addLedger())
  await newPlayer()
  const copy = await read(page(1, 1))
  await read(addLedger())
  expect(copy.stored[0].id).not.toBe(stored[0].id)
  expect((await erase(stored[0].id)).status).toBe(404)
  await read(erase(copy.stored[0].id))
  identity.id = owner
  expect(await saved()).toBe(1)
  expect((await reports()).sessions).toMatchObject([{ id: 'game', hands: 1 }])
  expect((await read(bankroll(request('GET')))).records).toMatchObject([record])
})

it('retains one completed ledger through a retry and a clear of unstarred replays', async () => {
  const { stored } = await read(page(1, 3))
  await read(star(stored[0].id))
  await read(addLedger())
  expect((await addLedger()).status).toBe(409)
  expect(await read(clear(request('DELETE')))).toMatchObject({ deleted: 2 })
  expect(await saved()).toBe(1)
  expect((await read(bankroll(request('GET')))).records).toMatchObject([record])
})

it('rejects an earlier outstanding balance after a completed session has been saved', async () => {
  await read(addLedger())
  const current = (await read(bankroll(request('GET')))).records[0]
  const snapshot = { ...record, stack: 16000, buyOut: 0, minutes: 60, end: '2026-04-15T09:00:00.000Z' }
  const stale = await ledger(request('POST', { version: current.updatedAt, record: snapshot }))
  expect(stale.status).toBe(409)
  expect((await read(bankroll(request('GET')))).records).toEqual([current])
})

const session = { id: 'game', label: 'Friday', playedAt, importedAt: '2026-05-01T00:00:00.000Z' }
const sample = n => ({
  handId: 'game-' + n, name: 'Hand #' + n, playedAt, observationKey: 'a'.repeat(64),
  insight: [1, 'AKs', 0, [1,0,0,0], [0,0,0,0], [], [], 0, 0, 0],
  stats: { hero: 0, players: 2, format: 'heads-up', pos: 'SB', v: 3, bb: 100, cents: true,
    net: -50, pot: 150, agg: 0, calls: 0, vpip: false, pfr: false, tb: false, tbOpp: false,
    flop: false, sd: false, wsd: false },
})
const command = body => edit(request('POST', body))
const upload = (items, overrides = {}) => command({ op: 'save', session, expected: items.length,
  items, offset: 0, final: true, ...overrides })
const index = async () => (await read(sessions(request('GET', null, '?list=1')))).sessions
const history = async (query = '') => read(sessions(request('GET', null, query)))
const reset = { op: 'delete', id: session.id, confirm: 'DELETE' }

it('persists the complete Free performance sample separately from the selected library and bankroll', async () => {
  const items = Array.from({ length: 237 }, (_, i) => sample(i + 1))
  expect(await read(upload(items))).toMatchObject({ id: 'game', complete: true, hands: 237 })
  expect(await saved()).toBe(0)
  const before = await history()
  expect(before.items).toHaveLength(237)
  expect(before.items[0]).toMatchObject({ ...items[0], replayId: null, session: { ...session, complete: true } })
  await read(addLedger())
  const { stored } = await read(page(1, 3))
  const { existing } = await read(command({ op: 'check', handIds: ['game-3', 'game-99'] }))
  expect(existing).toEqual(['game-3'])
  expect(await index()).toMatchObject([{ ...session, ledger: true, replays: 3, hands: 237, complete: true, legacy: false }])
  expect((await read(stats(request('GET')))).hands[0].handId).toBeDefined()
  await read(erase(stored[0].id))
  expect((await history('?session=game')).items[0].replayId).toBeNull()
  expect(await index()).toMatchObject([{ ledger: true, replays: 2, hands: 237 }])
  const copy = await read(archive(request('GET', null, '?reports=1')))
  expect(copy.items).toHaveLength(237)
  expect(copy.items[0]).not.toHaveProperty('observationKey')
})

it('recovers from an interrupted batch, including concurrent retries, without counting any duplicate deals', async () => {
  const start = () => read(upload([sample(1)], { final: false, expected: 3, uploadId: 'batch' }))
  await Promise.all([start(), start()])
  expect(await index()).toEqual([])
  expect((await history()).items).toEqual([])
  expect(await prisma.sessionUploadPart.count({ where: { userId: identity.id } })).toBe(1)
  expect((await upload([sample(3)], { offset: 2, expected: 3, uploadId: 'batch' })).status).toBe(409)
  expect((await command({ op: 'archive', id: 'game' })).status).toBe(409)
  await read(upload([sample(2), sample(3)], { offset: 1, expected: 3, uploadId: 'batch' }))
  expect(await index()).toMatchObject([{ hands: 3, complete: true }])
  const other = sample(2)
  other.stats.hero = 1
  expect((await upload([sample(4), other])).status).toBe(409)
  expect(await index()).toMatchObject([{ hands: 3, complete: true }])
})

it('merges overlapping legacy imports into one named group and preserves flags, dates, labels and favorites', async () => {
  const { stored } = await read(page(1, 2))
  const id = stored[0].id
  await read(star(id))
  await read(flag(request('PATCH', { id, hero: 0, flagged: true })))
  await read(page(3, 2, 'legacy2'))
  expect(await index()).toHaveLength(2)
  expect((await command({ op: 'archive', id: 'game' })).status).toBe(409)
  await read(upload([1,2,3,4].map(sample)))
  const [summary] = await index()
  expect(await index()).toHaveLength(1)
  expect(summary).toMatchObject({ hands: 4, replays: 4, favorites: 1 })
  await read(command({ op: 'rename', id: summary.id, label: 'Home game' }))
  const newer = { ...session, id: 'new', importedAt: '2026-06-01T00:00:00.000Z' }
  const retried = await read(upload([sample(4), sample(5)], { session: newer }))
  expect(retried).toMatchObject({ id: summary.id, label: 'Home game', hands: 5, complete: true })
  expect(await index()).toMatchObject([{ importedAt: session.importedAt, label: 'Home game', hands: 5, replays: 4 }])
  const hand = await prisma.search.findUnique({ where: { id } })
  expect(hand).toMatchObject({ favorite: true, replay: { reviewFlags: { 0: true }, session: { id: summary.id, label: 'Home game' } } })
})

it('archives all or only unstarred replays, retains training references and fails explicitly on deleted cursors', async () => {
  await read(upload([1,2,3].map(sample)))
  const { stored } = await read(page(1, 3))
  await read(addLedger())
  await read(star(stored[0].id))
  const item = { key: 'mistake', ref: { handId: stored[1].id, hero: 0, frame: 1 } }
  await prisma.trainingMistake.create({ data: { userId: identity.id, key: item.key, searchId: stored[1].id, item, dueAt: new Date() } })
  await read(command({ op: 'archive', id: 'game', keepFavorites: true }))
  expect(await index()).toMatchObject([{ hands: 3, ledger: true, replays: 1, favorites: 1 }])
  expect((await read(training(request('GET')))).bank).toEqual([{ ...item, archived: true }])
  expect((await review(request('GET', null, '?session=game&cursor=' + stored[1].id))).status).toBe(409)
  await read(command({ op: 'archive', id: 'game', keepFavorites: false }))
  expect(await index()).toMatchObject([{ hands: 3, ledger: true, replays: 0 }])
  expect(await saved()).toBe(0)
})

async function seedTable() {
  const base = { userId: identity.id, format: 'heads-up', playedAt: new Date(playedAt), counters: Buffer.from([0]), slots: [1,2] }
  await prisma.observation.createMany({ data: [
    { ...base, sessionId: 'game', handKey: Buffer.from([1]) },
    { ...base, sessionId: 'game', handKey: Buffer.from([2]), memberships: ['other','shared'] },
    { ...base, sessionId: 'other', handKey: Buffer.from([3]), memberships: ['game'] },
  ] })
}

it('requires typed deletion, preserves unrelated owners and promotes remaining observation memberships', async () => {
  const owner = identity.id
  for (let i = 0; i < 2; i++) {
    if (i) await newPlayer()
    await read(upload([sample(1)]))
    await read(page(1,1))
    await read(addLedger())
    await seedTable()
  }
  await read(command({ op: 'rename', id: 'game', label: 'Saturday' }))
  expect((await read(bankroll(request('GET')))).records[0].label).toBe('Saturday')
  expect((await command({ ...reset, confirm: 'yes' })).status).toBe(400)
  expect((await index()).find(s => s.id === 'game')).toMatchObject({ ledger: true, observations: 3, hands: 1, replays: 1 })
  await read(command({ ...reset, userId: owner }))
  expect(await history()).toEqual({ items: [], nextCursor: null })
  expect(await saved()).toBe(0)
  expect((await read(bankroll(request('GET')))).records).toHaveLength(0)
  expect((await index()).map(s => [s.id, s.observations]).sort()).toEqual([['other',2],['shared',1]])
  await read(command({ ...reset, id: 'other' }))
  expect(await index()).toMatchObject([{ id: 'shared', observations: 1 }])
  identity.id = owner
  expect((await index()).find(s => s.id === 'game')).toMatchObject({ label: 'Friday', ledger: true, observations: 3, hands: 1, replays: 1 })
})

it('paginates archived measurements by deal boundary even if the previous session is removed', async () => {
  const items = Array.from({ length: 500 }, (_, i) => sample(i + 1))
  await read(upload(items))
  await read(upload([{ ...sample(0), handId: 'zzz' }], { session: { ...session, id: 'zzz' } }))
  const first = await history()
  expect(first.items).toHaveLength(500)
  expect(first.nextCursor).toBe(first.items.at(-1).handId)
  await read(command(reset))
  const last = await history('?cursor=' + first.nextCursor)
  expect(last.items).toMatchObject([{ handId: 'zzz' }])
  expect(last.nextCursor).toBeNull()
})

it('keeps saved flags on reimport and restores an archived hand under the current name even from an older tab', async () => {
  const { stored } = await read(page(1, 1))
  const id = stored[0].id
  await read(flag(request('PATCH', { id, hero: 0, flagged: true })))
  const alternate = sample(1)
  alternate.stats.hero = 1
  expect((await upload([alternate])).status).toBe(409)
  await read(upload([sample(1)]))
  const result = await read(command({ op: 'check', handIds: ['game-1'] }))
  expect(result.stored).toMatchObject([{ id, handId: 'game-1', reviewFlags: { 0: true }, flaggedAt: { 0: expect.any(String) } }])
  await read(command({ op: 'rename', id: 'game', label: 'Home' }))
  await read(command({ op: 'archive', id: 'game' }))
  await read(page(1, 1, 'stale'))
  expect(await reports()).toMatchObject({ sessions: [{ id: 'game', label: 'Home', hands: 1 }] })
  expect(await index()).toMatchObject([{ id: 'game', label: 'Home', hands: 1, replays: 1 }])
})

it('combines split imports without losing a linked ledger or counting an observation twice', async () => {
  await read(upload([sample(1)]))
  const next = { ...session, id: 'other' }
  await read(upload([sample(2)], { session: next }))
  await read(page(1,1))
  await read(page(2,1,'other'))
  await seedTable()
  await read(addLedger())
  await read(upload([sample(1), sample(2)], { session: next }))
  const merged = await index()
  expect(merged).toHaveLength(2)
  expect(merged.find(r => r.id === 'other')).toMatchObject({ observations: 3, ledger: true, hands: 2, replays: 2 })
  expect(merged.find(r => r.id === 'shared')).toMatchObject({ observations: 1, ledger: false })
  expect((await read(bankroll(request('GET')))).records[0].sessionId).toBe('other')
  await read(command({ ...reset, id: 'other' }))
  expect(await index()).toEqual([expect.objectContaining({ id: 'shared', observations: 1 })])
})

it('rolls back a merge with competing ledgers instead of dropping either financial result', async () => {
  await read(upload([sample(1)]))
  await read(addLedger())
  const next = { ...session, id: 'separate' }
  await read(upload([sample(2)], { session: next }))
  await read(ledger(request('POST', { version: null, record: { ...record, sessionId: next.id, key: 'b'.repeat(64) } })))
  expect((await upload([sample(1), sample(2), sample(3)])).status).toBe(409)
  expect(await index()).toMatchObject([{ ledger: true, hands: 1 }, { ledger: true, hands: 1 }])
  expect((await history()).items).toHaveLength(2)
  expect((await read(bankroll(request('GET')))).records).toHaveLength(2)
})

it('honors 10,000 Pro slots under competing writes without limiting the complete personal report', async () => {
  const userId = identity.id
  await prisma.user.update({ where: { id: userId }, data: { plan: 'pro' } })
  await prisma.$executeRaw`
    INSERT INTO "Search" (id, "userId", players, board, odds)
    SELECT ${userId} || n::text, ${userId}, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb FROM generate_series(1,9999) n`
  const attempts = await Promise.all([page(1, 1), page(2, 1)])
  expect(attempts.map(r => r.status).sort()).toEqual([200,409])
  expect(await saved()).toBe(10000)
  await read(upload([sample(1), sample(2)]))
  expect(await index()).toMatchObject([{ hands: 2, complete: true, replays: 1 }])
  await read(command({ op: 'archive', id: 'game' }))
  expect(await saved()).toBe(9999)
  expect(await index()).toMatchObject([{ hands: 2, complete: true, replays: 0 }])
}, 15000)

it('preserves a renamed session when only the second batch overlaps the earlier file', async () => {
  await read(upload([sample(2),sample(3)]))
  await read(command({ op: 'rename', id: 'game', label: 'Thursday' }))
  const next = { ...session, id: 'later', importedAt: '2026-06-01T00:00:00.000Z' }
  await read(upload([sample(1)], { session: next, uploadId: 'late', final: false, expected: 2 }))
  const result = await read(upload([sample(2)], { session: next, uploadId: 'late', final: true, offset: 1, expected: 2 }))
  expect(result).toMatchObject({ complete: true, hands: 3, label: 'Thursday' })
  expect(await index()).toMatchObject([{ hands: 3, importedAt: session.importedAt, label: 'Thursday' }])
})

it('keeps a saved report live through pending extensions and isolates later independent uploads', async () => {
  await read(upload([sample(1),sample(2)]))
  const first = { uploadId: 'extension', expected: 3, final: false }
  const before = await history()
  await read(upload([sample(3)], first))
  expect(await history()).toEqual(before)
  expect(await index()).toMatchObject([{ hands: 2, complete: true }])
  expect((await read(archive(request('GET', null, '?reports=1')))).items).toHaveLength(2)
  await read(upload([sample(4), sample(5)]))
  expect((await history()).items.map(h => h.handId)).toEqual(['game-1','game-2','game-4','game-5'])
  expect((await upload([sample(4),sample(6)], { uploadId: 'different', offset: 1, expected: 3 })).status).toBe(409)
  const finish = () => read(upload([sample(4),sample(6)], { uploadId: first.uploadId, offset: 1, expected: 3 }))
  expect(await finish()).toMatchObject({ hands: 6, complete: true })
  expect(await finish()).toMatchObject({ hands: 6, complete: true })
  expect(await prisma.sessionUploadPart.count({ where: { userId: identity.id, payload: { not: null } } })).toBe(0)
})

it('rolls back the entire import on a seat conflict after an earlier group of staged batches', async () => {
  await read(upload([sample(1)]))
  await read(page(1,1))
  await read(addLedger())
  const original = await index()
  const target = { ...session, id: 'other' }
  const options = { uploadId: 'wrong-seat', expected: 7, session: target }
  for (let i = 0; i < 6; i++) {
    await read(upload([sample(i + 2)], { ...options, offset: i, final: false }))
  }
  const wrong = sample(1)
  wrong.stats.hero = 1
  const failed = await upload([wrong], { ...options, offset: 6 })
  expect(failed.status).toBe(409)
  expect((await failed.json()).error).toContain('different player')
  expect(await index()).toEqual(original)
  expect((await history()).items).toHaveLength(1)
  expect((await read(bankroll(request('GET')))).records[0]).toMatchObject(record)
})

it('rejects gaps, changed retries, duplicate hands, stale upload IDs and cross-account continuations', async () => {
  const owner = identity.id
  const options = { uploadId: 'same-name', expected: 2 }
  await read(upload([sample(1)], { ...options, final: false }))
  expect((await upload([sample(2)], { ...options, final: false })).status).toBe(409)
  expect((await upload([sample(1)], { ...options, offset: 1 })).status).toBe(409)
  expect((await upload([sample(2)], { ...options, offset: 1, session: { ...session, id: 'other' } })).status).toBe(409)
  expect((await upload([sample(2)], { ...options, offset: 1, expected: 3, final: false })).status).toBe(409)
  expect(await index()).toHaveLength(0)
  await newPlayer()
  expect((await upload([sample(2)], { ...options, offset: 1 })).status).toBe(409)
  await read(upload([sample(3)], { ...options, final: false }))
  identity.id = owner
  await prisma.sessionUploadPart.updateMany({ where: { userId: owner }, data: { expiresAt: new Date(0) } })
  expect((await upload([sample(2)], { ...options, offset: 1 })).status).toBe(409)
  await read(upload([sample(7)]))
  expect(await prisma.sessionUploadPart.count({ where: { userId: owner } })).toBe(0)
  expect(await prisma.sessionUploadPart.count({ where: { userId: ids[1] } })).toBe(1)
  await read(upload([sample(1)], { ...options, final: false }))
  await read(command(reset))
  expect((await upload([sample(2)], { ...options, offset: 1 })).status).toBe(409)
  expect(await index()).toHaveLength(0)
})

it('publishes 10,000 measurements from a contiguous upload without creating any library replays', async () => {
  const expected = 10000
  for (let offset = 0; offset < expected; offset += 500) {
    const items = Array.from({ length: 500 }, (_, i) => sample(i + offset))
    const final = offset + items.length === expected
    const result = await read(upload(items, { expected, offset, final, uploadId: 'full-log' }))
    expect(result.complete).toBe(final)
    if (!final) expect(await index()).toHaveLength(0)
  }
  expect(await index()).toMatchObject([{ hands: expected, replays: 0, complete: true }])
  expect(await saved()).toBe(0)
}, 45000)
