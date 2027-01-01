import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('@/auth', () => ({ auth: vi.fn() }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    search: { createManyAndReturn: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn(), count: vi.fn() },
  },
}))
vi.mock('@/lib/plan', () => ({ getPlan: vi.fn() }))
vi.mock('@/lib/rateLimit', () => ({ limit: vi.fn() }))

import { POST } from '@/app/api/searches/import/route'
import { auth } from '@/auth'
import { prisma } from '@/lib/prisma'
import { limit } from '@/lib/rateLimit'
import { getPlan } from '@/lib/plan'

const mock = (f: unknown) => f as ReturnType<typeof vi.fn>

function req(body: unknown, headers: Record<string, string> = {}): Request {
  const json = JSON.stringify(body)
  const h: Record<string, string> = { 'content-length': String(Buffer.byteLength(json, 'utf8')), ...headers }
  return {
    headers: { get: (k: string) => h[k.toLowerCase()] ?? null },
    text: async () => json,
  } as unknown as Request
}

const item = (extra: Record<string, unknown> = {}) => ({ players: [null, null], board: [], odds: {}, ...extra })

const post = (items: unknown, headers?: Record<string, string>) =>
  POST(req({ items }, headers) as never)

const arg = () => mock(prisma.search.createManyAndReturn).mock.calls[0][0]
const rows = () => arg().data as Record<string, unknown>[]
const err = async (res: Response) => (await res.json()).error

const FREE = { plan: 'free', saveCap: 25, interval: null, expiresAt: null, hasCustomer: false }
const PRO = { plan: 'pro', saveCap: 10000, interval: 'year', expiresAt: null, hasCustomer: true }

beforeEach(() => {
  vi.clearAllMocks()
  mock(auth).mockResolvedValue({ user: { id: 'user1' } })
  mock(limit).mockResolvedValue({ ok: true, retryAfter: 0 })
  mock(getPlan).mockResolvedValue(FREE)
  mock(prisma.$transaction).mockImplementation(async run => run(prisma))
  mock(prisma.search.createManyAndReturn).mockImplementation(async ({ data }: { data: { handId: string | null }[] }) =>
    data.map(({ handId }, i) => ({ id: 'new' + i, handId })))
  mock(prisma.search.findMany).mockResolvedValue([])
  mock(prisma.search.deleteMany).mockResolvedValue({ count: 0 })
  mock(prisma.search.count).mockImplementation(async ({ where }) => where.id?.in.length ?? 0)
})

