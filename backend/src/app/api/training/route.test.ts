import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET, POST } from './route'

const db = vi.hoisted(() => ({
  trainingSession: {
    findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), aggregate: vi.fn(),
  },
  trainingMistake: { findMany: vi.fn(), count: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() },
  trainingMonth: { findMany: vi.fn() },
  search: { findMany: vi.fn() },
  $transaction: vi.fn(), $executeRaw: vi.fn(), $queryRaw: vi.fn(),
}))
const auth = vi.hoisted(() => vi.fn())
const getPlan = vi.hoisted(() => vi.fn())
const limit = vi.hoisted(() => vi.fn())
vi.mock('@/lib/prisma', () => ({ prisma: db }))
vi.mock('@/auth', () => ({ auth }))
vi.mock('@/lib/plan', () => ({ getPlan }))
vi.mock('@/lib/rateLimit', () => ({ limit }))

const sessions = db.trainingSession
const bank = db.trainingMistake
const url = 'http://localhost/api/training'
const get = (cursor?: string) => GET(new NextRequest(url + (cursor ? '?cursor=' + cursor : '')))
const post = (value: unknown, headers = {}) => POST(new NextRequest(url, {
  method: 'POST', body: JSON.stringify(value), headers,
}))
const id = '9cb7cef4-0a58-41ee-ad07-2c9d13298dce'
const userId = 'user-1'
const start = { op: 'start', id, mode: 'odds', count: 5, custom: false }
const counts = { count: 3, graded: 2, correct: 1 }
const summary = {
  id, mode: 'odds', at: new Date().toISOString(), ...counts,
  ms: 12345, evLoss: 3.5, solved: 2, byStreet: [{ label: 'Flop', ...counts }], byPosition: [], weakest: 'Flop',
}
const config = {
  difficulty: 'basic', seats: 2, stack: 100, position: 'any', street: 'any', decision: 'any', profile: 'balanced',
  rates: { fold: 45, raise: 10, bet: 50 },
}
const item = {
  key: 'odds:72.1', title: 'Pot odds', mode: 'odds', stage: 1, due: '2026-12-16T06:00:00.000Z',
  reason: 'incorrect', ref: { seed: 'abc', index: 2, config },
}
const finish = { op: 'finish', id, summary, changes: [{ key: item.key, item }, { key: 'solved', item: null }] }
const usage = (charged: number) => ({ _sum: { charged } })

beforeEach(() => {
  vi.resetAllMocks()
  auth.mockResolvedValue({ user: { id: userId } })
  getPlan.mockResolvedValue({ plan: 'free' })
  limit.mockResolvedValue({ ok: true })
  db.$transaction.mockImplementation(run => run(db))
  sessions.aggregate.mockResolvedValue(usage(0))
  sessions.findMany.mockResolvedValue([])
  bank.findMany.mockResolvedValue([])
  bank.count.mockResolvedValue(1)
  db.trainingMonth.findMany.mockResolvedValue([])
})

