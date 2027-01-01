// Hands saved by the old PokerNow text importer hold dollars where cents belong.
import { GET as sessions, POST as edit } from '@/app/api/sessions/route'
import { POST as save } from '@/app/api/searches/import/route'
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { pack } from '@/lib/sessionStore'
import { repair as repairAll, repairUser } from '../scripts/repair-cents.mjs'

const identity = vi.hoisted(() => ({ id: '' }))
vi.mock('@/auth', () => ({ auth: () => ({ user: { id: identity.id } }) }))
vi.mock('@/lib/rateLimit', () => ({ limit: () => ({ ok: true }) }))
beforeEach(async () => {
  identity.id = randomUUID()
  await prisma.user.create({ data: { id: identity.id } })
})
afterEach(async () => { await prisma.user.deleteMany({ where: { id: identity.id } }) })
afterAll(async () => { await prisma.$disconnect() })

const repair = write => prisma.$transaction(tx => repairUser(tx, identity.id, write))
const importedAt = '2026-12-01T00:00:00.000Z'
async function read(promise) {
  const response = await promise
  const data = await response.json()
  expect(response.status, data.error).toBe(200)
  return data
}
const request = body => new NextRequest('http://localhost/test', { method: 'POST',
  body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })
const measure = (net, pot, bb) => ({ v: 3, hero: 0, pos: 'BTN', players: 2, format: 'heads-up', bb, cents: true,
  vpip: true, pfr: false, tbOpp: false, tb: false, flop: true, sd: false, wsd: false, agg: 0, calls: 2, net, pot })
// scale 1 is the old form in dollars, 100 the correct one in cents
function deal(handId, { sb = .5, bb = 1, stack = 50, bet = 19, lost = -20, pot = 40, session = 'old' }, scale = 1) {
  const n = v => Math.round(v * scale * 100) / 100
  const stats = measure(n(lost), n(pot), n(bb))
  const replay = {
    setup: { sb: n(sb), bb: n(bb), ante: 0, cents: true, seats: [{ name: 'Ann', stack: n(stack) }, { name: 'Bob', stack: n(stack) }] },
    actions: [{ seat: 0, type: 'call', amount: n(bb), street: 0 }, { seat: 1, type: 'bet', amount: n(bet), street: 1 }],
    board: [], hero: 0, won: { 1: n(pot) }, stats, session: { id: session, label: session },
  }
  return { item: { handId, name: handId, players: [null, null], board: [], odds: {}, isReplay: true, replay },
    row: { handId, name: handId, playedAt: null, stats, insight: null } }
}
const report = (deals, id, meta) => read(edit(request({ op: 'save', session: { id, label: id, playedAt: null, importedAt, ...meta },
  expected: deals.length, items: deals.map(d => d.row), offset: 0, final: true })))
const replays = deals => read(save(request({ preserveExisting: true, items: deals.map(d => d.item) })))
// The API refuses fractions of a cent now, so write old rows as an earlier release did.
const oldReplays = deals => prisma.search.createMany({ data: deals.map(({ item }) => ({ ...item, userId: identity.id, createdAt: importedAt })) })
async function oldReport(deals) {
  const userId = identity.id, n = deals.length
  await prisma.importSession.create({ data: { userId, id: 'old', label: 'old', importedAt, upload: importedAt, expected: n, received: n, complete: true } })
  await prisma.sessionHand.createMany({ data: deals.map(({ row }) => ({ userId, sessionId: 'old', handId: row.handId, data: pack(row) })) })
}
async function stored() {
  const { items } = await read(sessions(new NextRequest('http://localhost/test')))
  const rows = await prisma.search.findMany({ where: { userId: identity.id } })
  const money = r => [r.setup.sb, r.setup.bb, r.setup.seats[0].stack, r.actions[1].amount, r.won[1], r.stats.bb, r.stats.net, r.stats.pot]
  return { report: Object.fromEntries(items.map(i => [i.handId, [i.stats.bb, i.stats.net, i.stats.pot]])),
    replay: Object.fromEntries(rows.map(r => [r.handId, money(r.replay)])) }
}
// a 1/2 hand with whole dollars only, next to one with cents
const cents = ['a', { sb: 1, bb: 2, stack: 50.5 }], whole = ['b', { sb: 1, bb: 2 }], other = { session: 'right', sb: .01, bb: .02, stack: 5 }