describe('saving selected hands without pruning', () => {
  const save = (items: unknown[]) => POST(req({ preserveExisting: true, items }) as never)
  const batch = (size: number) => Array.from({ length: size }, (_, i) => item({ handId: 'hand' + i }))

  it('keeps the auth, rate and payload gates on the larger batches', async () => {
    mock(auth).mockResolvedValueOnce(null)
    expect((await save(batch(1))).status).toBe(401)
    mock(limit).mockResolvedValueOnce({ ok: false, retryAfter: 10 })
    expect((await save(batch(1))).status).toBe(429)
    expect((await save([item({ handId: 'h', replay: 'a'.repeat(1024 * 1024) })])).status).toBe(413)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('requires 1–100 validated items with unique, nonblank hand IDs', async () => {
    for (const handId of [undefined, null, '', '   ', 'x\0', 'x'.repeat(101), 42]) {
      expect((await save([item({ handId })])).status).toBe(400)
    }
    for (const items of [[], batch(101), [...batch(1), ...batch(1)], [item({ handId: 'h', board: 2 })]]) {
      expect((await save(items)).status).toBe(400)
    }
    const invalidMode = await POST(req({ items: batch(1), preserveExisting: 'true' }) as never)
    expect(invalidMode.status).toBe(400)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.search.createManyAndReturn).not.toHaveBeenCalled()
    expect(prisma.search.deleteMany).not.toHaveBeenCalled()
  })

  it('refuses cash hands with fractions of a cent from a tab with an older importer', async () => {
    const hand = (handId: string, setup: object) => item({ handId, replay: { setup, actions: [], board: [] } })
    const seats = (stack: number) => [{ stack }, { stack }]
    const good = hand('a', { cents: true, sb: 50, bb: 100, seats: seats(10050) })
    for (const setup of [{ cents: true, sb: 0.5, bb: 1, seats: seats(100) }, { cents: true, sb: 1, bb: 2, seats: seats(100.5) }]) {
      const res = await save([good, hand('b', setup)])
      expect(res.status).toBe(400)
      expect(await err(res)).toContain('Reload this page')
    }
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect((await save([good, hand('b', { cents: false, sb: 0.5, bb: 1, seats: seats(100) })])).status).toBe(200)
  })

  it('uses the authenticated plan and accepts 100 new hands on Pro', async () => {
    mock(getPlan).mockResolvedValue(PRO)
    mock(prisma.search.count).mockResolvedValue(9900)
    const response = await save(batch(100))
    expect(response.status).toBe(200)
    expect(getPlan).toHaveBeenCalledWith('user1')
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ isolationLevel: 'ReadCommitted' }))
    expect(prisma.$queryRaw).toHaveBeenCalledWith(['SELECT id FROM "User" WHERE id = ', ' FOR UPDATE'], 'user1')
    expect(prisma.$queryRaw).toHaveBeenCalledBefore(prisma.search.count)
    const result = await response.json()
    expect(result).toMatchObject({
      saved: 100, duplicates: 0, dropped: 0, limit: { plan: 'pro', cap: 10000, used: 10000, atCap: true },
    })
    expect(result.stored).toHaveLength(100)
    expect(result.stored[99]).toEqual({ handId: 'hand99', id: 'new99', duplicate: false })
    expect(prisma.search.deleteMany).not.toHaveBeenCalled()
  })

  it('uses space only for new hands and returns IDs in request order, independent of database order', async () => {
    mock(prisma.search.count).mockResolvedValue(23)
    mock(prisma.search.findMany).mockResolvedValue([{ id: 'prior', handId: 'hand1' }])
    mock(prisma.search.createManyAndReturn).mockResolvedValue([
      { id: 'last', handId: 'hand2' }, { id: 'first', handId: 'hand0' },
    ])
    const result = await save(batch(3).map(row => ({ ...row, userId: 'other', plan: 'pro' })))
    expect(await result.json()).toEqual({
      saved: 2, duplicates: 1, dropped: 0, limit: { plan: 'free', cap: 25, used: 25, atCap: true },
      stored: [
        { handId: 'hand0', id: 'first', duplicate: false },
        { handId: 'hand1', id: 'prior', duplicate: true },
        { handId: 'hand2', id: 'last', duplicate: false },
      ],
    })
    expect(prisma.search.count).toHaveBeenCalledWith({ where: { userId: 'user1' } })
    expect(prisma.search.findMany).toHaveBeenCalledWith({
      where: { userId: 'user1', handId: { in: ['hand0', 'hand1', 'hand2'] } }, select: { id: true, handId: true },
    })
    expect(rows().map(row => [row.userId, row.handId])).toEqual([['user1', 'hand0'], ['user1', 'hand2']])
    expect(prisma.search.deleteMany).not.toHaveBeenCalled()
  })

  it.each([
    [FREE, 24, 'history_full'], [PRO, 9999, 'history_full'], [{ ...FREE, hasCustomer: true }, 1200, 'over_cap'],
  ] as const)('rejects the whole batch when it cannot fit (%o, used %i)', async (plan, used, code) => {
    mock(getPlan).mockResolvedValue(plan)
    mock(prisma.search.count).mockResolvedValue(used)
    const response = await save(batch(2))
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({
      code, limit: { plan: plan.plan, used, cap: plan.saveCap, atCap: used >= plan.saveCap },
    })
    expect(prisma.search.createManyAndReturn).not.toHaveBeenCalled()
    expect(prisma.search.deleteMany).not.toHaveBeenCalled()
  })

  it('rechecks capacity after a concurrent save takes the last space', async () => {
    mock(prisma.search.count).mockResolvedValueOnce(24).mockResolvedValueOnce(25)
    mock(prisma.search.createManyAndReturn).mockRejectedValueOnce({ code: 'P2034' })
    const response = await save(batch(1))
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ code: 'history_full', limit: { used: 25 } })
    expect(prisma.$transaction).toHaveBeenCalledTimes(2)
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(2)
    expect(prisma.search.createManyAndReturn).toHaveBeenCalledTimes(1)
    expect(prisma.search.deleteMany).not.toHaveBeenCalled()
  })

  it('resolves a racing hand ID as a duplicate even at cap', async () => {
    mock(prisma.search.count).mockResolvedValueOnce(24).mockResolvedValueOnce(25)
    mock(prisma.search.findMany).mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 'other-save', handId: 'hand0' }])
    mock(prisma.search.createManyAndReturn).mockRejectedValueOnce({ code: 'P2002' })
    const result = await save(batch(1))
    expect(await result.json()).toMatchObject({
      saved: 0, duplicates: 1, dropped: 0, stored: [{ handId: 'hand0', id: 'other-save', duplicate: true }],
    })
    expect(prisma.search.createManyAndReturn).toHaveBeenCalledTimes(1)
    expect(prisma.search.deleteMany).not.toHaveBeenCalled()
  })

  it.each([
    { code: 'P2010', meta: { code: '40P01' } }, { code: 'P2010', meta: { code: '40001' } },
    new Error('ConnectorError(ConnectorError { kind: QueryError(PostgresError { code: "40P01", message: "deadlock detected" }) })'),
  ])('repeats a save that lost a deadlock %#', async lost => {
    mock(prisma.$transaction).mockRejectedValueOnce(lost)
    expect((await save(batch(1))).status).toBe(200)
    expect(prisma.$transaction).toHaveBeenCalledTimes(2)
  })

  it('does not repeat a save after any other database error', async () => {
    mock(prisma.$transaction).mockRejectedValue({ code: 'P2010', meta: { code: '42601' } })
    expect((await save(batch(1))).status).toBe(500)
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
  })

  it('stops retrying after three conflicts and never falls back to pruning', async () => {
    mock(prisma.$transaction).mockRejectedValue({ code: 'P2034' })
    expect((await save(batch(1))).status).toBe(503)
    expect(prisma.$transaction).toHaveBeenCalledTimes(3)
    expect(prisma.search.deleteMany).not.toHaveBeenCalled()
  })
})

