import { Prisma } from '@prisma/client'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/auth', () => ({ auth: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: { $queryRaw: vi.fn(), $executeRaw: vi.fn() } }))
vi.mock('@/lib/rateLimit', () => ({ limit: vi.fn() }))
vi.mock('@/lib/plan', () => ({ getPlan: vi.fn() }))

import { GET, PATCH } from './route'
import { auth } from '@/auth'
import { prisma } from '@/lib/prisma'
import { limit } from '@/lib/rateLimit'
import { getPlan } from '@/lib/plan'

const mock = (f: unknown) => f as ReturnType<typeof vi.fn>
const read = mock(prisma.$queryRaw)
const write = mock(prisma.$executeRaw)
const endpoint = 'https://example.test/api/stats/review'
const get = (query = '', headers = {}) => GET(new NextRequest(endpoint + query, { headers }))
const patch = (data: unknown, headers = {}) => PATCH(new NextRequest(endpoint, {
  method: 'PATCH', headers, body: JSON.stringify(data),
}))
const flag = { id: 'row-1', hero: 0, flagged: true }
const latest = new Date('2026-01-12T09:15:00.000Z')
const hands = (n: number) => Array.from({ length: n }, (_, index) => ({
  id: 'row-' + (index + 1), name: 'Hand #' + (index + 1), createdAt: latest, favorite: false,
  replay: { session: { id: 'cash' }, actions: [], hero: 0, reviewFlags: { 0: true } },
}))

// Flatten nested Prisma fragments like the PostgreSQL adapter does.
function statement(fn: ReturnType<typeof vi.fn>) {
  const [strings, ...args] = fn.mock.calls[0]
  const { sql, values } = Prisma.sql(strings, ...args)
  return { sql: sql.replace(/\s+/g, ' '), values }
}

beforeEach(() => {
  vi.resetAllMocks()
  mock(auth).mockResolvedValue({ user: { id: 'owner' } })
  mock(limit).mockResolvedValue({ ok: true })
  mock(getPlan).mockResolvedValue({ plan: 'pro' })
  read.mockResolvedValue([])
  write.mockResolvedValue(1)
})

describe('review access', () => {
  it('rejects cross-site, anonymous and rate-limited requests for either operation', async () => {
    const cross = { 'sec-fetch-site': 'cross-site' }
    expect((await get('', cross)).status).toBe(403)
    expect((await patch(flag, cross)).status).toBe(403)
    expect(auth).not.toHaveBeenCalled()
    mock(auth).mockResolvedValue(null)
    expect((await get('?sessions=1')).status).toBe(401)
    expect((await patch(flag)).status).toBe(401)
    mock(auth).mockResolvedValue({ user: { id: 'owner' } })
    mock(limit).mockResolvedValue({ ok: false, retryAfter: 10 })
    for (const res of [await get(), await patch(flag)]) {
      expect(res.status).toBe(429)
      expect(res.headers.get('retry-after')).toBe('10')
    }
    expect(limit).toHaveBeenCalledWith('read', 'owner')
    expect(limit).toHaveBeenCalledWith('save', 'owner')
    expect(getPlan).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
  })

  it('keeps failed queries private without exposing details', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    read.mockRejectedValue(new Error('storage failure'))
    write.mockRejectedValue(new Error('storage failure'))
    for (const res of [await get(), await patch(flag)]) {
      expect(res.status).toBe(500)
      expect(res.headers.get('cache-control')).toBe('private, no-store')
      expect(await res.text()).not.toContain('storage failure')
    }
    expect(log).toHaveBeenCalledTimes(2)
  })
})

