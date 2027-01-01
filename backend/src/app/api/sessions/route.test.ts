import { vi, beforeEach, describe, expect, it } from 'vitest'
import { NextRequest } from 'next/server'
import { GET, POST } from './route'
import { auth } from '@/auth'
import { prisma } from '@/lib/prisma'
import { limit } from '@/lib/rateLimit'
import { pack, unpack } from '@/lib/sessionStore'
import { SESSION_BYTES } from '@/lib/sessionData'

vi.mock('@/auth', () => ({ auth: vi.fn() }))
vi.mock('@/lib/rateLimit', () => ({ limit: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: { $transaction: vi.fn(), $queryRaw: vi.fn() } }))
const mock = (fn: unknown) => fn as ReturnType<typeof vi.fn>
const endpoint = 'https://example.test/api/sessions'
const get = (query = '', headers = {}) => GET(new NextRequest(endpoint + query, { headers }))
const post = (body: unknown, headers = {}) => POST(new NextRequest(endpoint, { headers, method: 'POST', body: JSON.stringify(body) }))
const stats = { hero: 1, players: 6, pos: 'CO', format: 'short-handed', bb: 100, cents: true, net: -100, pot: 500,
  v: 3, agg: 0, calls: 1, vpip: true, pfr: false, tb: false, tbOpp: true, flop: false, sd: false, wsd: false }
const fact = ['river-calls', 1, 8, 'call vs 90% pot']
const grade = [3, 8, 50, 1.5, 'Call', 'Fold', 'Estimated gap', null, null, [['Call', -1.5, 1], ['Fold', 0, 0]]]
const insight = [1, 'JTs', 0, [1,1,1,1], [0,0,0,0], [fact], [grade], 0, 0, 1]
const row = { handId: 'h1', name: 'Hand #1', stats, insight, playedAt: null }
const session = { id: 'id', label: 'Session', importedAt: '2026-04-01T00:00:00.000Z', playedAt: null }
const batch = { op: 'save', session, expected: 1, offset: 0, items: [row], final: true }
const check = { op: 'check', handIds: ['h1','h2'] }

beforeEach(() => {
  vi.resetAllMocks()
  mock(auth).mockResolvedValue({ user: { id: 'owner' } })
  mock(limit).mockResolvedValue({ ok: true })
  mock(prisma.$transaction).mockResolvedValue({ success: true })
})