describe('import gate', () => {
  it('403 on a cross-site request, before any auth work', async () => {
    const res = await post([item()], { 'sec-fetch-site': 'cross-site' })
    expect(res.status).toBe(403)
    expect(auth).not.toHaveBeenCalled()
    expect(prisma.search.createManyAndReturn).not.toHaveBeenCalled()
  })

  it('401 when unauthenticated', async () => {
    mock(auth).mockResolvedValue(null)
    const res = await post([item()])
    expect(res.status).toBe(401)
    expect(prisma.search.createManyAndReturn).not.toHaveBeenCalled()
  })

  it('429 with Retry-After on the save limiter, before any write', async () => {
    mock(limit).mockResolvedValue({ ok: false, retryAfter: 30 })
    const res = await post([item()])
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('30')
    expect(limit).toHaveBeenCalledWith('save', 'user1')
    expect(prisma.search.createManyAndReturn).not.toHaveBeenCalled()
  })

  it('benign sec-fetch-site values pass through', async () => {
    for (const site of ['same-site', 'same-origin']) {
      expect((await post([item()], { 'sec-fetch-site': site })).status).toBe(200)
    }
  })
})

describe('import body', () => {
  it('413 on a declared or buffered body over the cap', async () => {
    const declared = await post([item()], { 'content-length': String(1024 * 1024 + 1) })
    expect(declared.status).toBe(413)
    // content-length lies, so the size check has to catch it after buffering
    const big = {
      headers: { get: (k: string) => (k.toLowerCase() === 'content-length' ? '10' : null) },
      text: async () => 'a'.repeat(1024 * 1024 + 1),
    } as unknown as Request
    expect((await POST(big as never)).status).toBe(413)
    expect(prisma.search.createManyAndReturn).not.toHaveBeenCalled()
  })

  it('400 on a non-JSON body', async () => {
    const bad = {
      headers: { get: (k: string) => (k.toLowerCase() === 'content-length' ? '5' : null) },
      text: async () => 'nope!',
    } as unknown as Request
    const res = await POST(bad as never)
    expect(res.status).toBe(400)
    expect(await err(res)).toBe('Invalid JSON')
  })
})