it('repairs old hands once and leaves correct sessions alone', async () => {
  const old = [deal(...cents), deal(...whole)], right = [deal('c', other, 100)]
  await oldReport(old)
  await oldReplays(old)
  await report(right, 'right')
  await replays(right)
  const id = (await prisma.search.findFirst({ where: { handId: 'a', userId: identity.id } })).id
  await prisma.$executeRaw`UPDATE "Search" SET favorite = true, replay = replay || '{"reviewFlags":{"0":true}}' WHERE id = ${id}`
  const before = await stored()
  const found = { sessions: 1, replays: 2, reportHands: 2, unclear: 0 }
  expect(await repair(false)).toEqual(found)
  expect(await stored()).toEqual(before)
  expect(await repair(true)).toEqual(found)
  expect(await stored()).toEqual({
    report: { a: [200, -2000, 4000], b: [200, -2000, 4000], c: before.report.c },
    replay: { a: [100, 200, 5050, 1900, 4000, 200, -2000, 4000], b: [100, 200, 5000, 1900, 4000, 200, -2000, 4000], c: before.replay.c },
  })
  expect(await prisma.search.findUnique({ where: { id } })).toMatchObject({ favorite: true, replay: { reviewFlags: { 0: true } } })
  expect(await repair(true)).toEqual({ sessions: 0, replays: 0, reportHands: 0, unclear: 0 })
})

it('leaves later hands of the same game alone when its stakes were 100 times lower', async () => {
  // 1/2 saved by the old importer, then 0.01/0.02 by the right one. Both have the big blind 2.
  const low = id => deal(id, { ...other, session: 'old' }, 100)
  await oldReport([deal(...cents), deal(...whole), deal('no replay', { sb: 1, bb: 2 })])
  await oldReplays([deal(...cents), deal(...whole)])
  const live = low('c'), next = low('d')
  next.item.replay.importVersion = 1
  await report([live], 'old', { importedAt: '2026-12-29T00:00:00.000Z' })
  await report([next], 'old', { importedAt: '2027-01-03T00:00:00.000Z', importVersion: 1 })
  await replays([live, next])
  const before = await stored()
  expect(before.report).toMatchObject({ c: [2, -2000, 4000], d: [2, -2000, 4000] })
  // The report was saved again since, so its hand without a replay can't be dated.
  expect(await repair(true)).toEqual({ sessions: 1, replays: 2, reportHands: 2, unclear: 2 })
  const after = await stored()
  for (const id of ['a', 'b']) expect([after.report[id], after.replay[id][1]]).toEqual([[200, -2000, 4000], 200])
  for (const id of ['c', 'd']) expect([after.report[id], after.replay[id]]).toEqual([before.report[id], before.replay[id]])
  expect(after.report['no replay']).toEqual(before.report['no replay'])
})

it('changes only the replays after the report was imported again', async () => {
  await oldReplays([deal(...cents), deal(...whole)])
  await report([deal(...cents, 100), deal(...whole, 100)], 'old')
  const before = await stored()
  expect(before.report.a).toEqual([200, -2000, 4000])
  expect(await repair(true)).toMatchObject({ replays: 2, reportHands: 0 })
  const after = await stored()
  expect(after.report).toEqual(before.report)
  expect(after.replay.b).toEqual([100, 200, 5000, 1900, 4000, 200, -2000, 4000])
})

it('repairs a hand with an empty seat, names an account that it cannot read and goes on', async () => {
  const ids = [identity.id, randomUUID(), randomUUID()]
  await prisma.user.createMany({ data: ids.slice(1).map(id => ({ id })) })
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const old = (userId, change = {}) => {
      const { item } = deal(...cents)
      return { ...item, userId, replay: { ...item.replay, ...change } }
    }
    const { setup, actions } = old().replay
    const gaps = { setup: { ...setup, seats: [...setup.seats, null] }, actions: [null, ...actions] }
    await prisma.search.createMany({ data: [old(ids[0], gaps), old(ids[1], { runResults: [null] }), old(ids[2])] })
    // other test files use the same database
    const db = { $queryRaw: async () => ids.map(id => ({ id })), $transaction: (...args) => prisma.$transaction(...args) }
    expect(await repairAll(db, true)).toEqual({ users: 2, sessions: 2, replays: 2, reportHands: 0, unclear: 0, skipped: 1 })
    expect(errors).toHaveBeenCalledOnce()
    expect(errors.mock.calls[0].join(' ')).toContain(ids[1])
    const rows = await prisma.search.findMany({ where: { userId: { in: ids } }, select: { userId: true, replay: true } })
    expect(ids.map(id => rows.find(r => r.userId === id).replay.setup.bb)).toEqual([200, 2, 200])
  } finally {
    errors.mockRestore()
    await prisma.user.deleteMany({ where: { id: { in: ids.slice(1) } } })
  }
})
