// Real PostgreSQL transactions against an isolated local database. Each
// case owns its accounts, including when two users import the same game.
import { GET as sessions, POST as edit } from '@/app/api/sessions/route'
import { GET as archive } from '@/app/api/export/route'
import { GET as training, POST as train } from '@/app/api/training/route'
import { GET as stats } from '@/app/api/stats/hands/route'
import { POST as backfill } from '@/app/api/stats/backfill/route'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { resetIdentity, updatePlayers } from '@/lib/playerStore'
import { pack } from '@/lib/sessionStore'
import { POST as save } from '@/app/api/searches/import/route'
import { GET as review, PATCH as flag } from '@/app/api/stats/review/route'
import { DELETE as remove, PATCH as favorite } from '@/app/api/searches/[id]/route'
import { DELETE as clear, GET as library, POST as create } from '@/app/api/searches/route'
import { POST as saveRange } from '@/app/api/ranges/route'
import { POST as saveSolve } from '@/app/api/solves/route'
import { DELETE as drop, GET as bankroll, POST as ledger } from '@/app/api/bankroll/route'
import { POST as observe } from '@/app/api/observations/route'
import { POST as players } from '@/app/api/players/route'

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
function page(start, length, sessionId = 'game', { hero = 0, ...options } = {}) {
  const items = Array.from({ length }, (_, i) => ({
    handId: 'game-' + (i + start), name: 'Hand #' + (i + start),
    players: [null, null], board: [], odds: {}, isReplay: true,
    replay: {
      setup: { bb: 100, sb: 50, seats: [{ name: 'Player', stack: 10000 }, { name: 'Other', stack: 10000 }] },
      actions: [{ street: 0, type: 'fold', seat: 0 }], hero, playedAt, board: [],
      session: { id: sessionId, label: 'Friday' },
    },
  }))
  return save(request('POST', { preserveExisting: true, ...options, items }))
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

it('groups replays without a usable session id by upload day', async () => {
  const id = 'a'.repeat(100)
  for (const [i, key] of [id, id + 'a', 'not a key', 'line\n', ''].entries()) await read(page(i + 1, 1, key))
  const day = 'day:' + new Date().toISOString().slice(0, 10)
  const { sessions } = await reports()
  expect(sessions.map(s => [s.id, s.hands]).sort()).toEqual([[id, 1], [day, 4]])
  expect((await index()).map(s => [s.id, s.replays]).sort()).toEqual([[id, 1], [day, 4]])
  expect((await read(review(request('GET', null, '?session=' + day)))).hands).toHaveLength(4)
})

it('reaches every library hand when the last one of each page is deleted', async () => {
  const at = n => new Date(Date.UTC(2026, 3, 15, 8, n))
  await prisma.search.createMany({ data: Array.from({ length: 250 }, (_, i) => ({
    userId: identity.id, isReplay: true, players: [], board: [], odds: {}, replay: {},
    playedAt: i % 3 ? at(i >> 4) : null, createdAt: at(i >> 3),
  })) })
  const seen = []
  let cursor = ''
  do {
    const result = await read(library(request('GET', null, '?limit=60' + cursor)))
    seen.push(...result.searches.map(h => h.id))
    if (result.nextCursor) await read(erase(seen.at(-1)))
    cursor = result.nextCursor && '&cursor=' + encodeURIComponent(result.nextCursor)
  } while (cursor)
  expect(seen).toHaveLength(250)
  expect(new Set(seen).size).toBe(250)
})

it('lists a spot saved just now before older imported hands', async () => {
  await read(page(1, 61))
  await read(create(request('POST', { name: 'Spot', players: [null, null], board: [], odds: {} })))
  const first = await read(library(request('GET', null, '?limit=60')))
  expect(first.searches[0].name).toBe('Spot')
  const rest = await read(library(request('GET', null, '?limit=60&cursor=' + first.nextCursor)))
  expect(rest.searches.map(r => r.name)).toEqual(['Hand #2', 'Hand #1'])
})

it('reads every older replay once when an import fills in its play date between two pages', async () => {
  const undated = Array.from({ length: 300 }, (_, i) => ({
    handId: 'game-' + (i + 1), name: 'Hand #' + (i + 1), players: [null, null], board: [], odds: {}, isReplay: true,
    replay: { setup: { bb: 100, seats: [{ name: 'Player' }, { name: 'Other' }] }, actions: [], hero: 0, board: [], session: { id: 'game' } },
  }))
  for (const get of [review, stats]) {
    await newPlayer()
    for (const n of [0, 100, 200]) await read(save(request('POST', { preserveExisting: true, items: undated.slice(n, n + 100) })))
    const first = await read(get(request('GET')))
    const later = Array.from({ length: 300 }, (_, i) => ({ ...sample(i + 1), playedAt: new Date(Date.parse(playedAt) - i * 60000).toISOString() }))
    await read(upload(later))
    const ids = first.hands.map(h => h.id)
    for (let cursor = first.nextCursor; cursor;) {
      const next = await read(get(request('GET', null, '?cursor=' + cursor)))
      ids.push(...next.hands.map(h => h.id))
      cursor = next.nextCursor
    }
    expect(ids).toHaveLength(300)
    expect(new Set(ids).size).toBe(300)
  }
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

it('refuses a page cursor or a table in the year 0000, which Postgres cannot read, and stores such a hand undated', async () => {
  const never = '0000-01-01T00:00:00.000Z'
  for (const cursor of [never + '_' + playedAt + '_a', '_' + never + '_a']) {
    expect((await library(request('GET', null, '?cursor=' + cursor))).status).toBe(409)
  }
  const seat = n => ({ ref: String(n).repeat(64), stats: [1] })
  expect((await observe(request('POST', { hands: [{ handKey: 'a'.repeat(64), sessionId: 'game', playedAt: never, format: 'heads-up',
    seats: [seat(1), seat(2)] }] }))).status).toBe(400)
  const item = { handId: 'game-1', players: [null, null], board: [], odds: {}, isReplay: true,
    replay: { setup: { bb: 100, seats: [{ name: 'Player' }, { name: 'Other' }] }, actions: [], hero: 0, playedAt: never, board: [] } }
  for (const saved of [1, 0]) expect(await read(save(request('POST', { preserveExisting: true, items: [item] })))).toMatchObject({ saved })
  expect((await read(library(request('GET')))).searches).toMatchObject([{ playedAt: null }])
})

it('refuses data nested too deeply to read back', async () => {
  await read(page(1, 1))
  const hand = await prisma.search.findFirst({ where: { userId: identity.id } })
  const refs = JSON.parse('['.repeat(130) + ']'.repeat(130))
  const item = { handId: hand.handId, name: hand.name, players: [null, null], board: [], odds: {}, isReplay: true, replay: { ...hand.replay, refs } }
  expect((await save(request('POST', { preserveExisting: true, items: [item] }))).status).toBe(400)
  expect((await read(library(request('GET')))).searches).toHaveLength(1)
})

it('stores recalculated statistics once for a Free account', async () => {
  await read(page(1, 1))
  const [{ id, replay }] = (await read(stats(request('GET')))).hands
  expect(replay.actions).toHaveLength(1)
  const fresh = { v: 3, hero: 0, players: 2, bb: 100, agg: 0, calls: 0, net: -50, pot: 150, cents: false,
    vpip: false, pfr: false, tbOpp: false, tb: false, flop: false, sd: false, wsd: false }
  expect(await read(backfill(request('POST', { items: [{ id, stats: fresh }] })))).toEqual({ updated: 1 })
  const [again] = (await read(stats(request('GET')))).hands
  expect(again).not.toHaveProperty('replay')
  expect(again.stats).toMatchObject({ v: 3, net: -50 })
})

it.each([
  ['a grant that ran out', { plan: 'pro', planExpiresAt: new Date(Date.now() - 10 * 86400000) }],
  ['a grant that was taken back', { plan: 'free' }],
])('keeps every hand over the Free cap without a Stripe customer: %s', async (_, data) => {
  const userId = identity.id
  await prisma.user.update({ where: { id: userId }, data })
  const hand = { players: [null, null], board: [], odds: {} }
  await prisma.search.createMany({ data: Array.from({ length: 600 }, () => ({ userId, ...hand })) })
  for (const response of [await create(request('POST', hand)), await save(request('POST', { items: [hand] }))]) {
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ code: 'over_cap' })
    expect(await saved()).toBe(600)
  }
})

// The first hand is the least recently used.
const fill = (n, favorite = false) => prisma.search.createMany({ data: Array.from({ length: n }, (_, i) => ({
  id: identity.id + i, userId: identity.id, players: [], board: [], odds: {}, favorite, lastAccessedAt: new Date(i),
})) })
const spot = favorite => create(request('POST', { players: [null, null], board: [], odds: {}, favorite }))

it('refuses a new favorite when 500 favorites fill the library and prunes only an unstarred hand', async () => {
  const userId = identity.id
  await fill(500, true)
  const response = await spot(true)
  expect(response.status).toBe(409)
  expect(await response.json()).toMatchObject({ code: 'history_full' })
  expect(await prisma.search.count({ where: { userId, id: { startsWith: userId } } })).toBe(500)
  expect(await saved()).toBe(500)
  await prisma.search.update({ where: { id: userId + 7 }, data: { favorite: false } })
  await read(spot(true))
  expect(await prisma.search.findUnique({ where: { id: userId + 7 } })).toBeNull()
  expect(await prisma.search.count({ where: { userId, favorite: true } })).toBe(500)
})

it('never replaces a session replay with a calculator hand', async () => {
  const userId = identity.id
  await fill(1)
  for (let n = 1; n < 500; n += 100) await read(page(n, Math.min(100, 500 - n)))
  const replays = () => prisma.search.count({ where: { userId, isReplay: true } })
  expect(await replays()).toBe(499)
  // The only calculator hand is the newest here and still the one that goes.
  await prisma.search.update({ where: { id: userId + 0 }, data: { lastAccessedAt: new Date() } })
  await read(spot(false))
  expect(await prisma.search.findUnique({ where: { id: userId + 0 } })).toBeNull()
  expect(await replays()).toBe(499)
  await prisma.search.deleteMany({ where: { userId, isReplay: false } })
  await read(page(500, 1))
  for (const favorite of [false, true]) {
    const response = await spot(favorite)
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ code: 'history_full' })
  }
  expect(await replays()).toBe(500)
  expect(await saved()).toBe(500)
})