describe('import items envelope', () => {
  it('400 when items is missing, not an array or empty', async () => {
    for (const items of [undefined, null, {}, 'x', 7, []]) {
      const res = await post(items)
      expect(res.status).toBe(400)
      expect(await err(res)).toBe('Invalid items')
    }
    expect(prisma.search.createManyAndReturn).not.toHaveBeenCalled()
  })

  it('400 for 26 items', async () => {
    const res = await post(new Array(26).fill(item()))
    expect(res.status).toBe(400)
    expect(await err(res)).toBe('Invalid items')
    expect(prisma.search.createManyAndReturn).not.toHaveBeenCalled()
  })

  it('accepts a full batch of 25', async () => {
    const res = await post(new Array(25).fill(item()))
    expect(res.status).toBe(200)
    expect(rows()).toHaveLength(25)
  })
})

describe('import item validation', () => {
  const reject = async (it: unknown, message: string) => {
    const res = await post([it])
    expect(res.status, JSON.stringify(it)?.slice(0, 60)).toBe(400)
    expect(await err(res)).toBe(message)
  }

  it('400 for items that are not plain objects', async () => {
    for (const bad of [null, 'x', 7, [], true]) await reject(bad, 'Invalid item')
  })

  it('400 for a missing, non-array or oversized players list', async () => {
    await reject({ board: [], odds: {} }, 'Invalid players')
    await reject(item({ players: 'AA' }), 'Invalid players')
    await reject(item({ players: new Array(10).fill(null) }), 'Invalid players')
  })

  it('accepts ten seats only for a replay', async () => {
    const hand = item({isReplay:true, players:Array(10).fill(null), playerNames:Array(10).fill('p'),
      replay:{setup:{seats:Array(10).fill({})},actions:[],board:[]} })
    expect((await post([hand])).status).toBe(200)
    await reject({...hand,players:Array(11).fill(null)}, 'Invalid players')
    await reject({...hand,playerNames:Array(11).fill(null)}, 'Invalid playerNames')
  })

  it('400 for a missing, non-array or oversized board', async () => {
    await reject({ players: [], odds: {} }, 'Invalid board')
    await reject(item({ board: {} }), 'Invalid board')
    await reject(item({ board: new Array(6).fill(null) }), 'Invalid board')
  })

  it('400 when odds is missing, null, an array or a scalar', async () => {
    await reject({ players: [], board: [] }, 'Invalid odds')
    await reject(item({ odds: null }), 'Invalid odds')
    await reject(item({ odds: [1, 2] }), 'Invalid odds')
    await reject(item({ odds: 'x' }), 'Invalid odds')
  })

  it('400 for a non-string or oversized name, accepting 200 chars', async () => {
    await reject(item({ name: 42 }), 'Invalid name')
    await reject(item({ name: 'x'.repeat(201) }), 'Invalid name')
    expect((await post([item({ name: 'x'.repeat(200) })])).status).toBe(200)
  })

  it('validates the playerNames list and stores a valid one', async () => {
    await reject(item({ playerNames: 'alice' }), 'Invalid playerNames')
    await reject(item({ playerNames: new Array(10).fill('a') }), 'Invalid playerNames')
    await reject(item({ playerNames: ['x'.repeat(101)] }), 'Invalid playerNames')
    await reject(item({ playerNames: [7] }), 'Invalid playerNames')
    expect(prisma.search.createManyAndReturn).not.toHaveBeenCalled()
    expect((await post([item({ playerNames: [null, 'x'.repeat(100)] })])).status).toBe(200)
    expect(rows()[0].playerNames).toEqual([null, 'x'.repeat(100)])
  })

  it('400 when a serialized field blows its size limit', async () => {
    await reject(item({ players: [{ x: 'a'.repeat(17000) }] }), 'Field too large')
    await reject(item({ board: [{ x: 'a'.repeat(2100) }] }), 'Field too large')
    await reject(item({ odds: { x: 'a'.repeat(17000) } }), 'Field too large')
    await reject(item({ replay: { x: 'a'.repeat(50000) } }), 'Field too large')
    await reject(item({ replay: { x: Array(200).fill(1e308) } }), 'Field too large')
    expect((await post([item({ replay: { x: 'a'.repeat(49000) } })])).status).toBe(200)
  })

  it('400 for a hand with a card or seat name that the web app cannot draw', async () => {
    const seats = [{ name: 'A', pos: 'BTN', cards: null }, { name: 'B', pos: 'BB', cards: [{ v: '9', s: 'd' }, { v: 'T', s: 'c' }] }]
    await reject(item({ board: [null] }), 'Invalid hand')
    await reject(item({ isReplay: true, replay: { setup: { seats }, board: [null] } }), 'Invalid hand')
    await reject(item({ isReplay: true, replay: { setup: { seats: [{ name: { a: 1 } }] }, board: [] } }), 'Invalid hand')
    expect((await post([item({ isReplay: true, replay: { setup: { seats }, board: [] } })])).status).toBe(200)
  })

  it('drops incomplete statistics, so that the hand is analysed again', async () => {
    const complete = { v: 3, hero: 0, pos: 'BTN', players: 2, format: 'heads-up', bb: 100, cents: true, vpip: true, pfr: false, tbOpp: false,
      tb: false, flop: true, sd: false, wsd: false, agg: 0, calls: 1, net: -100, pot: 200, opp: { Bob: [1, 0, 0, 0, 0, 0, 0] } }
    const { net: _net, ...partial } = complete
    const all = [{ v: 3, cents: true }, partial, { ...complete, v: 4 }, complete, undefined]
    expect((await post(all.map(stats => item({ isReplay: true, replay: { hero: 0, stats } })))).status).toBe(200)
    expect(rows().map(row => row.replay)).toEqual([...all.slice(0, 3).map(() => ({ hero: 0, stats: null })), { hero: 0, stats: complete }, { hero: 0 }])
  })

  it('one bad item anywhere blocks the whole batch', async () => {
    for (const at of [0, 1, 2]) {
      mock(prisma.search.createManyAndReturn).mockClear()
      const batch = [item(), item(), item()]
      batch[at] = item({ board: new Array(6).fill(null) })
      const res = await post(batch)
      expect(res.status, `bad at ${at}`).toBe(400)
      expect(await err(res)).toBe('Invalid board')
      expect(prisma.search.createManyAndReturn).not.toHaveBeenCalled()
    }
    // and the first failure wins, not the last
    expect(await err(await post([item({ players: 'AA' }), item({ board: 'x' })]))).toBe('Invalid players')
  })
})

