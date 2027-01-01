// Requests of one account that really overlap. Each case holds a row that the first
// request needs and sends the next one before letting go, so nothing depends on timing.
import { randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { POST as account } from '@/app/api/account/data/route'
import { POST as ledger } from '@/app/api/bankroll/route'
import { POST as observe } from '@/app/api/observations/route'
import { GET as directory, POST as players } from '@/app/api/players/route'
import { POST as recovery } from '@/app/api/recovery/route'
import { POST as importHands } from '@/app/api/searches/import/route'
import { DELETE as clearHands, POST as saveHand } from '@/app/api/searches/route'
import { GET as sessions, POST as edit } from '@/app/api/sessions/route'
import { POST as train } from '@/app/api/training/route'

const user = vi.hoisted(() => ({ id: '', signedIn: true }))
vi.mock('@/auth', () => ({ auth: () => (user.signedIn ? { user: { id: user.id } } : null) }))
vi.mock('@/lib/rateLimit', () => ({ limit: () => ({ ok: true }), getClientIp: () => '127.0.0.1' }))

const ids = []
beforeAll(async () => {
  const [db] = await prisma.$queryRaw`SELECT current_database() AS name`
  expect(db.name).toBe('pokerlab_phase5_test')
})
beforeEach(async () => {
  Object.assign(user, { id: randomUUID(), signedIn: true })
  ids.push(user.id)
  await prisma.user.create({ data: { id: user.id } })
})
afterAll(async () => {
  await prisma.verificationToken.deleteMany({
    where: { OR: ids.flatMap(id => [{ identifier: 'password-recovery:' + id }, { token: 'password-session:' + id }]) },
  })
  await prisma.user.deleteMany({ where: { id: { in: ids } } })
  await prisma.$disconnect()
})

// Keeps the rows locked by `hold` until every request waits behind them or has answered.
async function overlap(hold, ...requests) {
  const answers = []
  await prisma.$transaction(async tx => {
    await hold(tx)
    let open = 0
    for (const send of requests) {
      open++
      answers.push(send().finally(() => { open-- }))
      while (await waiting(tx) < open) await new Promise(resolve => setTimeout(resolve, 5))
    }
  }, { timeout: 10000 })
  return Promise.all(answers)
}
// Requests that wait for this transaction, directly or behind one another.
async function waiting(tx) {
  const [{ n }] = await tx.$queryRaw`
    WITH RECURSIVE line(pid) AS (
      SELECT pg_backend_pid() UNION
      SELECT l.pid FROM line, pg_locks l WHERE NOT l.granted AND line.pid = ANY(pg_blocking_pids(l.pid))
    ) SELECT count(*)::int - 1 AS n FROM line`
  return n
}
const theAccount = tx => tx.$queryRaw`SELECT 1 FROM "User" WHERE id = ${user.id} FOR UPDATE`
const theLedger = tx => tx.$queryRaw`SELECT 1 FROM "LedgerEntry" WHERE "userId" = ${user.id} FOR UPDATE`

const post = (route, body) => route(new NextRequest('http://localhost/api', {
  method: 'POST', body: JSON.stringify(body),
  headers: { 'Content-Type': 'application/json', Origin: 'http://localhost', 'X-PokerLab-Account': user.id },
}))
const get = async (route, query = '') => (await route(new NextRequest('http://localhost/api' + query))).json()
const status = answers => answers.map(response => response.status)
const ok = async answer => expect((await answer).status).toBe(200)

const ref = n => n.toString(16).padStart(64, '0')
const identify = (...list) => post(players, { op: 'identify', players: list.map(n => ({ ref: ref(n), aliases: ['P' + n] })) })
const playedAt = '2026-04-15T08:00:00.000Z'
const session = { id: 'game', label: 'Friday', playedAt, importedAt: '2026-05-01T00:00:00.000Z' }
const report = (...hands) => post(edit, { op: 'save', session, expected: hands.length, offset: 0, final: true,
  items: hands.map(n => ({ handId: 'game-' + n, name: 'Hand #' + n, playedAt, insight: null,
    stats: { hero: 0, players: 2, format: 'heads-up', pos: 'SB', v: 3, bb: 100, cents: true, net: -50, pot: 150, agg: 0, calls: 0,
      vpip: false, pfr: false, tb: false, tbOpp: false, flop: false, sd: false, wsd: false } })) })
const saveLedger = (changes, version = null) => post(ledger, { version, record: { key: ref(1), sessionId: 'game', unit: '$', hero: 'A',
  label: 'Friday', start: playedAt, end: '2026-04-15T10:00:00.000Z', minutes: 120, buyIn: 10000, buyOut: 16000, net: 6000, stack: 0,
  opponents: [], ...changes } })

it('leaves nothing of a table that is saved while all data is being reset', async () => {
  await ok(identify(1, 2))
  const table = { handKey: ref(100), sessionId: 'game', playedAt: null, format: 'heads-up', seats: [1, 2].map(n => ({ ref: ref(n), stats: [1] })) }
  // The reset has cleared the table history when it reaches the player directory.
  const answers = await overlap(tx => tx.$queryRaw`SELECT 1 FROM "PlayerDirectory" WHERE "userId" = ${user.id} FOR UPDATE`,
    () => post(account, { op: 'resetData', confirmation: 'RESET ALL DATA' }), () => post(observe, { hands: [table] }))
  expect(status(answers)).toEqual([200, 409])
  expect(await prisma.observation.count({ where: { userId: user.id } })).toBe(0)
})

it('gives a hand that arrives during a rename the new name', async () => {
  await ok(report(1))
  await ok(saveLedger())
  const replay = { setup: { bb: 100, seats: [{ name: 'A' }, { name: 'B' }] }, actions: [], hero: 0, playedAt, session }
  const answers = await overlap(theLedger, () => post(edit, { op: 'rename', id: 'game', label: 'Home game' }), () => post(importHands,
    { preserveExisting: true, items: [{ handId: 'game-1', players: [null, null], board: [], odds: {}, isReplay: true, replay }] }))
  expect(status(answers)).toEqual([200, 200])
  const hand = await prisma.search.findFirst({ where: { userId: user.id } })
  expect(hand.replay.session).toMatchObject({ id: 'game', label: 'Home game' })
})

it('never lists a session without its hands when it is saved again while it is being deleted', async () => {
  await ok(report(1, 2))
  await ok(saveLedger())
  await overlap(theLedger, () => post(edit, { op: 'delete', id: 'game', confirm: 'DELETE' }), () => report(1, 2))
  const { sessions: list } = await get(sessions, '?list=1')
  expect(list.filter(row => row.hands !== row.expected)).toEqual([])
})

it('keeps the players of two imports that are saved at the same moment', async () => {
  await overlap(theAccount, () => identify(1, 2), () => identify(3))
  expect((await get(directory)).profiles.map(p => p.refs[0].ref).sort()).toEqual([1, 2, 3].map(ref))
})

const spot = { players: [null, null], board: [], odds: {} }
it.each([
  ['calculator hands', () => post(saveHand, spot)],
  ['imports without preserveExisting', () => post(importHands, { items: [spot] })],
])('keeps a full library at its limit when two %s arrive at the same moment', async (_, save) => {
  await prisma.search.createMany({ data: Array.from({ length: 500 }, (_, i) =>
    ({ ...spot, userId: user.id, createdAt: new Date(i), lastAccessedAt: new Date(i) })) })
  expect(status(await overlap(theAccount, save, save))).toEqual([200, 200])
  expect(await prisma.search.count({ where: { userId: user.id } })).toBe(500)
})

it('also clears a hand whose save began before the history was cleared', async () => {
  const clear = () => clearHands(new NextRequest('http://localhost/api', { method: 'DELETE' }))
  const answers = await overlap(theAccount, () => post(saveHand, spot), clear)
  expect(status(answers)).toEqual([200, 200])
  expect(await answers[1].json()).toEqual({ deleted: 1 })
})

it('never spends the daily training allowance twice', async () => {
  const start = id => () => post(train, { op: 'start', id, mode: 'odds', count: 15, custom: false })
  expect(status(await overlap(theAccount, start('one'), start('two'))).sort()).toEqual([200, 409])
  expect(await prisma.trainingSession.count({ where: { userId: user.id } })).toBe(1)
})

it('stores one of two edits that start from the same ledger', async () => {
  await ok(saveLedger({ sessionId: null }))
  const { updatedAt } = await prisma.ledgerEntry.findFirst({ where: { userId: user.id } })
  const change = label => () => saveLedger({ sessionId: null, label }, updatedAt)
  const answers = await overlap(theLedger, change('One'), change('Two'))
  expect(status(answers).sort()).toEqual([200, 409])
  const { summary } = await prisma.ledgerEntry.findFirst({ where: { userId: user.id } })
  expect(summary.label).toBe(answers[0].status === 200 ? 'One' : 'Two')
})

async function recoverable() {
  const username = 'race-' + user.id.slice(0, 8), old = 'the old password'
  await prisma.user.update({ where: { id: user.id }, data: { email: username, password: await bcrypt.hash(old, 4) } })
  const issue = () => { user.signedIn = true; return post(recovery, { action: 'issue', password: old }) }
  const { code } = await (await issue()).json()
  const reset = password => () => { user.signedIn = false; return post(recovery, { action: 'reset', username, code, password }) }
  return { issue, reset }
}

it('refuses a new recovery code to somebody who knows only the password that is being replaced', async () => {
  const { issue, reset } = await recoverable()
  const identifier = 'password-recovery:' + user.id
  const answers = await overlap(tx => tx.$queryRaw`SELECT 1 FROM "VerificationToken" WHERE identifier = ${identifier} FOR UPDATE`,
    reset('a new password'), issue)
  expect(status(answers)).toEqual([200, 409])
  expect(await prisma.verificationToken.count({ where: { identifier } })).toBe(0)
})

it('changes the password once when one recovery code is sent twice', async () => {
  const { reset } = await recoverable()
  const answers = await overlap(theAccount, reset('new password 1'), reset('new password 2'))
  expect(status(answers).sort()).toEqual([200, 400])
  const { password } = await prisma.user.findUnique({ where: { id: user.id } })
  expect(await bcrypt.compare(answers[0].status === 200 ? 'new password 1' : 'new password 2', password)).toBe(true)
})