it('drops hands of an import from an old tab that do not fit, never a saved replay or favorite', async () => {
  const userId = identity.id
  const row = { userId, players: [], board: [], odds: {}, lastAccessedAt: new Date(0) }
  await prisma.search.createMany({ data: [...Array(485).fill({ ...row, name: 'Replay', isReplay: true }),
    ...Array(5).fill({ ...row, name: 'Star', favorite: true }), ...Array(10).fill({ ...row, name: 'Spot' })] })
  const send = (n, fields) => read(save(request('POST', {
    items: Array(n).fill({ name: 'New', players: [null, null], board: [], odds: {}, isReplay: true, ...fields }) })))
  expect(await send(25)).toMatchObject({ saved: 10, dropped: 15, limit: { used: 500, atCap: true } })
  expect(await send(1, { favorite: true })).toMatchObject({ saved: 0, dropped: 1, limit: { used: 500 } })
  const left = await prisma.search.groupBy({ by: ['name'], where: { userId }, _count: true })
  expect(Object.fromEntries(left.map(g => [g.name, g._count]))).toEqual({ Replay: 485, Star: 5, New: 10 })
})

it('keeps a hand that is starred while another save is pruning', async () => {
  const id = identity.id + 0
  await fill(500)
  let pruning
  await prisma.$transaction(async tx => {
    await tx.search.update({ where: { id }, data: { favorite: true } })
    pruning = spot(false)
    // The save has picked this hand and waits for the star to commit.
    await vi.waitFor(async () => {
      const [{ waiting }] = await prisma.$queryRaw`
        SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE 'DELETE%'`
      expect(waiting).toBe(1)
    }, 5000)
  }, { timeout: 10000 })
  await read(pruning)
  expect(await prisma.search.findUnique({ where: { id } })).toMatchObject({ favorite: true })
})

it('updates the row of a calculator hand that is saved again, but never a starred row or another account', async () => {
  const id = randomUUID().replaceAll('-', '')
  const spot = (cards, extra) => read(create(request('POST', {
    id, players: [null, null], board: Array(cards).fill({ v: 'A', s: 's' }), odds: {}, scenario: cards + ' cards', ...extra,
  })))
  const rows = () => prisma.search.findMany({ where: { userId: identity.id }, orderBy: { createdAt: 'asc' } })
  await prisma.search.createMany({ data: Array.from({ length: 499 }, (_, i) => ({ userId: identity.id, name: 'Old ' + i, players: [], board: [], odds: {} })) })
  // Two saves of the same hand can overlap.
  await Promise.all([spot(0), spot(0)])
  for (const cards of [3, 4]) expect((await spot(cards)).search.id).toBe(id)
  expect(await saved()).toBe(500)
  await spot(4, { favorite: true, name: 'Turn call' })
  await spot(4, { favorite: true })
  expect(await prisma.search.findUnique({ where: { id } })).toMatchObject({ scenario: '4 cards', favorite: true, name: 'Turn call' })
  expect(await prisma.search.count({ where: { userId: identity.id, name: { startsWith: 'Old' } } })).toBe(499)
  const copy = await spot(5)
  expect(copy.search.id).not.toBe(id)
  expect(await saved()).toBe(500)
  await newPlayer()
  await spot(1, { favorite: true })
  expect((await rows()).map(row => [row.id === id, row.scenario])).toEqual([[false, '1 cards']])
  expect(await prisma.search.findUnique({ where: { id } })).toMatchObject({ scenario: '4 cards', favorite: true })
})

it('stores a range and a solve once when the same save is repeated, also while the first one still runs', async () => {
  const send = (route, body) => read(route(request('POST', body)))
  const range = { name: 'Button open', keys: ['AA', 'AKs'] }
  const side = { kind: 'range', keys: ['AA', 'KK'] }
  const solve = { name: 'River', summary: { evOOP: 1.1000000000000001, evIP: 1e-7 },
    config: { board: [], oopSide: side, ipSide: side, spot: { pot: 10, stack: 100, allIn: true, betSizes: [] } } }
  // Open the pool first. On a single connection the saves would run one after the other.
  await Promise.all(Array.from({ length: 6 }, () => prisma.$queryRaw`SELECT pg_sleep(0.05)::text`))
  const ranges = await Promise.all([send(saveRange, range), send(saveRange, range)])
  ranges.push(await send(saveRange, range))
  expect(new Set(ranges.map(r => r.range.id)).size).toBe(1)
  const solves = await Promise.all([send(saveSolve, solve), send(saveSolve, solve)])
  solves.push(await send(saveSolve, solve))
  expect(new Set(solves.map(r => r.solve.id)).size).toBe(1)
  // The same name with other cards is a new range.
  expect((await send(saveRange, { ...range, keys: ['AA'] })).range.id).not.toBe(ranges[0].range.id)
  expect(await prisma.savedRange.count({ where: { userId: identity.id } })).toBe(2)
  expect(await prisma.savedSolve.count({ where: { userId: identity.id } })).toBe(1)
})

