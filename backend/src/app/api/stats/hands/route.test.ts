import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('@/auth', () => ({ auth: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: {
  search: { findMany: vi.fn(), findFirst: vi.fn() }, playerDirectory: { findUnique: vi.fn() },
} }))
vi.mock('@/lib/rateLimit', () => ({ limit: vi.fn(async () => ({ ok: true, retryAfter: 0 })) }))
vi.mock('@/lib/plan', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/plan')>()),
  getPlan: vi.fn(),
}))

import { GET } from '@/app/api/stats/hands/route'
import { auth } from '@/auth'
import { prisma } from '@/lib/prisma'
import { limit } from '@/lib/rateLimit'
import { getPlan, PLAN_LIMITS } from '@/lib/plan'

const asMock = (f: unknown) => f as ReturnType<typeof vi.fn>
const findMany = asMock(prisma.search.findMany)

const FREE = { plan: 'free', interval: null, expiresAt: null, saveCap: 500, limits: PLAN_LIMITS.free, hasCustomer: false }
const PRO = { plan: 'pro', interval: 'year', expiresAt: null, saveCap: 10000, limits: PLAN_LIMITS.pro, hasCustomer: true }

// imports only; a favorite from the replayer has no hand ID and is named "Replay"
const WHERE = {
  userId: 'user1', isReplay: true,
  OR: [{ handId: { not: null } }, { name: null }, { name: { not: { startsWith: 'Replay' } } }],
}
const SELECT = { id: true, handId: true, name: true, createdAt: true, playedAt: true, replay: true }
const AT = new Date('2026-01-15T12:00:00.000Z')

const SESSION = { site: 'PokerNow', started: '2026-01-15', hands: 42 }
const STATS = { hero: 2, players: 6, bb: 100, agg: 3, calls: 1, net: -450, pot: 1200, v: 3 }

const row = (id: string, replay: unknown) => ({ id, name: `hand ${id}`, createdAt: AT, replay })
const analysed = (id: string) => row(id, { session: SESSION, stats: STATS })
const page = (n: number) => Array.from({ length: n }, (_, i) => analysed(`h${i + 1}`))

// the route only ever reads request.url
function req(query = '') {
  return { url: `http://x/api/stats/hands${query}`, headers: { get: () => null } } as never
}

const hands = async (res: Response) => (await res.json()).hands
const first = async () => (await hands(await GET(req())))[0]

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  asMock(auth).mockResolvedValue({ user: { id: 'user1' } })
  asMock(limit).mockResolvedValue({ ok: true, retryAfter: 0 })
  asMock(getPlan).mockResolvedValue(PRO)
  findMany.mockResolvedValue([])
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('stats hands gates', () => {
  it('401 when unauthenticated', async () => {
    asMock(auth).mockResolvedValue(null)
    const res = await GET(req())
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'Unauthorized' })
    expect(limit).not.toHaveBeenCalled()
    expect(getPlan).not.toHaveBeenCalled()
    expect(findMany).not.toHaveBeenCalled()
  })

  it('401 when the session carries no user id', async () => {
    for (const session of [{}, { user: null }, { user: {} }, { user: { id: '' } }]) {
      asMock(auth).mockResolvedValue(session)
      expect((await GET(req())).status).toBe(401)
    }
  })

  it('429 with Retry-After on the read bucket', async () => {
    asMock(limit).mockResolvedValue({ ok: false, retryAfter: 31 })
    const res = await GET(req())
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('31')
    expect(limit).toHaveBeenCalledWith('read', 'user1')
    expect(getPlan).not.toHaveBeenCalled()
    expect(findMany).not.toHaveBeenCalled()
  })

  it('returns basic Free statistics and excludes opponent and street data', async () => {
    asMock(getPlan).mockResolvedValue(FREE)
    findMany.mockResolvedValue([row('h1', { stats: { ...STATS, pos: 'BB', flop: false, vpip: true, pfr: true, tb: false, tbOpp: true, opp: { Bob: [] } } })])
    const h = await first()
    expect(h.stats).toMatchObject({ vpip: true, pfr: true, tb: false, tbOpp: true })
    // The page needs both to leave walks out of VPIP and PFR.
    expect(h.stats).toMatchObject({ pos: 'BB', flop: false })
    expect(h.stats).not.toHaveProperty('opp')
    expect(h.stats).not.toHaveProperty('agg')
    expect(h).not.toHaveProperty('replay')
    expect(getPlan).toHaveBeenCalledWith('user1')
    expect(findMany.mock.calls[0][0].where.userId).toBe('user1')
  })

  it('gives Pro the observation key for deduplication without needing the replay', async () => {
    const observationKey = 'a'.repeat(64)
    const stats = { ...STATS, currency: '€' }
    findMany.mockResolvedValue([row('h1', { stats, observationKey }), row('h2', { stats, observationKey: 'untrusted-text' })])
    const [linked, legacy] = await hands(await GET(req()))
    expect(linked.observationKey).toBe(observationKey)
    expect(linked).not.toHaveProperty('replay')
    expect(legacy).not.toHaveProperty('observationKey')
    asMock(getPlan).mockResolvedValue(FREE)
    const basic = await first()
    expect(basic).not.toHaveProperty('observationKey')
    expect(basic.stats.currency).toBe('€')
  })

  it('lets a pro user read', async () => {
    expect((await GET(req())).status).toBe(200)
    expect(findMany).toHaveBeenCalledTimes(1)
  })
})