describe('training data', () => {
  it('logs failed queries without exposing them', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    sessions.findMany.mockRejectedValue(new Error('storage failure'))
    db.$transaction.mockRejectedValue(new Error('storage failure'))
    for (const res of [await get(), await post(start)]) {
      expect(res.status).toBe(500)
      expect(await res.text()).not.toContain('storage failure')
    }
    expect(log).toHaveBeenCalledTimes(2)
  })

  it('requires the account, checks same-site requests and rate limits reads and writes', async () => {
    auth.mockResolvedValueOnce(null).mockResolvedValueOnce(null)
    expect((await get()).status).toBe(401)
    expect((await post(start)).status).toBe(401)
    expect((await post(start, { 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    limit.mockResolvedValue({ ok: false, retryAfter: 20 })
    expect((await get()).status).toBe(429)
    expect((await post(start)).headers.get('retry-after')).toBe('20')
    expect(limit.mock.calls).toEqual([['read', userId], ['save', userId]])
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  it('shows five finished sessions and 25 due-ordered items on Free', async () => {
    sessions.aggregate.mockResolvedValue(usage(7))
    sessions.findMany.mockResolvedValue([{ summary }])
    bank.findMany.mockResolvedValue([{ item }])
    const response = await get()
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({
      plan: 'free', remaining: 13, resetIn: expect.any(Number), saved: 1,
      history: [summary], bank: [item], nextCursor: null,
    })
    expect(sessions.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId, finishedAt: { not: null }, summary: { not: expect.anything() } }, take: 5, orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }],
    }))
    expect(bank.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId }, take: 501, orderBy: [{ dueAt: 'asc' }, { key: 'asc' }],
    }))
  })

  it('pages history and bank independently after the values of the last row', async () => {
    getPlan.mockResolvedValue({ plan: 'pro' })
    const finishedAt = new Date(summary.at), dueAt = new Date(item.due)
    sessions.findMany.mockResolvedValueOnce(Array.from({ length: 51 }, (_, i) => ({ id: 'run-' + i, summary, finishedAt })))
    bank.findMany.mockResolvedValueOnce(Array.from({ length: 501 }, (_, i) => ({ key: 'key-' + i, item, dueAt })))
      .mockResolvedValueOnce(Array.from({ length: 501 }, (_, i) => ({ key: 'next-' + i, item, dueAt })))
    bank.count.mockResolvedValue(1203)
    const first = await (await get()).json()
    expect(first.history).toHaveLength(50)
    expect(first.bank).toHaveLength(500)
    expect(first.saved).toBe(1203)
    expect(bank.count).toHaveBeenCalledWith({ where: { userId } })
    expect(first.remaining).toBeNull()
    expect(sessions.aggregate).not.toHaveBeenCalled()
    const second = await (await get(first.nextCursor)).json()
    const run = sessions.findMany.mock.lastCall![0], spots = bank.findMany.mock.lastCall![0]
    expect(run.where).toMatchObject({ userId, OR: [{ finishedAt: { lt: summary.at } }, { finishedAt: summary.at, id: { lt: 'run-49' } }] })
    expect(spots.where).toEqual({ userId, OR: [{ dueAt: { gt: item.due } }, { dueAt: item.due, key: { gt: 'key-499' } }] })
    for (const query of [run, spots]) expect(query).not.toHaveProperty('cursor')
    expect(await (await get(second.nextCursor)).json()).toMatchObject({ history: [], bank: [], nextCursor: null })
    expect(sessions.findMany).toHaveBeenCalledTimes(2)
    getPlan.mockResolvedValue({ plan: 'free' })
    expect((await get(first.nextCursor)).status).toBe(403)
    expect((await get('invalid')).status).toBe(400)
    const older = Buffer.from(JSON.stringify(['run-49', 'key-499'])).toString('base64url')
    expect((await get(older)).status).toBe(400)
  })
})

describe('training data for the page', () => {
  it('tells Free how long the allowance lasts by the server clock', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-28T23:59:30.250Z') })
    try {
      expect(await (await get()).json()).toMatchObject({ remaining: 20, resetIn: 29750 })
    } finally { vi.useRealTimers() }
  })

  it('lists playable spots first after Pro ends', async () => {
    const spot = (mode: string, key: string) => ({ key, searchId: null, item: { ...item, key, mode } })
    const gone = { key: 'gone', searchId: null, item: { ...item, key: 'gone', mode: 'personal', ref: { handId: 'old', hero: 0, frame: 1 } } }
    const sizing = Array.from({ length: 501 }, (_, i) => spot('sizing', 'sizing-' + i))
    bank.findMany.mockResolvedValueOnce([gone, ...sizing.slice(0, 30), spot('odds', 'odds-1')]).mockResolvedValueOnce(sizing)
    const mixed = await (await get()).json()
    expect(mixed.bank.map((row: { key: string }) => row.key)).toEqual(['odds-1', 'gone', ...sizing.slice(0, 23).map(row => row.key)])
    expect(mixed.nextCursor).toBeNull()
    const paid = await (await get()).json()
    expect(paid.bank.map((row: { key: string }) => row.key)).toEqual(sizing.slice(0, 25).map(row => row.key))
    expect(paid.nextCursor).toBeNull()
  })

  it('returns monthly totals to Pro on the first page only', async () => {
    const month = { month: '2026-11-01T00:00:00.000Z', mode: 'odds', sessions: 3, count: 6, graded: 6, correct: 0 }
    db.trainingMonth.findMany.mockResolvedValue([month])
    expect(await (await get()).json()).not.toHaveProperty('months')
    getPlan.mockResolvedValue({ plan: 'pro' })
    sessions.findMany.mockResolvedValue(Array.from({ length: 51 }, (_, i) => ({ id: 'run-' + i, summary, finishedAt: new Date(summary.at) })))
    const first = await (await get()).json()
    expect(first.months).toEqual([month])
    expect(await (await get(first.nextCursor)).json()).not.toHaveProperty('months')
    expect(db.trainingMonth.findMany).toHaveBeenCalledTimes(1)
    expect(db.trainingMonth.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId } }))
  })
})