it('answers 404 to the slower of two requests that delete one hand', async () => {
  const { stored } = await read(page(1, 10))
  for (const { id } of stored) {
    const answers = await Promise.all([erase(id), erase(id)])
    expect(answers.map(r => r.status).sort()).toEqual([200, 404])
  }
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

it('lists hands of the first importer everywhere after the one-off repair and deletes them as a group', async () => {
  await read(page(1, 1))
  const base = { userId: identity.id, players: [], board: [], odds: {}, isReplay: true, favorite: true, createdAt: new Date('2026-08-11') }
  const replay = { setup: { bb: 100, sb: 50, seats: [{ name: 'Player', stack: 10000 }, { name: 'Other', stack: 10000 }] }, actions: [], board: [] }
  await prisma.search.createMany({ data: ['PokerNow #1', 'PokerNow #2', 'Replay · 1/2'].map(name => ({ ...base, name, replay })) })
  const names = async () => (await read(review(request('GET')))).hands.map(h => h.name).sort()
  expect(await names()).toEqual(['Hand #1'])
  const repair = readFileSync(new URL('../prisma/early-imports.sql', import.meta.url), 'utf8')
  for (let i = 0; i < 2; i++) await prisma.$executeRawUnsafe(repair)
  expect(await names()).toEqual(['Hand #1', 'PokerNow #1', 'PokerNow #2'])
  expect((await index()).find(s => s.id === 'early-2026-08-11')).toMatchObject({ replays: 2, favorites: 2, legacy: true })
  await read(command({ op: 'delete', id: 'early-2026-08-11', confirm: 'DELETE' }))
  expect(await saved()).toBe(2)
})

it('leaves replayer favorites out of the statistics and keeps early imports without a hand ID', async () => {
  await read(page(1, 2))
  const replay = { setup: { sb: 1, bb: 2, seats: [{ name: 'A', stack: 200 }, { name: 'B', stack: 200 }] }, actions: [], board: [], hero: 0 }
  for (const name of ['PokerNow #7', 'Replay · 1/2', 'Replay']) {
    await read(create(request('POST', { name, players: [null, null], board: [], odds: {}, isReplay: true, favorite: true, replay })))
  }
  const { hands, nextCursor } = await read(stats(request('GET')))
  expect(hands.map(h => h.name).sort()).toEqual(['Hand #1', 'Hand #2', 'PokerNow #7'])
  expect(nextCursor).toBeNull()
  expect(await saved()).toBe(5)
})

it('retains one completed ledger through a retry and a clear of unstarred replays', async () => {
  const { stored } = await read(page(1, 3))
  await read(star(stored[0].id))
  await read(addLedger())
  await read(addLedger())
  expect((await ledger(request('POST', { version: null, record: { ...record, label: 'Other' } }))).status).toBe(409)
  expect(await read(clear(request('DELETE')))).toMatchObject({ deleted: 2 })
  expect(await saved()).toBe(1)
  expect((await read(bankroll(request('GET')))).records).toMatchObject([record])
})

it('rejects an earlier outstanding balance after a completed session has been saved', async () => {
  await read(page(1, 1))
  await read(addLedger())
  const current = (await read(bankroll(request('GET')))).records[0]
  const snapshot = { ...record, stack: 16000, buyOut: 0, minutes: 60, end: '2026-04-15T09:00:00.000Z' }
  const stale = await ledger(request('POST', { version: current.updatedAt, record: snapshot }))
  expect(stale.status).toBe(409)
  expect((await read(bankroll(request('GET')))).records).toEqual([current])
})

// A browser sends a request again by itself when the connection closes before the answer.
it('accepts a repeated ledger save, ledger update, ledger removal and session deletion', async () => {
  const timed = { ...record, minutes: 118.98333333333333 } // comes back with another last digit
  const add = () => ledger(request('POST', { version: null, record: timed }))
  await read(page(1, 1))
  await read(add())
  await read(add())
  const [{ updatedAt: version }] = (await read(bankroll(request('GET')))).records
  const change = net => ledger(request('POST', { version, record: { ...timed, net, buyOut: record.buyIn + net } }))
  await read(change(7000))
  await read(change(7000))
  expect((await change(8000)).status).toBe(409)
  const [current] = (await read(bankroll(request('GET')))).records
  expect(current.net).toBe(7000)
  const removal = version => drop(request('DELETE', { key: record.key, version }))
  expect((await removal(version)).status).toBe(409)
  await read(removal(current.updatedAt))
  await read(removal(current.updatedAt))
  await read(command(reset))
  await read(command(reset))
  expect(await saved()).toBe(0)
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
  const { existing, sessions: groups } = await read(command({ op: 'check', handIds: ['game-3', 'game-99'] }))
  expect(existing).toEqual(['game-3'])
  expect(groups).toEqual([{ id: 'game', label: 'Friday', legacy: false, handIds: ['game-3', 'game-99'] }])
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

it('tells which hands an older importer read until the file has been imported again', async () => {
  const versions = async () => (await history('?session=game')).items.map(row => row.importVersion)
  const current = { ...session, importVersion: 1 }
  await read(upload([1, 2].map(sample)))
  expect(await versions()).toEqual([0, 0])
  expect(await index()).toMatchObject([{ id: 'game', importVersion: 0 }])
  await read(upload([sample(1)], { session: current, expected: 3, final: false, uploadId: 'again' }))
  expect(await versions()).toEqual([0, 0])
  await read(upload([2, 3].map(sample), { session: current, expected: 3, offset: 1, uploadId: 'again' }))
  expect(await versions()).toEqual([1, 1, 1])
  expect(await index()).toMatchObject([{ id: 'game', hands: 3, importVersion: 1 }])
  // A tab opened before the release still sends the old reading.
  await read(upload([sample(2)]))
  expect(await versions()).toEqual([1, 0, 1])
  expect((await upload([sample(1)], { session: { ...session, importVersion: 'new' } })).status).toBe(400)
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

it('renames saved replays together with their report, except names the user chose', async () => {
  const { stored } = await read(page(1, 3))
  await read(favorite(request('PATCH', { name: 'Bad call' }), { params: { id: stored[1].id } }))
  const items = [1, 2, 3].map(n => ({ ...sample(n), name: 'Hand #25100000000' + n }))
  await read(upload(items))
  const names = async () => (await prisma.search.findMany({ where: { userId: identity.id }, orderBy: { handId: 'asc' } })).map(h => h.name)
  expect(await names()).toEqual(['Hand #251000000001', 'Bad call', 'Hand #251000000003'])
  expect((await history()).items.map(h => h.name)).toEqual(items.map(h => h.name))
  await read(upload(items.map(item => ({ ...item, name: null }))))
  expect(await names()).toEqual(['Hand #251000000001', 'Bad call', 'Hand #251000000003'])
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

it('archives a session with deals played without the user and keeps an own hand its report lacks', async () => {
  await read(page(1, 3, 'table', { hero: null }))
  await read(page(4, 1, 'table'))
  await read(upload([sample(1), sample(2)]))
  expect(await index()).toMatchObject([{ hands: 2, replays: 4 }])
  expect(await read(command({ op: 'archive', id: 'game' }))).toEqual({ success: true, kept: 1 })
  expect(await index()).toMatchObject([{ hands: 2, replays: 1 }])
  expect((await prisma.search.findFirst({ where: { userId: identity.id } })).handId).toBe('game-4')
})

async function seedTable() {
  const base = { userId: identity.id, format: 'heads-up', playedAt: new Date(playedAt), counters: Buffer.from([0]), slots: [1,2] }
  await prisma.observation.createMany({ data: [
    { ...base, sessionId: 'game', handKey: Buffer.from([1]) },
    { ...base, sessionId: 'game', handKey: Buffer.from([2]), memberships: ['other','shared'] },
    { ...base, sessionId: 'other', handKey: Buffer.from([3]), memberships: ['game'] },
  ] })
}

it('saves every mistake of a set after one of its hands was deleted', async () => {
  const { stored } = await read(page(0, 4))
  const id = randomUUID(), mode = 'personal'
  await read(train(request('POST', { op: 'start', id, mode, count: 4, custom: false })))
  expect((await erase(stored[0].id)).status).toBe(200)
  const at = new Date().toISOString()
  const summary = { id, mode, at, count: 4, graded: 0, correct: 0, ms: 4000, solved: 0, evLoss: 0,
    byStreet: [], byPosition: [], weakest: '' }
  const changes = stored.map(hand => {
    const key = 'hand:' + hand.id + ':0:0'
    return { key, item: { key, mode, title: 'Personal hands', reason: 'unsure', due: at, stage: 0,
      ref: { handId: hand.id, hero: 0, frame: 0 } } }
  })
  await read(train(request('POST', { op: 'finish', id, summary, changes })))
  const { bank } = await read(training(request('GET')))
  expect(bank).toHaveLength(4)
  expect(bank.filter(item => item.archived).map(item => item.key)).toEqual([changes[0].key])
})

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
  await read(upload([sample(1)]))
  const { data } = await prisma.sessionHand.findFirst({ where: { userId: identity.id } })
  await prisma.$executeRaw`
    INSERT INTO "SessionHand" ("userId", "handId", "sessionId", data)
    SELECT ${identity.id}, 'game-1-' || n, 'game', ${data} FROM generate_series(2, 4000) n`
  await read(upload([{ ...sample(0), handId: 'zzz' }], { session: { ...session, id: 'zzz' } }))
  const first = await history()
  expect(first.items).toHaveLength(4000)
  expect(first.nextCursor).toBe(first.items.at(-1).handId)
  await read(command(reset))
  const last = await history('?cursor=' + first.nextCursor)
  expect(last.items).toMatchObject([{ handId: 'zzz' }])
  expect(last.nextCursor).toBeNull()
})

it('ends a page of measurements before the response gets too large', async () => {
  await read(upload([sample(1)]))
  const item = { ...sample(1), insight: ['x'.repeat(9000)] }
  await prisma.sessionHand.createMany({ data: Array.from({ length: 500 }, (_, i) => ({
    userId: identity.id, sessionId: 'game', handId: 'large-' + i, data: pack(item),
  })) })
  const seen = []
  let cursor = null
  do {
    const page = await history(cursor ? '?cursor=' + cursor : '')
    expect(JSON.stringify(page).length).toBeLessThan(3_600_000)
    seen.push(...page.items.map(row => row.handId))
    cursor = page.nextCursor
  } while (cursor)
  expect(seen).toHaveLength(501)
  expect(new Set(seen).size).toBe(501)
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

it('reports the current name of an older import, so a full import can keep it', async () => {
  await read(page(1, 2))
  await read(command({ op: 'rename', id: 'game', label: 'Home game' }))
  const { stored } = await read(command({ op: 'check', handIds: ['game-1', 'game-9'] }))
  expect(stored).toEqual([{ id: expect.any(String), handId: 'game-1', hero: 0, label: 'Home game', importVersion: 0 }])
})

it('corrects replays of an older importer on reimport and keeps what was added to them', async () => {
  const cards = [{ v: 'A', s: 's' }, { v: 'K', s: 's' }]
  // The old importer read the straddle of seat 1 as a raise and 2.00 as 2, and kept no currency.
  const old = (n, extra) => deal(n, 0.01, [{ street: 0, type: 'raise', seat: 1, amount: 4 }, { street: 0, type: 'fold', seat: 0 }], extra)
  const fresh = (n, extra) => deal(n, 1, [{ street: 0, type: 'fold', seat: 0 }], { importVersion: 1, ...extra })
  function deal(n, scale, actions, { hero = 0, shown = cards, ...extra } = {}) {
    return { handId: 'game-' + n, players: [null, null], board: [], odds: {}, isReplay: true, replay: {
      setup: { bb: 200 * scale, sb: 100 * scale, cents: true, ...(scale === 1 && { currency: '€' }), seats: [{ name: 'Player', stack: 10000 * scale, cards: shown }, { name: 'Other', stack: 10000 * scale }] },
      actions, board: [], hero, playedAt, stats: { ...sample(n).stats, hero, bb: 200 * scale }, session: { id: 'first', label: 'Friday' }, ...extra,
    } }
  }
  const send = items => read(save(request('POST', { preserveExisting: true, items })))
  const { stored: [{ id }] } = await send([old(1, { hiddenOpponents: [1] }), old(2, { hero: null, heroAbsent: true }), old(3), old(4), old(5)])
  await read(star(id))
  await read(flag(request('PATCH', { id, hero: 0, flagged: true })))
  await read(upload([1, 2, 3, 4, 5].map(sample)))
  const check = async () => (await read(command({ op: 'check', handIds: ['game-1', 'game-3'] }))).stored.map(r => r.importVersion).sort()
  expect(await check()).toEqual([0, 0])
  const moved = fresh(5)
  moved.replay.actions[0].seat = 1
  await send([fresh(1), fresh(2), fresh(3, { hero: 1 }), fresh(4, { shown: null }), moved])
  expect(await check()).toEqual([0, 1])
  const rows = await prisma.search.findMany({ where: { userId: identity.id }, orderBy: { handId: 'asc' } })
  const { setup, actions, stats } = fresh(1).replay
  expect(rows[0]).toMatchObject({ id, favorite: true, replay: { setup, actions, stats, hiddenOpponents: [1], reviewFlags: { 0: true }, session: { id: 'game' } } })
  expect(rows[1].replay).toMatchObject({ setup, actions, hero: 0 })
  expect(rows[1].replay).not.toHaveProperty('heroAbsent')
  // Another seat, a copy without the known cards and another seat order change nothing.
  expect(rows.slice(2).map(r => r.replay.setup.bb)).toEqual([2, 2, 2])
  await send([deal(1, 5, [{ street: 0, type: 'fold', seat: 0 }], { importVersion: 1 }), old(2)])
  expect((await prisma.search.findMany({ where: { userId: identity.id }, orderBy: { handId: 'asc' } })).map(r => r.replay.setup.bb)).toEqual([200, 200, 2, 2, 2])
})

it('gives replays saved without a seat the seat and hole cards of a later personal import', async () => {
  const deal = (n, hero, cards = null, extra = {}) => ({
    handId: 'game-' + n, players: [null, null], board: [], odds: {}, isReplay: true, replay: {
      setup: { bb: 100, sb: 50, seats: [{ name: 'Player', stack: 10000, cards }, { name: 'Other', stack: 10000, cards: null }] },
      actions: [{ street: 0, type: 'fold', seat: 0 }], board: [], roster: [0, 1], hero, playedAt,
      stats: hero == null ? null : { ...sample(n).stats, hero }, session: { id: 'first', label: 'Friday' }, ...extra,
    },
  })
  const send = items => read(save(request('POST', { preserveExisting: true, items })))
  const { stored: [first] } = await send([deal(1, null), deal(2, null, null, { heroAbsent: true }),
    deal(3, null, null, { actions: [{ street: 0, type: 'fold', seat: 1 }] }), deal(4, 1)])
  await read(star(first.id))
  await read(flag(request('PATCH', { id: first.id, hero: 0, flagged: true })))
  await read(upload([1, 2, 3].map(sample)))
  const { stored } = await read(command({ op: 'check', handIds: ['game-1', 'game-2', 'game-3', 'game-4'] }))
  expect(Object.fromEntries(stored.map(r => [r.handId, r.hero]))).toEqual({ 'game-1': null, 'game-2': null, 'game-3': null, 'game-4': 1 })
  const cards = [{ v: 'A', s: 's' }, { v: 'K', s: 's' }]
  expect(await send([1, 2, 3, 4].map(n => deal(n, 0, cards)))).toMatchObject({ saved: 0, duplicates: 4 })
  const rows = await prisma.search.findMany({ where: { userId: identity.id }, orderBy: { handId: 'asc' } })
  const seat = { hero: 0, stats: sample(1).stats, setup: { seats: [{ name: 'Player', stack: 10000, cards }, { name: 'Other', cards: null }] } }
  expect(rows[0]).toMatchObject({ favorite: true, replay: { ...seat, roster: [0, 1], reviewFlags: { 0: true }, session: { id: 'game' } } })
  expect(rows[1].replay).toMatchObject({ ...seat, heroAbsent: false })
  // Other seats in the actions mean another seat order, and a known seat stays.
  expect(rows.slice(2).map(r => [r.replay.hero, r.replay.setup.seats[0].cards])).toEqual([[null, null], [1, null]])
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

it.each(['imported again', 'cleared'])('stops listing an upload day when its last replay is %s and keeps the ledger', async how => {
  await read(page(1, 2))
  await prisma.$executeRaw`UPDATE "Search" SET replay = replay - 'session' WHERE "userId" = ${identity.id}`
  const [{ id: day }] = await index()
  expect(day).toMatch(/^day:/)
  await read(ledger(request('POST', { version: null, record: { ...record, sessionId: day } })))
  await read(upload([sample(1)]))
  expect((await index()).find(s => s.id === day)).toMatchObject({ hands: 1, ledger: true })
  await read(how === 'cleared' ? clear(request('DELETE')) : upload([sample(1), sample(2)]))
  expect(await index()).toMatchObject([{ id: 'game', hands: how === 'cleared' ? 1 : 2 }])
  expect((await read(bankroll(request('GET')))).records).toMatchObject([{ net: 6000, sessionId: day }])
})

it('keeps a forgotten nickname out of a replay that a new import corrects', async () => {
  const refs = ['1', '2'].map(n => n.repeat(64))
  const deal = (bb, extra) => save(request('POST', { preserveExisting: true, items: [{ handId: 'game-1', players: [null, null], board: [], odds: {}, isReplay: true,
    replay: { setup: { bb, seats: [{ name: 'Player' }, { name: 'Other' }] }, actions: [{ type: 'fold', seat: 0 }], board: [], hero: 0, refs, ...extra } }] }))
  await read(deal(100))
  const { profiles: [me] } = await updatePlayers(identity.id, { op: 'identify', players: [
    { ref: refs[0], aliases: ['Player'], isSelf: true }, { ref: refs[1], aliases: ['Other'] }] }, true)
  await resetIdentity(identity.id, { op: 'resetIdentity', profileId: me.id, confirmation: 'RESET IDENTITY' })
  await read(deal(200, { importVersion: 1 }))
  const { replay } = await prisma.search.findFirst({ where: { userId: identity.id } })
  expect(replay).toMatchObject({ setup: { bb: 200, seats: [{ name: 'You' }, { name: 'Other' }] }, refs: [null, refs[1]] })
})

it('joins an entry of player statistics and a ledger to the report of the same deals', async () => {
  const key = n => String(n).repeat(64)
  const deal = n => ({ ...sample(n), observationKey: key(n) })
  await prisma.observation.createMany({ data: [1, 2].map(n => ({
    userId: identity.id, sessionId: 'table', handKey: Buffer.from(key(n), 'hex'),
    format: 'heads-up', playedAt: new Date(playedAt), counters: Buffer.from([0]), slots: [1, 2],
  })) })
  // The API no longer links a ledger to a table without hands, the release of 26 December did.
  const { key: ledgerKey, ...summary } = record
  await prisma.ledgerEntry.create({ data: { userId: identity.id, key: ledgerKey, sessionId: 'table', summary } })
  await read(upload([deal(1)]))
  expect(await index()).toMatchObject([{ id: 'game', hands: 1, ledger: true, observations: 2 }])
  // The second evening of the table stays a session of its own.
  await read(upload([deal(2)], { session: { ...session, id: 'second' } }))
  expect((await index()).map(s => [s.id, s.hands]).sort()).toEqual([['game', 1], ['second', 1]])
})

it('names every saved report and older replay group that shares a deal with a file, first the one whose name stays', async () => {
  const later = days => new Date(Date.parse(session.importedAt) + days * 864e5).toISOString()
  await read(page(4, 1, 'older'))
  await read(upload([sample(3)], { session: { ...session, id: 'tuesday', label: 'Tuesday', importedAt: later(1) } }))
  await read(upload([sample(1), sample(2)], { session: { ...session, label: 'Monday' } }))
  await read(upload([sample(9)], { session: { ...session, id: 'unrelated' } }))
  const check = async handIds => (await read(command({ op: 'check', handIds }))).sessions
    .map(s => [s.id, s.label, s.legacy, s.handIds.sort()])
  expect(await check(['game-1', 'game-2', 'game-3', 'game-4', 'game-5'])).toEqual([
    ['game', 'Monday', false, ['game-1', 'game-2']], ['tuesday', 'Tuesday', false, ['game-3']], ['older', 'Friday', true, ['game-4']]])
  expect(await check(['game-2'])).toEqual([['game', 'Monday', false, ['game-2']]])
  expect(await check(['game-5'])).toEqual([])
  expect(await read(upload([1, 2, 3, 4].map(sample), { session: { ...session, id: 'week', label: 'Whole week', importedAt: later(2) } })))
    .toMatchObject({ label: 'Monday', hands: 4 })
  await newPlayer()
  expect(await check(['game-1'])).toEqual([])
})

const inEuros = n => ({ ...sample(n), stats: { ...sample(n).stats, currency: '€' } })
it('tells a file the currency of the saved game, also if it is another part of that game', async () => {
  await read(page(4, 1, 'older'))
  await read(upload([sample(1)]))
  await read(upload([sample(2), inEuros(3)], { session: { ...session, id: 'euros' } }))
  await read(upload([inEuros(5)], { session: { ...session, id: 'part' } }))
  const check = async (handIds, id) => Object.fromEntries((await read(command({ op: 'check', handIds, id }))).sessions.map(s => [s.id, s.currency]))
  expect(await check(['game-1', 'game-2', 'game-3', 'game-4'])).toEqual({ game: undefined, euros: '€', older: undefined })
  expect(await check(['game-6'])).toEqual({})
  expect(await check(['game-6'], 'part')).toEqual({ part: '€' })
  expect(await check(['game-1'], 'gone')).toEqual({ game: undefined })
  expect((await command({ op: 'check', handIds: ['game-6'], id: 'not/an id' })).status).toBe(400)
  await newPlayer()
  expect(await check(['game-5'], 'part')).toEqual({})
})

it('shows saved replays in the currency of their report', async () => {
  const deal = (n, setup, stats = { ...sample(n).stats, currency: setup.currency }) => ({
    handId: 'game-' + n, players: [null, null], board: [], odds: {}, isReplay: true, replay: { importVersion: 1, stats,
      setup: { bb: 100, seats: [{ name: 'Player', stack: 10000 }, { name: 'Other', stack: 10000 }], ...setup }, actions: [], board: [], hero: 0, playedAt } })
  const cash = { cents: true }
  const { stored: [{ id }] } = await read(save(request('POST', { preserveExisting: true,
    items: [deal(1, cash), deal(2, { ...cash, currency: '£' }), deal(3, { cents: false }), deal(4, cash, null)] })))
  await read(star(id))
  await read(flag(request('PATCH', { id, hero: 0, flagged: true })))
  const units = async () => (await prisma.search.findMany({ where: { userId: identity.id }, orderBy: { handId: 'asc' } }))
    .map(({ replay: { setup, stats } }) => [setup.currency, stats?.currency])
  await read(upload([1, 2, 3, 4].map(inEuros)))
  expect(await units()).toEqual([['€', '€'], ['€', '€'], [undefined, undefined], ['€', undefined]])
  const row = await prisma.search.findUnique({ where: { id } })
  expect(row).toMatchObject({ favorite: true, replay: { ...deal(1, { ...cash, currency: '€' }).replay, reviewFlags: { 0: true }, session: { id: 'game' } } })
  await read(upload([1, 2, 3, 4].map(sample)))
  expect(await units()).toEqual(Array(4).fill([undefined, undefined]))
})

it('gives the whole game the currency chosen for its ledger, also hands that the file lacks', async () => {
  const chips = n => ({ ...sample(n), stats: { ...sample(n).stats, cents: false } })
  const deal = (n, cents = true) => ({ handId: 'game-' + n, players: [null, null], board: [], odds: {}, isReplay: true, replay: {
    setup: { bb: 100, cents, seats: [{ name: 'Player', stack: 10000 }, { name: 'Other', stack: 10000 }] },
    actions: [], board: [], hero: 0, playedAt, stats: sample(n).stats } })
  const table = (key, unit, sessionId = 'game') => ({ handKey: key.repeat(64), sessionId, playedAt, unit, format: 'heads-up', seats: [] })
  await read(upload([sample(1), sample(2), chips(3)]))
  await read(upload([sample(9)], { session: { ...session, id: 'another' } }))
  await read(save(request('POST', { preserveExisting: true, items: [deal(1), deal(2), deal(3, false), deal(9)] })))
  await prisma.observation.createMany({ data: [table('1', '$'), table('2', null), table('3', 'chips'), table('9', '$', 'another')]
    .map(({ handKey, seats: _, ...row }) => ({ ...row, userId: identity.id, handKey: Buffer.from(handKey, 'hex'), slots: [], counters: Buffer.alloc(0) })) })
  const units = async () => ({
    report: (await history()).items.map(i => i.stats.currency ?? null),
    replays: (await prisma.search.findMany({ where: { userId: identity.id }, orderBy: { handId: 'asc' } }))
      .map(({ replay: { setup, stats } }) => [setup.currency ?? null, stats.currency ?? null]),
    table: (await prisma.observation.findMany({ where: { userId: identity.id }, orderBy: { handKey: 'asc' } })).map(o => o.unit),
  })
  const part = (item, currency) => upload([item], { session: { ...session, currency } })
  const none = [null, null], euros = ['€', '€']
  await read(part(inEuros(1), '€'))
  expect(await units()).toEqual({ report: ['€', '€', null, null], replays: [euros, euros, none, none], table: ['€', '€', 'chips', '$'] })
  await read(part(sample(2), '$'))
  expect(await units()).toEqual({ report: [null, null, null, null], replays: [none, none, none, none], table: ['$', '$', 'chips', '$'] })
  // Without a choice, as from a tab of an older release, only the hands of the file change.
  await read(upload([inEuros(1)]))
  expect((await units()).report).toEqual(['€', null, null, null])
  for (const currency of ['chips', '', 5]) expect((await part(sample(1), currency)).status).toBe(400)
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

it('saves concurrent batches once each when there is room for all of them', async () => {
  const attempts = await Promise.all(Array.from({ length: 8 }, (_, i) => page(i + 1, 1)))
  const results = await Promise.all(attempts.map(read))
  expect(results.map(r => r.limit.used).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  expect(await saved()).toBe(8)
})

it('honors 10,000 Pro slots under competing writes without limiting the complete personal report', async () => {
  const userId = identity.id
  await prisma.user.update({ where: { id: userId }, data: { plan: 'pro' } })
  await prisma.$executeRaw`
    INSERT INTO "Search" (id, "userId", players, board, odds)
    SELECT ${userId} || n::text, ${userId}, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb FROM generate_series(1,9999) n`
  const attempts = await Promise.all([page(1, 1), page(2, 1)])
  expect(attempts.map(r => r.status).sort()).toEqual([200,409])
  const winner = attempts.findIndex(r => r.status === 200)
  const { stored } = await read(attempts[winner])
  expect(await attempts[1 - winner].json()).toMatchObject({
    code: 'history_full', limit: { used: 10000, cap: 10000, atCap: true },
  })
  expect(await read(page(winner + 1, 1))).toMatchObject({
    saved: 0, duplicates: 1, stored: [{ id: stored[0].id, duplicate: true }],
  })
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

it('accepts a reimport that finds more players in a saved hand, but no other player', async () => {
  await read(upload([sample(1), sample(2)]))
  await read(page(1, 1))
  const more = sample(1)
  Object.assign(more.stats, { hero: 1, players: 3, net: 0 })
  expect(await read(upload([more, sample(2), sample(3)]))).toMatchObject({ hands: 3, complete: true })
  const saved = await history()
  expect(saved.items.map(i => [i.handId, i.stats.hero, i.stats.players])).toEqual([['game-1', 1, 3], ['game-2', 0, 2], ['game-3', 0, 2]])
  const other = sample(2)
  other.stats.hero = 1
  for (const items of [[more, other], [sample(1), sample(2)]]) {
    const refused = await upload(items)
    expect(refused.status).toBe(409)
    expect((await refused.json()).error).toContain('different player')
  }
  expect(await history()).toEqual(saved)
  // Replays without a report know their number of players too.
  await newPlayer()
  await read(page(1, 3))
  const added = [1, 2].map(n => ({ ...sample(n), stats: { ...more.stats } }))
  expect(await read(upload([...added, sample(3)]))).toMatchObject({ hands: 3, complete: true })
})

it('compares a new report only with a recorded seat, never with the guess stored on an old anonymous replay', async () => {
  const { stored } = await read(page(1, 2))
  const guess = hero => ({ hero, stats: { ...sample(1).stats, v: 2, hero: 1, net: 400 } })
  for (const [i, hero] of [null, 1].entries()) {
    const { id } = stored[i], { replay } = await prisma.search.findUnique({ where: { id } })
    await prisma.search.update({ where: { id }, data: { replay: { ...replay, ...guess(hero) } } })
  }
  expect((await upload([1, 2].map(sample))).status).toBe(409)
  expect(await read(upload([sample(1)]))).toMatchObject({ hands: 1, complete: true })
  await read(erase(stored[0].id))
  const [item] = (await history()).items
  expect(item).toMatchObject({ handId: 'game-1', stats: { hero: 0, net: -50 } })
  const replay = { actions: [], board: [], setup: { bb: 100, seats: [] }, ...guess(null) }
  await read(save(request('POST', { preserveExisting: true, items: [{ handId: 'game-1', players: [], board: [], odds: {}, isReplay: true, replay }] })))
})

const seated = (n, hero) => ({ ...sample(n), stats: { ...sample(n).stats, hero } })

it('accepts the same player when a corrected import moves the seat in a few hands', async () => {
  await read(upload([seated(1, 0), seated(2, 0), seated(3, 1)]))
  const fixed = [1, 2, 3].map(n => seated(n, 0))
  fixed[0].stats.net = 5000
  expect(await read(upload(fixed))).toMatchObject({ id: 'game', hands: 3, complete: true })
  const { items } = await history()
  expect(items.map(i => i.stats.hero)).toEqual([0, 0, 0])
  expect(items[0].stats.net).toBe(5000)
  expect((await upload([1, 2, 3].map(n => seated(n, 1)))).status).toBe(409)
  expect(await history()).toEqual({ items, nextCursor: null })
})

it('refuses a tie, where one hand agrees and one does not', async () => {
  await read(upload([seated(1, 0), seated(2, 1)]))
  expect((await upload([seated(1, 0), seated(2, 0)])).status).toBe(409)
})

it('counts the seats over every group of a staged upload and counts a replayed deal once', async () => {
  await read(page(1, 1))
  await read(upload([seated(1, 0), seated(7, 0), seated(8, 0)]))
  const hands = Array.from({ length: 8 }, (_, i) => seated(i + 1, i ? 0 : 1))
  const options = { uploadId: 'corrected', expected: 8 }
  for (let i = 0; i < 7; i++) await read(upload([hands[i]], { ...options, offset: i, final: false }))
  expect(await read(upload([hands[7]], { ...options, offset: 7 }))).toMatchObject({ hands: 8, complete: true })
})

it('refuses a report from a tab that still reads 1.00 as one cent, and keeps the correct one', async () => {
  await read(upload([sample(1), sample(2)]))
  const before = await history()
  const old = n => ({ ...sample(n), stats: { ...sample(n).stats, bb: 1, net: -0.5, pot: 1.5 } })
  const refused = await upload([sample(1), old(2), old(3)])
  expect(refused.status).toBe(400)
  expect((await refused.json()).error).toContain('Reload this page')
  expect(await history()).toEqual(before)
  await read(upload([{ ...old(4), stats: { ...old(4).stats, cents: false } }]))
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

it('keeps hole cards and grades when another copy of the log has none or different ones', async () => {
  const grade = [0, 0, 100, null, 'Raise', 'Raise', 'Matches the guide.', 1, 4, null]
  const holding = (n, cards) => ({ ...sample(n), insight: [1, cards, 0, [1,0,0,0], [0,0,0,0], [], cards ? [grade] : [], cards ? 0 : 1, 0, 0] })
  const stored = async () => Object.fromEntries((await history()).items.map(r => [r.handId, r.insight]))
  await read(upload([holding(1, 'AKs')]))
  await read(upload([holding(1, null), holding(2, null)]))
  expect(await stored()).toEqual({ 'game-1': holding(1, 'AKs').insight, 'game-2': holding(2, null).insight })
  const other = await upload([holding(1, 'QJo'), holding(3, 'TT')])
  expect(other.status).toBe(409)
  expect((await other.json()).error).toContain('different hole cards')
  expect(await stored()).toEqual({ 'game-1': holding(1, 'AKs').insight, 'game-2': holding(2, null).insight })
  await read(upload([holding(1, 'AKs'), holding(2, 'QQ')]))
  expect((await stored())['game-2']).toEqual(holding(2, 'QQ').insight)
  // The kept checks still come from the older importer, so the hand keeps its number.
  await read(upload([holding(1, null), holding(2, 'QQ')], { session: { ...session, importVersion: 1 } }))
  expect((await history()).items.map(r => [r.insight[1], r.importVersion])).toEqual([['AKs', 0], ['QQ', 1]])
  // Another player also has other cards, but the seat is what counts. A result without checks stays one.
  const seat = (n, cards) => ({ ...holding(n, cards), stats: { ...sample(n).stats, hero: 1 } })
  expect((await (await upload([seat(1, 'QJo'), seat(2, 'TT')])).json()).error).toContain('different player')
  await read(upload([{ ...sample(1), insight: null }]))
  expect((await stored())['game-1']).toBeNull()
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

const ref = n => n.toString(16).padStart(64, '0')
const observed = n => ({ handKey: ref(n), sessionId: 'game', playedAt, unit: '$', format: 'heads-up',
  seats: [1, 2].map(p => ({ ref: ref(p), stats: [1, 0] })) })

it('refuses replays and observations that arrive after their saved session was deleted', async () => {
  await read(players(request('POST', { op: 'identify', players: [1, 2].map(p => ({ ref: ref(p), aliases: ['P' + p] })) })))
  await read(upload([1, 2, 3].map(sample)))
  const replays = () => page(1, 3, 'game', { reported: true })
  const table = () => observe(request('POST', { hands: [observed(3)] }, '?reported=1'))
  expect(await read(replays())).toMatchObject({ saved: 3 })
  expect(await read(table())).toMatchObject({ added: 1 })
  await read(command(reset))
  for (const response of [await replays(), await table()]) {
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ code: 'session_conflict' })
  }
  expect(await index()).toEqual([])
  expect(await saved()).toBe(0)
  // Hands can still be saved without a report.
  expect(await read(page(1, 3))).toMatchObject({ saved: 3 })
})

it('keeps storing replays of an import that was merged into another session meanwhile', async () => {
  await read(upload([sample(1)]))
  const next = { ...session, id: 'other' }
  await read(upload([sample(2)], { session: next }))
  await read(upload([sample(1), sample(2)], { session: next }))
  expect(await read(page(1, 1, 'game', { reported: true }))).toMatchObject({ saved: 1 })
  expect(await index()).toMatchObject([{ id: 'other', hands: 2, replays: 1 }])
})

const link = (sessionId, version = null) => ledger(request('POST', { version, record: { ...record, sessionId } }))

it('refuses to link a ledger to a session that was deleted or merged away', async () => {
  const next = { ...session, id: 'other' }
  await read(upload([sample(1)]))
  await read(upload([sample(2)], { session: next }))
  await read(upload([sample(1), sample(2)], { session: next }))
  expect((await link('game')).status).toBe(409)
  expect(await index()).toMatchObject([{ id: 'other', ledger: false }])
  await read(command({ ...reset, id: 'other' }))
  for (let i = 0; i < 10; i++) {
    await read(upload([sample(1)]))
    await Promise.all([read(command(reset)), link('game')])
    expect(await index()).toEqual([])
    expect((await read(bankroll(request('GET')))).records).toEqual([])
  }
})

it('links a ledger to older imports without a report and keeps that link after their hands are gone', async () => {
  const { stored } = await read(page(1, 1, 'older'))
  await read(link('older'))
  await read(erase(stored[0].id))
  const { updatedAt } = (await read(bankroll(request('GET')))).records[0]
  await read(link('older', updatedAt))
  await prisma.search.create({ data: { userId: identity.id, handId: 'undated', players: [], board: [], odds: {}, isReplay: true, replay: {} } })
  const day = (await index()).find(s => s.id.startsWith('day:')).id
  await read(link(day, (await read(bankroll(request('GET')))).records[0].updatedAt))
})

it('refreshes older statistics while the same hands are renamed', async () => {
  await prisma.user.update({ where: { id: identity.id }, data: { plan: 'pro' } })
  const { stored } = await read(page(1, 100))
  await read(upload(Array.from({ length: 100 }, (_, i) => sample(i + 1))))
  const items = stored.map(({ id }) => ({ id, stats: sample(1).stats })).reverse()
  for (let i = 0; i < 12; i++) {
    const answers = await Promise.all([
      backfill(request('POST', { items })), command({ op: 'rename', id: 'game', label: 'Game ' + i }),
    ])
    expect(answers.map(r => r.status)).toEqual([200, 200])
  }
}, 20000)

it('reads the session list and report pages from one state while a merge commits', async () => {
  const userId = identity.id
  await read(upload([sample(1)]))
  await read(upload([sample(2)], { session: { ...session, id: 'other' } }))
  await read(page(1, 1))
  await read(page(2, 1, 'other'))
  const before = await index()
  let merged
  const started = new Promise(resolve => {
    merged = prisma.$transaction(async tx => {
      // Makes every read of the reports wait until the merge is committed.
      await tx.$executeRaw`LOCK TABLE "ImportSession" IN ACCESS EXCLUSIVE MODE`
      await tx.$executeRaw`UPDATE "Search" SET replay = jsonb_set(replay, '{session,id}', '"game"') WHERE "userId" = ${userId}`
      await tx.sessionHand.updateMany({ where: { userId }, data: { sessionId: 'game' } })
      await tx.importSession.delete({ where: { userId_id: { userId, id: 'other' } } })
      resolve()
      await new Promise(done => setTimeout(done, 500))
    })
  })
  await started
  const [list, report] = await Promise.all([index(), history(), merged])
  expect(list).toEqual(before)
  expect(report.items).toHaveLength(2)
  expect(await index()).toMatchObject([{ id: 'game', hands: 2, replays: 2 }])
})

it('limits the reports and unfinished uploads of one account and still accepts known hands', async () => {
  const userId = identity.id
  const next = () => upload([sample(2)], { session: { ...session, id: 'next' } })
  const part = () => upload([sample(1)], { uploadId: 'new', expected: 2, final: false })
  await read(upload([sample(1)]))
  await prisma.$executeRaw`
    INSERT INTO "SessionHand" ("userId", "handId", "sessionId", data)
    SELECT ${userId}, 'old-' || n, 'game', convert_to(repeat('x', 10 * 1024 * 1024), 'UTF8') FROM generate_series(1, 10) n`
  for (const response of [await next(), await part()]) {
    expect(response.status).toBe(409)
    expect((await response.json()).error).toContain('storage limit')
  }
  expect(await index()).toMatchObject([{ id: 'game', hands: 11 }])
  expect(await prisma.sessionUploadPart.count({ where: { userId } })).toBe(0)
  await read(upload([sample(1)]))
  const larger = sample(1)
  larger.insight[6] = [[3, 8, 50, null, null, null, Array.from({ length: 50 }, randomUUID).join(''), null, null, null]]
  expect((await upload([larger])).status).toBe(409)

  await prisma.sessionHand.deleteMany({ where: { userId, handId: { startsWith: 'old-' } } })
  await prisma.$executeRaw`
    INSERT INTO "SessionUploadPart" ("userId", "uploadId", "offset", count, signature, digest, payload, "expiresAt")
    SELECT ${userId}, 'old', n, 1, '', '', convert_to(repeat('x', 10 * 1024 * 1024), 'UTF8'), now() + interval '1 day' FROM generate_series(0, 9) n`
  expect((await part()).status).toBe(409)
  expect((await next()).status).toBe(409)
  await prisma.sessionUploadPart.deleteMany({ where: { userId } })
  await read(part())
  await read(next())
}, 30000)

// An older release stored replays without a session, a date or a table key.
const bare = (n, hero = 0) => save(request('POST', { preserveExisting: true, items: [{ handId: 'game-' + n, players: [null, null],
  board: [], odds: {}, isReplay: true, replay: { setup: { bb: 100, seats: [{ name: 'Player' }, { name: 'Other' }] }, actions: [], hero } }] }))
const replays = () => prisma.search.findMany({ where: { userId: identity.id }, orderBy: { handId: 'asc' } })

// Every page relies on this. A hand is listed once, its session counts it, and its replay has the same session, date and table.
async function inStep() {
  const { items } = await history()
  const rows = new Map(items.map(item => [item.handId, item]))
  expect(rows.size).toBe(items.length)
  for (const { id, hands, expected } of await index()) {
    expect([hands, expected]).toEqual(Array(2).fill(items.filter(i => i.session.id === id).length))
  }
  for (const { id, handId, playedAt, replay } of await replays()) {
    expect(rows.get(handId)).toMatchObject({ replayId: id, playedAt: playedAt.toISOString(), observationKey: replay.observationKey,
      session: { id: replay.session.id, label: replay.session.label } })
  }
  return items.map(item => [item.stats.net, item.playedAt])
}

it('keeps replays and their report in step through older imports, corrections, merges and renames', async () => {
  const undated = n => ({ ...sample(n), playedAt: null }), lost = [-50, playedAt]
  await read(bare(1))
  await read(bare(2))
  await read(upload([1, 2, 3].map(sample)))
  await inStep()
  const corrected = undated(1)
  corrected.stats.net = 125
  await read(upload([corrected, sample(2)]))
  expect(await inStep()).toEqual([[125, playedAt], lost, lost])
  // The same hand from another player's seat.
  expect((await bare(3, 1)).status).toBe(409)
  // The next file shares only hand 3. The replays of hands 1 and 2 have to follow it.
  const next = { session: { ...session, id: 'next', importedAt: '2026-06-01T00:00:00.000Z' } }
  await read(upload([undated(4)], next))
  await read(upload([sample(3), sample(4)], next))
  expect(await index()).toMatchObject([{ id: 'next', hands: 4, replays: 2 }])
  expect(await inStep()).toEqual([[125, playedAt], lost, lost, lost])
  await read(command({ op: 'rename', id: 'next', label: 'Home game' }))
  await inStep()
  expect((await replays()).map(r => r.replay.session.label)).toEqual(['Home game', 'Home game'])
})

it('renames and deletes sessions that hold only replays, a ledger or table hands, but renames none that is gone', async () => {
  const rename = id => command({ op: 'rename', id, label: 'Home game' })
  const { stored } = await read(page(1, 1))
  await read(rename('game'))
  await read(addLedger())
  await read(erase(stored[0].id))
  await read(rename('game'))
  expect(await index()).toMatchObject([{ label: 'Home game', ledger: true, replays: 0 }])
  await read(command(reset))
  await read(page(1, 1))
  await read(command(reset))
  await seedTable()
  // One is listed only through a hand of another session, and the last has only its own hands.
  for (const id of ['shared', 'game', 'other']) await read(command({ ...reset, id }))
  expect(await index()).toEqual([])
  expect((await rename('game')).status).toBe(404)
})

it('never archives a hand of the user that the report lacks', async () => {
  await read(upload([sample(1)]))
  await read(page(1, 2))
  await command({ op: 'archive', id: 'game', keepFavorites: false })
  expect((await replays()).map(r => r.handId)).toContain('game-2')
})

it('joins a long upload to the session it overlaps and leaves one receipt when it is sent again', async () => {
  await read(upload([sample(1)]))
  for (let round = 0; round < 2; round++) {
    for (let offset = 0; offset < 8; offset++) {
      await read(upload([sample(offset + 1)], { session: { ...session, id: 'long' }, uploadId: 'long', expected: 8, offset, final: offset === 7 }))
    }
    expect(await index()).toMatchObject([{ id: 'game', hands: 8 }])
  }
  expect(await prisma.sessionUploadPart.count({ where: { userId: identity.id } })).toBe(1)
})

it('splits a long history into answers that the host accepts', async () => {
  const facts = Array(300).fill(['river-calls', 1, 8, 'call vs 90% pot'])
  const long = n => ({ ...sample(n), insight: [1, 'AKs', 0, [1,0,0,0], [0,0,0,0], facts, [], 0, 0, 0] })
  for (const from of [0, 250]) await read(upload(Array.from({ length: 250 }, (_, i) => long(from + i))))
  const seen = []
  for (let query = ''; query != null;) {
    const text = await (await sessions(request('GET', null, query))).text()
    expect(text.length).toBeLessThan(4_500_000)
    const { items, nextCursor } = JSON.parse(text)
    seen.push(...items.map(item => item.handId))
    query = nextCursor && '?cursor=' + nextCursor
  }
  expect([seen.length, new Set(seen).size]).toEqual([500, 500])
})