describe('stats hands query', () => {
  it("asks for the caller's imported rows, latest saved first, one past the page", async () => {
    await GET(req())
    expect(findMany).toHaveBeenCalledWith({
      where: WHERE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 101,
      select: SELECT,
    })
  })

  it('keysets past the cursor it was given', async () => {
    await GET(req('?cursor=h42'))
    expect(findMany).toHaveBeenCalledWith({
      where: WHERE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 101,
      cursor: { id: 'h42' },
      skip: 1,
      select: SELECT,
    })
  })

  it('ignores an empty, missing or unrelated query', async () => {
    await GET(req())
    await GET(req('?cursor='))
    await GET(req('?other=1'))
    for (const call of findMany.mock.calls) {
      expect(call[0].cursor).toBeUndefined()
      expect(call[0].skip).toBeUndefined()
    }
  })

  it('400 for a cursor that Postgres cannot read', async () => {
    expect((await GET(req('?cursor=%00'))).status).toBe(400)
  })

  it('reads only the first cursor when it is repeated', async () => {
    await GET(req('?cursor=h1&cursor=h2'))
    expect(findMany.mock.calls[0][0].cursor).toEqual({ id: 'h1' })
  })

  it('tolerates a request without a url', async () => {
    const res = await GET(undefined as never)
    expect(res.status).toBe(200)
    expect(findMany.mock.calls[0][0].cursor).toBeUndefined()
    expect(findMany.mock.calls[0][0].skip).toBeUndefined()
  })
})