describe('import handId', () => {
  it('stores null when handId is absent or null', async () => {
    await post([item(), item({ handId: null })])
    expect(rows()[0].handId).toBeNull()
    expect(rows()[1].handId).toBeNull()
  })

  it('400 for an empty or non-string handId', async () => {
    for (const handId of ['', 42, {}, true]) {
      const res = await post([item({ handId })])
      expect(res.status).toBe(400)
      expect(await err(res)).toBe('Invalid handId')
    }
    expect(prisma.search.createManyAndReturn).not.toHaveBeenCalled()
  })

  it('accepts 100 chars and rejects 101', async () => {
    expect((await post([item({ handId: 'h'.repeat(100) })])).status).toBe(200)
    expect(rows()[0].handId).toBe('h'.repeat(100))
    const res = await post([item({ handId: 'h'.repeat(101) })])
    expect(res.status).toBe(400)
    expect(await err(res)).toBe('Invalid handId')
  })
})

describe('import row mapping', () => {
  it('scopes every row to the session user', async () => {
    await post([item(), item()])
    expect(rows().map((r) => r.userId)).toEqual(['user1', 'user1'])
  })

  it('cleans the name and defaults it to null', async () => {
    await post([item({ name: 'Na' + String.fromCharCode(0x200b) + 'me' }), item()])
    expect(rows()[0].name).toBe('Name')
    expect(rows()[1].name).toBeNull()
  })

  it('coerces isReplay and favorite to booleans', async () => {
    await post([item({ isReplay: 1, favorite: 'yes' }), item()])
    expect(rows()[0].isReplay).toBe(true)
    expect(rows()[0].favorite).toBe(true)
    expect(rows()[1].isReplay).toBe(false)
    expect(rows()[1].favorite).toBe(false)
  })

  it('passes the json fields through, defaulting replay and playerNames to null', async () => {
    await post([item({ players: [{ kind: 'range' }], board: [{ v: 'A', s: 's' }], odds: { 0: { win: 1 } }, replay: { steps: [] } }), item()])
    expect(rows()[0]).toMatchObject({
      players: [{ kind: 'range' }],
      board: [{ v: 'A', s: 's' }],
      odds: { 0: { win: 1 } },
      replay: { steps: [] },
    })
    expect(rows()[1].replay).toBeNull()
    expect(rows()[1].playerNames).toBeNull()
  })

  it('passes skipDuplicates so a re-imported log inserts nothing', async () => {
    await post([item({ handId: 'h1' })])
    expect(arg().skipDuplicates).toBe(true)
    expect(prisma.search.createManyAndReturn).toHaveBeenCalledTimes(1)
  })

  it('spreads timestamps one millisecond apart in item order, mirrored into lastAccessedAt', async () => {
    await post([item(), item(), item()])
    const at = rows().map((r) => (r.createdAt as Date).getTime())
    expect(at[1]).toBe(at[0] + 1)
    expect(at[2]).toBe(at[1] + 1)
    expect(new Set(at).size).toBe(3)
    for (const r of rows()) {
      expect(r.lastAccessedAt).toBeInstanceOf(Date)
      expect((r.lastAccessedAt as Date).getTime()).toBe((r.createdAt as Date).getTime())
    }
  })
})

