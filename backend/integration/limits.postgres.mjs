// Plan limits must hold when one account sends several saves at the same moment.
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { POST as saveRange } from '@/app/api/ranges/route'
import { POST as saveSolve } from '@/app/api/solves/route'
import { POST as share } from '@/app/api/share/route'
import { newCode } from '@/lib/shareLinks'

const identity = vi.hoisted(() => ({ id: '' }))
vi.mock('@/auth', () => ({ auth: () => ({ user: { id: identity.id } }) }))
vi.mock('@/lib/rateLimit', () => ({ limit: () => ({ ok: true }) }))
vi.mock('@/lib/shareLinks', async original => {
  const actual = await original()
  return { ...actual, newCode: vi.fn(actual.newCode) }
})

const ids = []
beforeAll(async () => {
  const [db] = await prisma.$queryRaw`SELECT current_database() AS name`
  expect(db.name).toBe('pokerlab_phase5_test')
  // Open the pool first. On a single connection the requests would run one after the other.
  await Promise.all(Array.from({ length: 10 }, () => prisma.$queryRaw`SELECT pg_sleep(0.05)::text`))
})
beforeEach(async () => {
  identity.id = randomUUID()
  ids.push(identity.id)
  await prisma.user.create({ data: { id: identity.id } })
})
afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: { in: ids } } })
  await prisma.$disconnect()
})

const post = (route, body) => route(new NextRequest('http://localhost/test', {
  method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
}))
const atOnce = (n, send) => Promise.all(Array.from({ length: n }, (_, i) => send(i)))
const statuses = responses => responses.map(r => r.status).sort()
const oneOfTen = [200, ...Array(9).fill(409)]
const pro = () => prisma.user.update({
  where: { id: identity.id }, data: { plan: 'pro', planExpiresAt: new Date(Date.now() + 86400000) },
})
const link = i => ({ kind: 'scenario', payload: 'spot' + i })

const side = { kind: 'range', keys: ['AA'] }
it.each([
  ['ranges', saveRange, 'savedRange', { keys: ['AA'] }],
  ['solves', saveSolve, 'savedSolve', {
    config: { board: [], oopSide: side, ipSide: side, spot: { pot: 10, stack: 50, allIn: true, betSizes: [] } }, summary: {},
  }],
])('fills the last Free place for %s once', async (_, route, model, body) => {
  const userId = identity.id
  const fields = model === 'savedRange' ? { keys: body.keys } : body
  await prisma[model].createMany({ data: Array.from({ length: 9 }, (_, i) => ({ userId, name: 'Old ' + i, ...fields })) })
  expect(statuses(await atOnce(10, i => post(route, { name: 'New ' + i, ...body })))).toEqual(oneOfTen)
  expect(await prisma[model].count({ where: { userId } })).toBe(10)
})

it('fills the last place for short links once', async () => {
  const userId = identity.id
  await pro()
  await prisma.shareLink.createMany({ data: Array.from({ length: 499 }, (_, i) => ({
    userId, code: randomUUID(), kind: 'scenario', payload: 'x', payloadHash: String(i),
  })) })
  expect(statuses(await atOnce(10, i => post(share, link(i))))).toEqual(oneOfTen)
  expect(await prisma.shareLink.count({ where: { userId } })).toBe(500)
})

it('gives one link for the same hand shared twice at once', async () => {
  await pro()
  const responses = await atOnce(5, () => post(share, link(1)))
  const codes = await Promise.all(responses.map(async r => (await r.json()).link.code))
  expect(new Set(codes).size).toBe(1)
  expect(await prisma.shareLink.count({ where: { userId: identity.id } })).toBe(1)
})

it('retries with a new code after a real collision', async () => {
  await pro()
  const { link: first } = await (await post(share, link(1))).json()
  newCode.mockReturnValueOnce(first.code)
  const second = await post(share, link(2))
  expect(second.status).toBe(200)
  expect((await second.json()).link.code).not.toBe(first.code)
})