describe('stats hands paging', () => {
  it('rejects a deleted cursor instead of publishing incomplete stats', async () => {
    const res = await GET(req('?cursor=missing'))
    expect(res.status).toBe(409)
    expect(prisma.search.findFirst).toHaveBeenCalledWith({ where: { ...WHERE, id: 'missing' }, select: { id: true } })
  })

  it('limits stale backfills by response size, resuming at the last included hand', async () => {
    findMany.mockResolvedValue(page(500).map(r => row(r.id, { note: '♠'.repeat(15000) })))
    const body = await (await GET(req('?limit=500'))).json()
    expect(body.hands.length).toBeLessThan(100)
    expect(body.hands.length).toBeGreaterThan(0)
    expect(body.nextCursor).toBe(body.hands.at(-1).id)
  })

  it('returns nothing and no cursor for an empty library', async () => {
    const body = await (await GET(req())).json()
    expect(body).toEqual({ sessionHistory: true, hands: [], nextCursor: null })
  })

  it('returns everything and no cursor below a full page', async () => {
    findMany.mockResolvedValue(page(3))
    const body = await (await GET(req())).json()
    expect(body.hands.map((h: { id: string }) => h.id)).toEqual(['h1', 'h2', 'h3'])
    expect(body.nextCursor).toBeNull()
  })

  it('stops at a hundred with no cursor when exactly a hundred come back', async () => {
    findMany.mockResolvedValue(page(100))
    const body = await (await GET(req())).json()
    expect(body.hands).toHaveLength(100)
    expect(body.nextCursor).toBeNull()
  })

  it('drops the probe row and points the cursor at the last one it kept', async () => {
    findMany.mockResolvedValue(page(101))
    const body = await (await GET(req())).json()
    expect(body.hands).toHaveLength(100)
    expect(body.hands[99].id).toBe('h100')
    expect(body.nextCursor).toBe('h100')
  })
})

describe('stats hands rows', () => {
  it('returns the stored stats and session, and no replay', async () => {
    findMany.mockResolvedValue([row('h1', { session: SESSION, stats: STATS, hands: [{ a: 1 }] })])
    const h = await first()
    expect(h).toEqual({ id: 'h1', name: 'hand h1', createdAt: AT.toISOString(), importedAt: AT.toISOString(), playedAt: null, session: SESSION, stats: STATS })
    expect(h).not.toHaveProperty('replay')
  })

  it('sends the whole replay back when the row has no stats yet', async () => {
    const replay = { session: SESSION, hands: [{ a: 1 }], version: 3 }
    findMany.mockResolvedValue([row('h1', replay)])
    const h = await first()
    expect(h.stats).toBeNull()
    expect(h.session).toEqual(SESSION)
    expect(h.replay).toEqual(replay)
  })

  it('never counts a guessed seat when the import has no known owner', async () => {
    for (const v of [2, 3]) {
      findMany.mockResolvedValue([row('h1', { session: SESSION, hero: null, actions: [], stats: { ...STATS, v } })])
      const h = await first()
      expect(h.stats).toBeNull()
      expect(h.session).toEqual(SESSION)
      expect(h).not.toHaveProperty('replay')
    }
  })

  it('treats a non-object stats field as missing', async () => {
    for (const stats of [null, undefined, 0, 42, '', '{}', true]) {
      const replay = { session: SESSION, stats }
      findMany.mockResolvedValue([row('h1', replay)])
      const h = await first()
      expect(h.stats).toBeNull()
      expect(h.replay).toEqual({ session: SESSION, ...(stats === undefined ? {} : { stats }) })
    }
  })

  it('nulls session, stats and replay when the replay column is not an object', async () => {
    for (const replay of [null, undefined, '', 'x', 0, 42, true, [], [{ a: 1 }]]) {
      findMany.mockResolvedValue([row('h1', replay)])
      const h = await first()
      expect(h.session).toBeNull()
      expect(h.stats).toBeNull()
      expect(h.replay).toBeNull()
    }
  })

  it('nulls a missing or non-object session', async () => {
    for (const session of [null, undefined, '', 'sess', 0, 7, true]) {
      findMany.mockResolvedValue([row('h1', { session, stats: STATS })])
      const h = await first()
      expect(h.session).toBeNull()
      expect(h.stats).toEqual(STATS)
    }
  })

  it('passes the id, name and timestamp straight through', async () => {
    findMany.mockResolvedValue([{ id: 'h1', name: null, createdAt: AT, replay: { stats: STATS } }])
    const h = await first()
    expect(h.id).toBe('h1')
    expect(h.name).toBeNull()
    expect(h.createdAt).toBe(AT.toISOString())
  })

  it('maps each row on its own', async () => {
    const bare = { session: SESSION, hands: [] }
    findMany.mockResolvedValue([analysed('h1'), row('h2', bare), row('h3', 'junk')])
    const list = await hands(await GET(req()))
    expect(list[0]).not.toHaveProperty('replay')
    expect(list[1].replay).toEqual(bare)
    expect(list[2].replay).toBeNull()
  })
})