describe('import prune', () => {
  it.each([true, false])('blocks imports while over the downgraded cap, before any insert or prune (customer=%s)', async hasCustomer => {
    mock(getPlan).mockResolvedValueOnce({ ...FREE, hasCustomer })
    mock(prisma.search.count).mockResolvedValueOnce(1200)
    const response = await post([item({ userId: 'other' })])
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ code: 'over_cap' })
    expect(prisma.search.count).toHaveBeenCalledWith({ where: { userId: 'user1' } })
    expect(prisma.search.createManyAndReturn).not.toHaveBeenCalled()
    expect(prisma.search.findMany).not.toHaveBeenCalled()
    expect(prisma.search.deleteMany).not.toHaveBeenCalled()
  })

  it('resumes imports once a downgraded account is back within its limit', async () => {
    mock(getPlan).mockResolvedValueOnce({ ...FREE, hasCustomer: true })
    mock(prisma.search.count).mockResolvedValueOnce(25).mockResolvedValueOnce(25)
    mock(prisma.search.findMany).mockResolvedValue([{ id: 'old' }])
    const response = await post([item()])
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ saved: 1, dropped: 0, duplicates: 0 })
  })

  it('orders the prune scan favorites and replays first, then by recency, skipping the cap', async () => {
    expect((await post([item()])).status).toBe(200)
    expect(mock(prisma.search.findMany).mock.calls[0][0]).toEqual({
      where: { userId: 'user1' },
      orderBy: [{ favorite: 'desc' }, { isReplay: 'desc' }, { lastAccessedAt: 'desc' }, { createdAt: 'desc' }],
      skip: 25,
      select: { id: true, favorite: true, isReplay: true },
    })
  })

  it.each([{ favorite: true }, { isReplay: true }])('drops a new hand instead of pruning %o', async kept => {
    mock(prisma.search.findMany).mockResolvedValue([{ id: 'old1', ...kept }, { id: 'old2' }])
    expect((await post([item(), item()])).status).toBe(200)
    expect(prisma.search.deleteMany).toHaveBeenCalledTimes(1)
    expect(prisma.search.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user1', id: { in: ['old2', 'new0'] } } })
  })

  it('deletes exactly the stale rows past the cap', async () => {
    mock(prisma.search.findMany).mockResolvedValue([{ id: 'old1' }, { id: 'old2' }])
    expect((await post([item()])).status).toBe(200)
    expect(prisma.search.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user1', id: { in: ['old1', 'old2'] } } })
  })

  it('skips deleteMany when nothing is past the cap', async () => {
    expect((await post([item()])).status).toBe(200)
    expect(prisma.search.deleteMany).not.toHaveBeenCalled()
  })

  it('counts what survived the prune, not what existed before it', async () => {
    mock(prisma.search.findMany).mockResolvedValue([{ id: 'old1' }])
    expect((await post([item()])).status).toBe(200)
    expect(prisma.search.count).toHaveBeenCalledWith({ where: { userId: 'user1' } })
    expect(mock(prisma.search.count).mock.invocationCallOrder[1]).toBeGreaterThan(
      mock(prisma.search.deleteMany).mock.invocationCallOrder[0]
    )
  })

})