describe('review data', () => {
  it('indexes only owned imports, keeping a missing playing date distinct from the upload date', async () => {
    const session = { id: 'cash', label: 'Cash', at: '2026-01-12T09:00:00.000Z', hands: 18 }
    const old = { id: 'day:2025-10-10', label: null, at: null, hands: 12 }
    read.mockResolvedValue([{ ...session, playedAt: new Date(session.at), latest }, { ...old, playedAt: null, latest }])
    const res = await get('?sessions=1&userId=other')
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    expect(await res.json()).toEqual({
      sessionHistory: true, previewLimit: null, sessions: [
        { ...session, playedAt: session.at, importedAt: latest.toISOString() },
        { ...old, playedAt: null, importedAt: latest.toISOString() },
      ],
    })
    const { sql, values } = statement(read)
    expect(sql).toContain('"userId" = ? AND "isReplay" = true')
    expect(sql).toContain('"handId" IS NOT NULL OR')
    expect(sql).toContain("'day:' || to_char")
    // A bounded repeat makes this query several times slower in Postgres.
    expect(sql).not.toContain('{1,')
    expect(sql).toContain('GROUP BY 1 ORDER BY min("playedAt") DESC NULLS LAST, latest DESC')
    expect(values).toEqual(['owner'])
  })

  it('returns a per-session Free preview limit and strips derived stats at the database boundary', async () => {
    mock(getPlan).mockResolvedValue({ plan: 'free' })
    const [row] = hands(1)
    read.mockResolvedValue([row])
    const res = await get('?session=cash&userId=other')
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    expect(await res.json()).toEqual({
      hands: [{ ...row, createdAt: latest.toISOString(), importedAt: latest.toISOString(), playedAt: null }], nextCursor: null, previewLimit: 5, sessionHistory: true,
    })
    expect(getPlan).toHaveBeenCalledWith('owner')
    const { sql, values } = statement(read)
    expect(sql).toContain(`replay - 'stats' - 'opp' AS replay FROM (SELECT * FROM "Search"`)
    expect(sql).toContain('"userId" = ? AND "isReplay" = true')
    expect(sql).toContain('END = ?')
    expect(sql).toContain('ORDER BY "createdAt" DESC, id DESC LIMIT ?')
    expect(values).toEqual(['owner', 'cash', 101])
    read.mockResolvedValue([])
    expect(await (await get('?sessions=1')).json()).toEqual({ sessions: [], previewLimit: 5, sessionHistory: true })
  })

  it('scopes both the cursor lookup and page to the same owner for legacy sessions', async () => {
    const res = await get('?cursor=foreign&session=day%3A2026-01-12')
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('Refresh')
    const { sql, values } = statement(read)
    expect(sql).toContain('("createdAt", id) < ( SELECT "createdAt", id FROM "Search" WHERE id = ? AND "userId" = ?')
    expect(values).toEqual(['owner', 'day:2026-01-12', 'foreign', 'owner', 'day:2026-01-12', 101])
  })

  it('stops after 100 hands or the byte limit and returns the last included ID', async () => {
    read.mockResolvedValueOnce(hands(101)).mockResolvedValueOnce(hands(100))
    const page = await (await get()).json()
    expect(page.hands).toHaveLength(100)
    expect(page.nextCursor).toBe('row-100')
    expect((await (await get()).json()).nextCursor).toBeNull()
    read.mockResolvedValue(hands(100).map(row => ({ ...row, replay: { notes: '♠'.repeat(15000) } })))
    const large = await (await get()).json()
    expect(large.hands.length).toBeGreaterThan(0)
    expect(large.hands.length).toBeLessThan(100)
    expect(large.nextCursor).toBe(large.hands.at(-1).id)
  })

  it('rejects invalid cursors and session keys before querying', async () => {
    for (const query of ['?cursor=%00', '?session=' + 'x'.repeat(101), '?session=day:broken']) {
      expect((await get(query)).status).toBe(400)
    }
    expect(read).not.toHaveBeenCalled()
  })
})

describe('review flags', () => {
  it.each([true, false])('sets flagged=%s for only the selected seat and signed-in owner', async flagged => {
    mock(getPlan).mockResolvedValue({ plan: 'free' })
    const change = { ...flag, flagged }
    const res = await patch({ ...change, userId: 'other' })
    expect(await res.json()).toEqual(change)
    const { sql, values } = statement(write)
    expect(sql).toContain("jsonb_set(replay, '{reviewFlags}'")
    expect(sql).toContain('END - ?::text) || ?::jsonb')
    expect(sql).toContain('WHERE id = ? AND "userId" = ? AND "isReplay" = true')
    expect(sql).toContain("jsonb_typeof(replay #> ARRAY['setup','seats',?::text]) = 'object'")
    expect(sql).not.toContain('favorite')
    expect(sql).toContain("'{flaggedAt}'")
    expect(values).toEqual(['0', flagged ? '{"0":true}' : '{}', '0', flagged ? expect.stringMatching(/^\{"0":"20.*Z"\}$/) : '{}', 'row-1', 'owner', '0'])
    expect(read).not.toHaveBeenCalled()
  })

  it('rejects invalid and oversized edits without touching any rows', async () => {
    for (const data of [null, {}, { ...flag, id: {} }, { ...flag, id: '' }, { ...flag, flagged: 1 },
      ...[-1, 10, 0.1, '0', null].map(hero => ({ ...flag, hero }))]) {
      expect((await patch(data)).status).toBe(400)
    }
    expect((await patch({ ...flag, pad: 'x'.repeat(1024) })).status).toBe(413)
    expect(write).not.toHaveBeenCalled()
  })

  it('does not distinguish a missing seat, a deleted hand or a different owner', async () => {
    write.mockResolvedValue(0)
    expect((await patch(flag)).status).toBe(404)
  })
})