describe('stats hands versioning', () => {
  // a stored replay whose stats carry the given version
  const at = (v: unknown) => ({ session: SESSION, hands: [{ a: 1 }], stats: { ...STATS, v } })

  it('holds the replay back when the stats are current', async () => {
    findMany.mockResolvedValue([row('h1', at(3))])
    const h = await first()
    expect(h).not.toHaveProperty('replay')
    expect(h.stats).toEqual({ ...STATS, v: 3 })
  })

  it('holds the replay back when the stats are newer than this server', async () => {
    findMany.mockResolvedValue([row('h1', at(4))])
    expect(await first()).not.toHaveProperty('replay')
  })

  it('sends the stored stats and the whole replay when the version is behind', async () => {
    const replay = at(1)
    findMany.mockResolvedValue([row('h1', replay)])
    const h = await first()
    expect(h.stats).toEqual({ ...STATS, v: 1 })
    expect(h.replay).toEqual(replay)
  })

  it('sends an outdated replay under its saved names, because the new counters are stored by name', async () => {
    const ref = 'a'.repeat(64)
    asMock(prisma.playerDirectory.findUnique).mockResolvedValue({ profiles: [{ id: 'p1', name: 'Bobby', refs: [{ ref }] }] })
    const replay = { ...at(2), refs: [ref], setup: { seats: [{ name: 'bob' }] }, stats: { ...STATS, v: 2, opp: { bob: [1] } } }
    findMany.mockResolvedValue([row('h1', replay)])
    for (const plan of [PRO, FREE]) {
      asMock(getPlan).mockResolvedValue(plan)
      expect((await first()).replay.setup.seats).toEqual([{ name: 'bob' }])
    }
  })

  it('sends the replay when the stats carry no version', async () => {
    const { v: _v, ...noVersion } = STATS
    const replay = { session: SESSION, hands: [{ a: 1 }], stats: noVersion }
    findMany.mockResolvedValue([row('h1', replay)])
    const h = await first()
    expect(h.stats).toEqual(noVersion)
    expect(h.replay).toEqual(replay)
  })

  it('sends the replay when the version is not a number', async () => {
    for (const v of ['2', '', null, true, [2], { n: 2 }]) {
      const replay = at(v)
      findMany.mockResolvedValue([row('h1', replay)])
      const h = await first()
      expect(h.stats).toEqual({ ...STATS, v })
      expect(h.replay).toEqual(replay)
    }
  })

  it('still returns the session on a stale row', async () => {
    findMany.mockResolvedValue([row('h1', at(1))])
    const h = await first()
    expect(h.session).toEqual(SESSION)
    expect(h.replay.session).toEqual(SESSION)
  })

  it('maps a mixed page row by row', async () => {
    const stale = at(1)
    const bare = { session: SESSION, hands: [] }
    findMany.mockResolvedValue([analysed('h1'), row('h2', stale), row('h3', bare), row('h4', at(4))])
    const list = await hands(await GET(req()))
    expect(list[0]).not.toHaveProperty('replay')
    expect(list[1].replay).toEqual(stale)
    expect(list[2].replay).toEqual(bare)
    expect(list[2].stats).toBeNull()
    expect(list[3]).not.toHaveProperty('replay')
  })
})

describe('stats hands failures', () => {
  it('500 when the list query throws', async () => {
    findMany.mockRejectedValue(new Error('db down'))
    const res = await GET(req())
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Internal server error' })
  })

  it('500 when the plan lookup throws, without reading rows', async () => {
    asMock(getPlan).mockRejectedValue(new Error('db down'))
    expect((await GET(req())).status).toBe(500)
    expect(findMany).not.toHaveBeenCalled()
  })
})