describe('import response', () => {
  it('counts just the surviving IDs from this batch, even when another save overlaps it', async () => {
    mock(prisma.search.createManyAndReturn).mockResolvedValueOnce([{ id: 'new-1' }, { id: 'new-2' }])
    mock(prisma.search.findMany).mockResolvedValueOnce([{ id: 'new-1' }])
    mock(prisma.search.count).mockImplementation(({ where }) => {
      if (where.id) return where.id.in.filter((id: string) => id === 'new-2').length
      // Includes other saves made in the same millisecond.
      return 25
    })
    const response = await post([item(), item(), item({ handId: 'duplicate' })])
    expect(await response.json()).toMatchObject({ saved: 1, duplicates: 1, dropped: 1 })
    expect(arg().select).toEqual({ id: true })
    expect(prisma.search.count).toHaveBeenCalledWith({
      where: { userId: 'user1', id: { in: ['new-1', 'new-2'] } },
    })
  })

  it('reports everything saved when nothing collides', async () => {
    mock(prisma.search.count).mockResolvedValue(3)
    const body = await (await post([item(), item(), item()])).json()
    expect(body).toMatchObject({ saved: 3, duplicates: 0, dropped: 0 })
  })

  it('reports the rows the prune evicted rather than the rows inserted', async () => {
    // a history full of favorites: the batch lands, then the prune takes it back
    mock(prisma.search.count).mockResolvedValueOnce(25).mockResolvedValueOnce(25).mockResolvedValueOnce(0)
    const body = await (await post([item(), item(), item()])).json()
    expect(body).toMatchObject({ saved: 0, duplicates: 0, dropped: 3 })
    expect(body.limit).toMatchObject({ cap: 25, used: 25, atCap: true })
  })

  it('counts only the survivors when the prune takes some of the batch', async () => {
    mock(prisma.search.count).mockResolvedValueOnce(24).mockResolvedValueOnce(25).mockResolvedValueOnce(2)
    const body = await (await post([item(), item(), item()])).json()
    expect(body).toMatchObject({ saved: 2, duplicates: 0, dropped: 1 })
  })

  it('counts the createManyAndReturn shortfall as duplicates', async () => {
    mock(prisma.search.createManyAndReturn).mockResolvedValue([{ id: 'only-new-id' }])
    mock(prisma.search.count).mockResolvedValue(1)
    const some = await (await post([item(), item(), item()])).json()
    expect(some).toMatchObject({ saved: 1, duplicates: 2 })
    mock(prisma.search.createManyAndReturn).mockResolvedValue([])
    mock(prisma.search.count).mockResolvedValue(0)
    const none = await (await post([item({ handId: 'h1' }), item({ handId: 'h2' })])).json()
    expect(none).toMatchObject({ saved: 0, duplicates: 2 })
  })

  it('returns the free limit block', async () => {
    mock(prisma.search.count).mockResolvedValueOnce(2).mockResolvedValueOnce(3)
    const body = await (await post([item()])).json()
    expect(body.limit).toEqual({ plan: 'free', cap: 25, used: 3, atCap: false })
  })

  it('prunes at and reports the pro cap for a pro user', async () => {
    mock(getPlan).mockResolvedValue(PRO)
    mock(prisma.search.count).mockResolvedValueOnce(120)
    const body = await (await post([item()])).json()
    expect(getPlan).toHaveBeenCalledWith('user1')
    expect(mock(prisma.search.findMany).mock.calls[0][0].skip).toBe(10000)
    expect(body.limit).toEqual({ plan: 'pro', cap: 10000, used: 120, atCap: false })
  })

  it('flags atCap once the count reaches the cap', async () => {
    mock(prisma.search.count).mockResolvedValueOnce(24).mockResolvedValueOnce(25)
    expect((await (await post([item()])).json()).limit.atCap).toBe(true)
    mock(prisma.search.count).mockResolvedValueOnce(23).mockResolvedValueOnce(24)
    expect((await (await post([item()])).json()).limit.atCap).toBe(false)
  })

  it('500 when createManyAndReturn fails', async () => {
    mock(prisma.search.createManyAndReturn).mockRejectedValue(new Error('db down'))
    const res = await post([item()])
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Internal server error' })
  })
})