describe('server-side training reservations', () => {
  it('shares the daily allowance across mixed and standalone sets', async () => {
    const daily = { ...start, mode: 'daily', count: 10 }
    sessions.aggregate.mockResolvedValue(usage(12))
    expect((await post(daily)).status).toBe(409)
    expect((await post({ ...daily, count: 8, custom: true })).status).toBe(403)
    expect(sessions.create).not.toHaveBeenCalled()
    expect(await (await post({ ...daily, count: 8 })).json()).toEqual({ plan: 'free', remaining: 0 })
    expect(sessions.create.mock.lastCall[0].data.charged).toBe(8)
    getPlan.mockResolvedValue({ plan: 'pro' })
    expect((await post({ ...daily, count: 100, custom: true })).status).toBe(200)
    expect(sessions.create.mock.lastCall[0].data.charged).toBe(0)
  })

  it('charges once per ID against the current UTC day, independent of client dates', async () => {
    sessions.aggregate.mockResolvedValueOnce(usage(15)).mockResolvedValue(usage(20))
    const response = await post(start)
    expect(await response.json()).toEqual({ plan: 'free', remaining: 0 })
    const { gte, lt } = sessions.aggregate.mock.calls[0][0].where.startedAt
    expect(gte.toISOString()).toMatch(/T00:00:00.000Z$/)
    expect(lt - gte).toBe(86400000)
    const { data } = sessions.create.mock.calls[0][0]
    expect(data).toMatchObject({ userId, id, count: 5, charged: 5 })
    expect(data.startedAt >= gte && data.startedAt < lt).toBe(true)
    sessions.findUnique.mockResolvedValue(start)
    expect(await (await post(start)).json()).toEqual({ plan: 'free', remaining: 0 })
    expect((await post({ ...start, count: 2 })).status).toBe(409)
    expect(sessions.create).toHaveBeenCalledTimes(1)
    expect(sessions.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { userId_id: { userId, id } } }))
  })

  it('checks the latest quota again after a race and stops retrying persistent conflicts', async () => {
    sessions.aggregate.mockResolvedValueOnce(usage(3)).mockResolvedValue(usage(18))
    sessions.create.mockRejectedValueOnce({ code: 'P2034' })
    const response = await post(start)
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ remaining: 2, cap: 20, code: 'daily_limit' })
    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'ReadCommitted', timeout: 30000 })
    expect(db.$queryRaw).toHaveBeenCalledWith(['SELECT id FROM "User" WHERE id = ', ' FOR UPDATE'], userId)
    expect(db.$queryRaw).toHaveBeenCalledBefore(sessions.aggregate)
    expect(sessions.create).toHaveBeenCalledTimes(1)
    db.$transaction.mockClear().mockRejectedValue({ code: 'P2002' })
    expect((await post(start)).status).toBe(503)
    expect(db.$transaction).toHaveBeenCalledTimes(3)
  })

  it('gates Pro content, custom settings, personal count and river previews', async () => {
    for (const mode of ['sizing', 'ranges', 'exploit', 'texture', 'personal', 'river']) {
      const response = await post({ ...start, mode, count: 6 })
      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ code: 'pro_required' })
    }
    expect((await post({ ...start, custom: true })).status).toBe(403)
    expect(sessions.create).not.toHaveBeenCalled()
    expect(await (await post({ ...start, mode: 'river', count: 1 })).json()).toMatchObject({ remaining: 19 })
    sessions.aggregate.mockResolvedValue(usage(20))
    expect((await post({ ...start, mode: 'mistakes' })).status).toBe(409)
    expect((await post({ ...start, mode: 'personal', count: 5 })).status).toBe(200)
    expect(sessions.create.mock.lastCall[0].data.charged).toBe(0)
    getPlan.mockResolvedValue({ plan: 'pro' })
    expect(await (await post({ ...start, mode: 'exploit', custom: true, count: 100 })).json())
      .toEqual({ plan: 'pro', remaining: null })
  })
})