describe('private saved reports', () => {
  it('applies authentication, origin and per-account throttling before storage access', async () => {
    const cross = { 'sec-fetch-site': 'cross-site' }
    expect((await get('', cross)).status).toBe(403)
    expect((await post(check, cross)).status).toBe(403)
    expect(auth).not.toHaveBeenCalled()
    mock(auth).mockResolvedValue(null)
    expect((await get()).status).toBe(401)
    expect((await post(batch)).status).toBe(401)
    mock(auth).mockResolvedValue({ user: { id: 'owner' } })
    mock(limit).mockResolvedValue({ ok: false, retryAfter: 5 })
    for (const response of [await get(), await post(check)]) {
      expect(response.status).toBe(429)
      expect(response.headers.get('retry-after')).toBe('5')
    }
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.$queryRaw).not.toHaveBeenCalled()
  })

  it('checks unique deals against the authenticated account only', async () => {
    const saved = { id: 'id1', handId: 'h1', reviewFlags: { 0: true }, flaggedAt: { 0: session.importedAt } }
    const sessions = [{ id: 'game', label: 'Friday', legacy: false, handIds: ['h1'] }]
    mock(prisma.$queryRaw).mockResolvedValueOnce([saved]).mockResolvedValueOnce(sessions)
    const response = await post({ ...check, userId: 'another' })
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({ existing: ['h1'], stored: [{ ...saved, importVersion: 0 }], sessions })
    expect(mock(prisma.$queryRaw).mock.calls[0][1]).toBe('owner')
    const values = mock(prisma.$queryRaw).mock.calls[1].slice(1)
    expect(values).toContain('owner')
    expect(values).not.toContain('another')
  })

  it('names the currency of a saved report without sending its hands', async () => {
    const hand = (currency?: string) => pack({ ...row, stats: { ...stats, ...(currency && { currency }) } })
    const found = { id: 'game', label: 'Friday', legacy: false, handIds: ['h1', 'h2'] }
    mock(prisma.$queryRaw).mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...found, data: [hand(), hand('€')] },
      { ...found, id: 'dollars', data: [hand()] }, { ...found, id: 'replays', legacy: true, data: null }])
    expect((await (await post(check)).json()).sessions).toEqual([
      { ...found, currency: '€' }, { ...found, id: 'dollars' }, { ...found, id: 'replays', legacy: true }])
  })

  it('rejects invalid input before attempting to read or modify private data', async () => {
    for (const query of ['?session=', '?cursor=%00', '?cursor=' + 'a'.repeat(101), '?session=not/a/group']) {
      expect((await get(query)).status).toBe(400)
    }
    for (const body of [null, {}, { ...check, handIds: Array(1001).fill('x') }, { ...check, id: 'not/an/id' },
      { op: 'delete', id: 'id' }, { op: 'delete', id: 'id', confirm: 'delete' },
      { op: 'delete', id: 'day:2026-01-01', confirm: 'DELETE' }, { op: 'archive', id: 'id', keepFavorites: 'no' },
      { op: 'rename', id: 'id', label: ' ' }, { op: 'rename', id: 'id', label: 'a'.repeat(101) },
      { op: 'rename', id: 'id', label: 'a'.repeat(99) + '\ud83d' },
      { ...batch, session: { ...session, label: 'a'.repeat(99) + '\ud83d' } },
      { ...batch, final: false }, { ...batch, uploadId: 'invalid/id', final: false },
      { ...batch, offset: 1, expected: 2 }, { ...batch, uploadId: null },
      { ...batch, session: { ...session, importedAt: null } }, { ...batch, expected: 0 },
      { ...batch, expected: 2, items: [row,row] }, { ...batch, expected: 2 }, { ...batch, offset: -1 },
      { ...batch, expected: 501, items: Array.from({ length: 501 }, (_, i) => ({ ...row, handId: String(i) })) },
    ]) expect((await post(body)).status).toBe(400)
    expect((await post(batch, { 'content-length': String(SESSION_BYTES + 1) })).status).toBe(413)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.$queryRaw).not.toHaveBeenCalled()
  })

  it('stores only bounded personal values and nested measurement tuples', async () => {
    for (const invalid of [
      { handId: ' ' }, { observationKey: 'untrusted' }, { playedAt: 'last week' },
      { stats: { ...stats, hero: 10 } }, { stats: { ...stats, opp: {} } }, { stats: { ...stats, actions: [] } },
      { replay: {} }, { insight: [{ replay: true }] }, { insight: ['♠'.repeat(4096)] }, { insight: [[true]] },
    ]) expect((await post({ ...batch, items: [{ ...row, ...invalid }] })).status).toBe(400)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect((await post(batch)).status).toBe(200)
  })

  it.each([
    [1, ['AKs']], [2, -1], [3, [0, 0]], [4, [0,0,'0',0]], [5, [null]], [5, [['bad',1,2,[]]]],
    [5, Array(400).fill(fact)], [6, [[3,1]]], [6, [[...grade.slice(0,9), [[[],1,2]]]]],
    [6, [[4, ...grade.slice(1)]]], [7, 'x'], [8, -1], [9, []],
  ])('rejects malformed v1 insight field %i', async (index, value) => {
    const broken = insight.slice()
    broken[index] = value
    expect((await post({ ...batch, items: [{ ...row, insight: broken }] })).status).toBe(400)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('does not expose database errors', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    mock(prisma.$transaction).mockRejectedValue(new Error('private failure'))
    const res = await post(batch)
    expect(res.status).toBe(500)
    expect(await res.text()).not.toContain('private failure')
    expect(log).toHaveBeenCalledTimes(1)
  })

  it('round trips short and compressed samples without retaining extra source fields', () => {
    const long = { ...row, insight: [...insight.slice(0,5), Array(100).fill(fact), ...insight.slice(6)],
      observationKey: 'b'.repeat(64), stats: { ...stats, currency: '€' } }
    for (const item of [row, long]) {
      const raw = { ...item, replay: { actions: [1,2,3] } }
      const packed = pack(raw)
      expect(packed.byteLength).toBeLessThan(Buffer.byteLength(JSON.stringify(item)))
      expect({ handId: item.handId, playedAt: item.playedAt, ...unpack(packed) }).toEqual(item)
    }
  })
})
