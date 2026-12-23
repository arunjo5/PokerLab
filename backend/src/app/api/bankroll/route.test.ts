import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DELETE, GET, POST } from './route'
import { LEDGER_PAGE } from '@/lib/bankroll'

const db = vi.hoisted(() => ({
  findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn(),
}))
const auth = vi.hoisted(() => vi.fn())
const getPlan = vi.hoisted(() => vi.fn())
const limit = vi.hoisted(() => vi.fn())
vi.mock('@/lib/prisma', () => ({ prisma: { ledgerEntry: db } }))
vi.mock('@/auth', () => ({ auth }))
vi.mock('@/lib/plan', () => ({ getPlan }))
vi.mock('@/lib/rateLimit', () => ({ limit }))

const endpoint = 'http://localhost/api/bankroll'
const get = (query = '') => GET(new NextRequest(endpoint + query))
const post = (data: unknown, headers = {}) => POST(new NextRequest(endpoint, {
  method: 'POST', body: JSON.stringify(data), headers,
}))
const userId = 'p1', key = '1'.repeat(64), version = '2026-12-20T02:01:00.000Z'
const remove = () => DELETE(new NextRequest(endpoint, { method: 'DELETE', body: JSON.stringify({ key, version }) }))
const summary = {
  label: 'Saturday', hero: 'Player', unit: '$',
  buyIn: 5000, buyOut: 6250, net: 1250, stack: 0,
  start: '2026-12-20T00:00:00.000Z', end: '2026-12-20T02:00:00.000Z', minutes: 120,
  opponents: [{ name: 'Alex', net: -1250 }],
}
const record = { ...summary, key, sessionId: 's1' }
const save = (change = {}) => post({ record: { ...record, ...change }, version: null })

beforeEach(() => {
  vi.resetAllMocks()
  auth.mockResolvedValue({ user: { id: userId } })
  getPlan.mockResolvedValue({ plan: 'pro' })
  limit.mockResolvedValue({ ok: true })
  db.findMany.mockResolvedValue([])
  db.findUnique.mockResolvedValue({ summary })
})

describe('Account bankroll entries', () => {
  it('enforces sign-in, same-site writes, rate limits and a bounded request', async () => {
    auth.mockResolvedValueOnce(null).mockResolvedValueOnce(null)
    expect((await get()).status).toBe(401)
    expect((await remove()).status).toBe(401)
    expect((await post({}, { 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    expect((await post({}, { 'content-length': '200000' })).status).toBe(413)
    limit.mockResolvedValue({ ok: false, retryAfter: 5 })
    expect((await save()).status).toBe(429)
    expect(db.create).not.toHaveBeenCalled()
  })

  it('keeps snapshots scoped to the signed-in user, refusing duplicate creates', async () => {
    expect((await save()).status).toBe(200)
    expect(db.create).toHaveBeenCalledWith({ data: { userId, key, sessionId: 's1', summary } })
    db.create.mockRejectedValueOnce({ code: 'P2002' })
    expect((await save()).status).toBe(409)
    expect(db.updateMany).not.toHaveBeenCalled()
  })

  it('edits and deletes only a matching account version', async () => {
    db.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 })
    db.deleteMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 })
    expect((await post({ record, version })).status).toBe(409)
    expect((await post({ record, version })).status).toBe(200)
    expect((await remove()).status).toBe(409)
    expect((await remove()).status).toBe(200)
    const where = { userId, key, updatedAt: new Date(version) }
    expect(db.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where }))
    expect(db.deleteMany).toHaveBeenCalledWith({ where })
  })

  it('paginates by key, filters by session and rejects bad cursors', async () => {
    const rows = Array.from({ length: LEDGER_PAGE + 1 }, (_, i) => ({ key: (i + 1).toString(16).padStart(64, '0'), summary }))
    db.findMany.mockResolvedValueOnce(rows)
    const response = await get('?cursor=' + key)
    expect(response.headers.get('cache-control')).toContain('no-store')
    const page = await response.json()
    expect(page.records).toHaveLength(LEDGER_PAGE)
    expect(page.nextCursor).toBe(rows[LEDGER_PAGE - 1].key)
    expect(db.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId, key: { gt: key } } }))
    await get('?session=s1')
    expect(db.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { userId, sessionId: 's1' } }))
    expect((await get('?cursor=invalid')).status).toBe(400)
    expect((await get('?session=s1&key=' + key)).status).toBe(400)
  })

  it('reserves opponent storage and retrieval for Pro', async () => {
    getPlan.mockResolvedValue({ plan: 'free' })
    db.findMany.mockResolvedValue([{ key, summary }])
    expect((await (await get()).json()).records[0].opponents).toEqual([])
    expect((await save()).status).toBe(403)
    expect((await save({ opponents: [], sessionId: null })).status).toBe(200)
    db.updateMany.mockResolvedValueOnce({ count: 1 })
    expect((await post({ record: { ...record, opponents: [] }, version })).status).toBe(200)
    expect(db.updateMany.mock.calls[0][0].data.summary.opponents).toEqual(summary.opponents)
  })

  it('does not replace a completed ledger with a live stack on reimport', async () => {
    const live = { ...record, stack: 6250, buyOut: 0, end: null, minutes: null }
    expect((await post({ record: live, version })).status).toBe(409)
    expect(db.updateMany).not.toHaveBeenCalled()
  })

  it.each([{ net: 0 }, { buyIn: -5000 }, { stack: 1.2 }, { start: null }, { minutes: 180 },
    { end: '2026-12-18T01:00:00.000Z' }, { hero: '' }, { key: 'abc' }, { unit: 'other' },
    { playerId: 'private' }, { opponents: [{ name: 'A', net: 5, id: 'private' }] }])(
    'rejects out-of-bounds, inconsistent or private data %j', async change => {
      expect((await save(change)).status).toBe(400)
      expect(db.create).not.toHaveBeenCalled()
    })
})