describe('training completion', () => {
  it('accepts bounded progress reports and rejects incomplete, duplicated or inconsistent daily breakdowns', async () => {
    sessions.findUnique.mockResolvedValue({ ...start, mode: 'daily', charged: 5 })
    const row = { ...counts, label: 'odds', ms: 12345, review: 1, solved: 2, evLoss: 3.5 }
    const report = { ...summary, mode: 'daily', byMode: [row], byDecision: [row], reviews: { recurring: 1, resolved: 1 } }
    expect((await post({ ...finish, summary: report })).status).toBe(200)
    expect(sessions.update.mock.lastCall[0].data.summary).toEqual(report)
    expect((await post({ ...finish, summary: { ...summary, mode: 'daily' } })).status).toBe(400)
    for (const patch of [
      { reviews: { recurring: -1, resolved: 1 } }, { reviews: { recurring: 3, resolved: 1 } },
      { reviews: { recurring: 0, resolved: 1, hand: {} } }, { byDecision: [] },
      { byDecision: [{ ...row, label: 'unexpected' }] }, { byDecision: [{ ...row, correct: 2 }] },
      { byMode: [{ ...row, label: 'daily' }] }, { byMode: [{ ...row, label: 'mistakes' }] },
      { byMode: [{ ...row, label: 'equity' }] }, { byMode: [{ ...row, count: 2 }] },
      { byMode: [row, row] }, { byMode: [{ ...row, ms: 0 }] }, { byDecision: [{ ...row, evLoss: 9 }] },
    ]) expect((await post({ ...finish, summary: { ...report, ...patch } })).status).toBe(400)
    expect(sessions.update).toHaveBeenCalledTimes(1)
  })

  it('gates daily exercises even when they produce no mistakes, and still validates each stored configuration', async () => {
    sessions.findUnique.mockResolvedValue({ ...start, mode: 'daily', charged: 6, count: 6 })
    const report = (label: string, count = 3) => {
      const row = { label, count, ms: 0, review: 0, graded: 0, correct: 0, solved: 0, evLoss: 0 }
      return {
        ...summary, ...counts, count, graded: 0, correct: 0, solved: 0, evLoss: 0, ms: 0, mode: 'daily',
        byStreet: [], byMode: [row], byDecision: [{ ...row, label: 'river-bet' }], reviews: { recurring: 0, resolved: 0 },
      }
    }
    for (const label of ['ranges', 'sizing', 'texture', 'exploit', 'river', 'personal']) {
      const response = await post({ ...finish, summary: report(label, 6), changes: [] })
      expect(response.status).toBe(403)
    }
    const custom = { ...item, ref: { ...item.ref, config: { ...config, difficulty: 'intermediate' } } }
    expect((await post({ ...finish, summary: report('odds'), changes: [{ key: item.key, item: custom }] })).status).toBe(403)
    expect(sessions.update).not.toHaveBeenCalled()
    expect((await post({ ...finish, summary: report('river', 1), changes: [] })).status).toBe(200)
    sessions.findUnique.mockResolvedValue({ ...start, mode: 'daily', charged: 0 })
    expect((await post({ ...finish, summary: report('exploit'), changes: [] })).status).toBe(200)
  })

  it('accepts complete review metrics by street and position and bounds each group independently', async () => {
    sessions.findUnique.mockResolvedValue({ ...start, charged: 5 })
    const row = { label: 'BTN', count: 1, graded: 1, correct: 0, ms: 123, review: 1, evLoss: 0.25, solved: 1 }
    const detailed = { ...summary, byPosition: [row], byStreet: [{ ...row, label: 'Turn' }] }
    expect((await post({ ...finish, summary: detailed })).status).toBe(200)
    expect(sessions.update.mock.lastCall[0].data.summary).toEqual(detailed)
    for (const patch of [
      { ms: -1 }, { review: 2 }, { review: 0.5 }, { solved: 2 }, { evLoss: -0.01 }, { evLoss: undefined },
    ]) {
      expect((await post({ ...finish, summary: { ...detailed, byStreet: [{ ...row, ...patch }] } })).status).toBe(400)
    }
    expect(sessions.update).toHaveBeenCalledTimes(1)
  })

  it('rejects paid modes and custom generators in Free mistake updates, but honors a prior Pro reservation', async () => {
    const mode = 'mistakes'
    const reservation = { ...start, mode, charged: start.count }
    sessions.findUnique.mockResolvedValue(reservation)
    const completion = (exercise: string, settings = config) => ({
      ...finish, summary: { ...summary, mode },
      changes: [{ key: item.key, item: { ...item, mode: exercise, ref: { ...item.ref, config: settings } } }],
    })
    for (const exercise of ['exploit', 'ranges', 'texture', 'sizing']) {
      expect((await post(completion(exercise))).status).toBe(403)
    }
    for (const override of [
      { difficulty: 'advanced' }, { profile: 'custom' }, { stack: 50 }, { street: 'flop' },
      { position: 'BTN' }, { decision: 'leading' }, { seats: 9 }, { rates: { ...config.rates, fold: 0 } },
    ]) {
      expect((await post(completion('odds', { ...config, ...override }))).status).toBe(403)
    }
    expect(bank.deleteMany).not.toHaveBeenCalled()
    expect(sessions.update).not.toHaveBeenCalled()
    expect((await post(completion('preflop', { ...config, seats: 6, street: 'preflop' }))).status).toBe(200)
    expect((await post(completion('river', { ...config, street: 'river' }))).status).toBe(200)
    expect((await post(completion('equity'))).status).toBe(200)
    expect((await post(completion('odds'))).status).toBe(200)
    sessions.findUnique.mockResolvedValue({ ...reservation, charged: 0 })
    expect((await post(completion('exploit', { ...config, stack: 15 }))).status).toBe(200)
  })

  it('accepts exercises for every trainer table size and refuses others', async () => {
    getPlan.mockResolvedValue({ plan: 'pro' })
    const mode = 'mistakes'
    sessions.findUnique.mockResolvedValue({ ...start, mode, custom: true, charged: 0 })
    const finished = (seats: number) => post({ ...finish, summary: { ...summary, mode }, changes: [{
      key: item.key, item: { ...item, mode: 'preflop', ref: { ...item.ref, config: { ...config, street: 'preflop', seats } } },
    }] })
    for (const seats of [2, 3, 4, 5, 6, 9]) expect((await finished(seats)).status).toBe(200)
    for (const seats of [1, 7, 8, 10, 3.5]) expect((await finished(seats)).status).toBe(400)
  })

  it('requires an owned, matching reservation and permits an early finish', async () => {
    expect((await post(finish)).status).toBe(404)
    sessions.findUnique.mockResolvedValueOnce({ ...start, count: 1 })
      .mockResolvedValueOnce({ ...start, mode: 'equity' }).mockResolvedValueOnce(start)
    expect((await post(finish)).status).toBe(400)
    expect((await post(finish)).status).toBe(400)
    expect(sessions.update).not.toHaveBeenCalled()
    expect((await post(finish)).status).toBe(200)
    expect(sessions.update).toHaveBeenCalledWith({
      where: { userId_id: { userId, id } }, data: { finishedAt: expect.any(Date), summary },
    })
    expect(bank.deleteMany).toHaveBeenCalledWith({ where: { userId, key: { in: [item.key, 'solved'] } } })
    expect(bank.createMany).toHaveBeenCalledWith({
      data: [{ userId, key: item.key, searchId: null, dueAt: new Date(item.due), item }],
    })
    sessions.findUnique.mockResolvedValueOnce({ ...start, finishedAt: new Date() })
    expect((await post(finish)).status).toBe(200)
    expect(sessions.update).toHaveBeenCalledTimes(1)
    expect(bank.createMany).toHaveBeenCalledTimes(1)
    expect(bank.deleteMany).toHaveBeenCalledTimes(1)
  })

  it('caps the Free bank without pruning a downgraded Pro archive', async () => {
    sessions.findUnique.mockResolvedValue(start)
    const existing = Array.from({ length: 26 }, (_, i) => ({ key: 'old-' + i }))
    bank.findMany.mockResolvedValueOnce(existing.slice(0, 25)).mockResolvedValueOnce(existing)
    await post(finish)
    expect(bank.deleteMany.mock.lastCall[0].where.key.in).toEqual([item.key, 'solved', 'old-24'])
    await post(finish)
    expect(bank.deleteMany.mock.lastCall[0].where.key.in).toEqual([item.key, 'solved'])
    expect(bank.createMany).toHaveBeenCalledTimes(1)
    getPlan.mockResolvedValue({ plan: 'pro' })
    bank.findMany.mockClear()
    await post(finish)
    expect(bank.findMany).not.toHaveBeenCalled()
    expect(bank.createMany).toHaveBeenCalledTimes(2)
  })

  it('tells a former Pro player how many new spots were left out', async () => {
    sessions.findUnique.mockResolvedValue(start)
    const existing = Array.from({ length: 26 }, (_, i) => ({ key: 'old-' + i }))
    bank.findMany.mockResolvedValueOnce(existing).mockResolvedValueOnce([])
    expect(await (await post(finish)).json()).toEqual({ plan: 'free', remaining: 20, skipped: 1 })
    expect(bank.createMany).not.toHaveBeenCalled()
    expect(sessions.update).toHaveBeenCalledTimes(1)
    bank.findMany.mockResolvedValueOnce(existing).mockResolvedValueOnce([{ key: item.key }])
    expect(await (await post(finish)).json()).toEqual({ plan: 'free', remaining: 20 })
    expect(bank.createMany).toHaveBeenCalledTimes(1)
  })

  it('links personal mistakes only to replays this account still has, without refusing the set', async () => {
    const mode = 'personal'
    const changes = [1, 2, 3].map(n => {
      const key = 'hand:search-' + n
      return { key, item: { ...item, key, mode, ref: { handId: 'search-' + n, hero: 0, frame: 3 } } }
    })
    sessions.findUnique.mockResolvedValue({ ...start, mode, count: 3 })
    db.search.findMany.mockResolvedValue([{ id: 'search-2' }, { id: 'search-3' }])
    expect((await post({ ...finish, summary: { ...summary, mode }, changes })).status).toBe(200)
    expect(db.search.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId, isReplay: true, id: { in: ['search-1', 'search-2', 'search-3'] } },
    }))
    expect(bank.createMany.mock.lastCall[0].data.map((row: { searchId: string | null }) => row.searchId))
      .toEqual([null, 'search-2', 'search-3'])
    expect(sessions.update).toHaveBeenCalledTimes(1)
  })

  it('counts from the server time when the device clock is far off', async () => {
    sessions.findUnique.mockResolvedValue(start)
    const day = 86400000, minute = 60000
    const send = async (off: number) => {
      const at = Date.now() + off, due = new Date(at + day).toISOString()
      const report = { ...summary, at: new Date(at).toISOString() }
      expect((await post({ ...finish, summary: report, changes: [{ key: item.key, item: { ...item, due } }] })).status).toBe(200)
      const { finishedAt, summary: stored } = sessions.update.mock.lastCall[0].data
      const [row] = bank.createMany.mock.lastCall[0].data
      expect(row.dueAt.toISOString()).toBe(row.item.due)
      return { sent: { at: report.at, due }, at: stored.at, due: row.item.due, finished: finishedAt.getTime() }
    }
    for (const off of [7 * day, -7 * day, 60 * minute]) {
      const { at, due, finished } = await send(off)
      expect(Date.parse(at)).toBe(finished)
      expect(Date.parse(due)).toBe(finished + day)
    }
    const { sent, at, due } = await send(-minute)
    expect({ at, due }).toEqual(sent)
  })

  it('removes only the selected bank item for this user', async () => {
    expect((await post({ op: 'remove', key: item.key })).status).toBe(200)
    expect(bank.deleteMany).toHaveBeenCalledWith({ where: { userId, key: item.key } })
    expect(sessions.update).not.toHaveBeenCalled()
  })

  it('rejects out-of-bounds metrics, extra private data, repeated changes and malformed generator references', async () => {
    const withItem = (patch: object) => ({ ...finish, changes: [{ key: item.key, item: { ...item, ...patch } }] })
    for (const invalid of [
      null, {}, { ...start, mode: 'unknown' }, { ...start, custom: 'false' }, { ...start, count: 101 },
      { ...start, userId: 'other' }, { ...start, count: 0 }, { ...start, id: '' },
      { ...finish, summary: { ...summary, replay: {} } }, { ...finish, summary: { ...summary, graded: 4 } },
      { ...finish, summary: { ...summary, correct: 3 } }, { ...finish, summary: { ...summary, id: 'other' } },
      { ...finish, summary: { ...summary, byStreet: [{ label: 'Flop', ...counts, cards: ['As'] }] } },
      { ...finish, changes: [finish.changes[0], finish.changes[0]] },
      withItem({ title: 'x'.repeat(101) }), withItem({ key: 'other' }), withItem({ stage: 11 }),
      withItem({ due: 'tomorrow' }), withItem({ ref: { ...item.ref, cards: ['As'] } }),
      withItem({ ref: { ...item.ref, config: { ...config, rates: { ...config.rates, raise: 101 } } } }),
      withItem({ ref: { ...item.ref, index: 100 } }), { op: 'remove', key: 'not valid' },
    ]) expect((await post(invalid)).status).toBe(400)
    expect((await post({ payload: 'x'.repeat(256 * 1024) })).status).toBe(413)
    expect(db.$transaction).not.toHaveBeenCalled()
  })
})
