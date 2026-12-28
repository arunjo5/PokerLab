import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/account/data/route'
import { GET as training } from '@/app/api/training/route'
import { prisma } from '@/lib/prisma'
import { FREE_DAILY, validId } from '@/lib/training'

const auth = vi.hoisted(() => vi.fn())
vi.mock('@/auth', () => ({ auth }))
vi.mock('@/lib/rateLimit', () => ({ limit: () => ({ ok: true }) }))

const owner = randomUUID(), other = randomUUID(), free = randomUUID()
const expires = new Date(Date.now() + 86400000)
const recovery = { identifier: 'password-recovery:' + owner, token: randomUUID(), expires }
let ready = false
beforeAll(async () => {
  const [db] = await prisma.$queryRaw`SELECT current_database() AS name`
  expect(db.name).toBe('pokerlab_phase5_test')
  ready = true
})
afterAll(async () => {
  if (ready) {
    await prisma.verificationToken.deleteMany({ where: { token: recovery.token } })
    await prisma.user.deleteMany({ where: { id: { in: [owner, other, free] } } })
  }
  await prisma.$disconnect()
})

async function reset(id) {
  auth.mockResolvedValue({ user: { id } })
  const res = await POST(new NextRequest('http://localhost/api/account/data', {
    method: 'POST',
    headers: { 'X-PokerLab-Account': id, 'Content-Type': 'application/json', Origin: 'http://localhost' },
    body: JSON.stringify({ op: 'resetData', confirmation: 'RESET ALL DATA' }),
  }))
  expect(await res.json()).toEqual({ ok: true })
}

it('erases all poker records and upload receipts for one account, retaining login, recovery and billing', async () => {
  const now = new Date()
  const bytes = Uint8Array.of(1)
  for (const id of [owner, other]) {
    await prisma.user.create({ data: {
      id, name: 'Account name', plan: 'pro', planInterval: 'month', planExpiresAt: expires,
      stripeCustomerId: randomUUID(), stripeSubscriptionId: randomUUID(),
      accounts: { create: { provider: 'test', providerAccountId: id, type: 'oauth' } },
      sessions: { create: { expires, sessionToken: randomUUID() } },
      searches: { create: { players: [], board: [], odds: {}, isReplay: true, replay: {}, favorite: true } },
      shareLinks: { create: { code: randomUUID(), kind: 'r', payload: 'data', payloadHash: 'hash' } },
      savedSolves: { create: { name: 'River', config: {}, summary: {} } },
      savedRanges: { create: { name: 'Open', keys: [] } },
      playerDirectory: { create: { profiles: [{ name: 'Alias' }] } },
      observations: { create: { handKey: bytes, sessionId: 's', format: 'hu', slots: [1], counters: bytes } },
      ledgerEntries: { create: { key: 'ledger', sessionId: 's', summary: { net: 10 } } },
      importSessions: { create: {
        id: 's', label: 'Test', importedAt: now, expected: 1, complete: true, upload: now, received: 1,
        hands: { create: { handId: 'h', data: bytes } },
      } },
      sessionUploads: { create: { uploadId: 'u', offset: 0, count: 1, signature: 's', digest: 'd', payload: bytes, expiresAt: expires } },
      trainingSessions: { create: { id: 'run', mode: 'river', count: 5, charged: 0, custom: false, finishedAt: now, summary: {} } },
      trainingMistakes: { create: { key: 'k', dueAt: now, item: {} } },
      trainingMonths: { create: { month: now, mode: 'river', sessions: 1, count: 5, graded: 3, correct: 2, ms: 0n, solved: 1, evLoss: 1 } },
    } })
  }
  await prisma.verificationToken.create({ data: recovery })
  const account = id => prisma.user.findUniqueOrThrow({ where: { id }, include: { accounts: true, sessions: true } })
  const before = await account(owner)
  await reset(owner)
  expect(await account(owner)).toEqual(before)
  expect(await prisma.verificationToken.findUnique({ where: { token: recovery.token } })).toEqual(recovery)
  for (const table of ['search', 'shareLink', 'savedSolve', 'savedRange', 'playerDirectory', 'observation',
    'ledgerEntry', 'importSession', 'sessionHand', 'sessionUploadPart', 'trainingSession', 'trainingMistake', 'trainingMonth']) {
    expect(await prisma[table].count({ where: { userId: owner } }), table).toBe(0)
    expect(await prisma[table].count({ where: { userId: other } }), table).toBe(1)
  }
})

it('keeps only today’s Free charge across concurrent resets, including unfinished reservations', async () => {
  const start = new Date()
  start.setUTCHours(0, 0, 0, 0)
  const run = { mode: 'odds', custom: false, free: true, count: 5, charged: 5 }
  await prisma.user.create({ data: { id: free, trainingSessions: { create: [
    { ...run, id: 'yesterday', startedAt: new Date(start.getTime() - 1) },
    { ...run, id: 'finished', startedAt: start, finishedAt: new Date(), summary: { title: 'Old' } },
    { ...run, id: 'active', startedAt: new Date() },
  ] } } })
  await Promise.all([reset(free), reset(free)])
  const rows = await prisma.trainingSession.findMany({ where: { userId: free } })
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ startedAt: start, charged: 10, count: 0, summary: null, finishedAt: null, mode: 'quota' })
  expect(validId(rows[0].id)).toBe(false)
  const response = await training(new NextRequest('http://localhost/api/training'))
  expect(await response.json()).toMatchObject({ history: [], bank: [], remaining: FREE_DAILY - 10 })
})
